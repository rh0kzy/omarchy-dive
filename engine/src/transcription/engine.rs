//! The thread that owns the loaded GGUF model and runs all of its inference.
//!
//! A capture that the model can stream is fed while the shortcut is held, so
//! release only decodes the last second or two of audio. Every finish carries
//! the complete clip: a stream that failed, stalled, or produced no text is
//! replaced by an offline transcription of that clip, and a model or device
//! that cannot stream always takes the offline path. Commands are handled in
//! order on one thread, because a live stream holds the model's compute lease.

use std::collections::VecDeque;
mod held_model;
pub(crate) mod pause_casing;
mod pause_chunks;
mod pause_seams;
mod slot;
mod streaming;
mod yielding;

#[allow(unused_imports)]
pub(crate) use held_model::{
    HeldModel, held, timestamp_level, transcribe_clip, transcribe_clip_timed,
};
pub use pause_chunks::PauseChunks;
pub(crate) use yielding::{PREEMPTED, Yielding, YieldingStream};

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use color_eyre::eyre::{Result, eyre};
use transcribe_cpp::CancelToken;

use crate::config::{TranscriptionDevice, TranscriptionSelection};
use crate::models::TranscriptionModelId;
use crate::paths::EnginePaths;

use slot::{HeldState, ModelSlot};
use streaming::*;

/// The one local GGUF transcriber the engine owns.
pub(crate) type Model = crate::transcription::local_transcriber::LocalTranscriber;

fn model_id(model: &Model) -> Option<TranscriptionModelId> {
    Some(model.model_id())
}

/// Transcribes a complete 16 kHz clip offline, with any language the model heard.
pub(crate) type Offline =
    Box<dyn FnOnce(&mut Model, Vec<f32>) -> Result<crate::transcription::Heard, String> + Send>;

/// Low-priority work on the model, such as a meeting chunk. It receives
/// `None` instead of the model when dictation claimed the engine first.
pub(crate) type Background = Box<dyn FnOnce(Option<&mut Model>) + Send>;

/// A healthy finish decodes at most a couple of seconds of buffered audio.
/// Past this the stream is aborted and the clip is transcribed offline.
const STREAM_FINISH_DEADLINE: Duration = Duration::from_millis(1_500);
/// Audio fed past the clip's trimmed end (a release handled late) that the
/// stream may still keep. The audio owner caps live feeding at the release
/// plus the base tail (`DictationCapture::limit_stream_to`), but audio that
/// arrived before the finish began can still sit past the clip's end. Beyond
/// this, the offline clip is authoritative.
const MAX_OVERFED_SAMPLES: usize = 16_000 / 4;
/// How long a job may run once the engine starts it, before the clip's own
/// share. It covers activating and prewarming the largest model inside the
/// job (macOS loads a new selection there). Time queued behind other work is
/// never counted: the deadline only catches a wedged engine, never a slow one.
const JOB_DEADLINE: Duration = Duration::from_secs(180);
/// Run time allowed per second of audio: two passes (voice-delimited
/// dictation retranscribes without its control phrase) on a CPU-only device
/// up to four times slower than real time.
const JOB_SECONDS_PER_AUDIO_SECOND: u32 = 8;
/// How often a waiter whose job has not started checks whether the job ahead
/// of it timed out, leaving the engine wedged.
const QUEUE_POLL: Duration = Duration::from_millis(250);
/// How often an idle engine looks again at Labs › Free memory when idle.
const IDLE_RECHECK: Duration = Duration::from_secs(30);
/// How long dropping the engine waits for its thread. A native run that cannot
/// be aborted is left to finish on its own.
const SHUTDOWN_DEADLINE: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
pub(crate) struct Deadlines {
    stream_finish: Duration,
    job: Duration,
    job_seconds_per_audio_second: u32,
    shutdown: Duration,
}

impl Deadlines {
    const PRODUCTION: Self = Self {
        stream_finish: STREAM_FINISH_DEADLINE,
        job: JOB_DEADLINE,
        job_seconds_per_audio_second: JOB_SECONDS_PER_AUDIO_SECOND,
        shutdown: SHUTDOWN_DEADLINE,
    };

    fn job_for(&self, samples: usize) -> Duration {
        self.job
            + Duration::from_secs_f64(samples as f64 / 16_000.0) * self.job_seconds_per_audio_second
    }
}

pub(crate) enum Command {
    Begin {
        stream: u64,
        /// Aborts this stream only.
        cancel: CancelToken,
        /// Where the stream publishes its text after each feed, when live
        /// text is on (Labs).
        partials: Option<Partials>,
        /// Clip samples of Hex's own sounds at the capture's head (the
        /// pre-roll and the start tone): speech it heard there is never a
        /// lost opening.
        head_ignored: usize,
        /// Labs › Words on screen's terms available when the stream opened.
        screen_terms: Vec<String>,
    },
    Feed {
        stream: u64,
        samples: Vec<f32>,
    },
    /// Raises the clip samples ignored at the stream's head, as Hex's output
    /// suppression only reports that it took effect after the stream began.
    /// The value only ever increases and is applied before the finalize.
    IgnoreHead {
        stream: u64,
        head: usize,
    },
    Cancel {
        stream: u64,
    },
    PreEncodeChunk(pause_chunks::PreEncodeChunk),
    CancelChunks {
        session: u64,
    },
    Finish {
        stream: Option<u64>,
        pause_chunks: Option<pause_chunks::PauseChunkFinish>,
        clip: Vec<f32>,
        offline: Offline,
        job: Job,
        punctuates_downstream: bool,
        /// Screen terms the capture's live stream heard, for fallback/offline.
        screen_terms: Vec<String>,
    },
    /// An offline run that waits for an open live stream to end instead of
    /// interrupting it, such as a capture's word chunk or a `/streams`
    /// window. Like a finish it is a dictation request, so background work
    /// sent before it yields.
    Foreground {
        clip: Vec<f32>,
        offline: Offline,
        job: Job,
    },
    /// A live stream that gives way to dictation (`/streams`): any dictation
    /// request closes it, and while a dictation stream is open it is refused
    /// instead of interrupting it.
    BeginYielding {
        stream: u64,
        cancel: CancelToken,
        yielding: Yielding,
    },
    /// Finalizes a yielding stream, or answers [`PREEMPTED`] at once when it
    /// is no longer open. It never runs anything offline.
    FinishYielding {
        stream: u64,
        reply: SyncSender<Result<String, String>>,
    },
    /// A dictation began: an idle loaded model runs a short warm-up on
    /// silence, so its weights are back on the device before the clip
    /// arrives (#3718). A parked model stays parked, and a model that ran
    /// recently skips it.
    Prewarm,
    /// Work that needs the model itself, such as loading or switching it.
    Run(Box<dyn FnOnce(&mut Model) + Send>),
    /// Drops the model, then loads `selection` on `device` (keeping the
    /// worker's current device when `None`) in its place, for a GPU with no
    /// room for both (#1170) or a live config device change. Replies once
    /// the load commits or fails.
    Reload {
        selection: TranscriptionSelection,
        device: Option<TranscriptionDevice>,
        reply: SyncSender<std::result::Result<(), String>>,
    },
    Background {
        /// The dictation generation when the work was submitted.
        generation: u64,
        work: Background,
    },
    Shutdown,
}

/// A live stream's text so far, as the model reports it after each feed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Partial {
    /// The prefix the model has committed; it only grows within one stream.
    pub stable: String,
    /// The model's volatile hypothesis after `stable`.
    pub tentative: String,
}

/// One stream's latest partial text, shared between the worker that
/// publishes it and the stream's owner. Each stream has its own, so a new
/// capture never reads an older one's text.
#[derive(Clone, Default)]
pub(crate) struct Partials(Arc<Mutex<Published>>);

#[derive(Default)]
struct Published {
    /// Bumped by each change, so an owner can tell what it has not seen.
    seq: u64,
    partial: Option<Partial>,
}

impl Partials {
    /// Publishes `partial`; returns whether it changed the text.
    pub(crate) fn publish(&self, partial: Partial) -> bool {
        let mut published = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if published.partial.as_ref() == Some(&partial) {
            return false;
        }
        published.seq += 1;
        published.partial = Some(partial);
        true
    }

    fn latest(&self) -> Option<Partial> {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .partial
            .clone()
    }

    /// The latest partial when it is newer than `seen`, which it advances.
    fn newer_than(&self, seen: &mut u64) -> Option<Partial> {
        let published = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if published.seq <= *seen {
            return None;
        }
        *seen = published.seq;
        published.partial.clone()
    }
}

/// One finish request as the worker sees it: its own cancellation, so a
/// timeout aborts this job and never a later capture, and its reply.
pub(crate) struct Job {
    cancel: CancelToken,
    reply: Sender<Reply>,
}

impl Job {
    fn start(&self) {
        let _ = self.reply.send(Reply::Started);
    }

    fn finish(self, result: Result<Transcribed, String>) {
        let _ = self.reply.send(Reply::Done(result));
    }
}

enum Reply {
    /// The engine began this job; its deadline starts now.
    Started,
    Done(Result<Transcribed, String>),
}

#[derive(Debug)]
pub struct Transcribed {
    pub model: Option<TranscriptionModelId>,
    pub text: String,
    /// The language every piece of the clip was heard in; none for a stream.
    pub language: Option<String>,
    /// The local OCR text that prompted this transcription, when one did.
    pub ocr_prompt: Option<String>,
    pub source: Source,
    /// Time from the finish request to the final text.
    pub finish_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    Stream,
    /// Completed pause-separated chunks decoded offline during capture, joined
    /// with the final tail chunk at release.
    Chunked,
    Offline,
    /// The stream could not be used; the reason is logged with the result.
    Fallback(String),
}

impl Source {
    pub fn label(&self) -> &str {
        match self {
            Self::Stream => "stream",
            Self::Chunked => "chunked",
            Self::Offline => "offline",
            Self::Fallback(_) => "fallback",
        }
    }
}

/// The token of the job or stream the worker is running, so dropping the
/// engine aborts it. Work entered after the engine stops starts cancelled.
#[derive(Clone, Default)]
struct Running(Arc<Mutex<RunningState>>);

#[derive(Default)]
struct RunningState {
    stopping: bool,
    cancel: Option<CancelToken>,
}

impl Running {
    fn enter(&self, cancel: &CancelToken) {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if state.stopping {
            cancel.cancel();
        }
        state.cancel = Some(cancel.clone());
    }

    fn stop(&self) {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        state.stopping = true;
        if let Some(cancel) = &state.cancel {
            cancel.cancel();
        }
    }
}

pub struct TranscriptionEngine {
    commands: Sender<Command>,
    running: Running,
    /// Set when a job misses its deadline and cleared when the worker starts
    /// another: jobs queued behind a wedged run fail instead of waiting.
    stalled: Arc<AtomicBool>,
    /// Dictation requests sent so far. Background work submitted before a
    /// newer request yields to it.
    requests: Arc<AtomicU64>,
    /// Whether dictation streams publish their text as they go, asked as
    /// each stream begins: Labs › Live text, or a
    /// [`crate::dictation::live_text::Demand`].
    live_text: fn() -> bool,
    /// Whether a dictation's start warms an idle model; tests that read the
    /// commands leave it off.
    prewarms: bool,
    /// Whether whole-clip runs cut long pauses before decoding.
    skip_pauses: bool,
    /// Unload the model after this idle time, when configured.
    unload_idle: Option<Duration>,
    /// Paths and device used when a parked/failed model reloads.
    load_paths: Option<EnginePaths>,
    device: TranscriptionDevice,
    held: Held,
    /// Whether the worker is running a dictation stream or finish.
    dictating: Arc<AtomicBool>,
    next_stream: AtomicU64,
    deadlines: Deadlines,
    thread: Option<JoinHandle<()>>,
}

type Held = Arc<Mutex<HeldState>>;

/// A live stream for one capture. Feed it the capture's 16 kHz audio in order,
/// then either [`TranscriptionEngine::finish`] or drop it to cancel.
pub struct LiveStream {
    id: u64,
    cancel: CancelToken,
    fed: usize,
    finished: bool,
    commands: Sender<Command>,
    /// The stream's text so far, with live text on, and the last version
    /// [`Self::take_partial`] returned.
    partials: Option<(Partials, u64)>,
    /// Screen vocabulary terms compiled into this stream at begin.
    heard_screen_terms: Vec<String>,
    /// Whether the held model applies vocabulary biasing to live streams.
    streams_terms: bool,
    /// Whether a loaded downstream cleanup tagger will punctuate this clip.
    punctuates_downstream: bool,
}

/// A finish in flight. Waiting enforces the stream deadline from the caller's
/// side, so a stalled native stream cannot hold the paste forever, then bounds
/// the job once the engine starts it, so a wedged run fails instead.
pub struct PendingTranscript {
    reply: Receiver<Reply>,
    cancel: CancelToken,
    stream_cancel: Option<CancelToken>,
    chunk_cancel: Option<CancelToken>,
    stalled: Arc<AtomicBool>,
    /// How long the job may run once started: its allowance plus the clip's.
    job: Duration,
    stream_finish: Duration,
}

impl PendingTranscript {
    pub fn wait(self) -> Result<Transcribed, String> {
        let mut stream_deadline = self
            .stream_cancel
            .as_ref()
            .map(|_| Instant::now() + self.stream_finish);
        let mut job_deadline: Option<Instant> = None;
        loop {
            let now = Instant::now();
            let timeout = [stream_deadline, job_deadline]
                .into_iter()
                .flatten()
                .min()
                .map_or(QUEUE_POLL, |deadline| {
                    deadline.saturating_duration_since(now).min(QUEUE_POLL)
                });
            match self.reply.recv_timeout(timeout) {
                Ok(Reply::Done(result)) => return result,
                Ok(Reply::Started) => job_deadline = Some(Instant::now() + self.job),
                Err(RecvTimeoutError::Disconnected) => {
                    return Err("transcription engine stopped".into());
                }
                Err(RecvTimeoutError::Timeout) => {
                    let now = Instant::now();
                    if let (Some(deadline), Some(stream)) = (stream_deadline, &self.stream_cancel)
                        && now >= deadline
                    {
                        tracing::warn!("live stream missed its finish deadline; aborting it");
                        stream.cancel();
                        stream_deadline = None;
                    }
                    if job_deadline.is_some_and(|deadline| now >= deadline) {
                        tracing::error!(
                            deadline_ms = self.job.as_millis() as u64,
                            "transcription missed its deadline; failing the job"
                        );
                        self.stalled.store(true, Ordering::Release);
                        self.abandon();
                        return Err("transcription timed out".into());
                    }
                    if job_deadline.is_none() && self.stalled.load(Ordering::Acquire) {
                        tracing::error!("transcription engine is stuck; failing a queued job");
                        self.abandon();
                        return Err("transcription engine is stuck".into());
                    }
                }
            }
        }
    }

    /// Aborts this job's run, or skips it if the engine has not reached it.
    fn abandon(&self) {
        self.cancel.cancel();
        if let Some(stream) = &self.stream_cancel {
            stream.cancel();
        }
        if let Some(chunks) = &self.chunk_cancel {
            chunks.cancel();
        }
    }
}

impl TranscriptionEngine {
    pub fn start(model: Model) -> Result<Self> {
        let paths = Some(model.paths().clone());
        let device = model.device_preference();
        Self::with_slot(ModelSlot::loaded(model), paths, device)
    }

    /// Starts with no model loaded, remembering `selection` to reload on the
    /// first command that needs it, as [`Worker::park`] leaves the engine.
    /// Labs › Free memory when idle uses this so a launch stays unloaded
    /// until the first dictation. Whether it can stream is seeded from the
    /// model's definition, not measured on this device: the first capture
    /// either streams after the reload or falls back to its whole clip.
    pub fn start_parked(selection: TranscriptionSelection) -> Result<Self> {
        let paths = EnginePaths::from_env().ok();
        Self::with_slot(
            ModelSlot::parked(selection),
            paths,
            TranscriptionDevice::Auto,
        )
    }

    /// Starts parked with explicit paths/device, so a service can load its
    /// model lazily without relying on the process environment.
    pub fn start_parked_with(
        paths: EnginePaths,
        selection: TranscriptionSelection,
        device: TranscriptionDevice,
    ) -> Result<Self> {
        Self::with_slot(ModelSlot::parked(selection), Some(paths), device)
    }

    /// The engine and its worker thread initialized with `slot`.
    fn with_slot(
        slot: ModelSlot,
        load_paths: Option<EnginePaths>,
        device: TranscriptionDevice,
    ) -> Result<Self> {
        let (commands, receiver) = mpsc::channel();
        let requests = Arc::new(AtomicU64::new(0));
        let running = Running::default();
        let stalled = Arc::new(AtomicBool::new(false));
        let held = Held::new(Mutex::new(slot.snapshot()));
        let dictating = Arc::new(AtomicBool::new(false));
        // The model the engine adopts speaks for dictation (#1984). A parked
        // engine has no model, so it leaves the last word alone.
        if let Some(model) = slot.model() {
            publish_out_of_memory(model);
        }
        let worker = Worker {
            slot,
            idle_since: Instant::now(),
            running: running.clone(),
            stalled: stalled.clone(),
            requests: requests.clone(),
            held: held.clone(),
            dictating: dictating.clone(),
            chunk_cache: None,
            skip_pauses: false,
            unload_idle: None,
            load_paths: load_paths.clone(),
            device,
        };
        let thread = thread::Builder::new()
            .name("transcription-engine".into())
            .spawn(move || worker.run(receiver))?;
        Ok(Self {
            commands,
            running,
            stalled,
            requests,
            live_text: || false,
            prewarms: true,
            skip_pauses: false,
            unload_idle: None,
            load_paths,
            device,
            held,
            dictating,
            next_stream: AtomicU64::new(0),
            deadlines: Deadlines::PRODUCTION,
            thread: Some(thread),
        })
    }

    /// An engine without a worker whose model always streams; tests read the
    /// commands it would have handled.
    #[cfg(test)]
    pub(crate) fn for_test() -> (Self, Receiver<Command>) {
        let (commands, receiver) = mpsc::channel();
        let engine = Self {
            commands,
            running: Running::default(),
            stalled: Arc::default(),
            requests: Arc::default(),
            live_text: || false,
            prewarms: false,
            skip_pauses: false,
            unload_idle: None,
            load_paths: None,
            device: TranscriptionDevice::Auto,
            held: Held::new(Mutex::new(HeldState::Loaded {
                selection: None,
                backend: None,
                streams: true,
                model_streams: true,
            })),
            dictating: Arc::default(),
            next_stream: AtomicU64::new(0),
            deadlines: Deadlines::PRODUCTION,
            thread: None,
        };
        (engine, receiver)
    }

    /// Like [`Self::for_test`] for a model that cannot stream.
    #[cfg(test)]
    pub(crate) fn for_test_without_streaming() -> (Self, Receiver<Command>) {
        let (engine, receiver) = Self::for_test();
        *engine.held.lock().unwrap_or_else(|e| e.into_inner()) = HeldState::Empty;
        (engine, receiver)
    }

    /// Like [`Self::for_test`] holding a specific GGUF `selection`.
    #[cfg(test)]
    pub(crate) fn for_test_with_selection(
        selection: TranscriptionSelection,
        streams: bool,
    ) -> (Self, Receiver<Command>) {
        let (engine, receiver) = Self::for_test();
        *engine.held.lock().unwrap_or_else(|e| e.into_inner()) = HeldState::Loaded {
            selection: Some(selection),
            backend: None,
            streams,
            model_streams: true,
        };
        (engine, receiver)
    }

    #[cfg(test)]
    pub(crate) fn with_deadlines(mut self, deadlines: Deadlines) -> Self {
        self.deadlines = deadlines;
        self
    }

    /// Sends [`Command::Prewarm`] as a running engine does.
    #[cfg(test)]
    pub(crate) fn with_prewarm(mut self) -> Self {
        self.prewarms = true;
        self
    }

    /// Configures whole-clip pause cutting.
    pub fn with_skip_pauses(mut self, skip_pauses: bool) -> Self {
        self.skip_pauses = skip_pauses;
        self
    }

    /// Configures unloading an idle model after `after`.
    pub fn with_unload_idle(mut self, after: Option<Duration>) -> Self {
        self.unload_idle = after;
        self
    }

    /// Turns live text on for streams.
    pub fn with_live_text(mut self) -> Self {
        self.live_text = || true;
        self
    }

    /// Opens a live stream when the loaded model can stream on this device.
    pub fn begin(&self) -> Option<LiveStream> {
        self.begin_stream(0, Vec::new())
    }

    /// Opens a live stream whose opening-coverage check ignores `head_ignored`
    /// clip samples.
    pub fn begin_ignoring_head(&self, head_ignored: usize) -> Option<LiveStream> {
        self.begin_stream(head_ignored, Vec::new())
    }

    /// Opens a live stream with explicit screen vocabulary terms (no global
    /// screen source exists in the engine).
    pub fn begin_stream(
        &self,
        head_ignored: usize,
        screen_terms: Vec<String>,
    ) -> Option<LiveStream> {
        self.begin_where(
            head_ignored,
            screen_terms,
            std::env::var("HEX_STREAMING").as_deref() == Ok("1"),
        )
    }

    /// Sends audio to stream `stream_id` if it is still open.
    pub fn feed(&self, stream_id: u64, samples: &[f32]) -> Result<(), String> {
        if samples.is_empty() {
            return Ok(());
        }
        self.commands
            .send(Command::Feed {
                stream: stream_id,
                samples: samples.to_vec(),
            })
            .map_err(|_| "transcription engine stopped".into())
    }

    /// Cancels stream `stream_id`.
    pub fn cancel(&self, stream_id: u64) {
        let _ = self.commands.send(Command::Cancel { stream: stream_id });
    }

    fn begin_where(
        &self,
        head_ignored: usize,
        screen_terms: Vec<String>,
        forced: bool,
    ) -> Option<LiveStream> {
        if !self.streams() {
            return None;
        }
        let partials = (self.live_text)().then(Partials::default);
        let held = self.held.lock().unwrap_or_else(|error| error.into_inner());
        let skip = held.skips_stream_without_live_text();
        let streams_terms = held
            .selection()
            .is_some_and(|s| crate::dictation::vocabulary::streams_terms_for(s.model));
        drop(held);
        if !forced && partials.is_none() && skip {
            return None;
        }
        // Supplied screen terms travel with the stream even for prompt-only
        // models: they are not used by the live stream but are available to
        // the whole-clip fallback, and `reusable_for` still refuses to reuse
        // a prompt stream whenever terms were supplied.
        let id = self.next_stream.fetch_add(1, Ordering::Relaxed) + 1;
        let cancel = CancelToken::new();
        self.requests.fetch_add(1, Ordering::AcqRel);
        self.commands
            .send(Command::Begin {
                stream: id,
                cancel: cancel.clone(),
                partials: partials.clone(),
                head_ignored,
                screen_terms: screen_terms.clone(),
            })
            .ok()?;
        Some(LiveStream {
            id,
            cancel,
            fed: 0,
            finished: false,
            commands: self.commands.clone(),
            partials: partials.map(|partials| (partials, 0)),
            heard_screen_terms: screen_terms,
            streams_terms,
            punctuates_downstream: false,
        })
    }

    /// Opens a background pause-chunk encoder when a GGUF model is held (or
    /// parked). Sends zero commands until a long dictation crosses a natural
    /// pause, so short dictations take the single-clip path untouched.
    pub fn begin_pause_chunks(&self) -> Option<PauseChunks> {
        self.begin_pause_chunks_with(Vec::new())
    }

    /// Opens a background pause-chunk encoder with explicit screen terms.
    pub fn begin_pause_chunks_with(&self, screen_terms: Vec<String>) -> Option<PauseChunks> {
        let selection = self.held_selection()?;
        let id = self.next_stream.fetch_add(1, Ordering::Relaxed) + 1;
        Some(
            PauseChunks::new(id, selection, self.requests.clone(), self.commands.clone())
                .with_screen_terms_vec(screen_terms),
        )
    }

    /// Opens a stream that gives way to dictation, when the loaded model can
    /// stream on this device. See [`YieldingStream`].
    pub(crate) fn begin_yielding(&self) -> Option<YieldingStream> {
        if !self.streams() {
            return None;
        }
        let id = self.next_stream.fetch_add(1, Ordering::Relaxed) + 1;
        let cancel = CancelToken::new();
        let (yielding, state) = Yielding::pair();
        self.commands
            .send(Command::BeginYielding {
                stream: id,
                cancel: cancel.clone(),
                yielding,
            })
            .ok()?;
        Some(YieldingStream {
            id,
            cancel,
            state,
            sent: 0,
            finished: false,
            commands: self.commands.clone(),
        })
    }

    /// Whether the loaded model (or parked model) can stream on its device.
    pub(crate) fn streams(&self) -> bool {
        self.held
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .streams()
    }

    /// Finishes a capture with its complete 16 kHz clip. Without a stream,
    /// or when the stream is unusable, the clip is transcribed offline (using
    /// any pre-encoded pause chunks for long captures).
    pub fn finish(
        &self,
        stream: Option<LiveStream>,
        pause_chunks: Option<PauseChunks>,
        clip: Vec<f32>,
    ) -> Result<PendingTranscript> {
        let skip_pauses = self.skip_pauses;
        self.finish_with_chunks(
            stream,
            pause_chunks,
            clip,
            Box::new(move |model, clip| {
                let clip = padded_whole_clip(clip, skip_pauses, Some(model.model_id()));
                model
                    .transcribe_with_language(&clip)
                    .map_err(|error| format!("{error:#}"))
            }),
        )
    }

    /// Like `finish`, with the caller's offline transcription of the clip.
    #[cfg(test)]
    pub fn finish_with(
        &self,
        stream: Option<LiveStream>,
        clip: Vec<f32>,
        offline: Offline,
    ) -> Result<PendingTranscript> {
        self.finish_with_chunks(stream, None, clip, offline)
    }

    /// Like `finish_with`, joining any completed background pause chunks with
    /// an offline decode of only the remaining tail.
    pub fn finish_with_chunks(
        &self,
        stream: Option<LiveStream>,
        pause_chunks: Option<PauseChunks>,
        clip: Vec<f32>,
        offline: Offline,
    ) -> Result<PendingTranscript> {
        let (stream, stream_cancel, punctuates_downstream, screen_terms) = match stream {
            Some(mut stream) => {
                stream.finished = true;
                (
                    Some(stream.id),
                    Some(stream.cancel.clone()),
                    stream.punctuates_downstream,
                    stream.heard_screen_terms.clone(),
                )
            }
            None => (None, None, false, Vec::new()),
        };
        let pause_chunks = if stream.is_none() {
            pause_chunks.and_then(PauseChunks::into_finish)
        } else {
            None
        };
        let chunk_cancel = pause_chunks.as_ref().map(|finish| finish.cancel.clone());
        self.request(clip.len(), stream_cancel, chunk_cancel, |job| {
            Command::Finish {
                stream,
                pause_chunks,
                clip,
                offline,
                job,
                punctuates_downstream,
                screen_terms,
            }
        })
    }

    /// Transcribes `clip` offline after every command already sent, without
    /// ever interrupting a live stream: one open when it arrives finishes
    /// first. Background work sent before it yields, as to a finish.
    pub fn foreground(&self, clip: Vec<f32>, offline: Offline) -> Result<PendingTranscript> {
        self.request(clip.len(), None, None, |job| Command::Foreground {
            clip,
            offline,
            job,
        })
    }

    fn request(
        &self,
        samples: usize,
        stream_cancel: Option<CancelToken>,
        chunk_cancel: Option<CancelToken>,
        command: impl FnOnce(Job) -> Command,
    ) -> Result<PendingTranscript> {
        let (reply, receiver) = mpsc::channel();
        let cancel = CancelToken::new();
        let job = self.deadlines.job_for(samples);
        self.requests.fetch_add(1, Ordering::AcqRel);
        self.commands
            .send(command(Job {
                cancel: cancel.clone(),
                reply,
            }))
            .map_err(|_| eyre!("transcription engine stopped"))?;
        Ok(PendingTranscript {
            reply: receiver,
            cancel,
            stream_cancel,
            chunk_cancel,
            stalled: self.stalled.clone(),
            job,
            stream_finish: self.deadlines.stream_finish,
        })
    }

    /// Warms an idle loaded model before a dictation's audio reaches it; see
    /// [`Command::Prewarm`]. Commands sent after it run once it is done.
    pub fn prewarm(&self) {
        if self.prewarms {
            let _ = self.commands.send(Command::Prewarm);
        }
    }

    /// Runs `work` with the model unless a dictation request was sent first or
    /// a live stream is open, and returns `None` when one was. A request sent
    /// while `work` runs waits for it: transcribe.cpp cannot abort a Metal run.
    pub fn background<R: Send + 'static>(
        &self,
        work: impl FnOnce(&mut Model) -> R + Send + 'static,
    ) -> Result<Option<R>> {
        self.background_pending(work)?
            .recv()
            .map_err(|_| eyre!("transcription engine stopped"))
    }

    /// Queues yielding work without waiting on inference. The caller owns
    /// cancellation and bounds its outstanding requests.
    pub(crate) fn background_pending<R: Send + 'static>(
        &self,
        work: impl FnOnce(&mut Model) -> R + Send + 'static,
    ) -> Result<Receiver<Option<R>>> {
        let (reply, receiver) = mpsc::channel();
        let generation = self.requests.load(Ordering::Acquire);
        self.commands
            .send(Command::Background {
                generation,
                work: Box::new(move |model| {
                    let _ = reply.send(model.map(work));
                }),
            })
            .map_err(|_| eyre!("transcription engine stopped"))?;
        Ok(receiver)
    }

    /// Replaces the model with `selection` after every command already sent:
    /// the old one is dropped first, so its memory is free for the new one.
    /// Commands sent meanwhile wait for the load, and the returned receiver
    /// reports whether the reload committed or failed.
    pub fn reload(
        &self,
        selection: TranscriptionSelection,
    ) -> Result<Receiver<std::result::Result<(), String>>> {
        self.send_reload(selection, None)
    }

    /// Like [`Self::reload`], also adopting `device` for the replacement
    /// model so a live config device change takes effect.
    pub fn reload_with_device(
        &self,
        selection: TranscriptionSelection,
        device: TranscriptionDevice,
    ) -> Result<Receiver<std::result::Result<(), String>>> {
        self.send_reload(selection, Some(device))
    }

    fn send_reload(
        &self,
        selection: TranscriptionSelection,
        device: Option<TranscriptionDevice>,
    ) -> Result<Receiver<std::result::Result<(), String>>> {
        let (reply, receiver) = mpsc::sync_channel(1);
        self.commands
            .send(Command::Reload {
                selection,
                device,
                reply,
            })
            .map_err(|_| eyre!("transcription engine stopped"))?;
        Ok(receiver)
    }

    /// Drops the engine on its own thread, so replacing the model from the
    /// hotkey loop never waits on a run still in flight.
    pub fn retire(self) {
        let spawned = thread::Builder::new()
            .name("transcription-engine-retire".into())
            .spawn(move || drop(self));
        if let Err(error) = spawned {
            tracing::warn!(%error, "could not retire the old transcription engine in the background");
        }
    }

    /// Makes this the engine that meeting transcription and the local API share.
    pub fn share(self: &Arc<Self>) {
        *SHARED.lock().unwrap_or_else(|error| error.into_inner()) = Arc::downgrade(self);
    }

    /// The running app's engine, when one is shared.
    pub fn shared() -> Option<Arc<Self>> {
        SHARED
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .upgrade()
    }

    /// Whether the model holds the GGUF `selection` as of its last finished
    /// command (including a parked model, never a failed reload). Readable
    /// while dictation runs, unlike the model itself.
    pub(crate) fn holds(&self, selection: &TranscriptionSelection) -> bool {
        self.held
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .holds(selection)
    }
}

impl TranscriptionEngine {
    /// The GGUF selection the model held after its last finished command.
    pub(crate) fn held_selection(&self) -> Option<TranscriptionSelection> {
        self.held
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .selection()
    }

    /// Where the model held after its last finished command runs, for
    /// `hex status`: `None` before a load and once it is unloaded.
    pub(crate) fn held_backend(&self) -> Option<crate::transcription::SpeechBackend> {
        self.held
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .backend()
    }

    /// Why a live stream cannot open for a capture, when it can't: the
    /// model's own definition doesn't stream, or it streams in principle but
    /// not on the device it loaded on (a CPU, or a GPU whose stream probe
    /// failed). `None` when a stream can open.
    pub(crate) fn stream_refusal(&self) -> Option<&'static str> {
        self.held
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .stream_refusal()
    }
}

/// Whether dictation is capturing or transcribing, so an idle model stays loaded.
fn recording() -> bool {
    dictation_busy()
}

fn reload_if_parked<'a>(
    slot: &'a mut ModelSlot,
    held: &Held,
    paths: Option<&EnginePaths>,
    device: TranscriptionDevice,
) -> Option<&'a mut Model> {
    if let Some(selection) = slot.reload_target() {
        let started = Instant::now();
        match reload(paths, &selection, device) {
            Ok(model) => {
                tracing::info!(
                    model = ?selection.model,
                    load_ms = started.elapsed().as_millis(),
                    "reloaded the speech model"
                );
                *slot = ModelSlot::loaded(model);
            }
            Err(error) => {
                tracing::warn!(
                    error = format!("{error:#}"),
                    "could not reload the speech model"
                );
                *slot = ModelSlot::ReloadFailed {
                    selection,
                    error: error.to_string(),
                };
            }
        }
        *held.lock().unwrap_or_else(|error| error.into_inner()) = slot.snapshot();
    }
    slot.model_mut()
}

/// The model `selection` loads into, prewarmed, as the engine held it.
fn reload(
    paths: Option<&EnginePaths>,
    selection: &TranscriptionSelection,
    device: TranscriptionDevice,
) -> Result<Model> {
    let paths = paths.ok_or_else(|| eyre!("the engine's data paths are unavailable"))?;
    let model = Model::load(paths, selection, device, &AtomicBool::new(false))?;
    publish_out_of_memory(&model);
    Ok(model)
}

/// Publishes why the engine's model runs on the CPU (#1984). Only the model
/// the engine holds speaks for dictation: the local API's own model, model
/// preparation, and a superseded model swap load beside it and never get
/// here.
fn publish_out_of_memory(_model: &Model) {
    crate::transcription::gpu_health::set_out_of_memory(_model.out_of_memory());
}

static SHARED: std::sync::Mutex<std::sync::Weak<TranscriptionEngine>> =
    std::sync::Mutex::new(std::sync::Weak::new());

/// Whether dictation is capturing or transcribing, so host audio and
/// background work give way to it.
pub(crate) fn dictation_busy() -> bool {
    TranscriptionEngine::shared().is_some_and(|engine| engine.dictating.load(Ordering::Acquire))
}

/// A whole clip as a non-macOS dictation run transcribes it: long pauses cut
/// first, then the minimum duration and the model's trailing silence, so a
/// trailing pause cannot trim Unified English's closing context (#1629).
fn padded_whole_clip(
    clip: Vec<f32>,
    skip_pauses: bool,
    model: Option<TranscriptionModelId>,
) -> Vec<f32> {
    let mut clip = whole_clip(clip, skip_pauses);
    crate::transcription::pad_gguf_samples(&mut clip, model);
    clip
}

impl Drop for TranscriptionEngine {
    fn drop(&mut self) {
        self.running.stop();
        // A live stream's sender may outlive the engine; stop explicitly.
        let _ = self.commands.send(Command::Shutdown);
        let Some(thread) = self.thread.take() else {
            return;
        };
        let deadline = Instant::now() + self.deadlines.shutdown;
        while !thread.is_finished() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        if thread.is_finished() {
            let _ = thread.join();
        } else {
            tracing::error!("transcription engine did not stop in time; leaving it running");
        }
    }
}

/// How long the worker may block for the next command while idle-unload is
/// enabled: the remaining idle time while a model is loaded and recording is
/// off, and a slow recheck otherwise (parked or recording), never a busy 1 ms
/// spin after the timeout has passed.
pub(crate) fn idle_wait_duration(
    after: Duration,
    idle: Duration,
    has_model: bool,
    recording: bool,
) -> Duration {
    if !has_model || recording {
        IDLE_RECHECK
    } else {
        after
            .saturating_sub(idle)
            .clamp(Duration::from_millis(1), IDLE_RECHECK)
    }
}

/// Whether an idle-unload timeout may refresh/park the model. `recording` is
/// invoked now (at timeout), never reused from when the wait began: a capture
/// that starts during a long wait must keep the model loaded.
fn timeout_can_park(has_model: bool, recording: impl FnOnce() -> bool) -> bool {
    has_model && !recording()
}

struct Worker {
    /// Explicit lifecycle of the owned model: empty, loaded, parked, or
    /// reload-failed.
    slot: ModelSlot,
    /// When the last command ended.
    idle_since: Instant,
    running: Running,
    stalled: Arc<AtomicBool>,
    requests: Arc<AtomicU64>,
    held: Held,
    dictating: Arc<AtomicBool>,
    chunk_cache: Option<pause_chunks::ChunkCache>,
    skip_pauses: bool,
    unload_idle: Option<Duration>,
    load_paths: Option<EnginePaths>,
    device: TranscriptionDevice,
}

/// How a live stream ended inside the worker.
enum StreamEnd {
    /// A finish for this stream: the final text, or why the stream is unusable.
    Finished {
        result: Result<String, String>,
        clip: Vec<f32>,
        offline: Offline,
        job: Job,
        started: Instant,
        punctuates_downstream: bool,
    },
    Cancelled,
    /// Another command arrived first; it is handled after the stream closes.
    Interrupted(Command),
    Disconnected,
}

impl Worker {
    fn run(mut self, commands: Receiver<Command>) {
        // Commands received while a stream was open, handled before new ones.
        let mut next = VecDeque::new();
        loop {
            let Some(command) = next.pop_front().or_else(|| self.wait(&commands)) else {
                return;
            };
            match command {
                Command::Begin {
                    stream,
                    cancel,
                    partials,
                    head_ignored,
                    screen_terms,
                } => {
                    self.chunk_cache = None;
                    self.dictating.store(true, Ordering::Release);
                    self.stream(
                        stream,
                        &cancel,
                        partials.as_ref(),
                        head_ignored,
                        &screen_terms,
                        &commands,
                        &mut next,
                    );
                    self.dictating.store(false, Ordering::Release);
                }
                Command::BeginYielding {
                    stream,
                    cancel,
                    yielding,
                } => {
                    // Anything already waiting comes first. Dropping `yielding`
                    // on any exit closes the stream's open flag.
                    if next.is_empty() {
                        self.yielding_stream(stream, &cancel, yielding, &commands, &mut next);
                    }
                }
                Command::FinishYielding { reply, .. } => {
                    let _ = reply.send(Err(PREEMPTED.into()));
                }
                // The stream already ended, so its finalize cannot see a
                // later head. It is dropped.
                Command::IgnoreHead { .. } => {}
                Command::PreEncodeChunk(chunk) => {
                    self.dictating.store(true, Ordering::Release);
                    self.pre_encode_chunk(chunk);
                    self.dictating.store(false, Ordering::Release);
                }
                Command::CancelChunks { session } => {
                    if self
                        .chunk_cache
                        .as_ref()
                        .is_some_and(|cache| cache.matches(session))
                    {
                        self.chunk_cache = None;
                    }
                }
                Command::Finish {
                    stream,
                    pause_chunks,
                    clip,
                    offline,
                    job,
                    punctuates_downstream: _,
                    screen_terms,
                } => {
                    let source = match stream {
                        Some(_) => Source::Fallback("the live stream was not available".into()),
                        None => Source::Offline,
                    };
                    self.dictating.store(true, Ordering::Release);
                    if let Some(finish) = pause_chunks {
                        self.run_chunked_finish(finish, clip, offline, job);
                    } else {
                        self.chunk_cache = None;
                        self.run_offline(clip, offline, source, job, &screen_terms);
                    }
                    self.dictating.store(false, Ordering::Release);
                }
                Command::Foreground { clip, offline, job } => {
                    self.run_offline(clip, offline, Source::Offline, job, &[]);
                }
                Command::Prewarm => {
                    if let Some(model) = self.slot.model_mut()
                        && let Err(error) = model.prewarm()
                    {
                        tracing::warn!(
                            error = format!("{error:#}"),
                            "could not prewarm the idle speech model"
                        );
                    }
                }
                Command::Run(work) => {
                    self.chunk_cache = None;
                    if let Some(model) = self.model() {
                        work(model);
                    }
                }
                Command::Reload {
                    selection,
                    device,
                    reply,
                } => {
                    if let Some(device) = device {
                        self.device = device;
                    }
                    self.chunk_cache = None;
                    tracing::info!(
                        model = ?selection.model,
                        device = ?self.device,
                        "replacing the speech model in place"
                    );
                    // Drop the running model first so its GPU memory is free
                    // before loading the replacement.
                    self.slot = ModelSlot::parked(selection);
                    let result = match self.model() {
                        Some(_) => Ok(()),
                        None => Err(self
                            .slot
                            .reload_error()
                            .unwrap_or("the speech model could not be reloaded")
                            .to_string()),
                    };
                    let _ = reply.send(result);
                }
                Command::Background { generation, work } => {
                    let current = self.requests.load(Ordering::Acquire) == generation;
                    work(if current { self.model() } else { None });
                }
                Command::Shutdown => return,
                // Stale input for a stream that already ended.
                Command::Feed { .. } | Command::Cancel { .. } => {}
            }
            // Any command may load or switch the model. A parked engine has
            // no model, so it leaves the last word alone.
            if let Some(model) = self.slot.model() {
                publish_out_of_memory(model);
            }
            // Only when the engine is quiet: a queued Begin, deferred work,
            // or a recording must never wait behind the probe.
            if next.is_empty() && !recording() {
                self.refresh_stream();
            }
            self.publish_slot();
            self.idle_since = Instant::now();
        }
    }

    /// The next command. With Labs › Free memory when idle on, it unloads
    /// the model once nothing has used it for the chosen time and nothing
    /// records (a dictation or a meeting); between commands no request runs.
    fn wait(&mut self, commands: &Receiver<Command>) -> Option<Command> {
        let Some(after) = self.unload_idle else {
            return commands.recv().ok();
        };
        loop {
            let idle = self.idle_since.elapsed();
            let has_model = self.slot.model().is_some();
            let is_recording = recording();
            let wait = idle_wait_duration(after, idle, has_model, is_recording);
            match commands.recv_timeout(wait) {
                Ok(command) => return Some(command),
                Err(RecvTimeoutError::Disconnected) => return None,
                Err(RecvTimeoutError::Timeout) => {
                    if timeout_can_park(has_model, recording) {
                        self.refresh_stream();
                        if self.idle_since.elapsed() >= after {
                            self.park();
                            self.idle_since = Instant::now();
                        }
                    }
                }
            }
        }
    }

    /// Unloads a loaded GGUF model, freeing its memory, and keeps its
    /// selection to reload. Apple Speech stays: it holds no model of Hex's.
    fn park(&mut self) {
        let Some(selection) = self.slot.park() else {
            return;
        };
        tracing::info!(model = ?selection.model, "unloaded the idle speech model");
        // The device goes with the model: `hex status` must not keep naming it.
        self.publish_slot();
    }

    /// Adopts a changed Labs › Faster live text or env geometry while
    /// nothing records. A loaded model re-probes; an unloaded one takes the
    /// change when it next loads, and one the gated probe never cleared
    /// stays off.
    fn refresh_stream(&mut self) {
        if let Some(model) = self.slot.model_mut() {
            model.refresh_stream();
        }
    }

    /// Reloads a parked/failed model and returns it only when it holds
    /// `selection`, so chunk decoding never switches models silently.
    fn held_selection_model(&mut self, selection: &TranscriptionSelection) -> Option<&mut Model> {
        let model = self.model()?;
        model.matches_selection(selection).then_some(model)
    }

    /// The model, reloading an unloaded or previously failed one first. Audio
    /// sent meanwhile waits in the queue, so nothing recorded is lost.
    fn model(&mut self) -> Option<&mut Model> {
        reload_if_parked(
            &mut self.slot,
            &self.held,
            self.load_paths.as_ref(),
            self.device,
        )
    }

    /// Publishes the current model slot's selection, device, and streaming
    /// capability atomically.
    fn publish_slot(&self) {
        *self.held.lock().unwrap_or_else(|error| error.into_inner()) = self.slot.snapshot();
    }

    fn run_offline(
        &mut self,
        clip: Vec<f32>,
        offline: Offline,
        source: Source,
        job: Job,
        screen_terms: &[String],
    ) {
        if job.cancel.is_cancelled() {
            // Its waiter already gave up on it.
            job.finish(Err("transcription was abandoned".into()));
            return;
        }
        let started = Instant::now();
        self.start(&job);
        self.offline(clip, offline, source, started, job, screen_terms);
    }

    /// Starts a job's clock. The engine is evidently moving again.
    fn start(&self, job: &Job) {
        self.stalled.store(false, Ordering::Release);
        job.start();
    }

    /// Drives one live stream until it finishes, is cancelled, or another
    /// command interrupts it. Commands still to be handled, in order, are
    /// pushed onto `next`.
    #[allow(clippy::too_many_arguments)]
    fn stream(
        &mut self,
        id: u64,
        cancel: &CancelToken,
        partials: Option<&Partials>,
        head_ignored: usize,
        screen_terms: &[String],
        commands: &Receiver<Command>,
        next: &mut VecDeque<Command>,
    ) {
        let options = self
            .model()
            .and_then(|model| model.stream_options().cloned());
        let Some(options) = options else {
            let loaded = self.slot.model().is_some();
            let model_streams = self.slot.model().and_then(|model| {
                let selection = model.gguf_selection()?;
                Some(slot::streams_somewhere(model, selection))
            });
            match loaded {
                true => tracing::info!(
                    stream = id,
                    live_text = partials.is_some(),
                    model_streams,
                    "a live stream was requested but this model can't stream on its device; transcribing the whole clip"
                ),
                false => tracing::info!(
                    stream = id,
                    live_text = partials.is_some(),
                    "a live stream was requested but no speech model is loaded; transcribing the whole clip"
                ),
            }
            return;
        };
        self.running.enter(cancel);
        let begun = Instant::now();
        let mut stats = FeedStats::default();
        let stalled = &self.stalled;
        let Some(model) = self.slot.model_mut() else {
            return;
        };
        let trailing_silence = stream_trailing_silence(model);
        let closing_mark = stream_requires_closing_mark(model);
        let opening_slack = stream_opening_slack(model);
        let ended = model.with_screen_terms(screen_terms, |model| {
            model.with_stream(&options, cancel, |stream| {
                let mut capped = PauseCap::new(stream, trailing_silence)
                    .ignoring_head(head_ignored)
                    .opening_slack(opening_slack);
                let ended = drive_stream(
                    id,
                    &mut capped,
                    commands,
                    stalled,
                    partials,
                    next,
                    &mut stats,
                );
                stats.pauses_dropped_ms = capped.dropped / 16;
                ended
            })
        });
        let FeedStats {
            feed_ms,
            feeds,
            partials: changes,
            pauses_dropped_ms,
        } = stats;
        match ended {
            Ok(StreamEnd::Finished {
                result,
                clip,
                offline,
                job,
                started,
                punctuates_downstream,
            }) => {
                tracing::info!(
                    audio_ms = clip.len() / 16,
                    stream_ms = begun.elapsed().as_millis(),
                    feeds,
                    feed_ms,
                    partials = changes,
                    pauses_dropped_ms,
                    finish_ms = started.elapsed().as_millis(),
                    "finished live stream"
                );
                let result = result
                    .and_then(|text| check_closing_mark(text, closing_mark, punctuates_downstream));
                match result {
                    Ok(text) => job.finish(Ok(Transcribed {
                        model: model_id(model),
                        text,
                        language: None,
                        ocr_prompt: None,
                        source: Source::Stream,
                        finish_ms: started.elapsed().as_millis() as u64,
                    })),
                    Err(_) if job.cancel.is_cancelled() => {
                        job.finish(Err("transcription was abandoned".into()));
                    }
                    Err(reason) => {
                        tracing::warn!(%reason, "live stream unusable; transcribing the full clip");
                        self.offline(
                            clip,
                            offline,
                            Source::Fallback(reason),
                            started,
                            job,
                            screen_terms,
                        );
                    }
                }
            }
            Ok(StreamEnd::Cancelled) | Ok(StreamEnd::Disconnected) => {}
            Ok(StreamEnd::Interrupted(command)) => {
                // The capture goes on without its stream (a model switch):
                // its text stops, so the plate hides.
                if let Some(partials) = partials {
                    partials.publish(Partial::default());
                }
                next.push_back(command);
            }
            Err(error) => tracing::warn!(%error, "could not begin a live stream"),
        }
    }

    /// Drives one yielding stream until it finishes, is cancelled, or any
    /// command that is not its own, background, or foreground work arrives;
    /// that command is handled next.
    fn yielding_stream(
        &mut self,
        id: u64,
        cancel: &CancelToken,
        yielding: Yielding,
        commands: &Receiver<Command>,
        next: &mut VecDeque<Command>,
    ) {
        if cancel.is_cancelled() {
            return;
        }
        let options = self
            .model()
            .and_then(|model| model.stream_options().cloned());
        let Some(options) = options else {
            return;
        };
        self.running.enter(cancel);
        let Some(model) = self.slot.model_mut() else {
            return;
        };
        let ended = model.with_stream(&options, cancel, |stream| {
            drive_yielding(id, stream, commands, yielding, next)
        });
        match ended {
            Ok(Some(command)) => next.push_back(command),
            Ok(None) => {}
            Err(error) => tracing::warn!(%error, "could not begin a yielding stream"),
        }
    }

    fn offline(
        &mut self,
        clip: Vec<f32>,
        offline: Offline,
        source: Source,
        started: Instant,
        job: Job,
        screen_terms: &[String],
    ) {
        self.running.enter(&job.cancel);
        let Some(model) = self.model() else {
            let reason = match self.slot.reload_error() {
                Some(error) => format!("the speech model could not be reloaded: {error}"),
                None => "the speech model could not be reloaded".into(),
            };
            job.finish(Err(reason));
            return;
        };
        let result = crate::transcription::gguf_session::with_job_cancel(&job.cancel, || {
            model.with_screen_terms(screen_terms, |model| offline(model, clip))
        })
        .map(|heard| Transcribed {
            model: model_id(model),
            text: heard.text.trim().to_string(),
            language: heard.language,
            ocr_prompt: heard.ocr_prompt,
            source,
            finish_ms: started.elapsed().as_millis() as u64,
        });
        // An offline run may switch the model (macOS activates a selection).
        self.publish_slot();
        job.finish(result);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::TranscriptionSelection;
    use crate::models::TranscriptionModelId;

    #[derive(Default)]
    struct FakeStream {
        fed: Vec<f32>,
        fail_after: Option<usize>,
        text_start_ms: Option<u64>,
        text_end_ms: Option<u64>,
        tags: Vec<String>,
        text: Option<String>,
    }

    impl StreamFeed for FakeStream {
        fn feed(&mut self, samples: &[f32]) -> Result<(), String> {
            if self.fail_after.is_some_and(|after| self.fed.len() >= after) {
                return Err("native feed failed".into());
            }
            self.fed.extend_from_slice(samples);
            Ok(())
        }

        fn finalize(&mut self) -> Result<String, String> {
            Ok(self
                .text
                .take()
                .unwrap_or_else(|| format!("streamed {}", self.fed.len())))
        }

        fn partial(&self) -> Partial {
            Partial {
                stable: format!("heard {}", self.fed.len()),
                tentative: String::new(),
            }
        }

        fn text_start_ms(&self) -> Option<u64> {
            self.text_start_ms
        }

        fn text_end_ms(&self) -> Option<u64> {
            self.text_end_ms
        }

        fn language_tags(&self) -> Vec<String> {
            self.tags.clone()
        }
    }

    fn tone(samples: usize) -> Vec<f32> {
        (0..samples)
            .map(|i| 0.3 * (i as f32 * 0.05).sin())
            .collect()
    }

    fn speech_pause_phrase(phrase: usize) -> Vec<f32> {
        let mut clip = vec![0.0; 8_000];
        clip.extend(tone(24_000));
        clip.extend(vec![0.0; 16_000]);
        clip.extend(tone(phrase));
        clip.extend(vec![0.0; 3_200]);
        clip
    }

    fn finish_with_text_end(clip: &[f32], text_end_ms: u64) -> Result<String, String> {
        finish_with_text_bounds(clip, None, text_end_ms)
    }

    fn finish_with_text_bounds(
        clip: &[f32],
        text_start_ms: Option<u64>,
        text_end_ms: u64,
    ) -> Result<String, String> {
        finish_with_opening_slack(
            clip,
            0,
            text_start_ms,
            text_end_ms,
            UNTRANSCRIBED_SLACK_SAMPLES,
        )
    }

    fn finish_with_opening_slack(
        clip: &[f32],
        head_ignored: usize,
        text_start_ms: Option<u64>,
        text_end_ms: u64,
        slack: usize,
    ) -> Result<String, String> {
        let mut fake = FakeStream {
            text_start_ms,
            text_end_ms: Some(text_end_ms),
            ..FakeStream::default()
        };
        let mut capped = PauseCap::new(&mut fake, 0)
            .ignoring_head(head_ignored)
            .opening_slack(slack);
        for chunk in clip.chunks(1_600) {
            capped.feed(chunk).unwrap();
        }
        let result = finish_stream(&mut capped, clip, clip.len());
        assert_eq!(fake.fed, clip);
        result
    }

    #[test]
    fn idle_unload_wait_never_spins_after_timeout_or_while_parked_or_recording() {
        let after = Duration::from_secs(5);
        assert_eq!(
            idle_wait_duration(after, Duration::from_secs(10), false, false),
            IDLE_RECHECK,
            "a parked engine waits a slow recheck, not 1 ms"
        );
        assert_eq!(
            idle_wait_duration(after, Duration::ZERO, true, true),
            IDLE_RECHECK,
            "a recording engine waits a slow recheck while dictation holds it"
        );
        assert_eq!(
            idle_wait_duration(after, Duration::from_secs(2), true, false),
            Duration::from_secs(3)
        );
        assert_eq!(
            idle_wait_duration(after, after, true, false),
            Duration::from_millis(1),
            "at most one short wait remains before parking"
        );
    }

    #[test]
    fn recording_started_during_idle_wait_prevents_parking() {
        let after = Duration::from_secs(5);
        let mut recording = false;
        // The wait duration was computed while nothing recorded: it is the
        // short timeout that would park the idle model.
        let wait = idle_wait_duration(after, after, true, recording);
        assert_eq!(wait, Duration::from_millis(1));
        // A capture starts while recv_timeout is blocked; at timeout the
        // check must see the current state, not the wait-time snapshot.
        recording = true;
        assert!(!timeout_can_park(true, || recording));
        assert!(!timeout_can_park(false, || false));
        assert!(timeout_can_park(true, || false));
    }

    #[test]
    fn source_labels_distinguish_fallbacks() {
        assert_eq!(Source::Stream.label(), "stream");
        assert_eq!(Source::Chunked.label(), "chunked");
        assert_eq!(Source::Offline.label(), "offline");
        assert_eq!(Source::Fallback("x".into()).label(), "fallback");
    }

    #[test]
    fn streams_send_their_audio_in_order_and_cancel_when_dropped() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let mut stream = engine.begin().expect("the test engine streams");
        stream.feed(&[0.1; 3]);
        stream.feed(&[]);
        stream.feed(&[0.2; 2]);
        assert_eq!(stream.fed(), 5);
        drop(stream);
        let finished = engine.begin().expect("the test engine streams");
        let pending = engine
            .finish_with(
                Some(finished),
                vec![0.0; 7],
                Box::new(|_, _| Ok(String::new().into())),
            )
            .unwrap();
        assert!(pending.stream_cancel.is_some());
        let received = commands.try_iter().collect::<Vec<_>>();
        assert!(matches!(
            received.as_slice(),
            [
                Command::Begin { stream: 1, .. },
                Command::Feed { stream: 1, samples: first },
                Command::Feed { stream: 1, samples: second },
                Command::Cancel { stream: 1 },
                Command::Begin { stream: 2, .. },
                Command::Finish { stream: Some(2), clip, .. },
            ] if first.len() == 3 && second.len() == 2 && clip.len() == 7
        ));
    }

    #[test]
    fn begin_stream_forwards_explicit_screen_terms() {
        let (engine, commands) = TranscriptionEngine::for_test_with_selection(
            TranscriptionSelection {
                model: TranscriptionModelId::ParakeetUnifiedEnglish,
                language: "en".into(),
            },
            true,
        );
        let engine = engine.with_live_text();
        let stream = engine
            .begin_stream(0, vec!["Qdrant".into(), "OpenCode".into()])
            .expect("stream opens");
        assert_eq!(stream.heard_screen_terms(), ["Qdrant", "OpenCode"]);
        assert!(matches!(
            commands.try_recv(),
            Ok(Command::Begin { screen_terms, .. }) if screen_terms == ["Qdrant", "OpenCode"]
        ));
        assert!(stream.reusable_for(&["Qdrant".into(), "OpenCode".into()], true, true));
        assert!(!stream.reusable_for(&[], true, true));
        drop(stream);
    }

    #[test]
    fn prompt_models_receive_screen_terms_for_fallback_but_do_not_reuse_the_stream() {
        let (engine, commands) = TranscriptionEngine::for_test_with_selection(
            TranscriptionSelection {
                model: TranscriptionModelId::Qwen3Asr17B,
                language: "en".into(),
            },
            true,
        );
        let engine = engine.with_live_text();
        let terms = vec!["Qdrant".to_string()];
        let stream = engine.begin_stream(0, terms.clone()).expect("stream opens");
        assert!(matches!(
            commands.try_recv(),
            Ok(Command::Begin { screen_terms, .. }) if screen_terms == terms
        ));
        assert_eq!(stream.heard_screen_terms(), terms.as_slice());
        assert!(
            !stream.reusable_for(&terms, true, false),
            "prompt-only streams fall back when screen terms were supplied"
        );
        assert!(
            !stream.reusable_for(&[], true, false),
            "changed screen terms fall back through the whole clip"
        );
        drop(stream);
    }

    #[test]
    fn feed_and_cancel_by_stream_id_reach_the_engine_commands() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let stream = engine.begin().expect("stream opens");
        assert!(matches!(commands.try_recv(), Ok(Command::Begin { .. })));
        assert_eq!(stream.id(), 1);
        engine.feed(stream.id(), &[0.1; 4]).unwrap();
        engine.cancel(stream.id());
        assert!(
            matches!(commands.try_recv(), Ok(Command::Feed { samples, .. }) if samples.len() == 4)
        );
        assert!(matches!(commands.try_recv(), Ok(Command::Cancel { .. })));
    }

    #[test]
    fn foreground_work_waits_for_an_open_stream_instead_of_interrupting_it() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let mut stream = engine.begin().unwrap();
        assert!(matches!(
            commands.try_recv().unwrap(),
            Command::Begin { stream: 1, .. }
        ));
        stream.feed(&[0.1; 4]);
        let chunk = engine
            .foreground(vec![0.0; 9], Box::new(|_, _| Ok("chunk".into())))
            .unwrap();
        stream.feed(&[0.2; 4]);
        let dictation = engine
            .finish_with(
                Some(stream),
                vec![0.0; 8],
                Box::new(|_, _| panic!("the dictation must not be retranscribed offline")),
            )
            .unwrap();
        let mut fake = FakeStream::default();
        let mut deferred = VecDeque::new();
        let ended = drive_stream(
            1,
            &mut fake,
            &commands,
            &AtomicBool::new(false),
            None,
            &mut deferred,
            &mut FeedStats::default(),
        );
        let StreamEnd::Finished { result, job, .. } = ended else {
            panic!("the stream did not finish");
        };
        assert_eq!(result, Ok("streamed 8".to_string()));
        job.finish(Ok(Transcribed {
            text: "streamed 8".into(),
            language: None,
            ocr_prompt: None,
            source: Source::Stream,
            finish_ms: 0,
            model: None,
        }));
        assert_eq!(dictation.wait().unwrap().source, Source::Stream);
        assert!(matches!(
            deferred.as_slices().0,
            [Command::Foreground { clip, .. }] if clip.len() == 9
        ));
        drop(deferred);
        assert!(chunk.wait().is_err());
    }

    #[test]
    fn a_dictation_stream_hears_only_the_ends_of_long_pauses() {
        let mut clip = vec![0.0; 8_000];
        clip.extend(tone(16_000));
        clip.extend(vec![0.0; 16_000]);
        clip.extend(tone(16_000));
        clip.extend(vec![0.0; 160_000]);
        clip.extend(tone(16_000));
        clip.extend(vec![0.0; 80_000]);
        let mut fake = FakeStream::default();
        let mut capped = PauseCap::new(&mut fake, 0);
        for chunk in clip.chunks(1_234) {
            capped.feed(chunk).unwrap();
        }
        capped.finalize().unwrap();
        let dropped = capped.dropped;
        let long = 160_000 - PAUSE_HEAD_SAMPLES - PAUSE_TAIL_SAMPLES;
        let trailing = 80_000 - PAUSE_HEAD_SAMPLES;
        assert_eq!(dropped, long + trailing);
        assert_eq!(fake.fed.len(), clip.len() - dropped);
        assert_eq!(fake.fed[..56_000], clip[..56_000]);
        let resumed = 56_000 + PAUSE_HEAD_SAMPLES + PAUSE_TAIL_SAMPLES;
        assert_eq!(fake.fed[resumed..resumed + 16_000], clip[216_000..232_000]);
    }

    #[test]
    fn an_empty_stream_falls_back_to_the_whole_clip() {
        let clip = speech_pause_phrase(16_000);
        let mut fake = FakeStream {
            text: Some(String::new()),
            ..FakeStream::default()
        };
        let result = finish_stream(&mut fake, &clip, 0);
        assert_eq!(result, Err("the stream returned no text".into()));
    }

    #[test]
    fn a_stalled_stream_feed_fails_and_the_clip_is_authoritative() {
        let clip = speech_pause_phrase(16_000);
        let mut fake = FakeStream {
            fail_after: Some(8_000),
            ..FakeStream::default()
        };
        fake.feed(&clip[..8_000]).unwrap();
        let result = finish_stream(&mut fake, &clip, 8_000);
        assert!(result.is_err(), "{result:?}");
        let mut failing = FakeStream {
            fail_after: Some(0),
            ..FakeStream::default()
        };
        let mut capped = PauseCap::new(&mut failing, 0);
        let result = finish_stream(&mut capped, &clip, 0);
        assert!(result.is_err());
    }

    #[test]
    fn a_stream_that_dropped_a_phrase_after_a_pause_falls_back_to_the_whole_clip() {
        let clip = speech_pause_phrase(12_800);
        let result = finish_with_text_end(&clip, 2_500);
        assert!(
            result
                .as_ref()
                .is_err_and(|reason| reason.contains("speech follows")),
            "{result:?}"
        );
        assert_eq!(
            finish_with_text_end(&clip, 4_200),
            Ok(format!("streamed {}", clip.len()))
        );
    }

    #[test]
    fn a_stream_that_lost_the_opening_phrase_falls_back_to_the_whole_clip() {
        let clip = speech_pause_phrase(12_800);
        let result = finish_with_text_bounds(&clip, Some(3_000), 4_200);
        assert!(
            result
                .as_ref()
                .is_err_and(|reason| reason.contains("precedes")),
            "{result:?}"
        );
        assert_eq!(
            finish_with_text_bounds(&clip, Some(500), 4_200),
            Ok(format!("streamed {}", clip.len()))
        );
    }

    #[test]
    fn a_stream_that_switched_language_falls_back_to_the_whole_clip() {
        let clip = speech_pause_phrase(16_000);
        let mut fake = FakeStream {
            text_start_ms: Some(500),
            text_end_ms: Some(4_200),
            tags: vec!["<en-US>".into(), "<es-ES>".into()],
            ..FakeStream::default()
        };
        let mut capped = PauseCap::new(&mut fake, 0);
        for chunk in clip.chunks(1_600) {
            capped.feed(chunk).unwrap();
        }
        let result = finish_stream(&mut capped, &clip, clip.len());
        assert!(result.is_err_and(|reason| reason.contains("switched language")));
    }

    #[test]
    fn a_stream_that_heard_only_quiet_audio_falls_back_to_the_whole_clip() {
        use crate::transcription::pause_segmenter::tests::noise;
        let mut seed = 3;
        let clip = noise(6_000, -80.0, &mut seed);
        let mut fake = FakeStream::default();
        let mut capped = PauseCap::new(&mut fake, 0);
        let result = finish_stream(&mut capped, &clip, 0);
        assert!(capped.dropped > 0);
        assert!(result.is_err(), "{result:?}");
    }

    fn heard(samples: usize) -> Partial {
        Partial {
            stable: format!("heard {samples}"),
            tentative: String::new(),
        }
    }

    fn begun_partials(commands: &Receiver<Command>) -> Option<Partials> {
        match commands.try_recv() {
            Ok(Command::Begin { partials, .. }) => partials,
            _ => panic!("a stream began"),
        }
    }

    fn drive_queued(
        commands: &Receiver<Command>,
        stream: &mut FakeStream,
        partials: Option<&Partials>,
    ) -> FeedStats {
        let (relay, relayed) = mpsc::channel();
        for command in commands.try_iter() {
            relay.send(command).unwrap();
        }
        relay.send(Command::Cancel { stream: 1 }).unwrap();
        let mut stats = FeedStats::default();
        let ended = drive_stream(
            1,
            stream,
            &relayed,
            &AtomicBool::new(false),
            partials,
            &mut VecDeque::new(),
            &mut stats,
        );
        assert!(matches!(ended, StreamEnd::Cancelled));
        stats
    }

    #[test]
    fn a_dictation_stream_publishes_its_text_after_each_feed_with_live_text() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let engine = engine.with_live_text();
        let mut stream = engine.begin().unwrap();
        let partials = begun_partials(&commands).expect("live text gives the stream a slot");
        assert_eq!(stream.take_partial(), None);
        stream.feed(&[0.1; 4]);
        stream.feed(&[0.2; 2]);
        let stats = drive_queued(&commands, &mut FakeStream::default(), Some(&partials));
        assert_eq!(stats.partials, 2);
        assert_eq!(stream.take_partial(), Some(heard(6)));
        assert_eq!(stream.take_partial(), None);
        assert!(!partials.publish(heard(6)));
        assert!(partials.publish(heard(7)));
        assert_eq!(stream.take_partial(), Some(heard(7)));
    }

    #[test]
    fn without_live_text_a_dictation_stream_publishes_nothing() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let mut stream = engine.begin().unwrap();
        assert!(begun_partials(&commands).is_none());
        stream.feed(&[0.1; 4]);
        let stats = drive_queued(&commands, &mut FakeStream::default(), None);
        assert_eq!(stats.partials, 0);
        assert_eq!(stream.take_partial(), None);
    }

    #[test]
    fn a_failed_feed_clears_the_text_and_stops_publishing() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let engine = engine.with_live_text();
        let mut stream = engine.begin().unwrap();
        let partials = begun_partials(&commands).unwrap();
        stream.feed(&[0.1; 4]);
        stream.feed(&[0.2; 4]);
        stream.feed(&[0.3; 4]);
        let mut failing = FakeStream {
            fail_after: Some(4),
            ..FakeStream::default()
        };
        let stats = drive_queued(&commands, &mut failing, Some(&partials));
        assert_eq!(stats.partials, 1);
        assert_eq!(failing.fed.len(), 4);
        assert_eq!(stream.take_partial(), Some(Partial::default()));
    }

    fn begun_yielding(commands: &Receiver<Command>) -> Yielding {
        match commands.try_recv() {
            Ok(Command::BeginYielding { yielding, .. }) => yielding,
            _ => panic!("a yielding stream began"),
        }
    }

    #[test]
    fn a_yielding_stream_reports_partials_and_finishes_through_the_stream() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let mut stream = engine.begin_yielding().unwrap();
        let yielding = begun_yielding(&commands);
        stream.feed(&[0.1; 4]);
        assert_eq!(stream.in_flight(), 4);
        let finishing = thread::spawn(move || stream.finish(Duration::from_secs(5)));
        let mut queued = Vec::new();
        while queued.len() < 2 {
            queued.push(commands.recv().unwrap());
        }
        let (relay, relayed) = mpsc::channel();
        for command in queued {
            relay.send(command).unwrap();
        }
        let state = yielding.0.clone();
        let mut fake = FakeStream::default();
        let interrupted = drive_yielding(1, &mut fake, &relayed, yielding, &mut VecDeque::new());
        assert!(interrupted.is_none());
        assert_eq!(finishing.join().unwrap(), Ok("streamed 4".into()));
        assert!(!state.open.load(Ordering::Acquire));
        assert_eq!(state.consumed.load(Ordering::Acquire), 4);
        assert_eq!(
            state.partials.latest(),
            Some(Partial {
                stable: "heard 4".into(),
                tentative: String::new(),
            })
        );
    }

    #[test]
    fn a_dictation_request_closes_a_yielding_stream_and_runs_next() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let mut stream = engine.begin_yielding().unwrap();
        let yielding = begun_yielding(&commands);
        stream.feed(&[0.1; 4]);
        let generation = engine.requests.load(Ordering::Acquire);
        let _chunk = engine
            .foreground(vec![0.0; 3], Box::new(|_, _| Ok("chunk".into())))
            .unwrap();
        assert_eq!(engine.requests.load(Ordering::Acquire), generation + 1);
        let _dictation = engine.begin().unwrap();
        stream.feed(&[0.2; 4]);
        let mut fake = FakeStream::default();
        let mut deferred = VecDeque::new();
        let interrupted = drive_yielding(1, &mut fake, &commands, yielding, &mut deferred);
        assert!(matches!(
            interrupted,
            Some(Command::Begin { stream: 2, .. })
        ));
        assert!(!stream.open());
        assert_eq!(fake.fed.len(), 4);
        assert!(matches!(
            deferred.as_slices().0,
            [Command::Foreground { clip, .. }] if clip.len() == 3
        ));
        assert_eq!(stream.finish(Duration::from_secs(5)), Err(PREEMPTED.into()));
    }

    #[test]
    fn background_work_yields_to_dictation_sent_before_it_runs() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let generation = engine.requests.load(Ordering::Acquire);
        let (reply, ran) = mpsc::channel();
        engine
            .commands
            .send(Command::Background {
                generation,
                work: Box::new(move |model| reply.send(model.is_some()).unwrap()),
            })
            .unwrap();
        // A dictation request bumps the generation before the background
        // command is handled.
        engine.requests.fetch_add(1, Ordering::AcqRel);
        let mut fake = FakeStream::default();
        let mut deferred = VecDeque::new();
        // drive_stream skips background work while a capture is open.
        let ended = {
            let (relay, relayed) = mpsc::channel();
            for command in commands.try_iter() {
                relay.send(command).unwrap();
            }
            relay.send(Command::Cancel { stream: 1 }).unwrap();
            drive_stream(
                1,
                &mut fake,
                &relayed,
                &AtomicBool::new(false),
                None,
                &mut deferred,
                &mut FeedStats::default(),
            )
        };
        assert!(matches!(ended, StreamEnd::Cancelled));
        assert!(!ran.recv_timeout(Duration::from_secs(1)).unwrap());
    }

    const SHORT: Deadlines = Deadlines {
        stream_finish: Duration::from_millis(50),
        job: Duration::from_millis(100),
        job_seconds_per_audio_second: 0,
        shutdown: Duration::from_millis(100),
    };

    fn silent() -> Offline {
        Box::new(|_, _| Ok(String::new().into()))
    }

    fn next_job(commands: &Receiver<Command>) -> Job {
        commands
            .try_iter()
            .find_map(|command| match command {
                Command::Finish { job, .. } => Some(job),
                _ => None,
            })
            .expect("a finish was sent")
    }

    #[test]
    fn a_started_job_that_never_ends_fails_instead_of_hanging() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let engine = engine.with_deadlines(SHORT);
        for streamed in [false, true] {
            let stream = streamed.then(|| engine.begin().expect("the test engine streams"));
            let pending = engine
                .finish_with(stream, vec![0.0; 1_600], silent())
                .unwrap();
            let job = next_job(&commands);
            job.start();
            let started = Instant::now();
            assert_eq!(pending.wait().unwrap_err(), "transcription timed out");
            assert!(started.elapsed() < Duration::from_secs(2));
            assert!(job.cancel.is_cancelled());
            engine.stalled.store(false, Ordering::Release);
        }
    }

    #[test]
    fn a_timed_out_job_cancels_only_itself_not_the_next_capture() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let engine = engine.with_deadlines(SHORT);
        let first = engine.finish_with(None, Vec::new(), silent()).unwrap();
        let first_job = next_job(&commands);
        first_job.start();
        let second = engine.begin().expect("the test engine streams");
        assert_eq!(first.wait().unwrap_err(), "transcription timed out");
        assert!(first_job.cancel.is_cancelled());
        assert!(!second.cancel.is_cancelled());
        let Some(Command::Begin { cancel, .. }) = commands.try_iter().next() else {
            panic!("capture 2 began a stream");
        };
        assert!(!cancel.is_cancelled());
    }

    #[test]
    fn jobs_queued_behind_a_wedged_run_fail_instead_of_waiting_forever() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let engine = engine.with_deadlines(SHORT);
        let wedged = engine.finish_with(None, Vec::new(), silent()).unwrap();
        let queued = engine.finish_with(None, Vec::new(), silent()).unwrap();
        let wedged_job = next_job(&commands);
        let queued_job = next_job(&commands);
        wedged_job.start();
        assert_eq!(wedged.wait().unwrap_err(), "transcription timed out");
        let started = Instant::now();
        assert_eq!(queued.wait().unwrap_err(), "transcription engine is stuck");
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(queued_job.cancel.is_cancelled());
    }

    #[test]
    fn the_job_deadline_grows_with_the_clip() {
        let (engine, _commands) = TranscriptionEngine::for_test_without_streaming();
        let pending = engine
            .finish_with(None, vec![0.0; 16_000 * 30], silent())
            .unwrap();
        assert_eq!(
            pending.job,
            JOB_DEADLINE + Duration::from_secs(30 * u64::from(JOB_SECONDS_PER_AUDIO_SECOND))
        );
    }

    #[test]
    fn a_parked_engine_with_an_invalid_selection_fails_its_reload_and_clears_streaming() {
        let selection = TranscriptionSelection {
            language: "zz".into(),
            ..Default::default()
        };
        let engine = TranscriptionEngine::start_parked(selection.clone()).unwrap();
        assert!(engine.holds(&selection), "a parked model counts as held");
        assert!(!engine.streams(), "an unusable selection cannot stream");
        let engine = engine.with_deadlines(SHORT);
        let transcribed = engine
            .finish_with(
                None,
                Vec::new(),
                Box::new(|_, _| panic!("a parked engine must reload its model first")),
            )
            .unwrap()
            .wait();
        assert!(
            transcribed
                .unwrap_err()
                .starts_with("the speech model could not be reloaded"),
            "the failure names why the reload failed"
        );
        assert!(!engine.holds(&selection));
        assert_eq!(engine.held_selection(), None);
        assert!(!engine.streams());
    }
    #[test]
    fn reload_with_device_sends_the_new_device_on_the_reload_command() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let selection = TranscriptionSelection {
            model: TranscriptionModelId::ParakeetV3,
            language: "en".into(),
        };
        let receiver = engine
            .reload_with_device(selection.clone(), TranscriptionDevice::Cpu)
            .unwrap();
        match commands.recv_timeout(Duration::from_secs(1)).unwrap() {
            Command::Reload {
                selection: requested,
                device,
                reply,
            } => {
                assert_eq!(requested, selection);
                assert_eq!(device, Some(TranscriptionDevice::Cpu));
                reply.send(Ok(())).unwrap();
            }
            _ => panic!("expected a Reload command"),
        }
        assert!(
            receiver
                .recv_timeout(Duration::from_secs(1))
                .unwrap()
                .is_ok()
        );
    }
}
