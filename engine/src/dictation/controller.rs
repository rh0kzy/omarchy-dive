//! Dictation lifecycle: one active dictation slot, asynchronous capture,
//! client-triggered stop, processing, history and events.
//!
//! Ported in shape from Hex `src/dictation.rs` and `src/dictation/audio.rs`
//! (MIT, Copyright 2026 Christopher Langton), reduced to a single microphone
//! dictation with no meeting/loopback capture, macOS/Windows branches or
//! automatic stop-on-silence. The client (Dive daemon/CLI) owns calling
//! `stop`; `silence` is only an event. The Labs stop-phrase detector may end
//! capture when a live partial shows its trailing phrase and runs the same
//! completion path, with its outcome still returned by `stop`.

use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::audio::capture::{CaptureConfig, RELEASE_TAIL};
use crate::audio::{AudioInput, AudioStream, AudioStreamEvent, SilenceAutoStop};
use crate::compat::{NoopTransformClient, ProcessingObservation, TransformClient};
use crate::config::EngineConfig;
use crate::dictation::capture::DictationCapture;
use crate::dictation::cleanup;
use crate::dictation::context::ContextSnapshot;
use crate::dictation::events::{DictationState, DictationStatus, EventBus, VoiceEvent};
use crate::dictation::modes::ModeRuntime;
use crate::dictation::processor::{Dictionary, PipelineDeps, Processed, Source};
use crate::dictation::stop_phrase;
use crate::dictation::voice_prompt;
use crate::history::{History, HistoryDraft, HistoryKind};
use crate::paths::EnginePaths;
use crate::rewrite::RewriteClient;
use crate::transcription::engine::{LiveStream, TranscriptionEngine};

/// How long a stream may deliver nothing before the capture treats it as
/// lost and tries to reopen the microphone.
const STREAM_STALL_TIMEOUT: Duration = Duration::from_secs(4);
/// Capture loop poll interval for checking stop/cancel flags.
const CAPTURE_POLL: Duration = Duration::from_millis(20);
/// Maximum near-silent/quiet frame history the auto-stop detector holds.
const MAX_DICTATION_DURATION_MS: u64 = 30 * 60 * 1_000;

/// Why a controller call was refused or failed outside a dictation outcome.
#[derive(Clone, Debug, Deserialize, Eq, Error, PartialEq, Serialize)]
#[error("{code}: {message}")]
pub struct DictationError {
    pub code: String,
    pub message: String,
}

impl DictationError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn busy() -> Self {
        Self::new("dictation-busy", "a dictation is already active")
    }

    pub fn no_active() -> Self {
        Self::new("no-active-dictation", "no dictation is active")
    }
}

/// Requests one microphone dictation.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StartRequest {
    /// Paste the transcript exactly as transcribed, skipping processing.
    pub raw: bool,
    /// `voice dictate stop --print`: finish without pasting later (History
    /// records the entry as `printed`).
    pub print: bool,
    pub auto_stop: SilenceAutoStop,
    pub context: ContextSnapshot,
}

impl StartRequest {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn raw(mut self, raw: bool) -> Self {
        self.raw = raw;
        self
    }

    pub fn print(mut self, print: bool) -> Self {
        self.print = print;
        self
    }

    pub fn auto_stop(mut self, auto_stop: SilenceAutoStop) -> Self {
        self.auto_stop = auto_stop;
        self
    }

    pub fn context(mut self, context: ContextSnapshot) -> Self {
        self.context = context;
        self
    }
}

/// Response to a successful `start`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct StartResponse {
    pub id: String,
    pub state: DictationState,
}

/// The final result of a dictation.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum DictationOutcome {
    Ok {
        transcript: String,
        #[serde(rename = "rawTranscript")]
        raw_transcript: String,
        #[serde(rename = "durationMs")]
        duration_ms: u64,
        #[serde(rename = "entryId", default, skip_serializing_if = "Option::is_none")]
        entry_id: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        processing: Option<ProcessingObservation>,
    },
    NoSpeech,
    Error {
        code: String,
        message: String,
    },
}

impl DictationOutcome {
    pub fn error(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Error {
            code: code.into(),
            message: message.into(),
        }
    }
}

/// A streaming recognition result from the engine.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TranscriptionResult {
    pub text: String,
    pub language: Option<String>,
    pub model: Option<String>,
}

/// The latest live text of an open stream.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PartialTranscript {
    pub stable: String,
    pub tentative: String,
}

/// One live transcription stream fed while capture runs.
pub trait TranscriptionSession: Send {
    fn feed(&mut self, samples: &[f32]);

    fn take_partial(&mut self) -> Option<PartialTranscript> {
        None
    }

    fn finish(self: Box<Self>, clip: Vec<f32>) -> Result<TranscriptionResult, String>;
}

/// The local transcription engine as the dictation controller sees it.
/// Production wraps [`TranscriptionEngine`] ([`EngineTranscriber`]); tests
/// substitute a deterministic fake.
pub trait Transcriber: Send + Sync {
    fn begin(&self, _context: &ContextSnapshot) -> Option<Box<dyn TranscriptionSession>> {
        None
    }

    fn transcribe(
        &self,
        clip: Vec<f32>,
        _context: &ContextSnapshot,
    ) -> Result<TranscriptionResult, String>;

    /// Warms an idle loaded model and the cleanup tagger before audio arrives.
    fn prewarm(&self) {}
}

impl<T: Transcriber + ?Sized> Transcriber for Arc<T> {
    fn begin(&self, context: &ContextSnapshot) -> Option<Box<dyn TranscriptionSession>> {
        (**self).begin(context)
    }

    fn transcribe(
        &self,
        clip: Vec<f32>,
        context: &ContextSnapshot,
    ) -> Result<TranscriptionResult, String> {
        (**self).transcribe(clip, context)
    }

    fn prewarm(&self) {
        (**self).prewarm()
    }
}

impl<T: Transcriber + ?Sized> Transcriber for Box<T> {
    fn begin(&self, context: &ContextSnapshot) -> Option<Box<dyn TranscriptionSession>> {
        (**self).begin(context)
    }

    fn transcribe(
        &self,
        clip: Vec<f32>,
        context: &ContextSnapshot,
    ) -> Result<TranscriptionResult, String> {
        (**self).transcribe(clip, context)
    }

    fn prewarm(&self) {
        (**self).prewarm()
    }
}

/// Production transcriber over the shared [`TranscriptionEngine`].
pub struct EngineTranscriber {
    engine: Arc<TranscriptionEngine>,
    live_text: bool,
}

impl EngineTranscriber {
    /// Wraps an engine whose live-text setting is the caller's responsibility
    /// (use [`Self::from_engine`] when the engine is not already configured).
    pub fn new(engine: Arc<TranscriptionEngine>) -> Self {
        Self {
            engine,
            live_text: false,
        }
    }

    /// Wraps `engine` with live-text partials enabled, so streaming dictation
    /// publishes partials and the stop-phrase detector can fire.
    pub fn from_engine(engine: TranscriptionEngine) -> Self {
        let engine = engine.with_live_text();
        Self {
            engine: Arc::new(engine),
            live_text: true,
        }
    }

    /// Starts a parked engine for `config`'s selected model/device with live
    /// text enabled. The model loads and warms lazily on the first
    /// prewarm/transcription command.
    pub fn from_paths(paths: &EnginePaths, config: &EngineConfig) -> Result<Self, DictationError> {
        let engine = TranscriptionEngine::start_parked_with(
            paths.clone(),
            config.transcription.clone(),
            config.transcription_device,
        )
        .map_err(|error| {
            DictationError::new(
                "model-load-failed",
                format!("could not start the transcription engine: {error:#}"),
            )
        })?;
        Ok(Self::from_engine(engine))
    }

    pub fn engine(&self) -> &Arc<TranscriptionEngine> {
        &self.engine
    }

    /// Whether this transcriber enables live-text partials on its engine.
    pub fn live_text_enabled(&self) -> bool {
        self.live_text
    }

    fn transcribe_clip(
        &self,
        clip: Vec<f32>,
        context: &ContextSnapshot,
    ) -> Result<TranscriptionResult, String> {
        let pending = self
            .engine
            .finish(None, None, clip)
            .map_err(|error| format!("{error:#}"))?;
        let transcribed = pending.wait()?;
        let model = transcribed
            .model
            .map(|model| model.as_str().to_owned())
            .or_else(|| {
                context
                    .transcription_model
                    .map(|model| model.as_str().to_owned())
            });
        Ok(TranscriptionResult {
            text: transcribed.text,
            language: transcribed.language,
            model,
        })
    }
}

impl Transcriber for EngineTranscriber {
    fn begin(&self, _context: &ContextSnapshot) -> Option<Box<dyn TranscriptionSession>> {
        let stream = self.engine.begin()?;
        Some(Box::new(EngineSession {
            engine: Arc::clone(&self.engine),
            stream: Some(stream),
        }))
    }

    fn transcribe(
        &self,
        clip: Vec<f32>,
        context: &ContextSnapshot,
    ) -> Result<TranscriptionResult, String> {
        self.transcribe_clip(clip, context)
    }

    fn prewarm(&self) {
        self.engine.prewarm();
    }
}

struct EngineSession {
    engine: Arc<TranscriptionEngine>,
    stream: Option<LiveStream>,
}

impl TranscriptionSession for EngineSession {
    fn feed(&mut self, samples: &[f32]) {
        if let Some(stream) = self.stream.as_mut() {
            stream.feed(samples);
        }
    }

    fn take_partial(&mut self) -> Option<PartialTranscript> {
        let partial = self.stream.as_mut()?.take_partial()?;
        Some(PartialTranscript {
            stable: partial.stable,
            tentative: partial.tentative,
        })
    }

    fn finish(mut self: Box<Self>, clip: Vec<f32>) -> Result<TranscriptionResult, String> {
        let pending = self
            .engine
            .finish(self.stream.take(), None, clip)
            .map_err(|error| format!("{error:#}"))?;
        let transcribed = pending.wait()?;
        Ok(TranscriptionResult {
            text: transcribed.text,
            language: transcribed.language,
            model: transcribed.model.map(|model| model.as_str().to_owned()),
        })
    }
}

/// Transcript post-processing stage, injected as the engine processor in
/// production and replaceable by a fake in controller tests.
pub trait Processor: Send + Sync {
    fn process(
        &self,
        raw_text: &str,
        context: &ContextSnapshot,
        source: Source,
        config: &EngineConfig,
    ) -> Processed;
}

impl<T: Processor + ?Sized> Processor for Arc<T> {
    fn process(
        &self,
        raw_text: &str,
        context: &ContextSnapshot,
        source: Source,
        config: &EngineConfig,
    ) -> Processed {
        (**self).process(raw_text, context, source, config)
    }
}

/// The production processor: global/mode replacements, cleanup tagger,
/// casing, voice prompt, rewrite callback, dictation style, tech words and
/// user transformations from the current engine config.
#[derive(Clone)]
pub struct DefaultProcessor {
    rewrite: RewriteClient,
    transformations: Arc<dyn TransformClient>,
}

impl Default for DefaultProcessor {
    fn default() -> Self {
        Self {
            rewrite: RewriteClient::new(),
            transformations: Arc::new(NoopTransformClient),
        }
    }
}

impl DefaultProcessor {
    pub fn from_paths(paths: &EnginePaths) -> Self {
        Self {
            rewrite: RewriteClient::from_paths(paths),
            transformations: Arc::new(NoopTransformClient),
        }
    }

    pub fn with_rewrite(mut self, rewrite: RewriteClient) -> Self {
        self.rewrite = rewrite;
        self
    }

    pub fn with_transformations(mut self, transformations: Arc<dyn TransformClient>) -> Self {
        self.transformations = transformations;
        self
    }
}

impl Processor for DefaultProcessor {
    fn process(
        &self,
        raw_text: &str,
        context: &ContextSnapshot,
        source: Source,
        config: &EngineConfig,
    ) -> Processed {
        let dictionary = Dictionary::new(config.vocabulary.clone());
        let runtime = ModeRuntime::from_config(&config.dictation_processing, &dictionary);
        let deps = PipelineDeps {
            labs: config.labs.clone(),
            clean_up_what_i_say: config.clean_up_what_i_say,
            rewrite: self.rewrite.clone(),
            transformations: Arc::clone(&self.transformations),
        };
        runtime.process(
            raw_text,
            &config.transcription.language,
            context,
            source,
            &deps,
        )
    }
}

/// The one active dictation slot shared by microphone dictation and (later)
/// pushed-audio `/dictations` clients. The second caller gets
/// `dictation-busy`; a slot is only released by the id that holds it.
#[derive(Clone, Default)]
pub struct DictationSlot {
    holder: Arc<Mutex<Option<String>>>,
}

impl DictationSlot {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn holder(&self) -> Option<String> {
        self.holder
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn is_busy(&self) -> bool {
        self.holder
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .is_some()
    }

    /// Claims the slot for `id` when free.
    pub fn try_acquire(&self, id: &str) -> bool {
        let mut holder = self
            .holder
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if holder.is_some() {
            return false;
        }
        *holder = Some(id.to_owned());
        true
    }

    /// Releases the slot only when `id` still holds it, so a stale job never
    /// frees a newer dictation's slot.
    pub fn release(&self, id: &str) -> bool {
        let mut holder = self
            .holder
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if holder.as_deref() == Some(id) {
            *holder = None;
            true
        } else {
            false
        }
    }
}

struct Inner {
    config: Mutex<EngineConfig>,
    input: Arc<dyn AudioInput>,
    transcriber: Arc<dyn Transcriber>,
    processor: Arc<dyn Processor>,
    history: History,
    events: EventBus,
    slot: Arc<DictationSlot>,
    next_id: AtomicU64,
    state: Mutex<ControllerState>,
}

struct ControllerState {
    active: Option<Arc<Run>>,
    /// Outcome of a dictation the controller completed on its own (a stop
    /// phrase), kept until `stop` collects it or a new start supersedes it.
    last_outcome: Option<(String, DictationOutcome)>,
}

struct Run {
    id: String,
    request: StartRequest,
    stop_phrase: Option<String>,
    capture_config: CaptureConfig,
    started_at: Instant,
    shared: Mutex<RunState>,
    cv: Condvar,
}

struct RunState {
    capture: DictationCapture,
    session: Option<Box<dyn TranscriptionSession>>,
    capture_done: bool,
    capture_error: Option<DictationError>,
    stop_requested: bool,
    complete_requested: bool,
    stop_phrase_hit: bool,
    print_requested: bool,
    cancelled: bool,
    transcribing_started: bool,
    outcome: Option<DictationOutcome>,
    phrase_detector: stop_phrase::Detector,
}

impl RunState {
    fn new(auto_stop: SilenceAutoStop, print_requested: bool) -> Self {
        Self {
            capture: DictationCapture::new(auto_stop),
            session: None,
            capture_done: false,
            capture_error: None,
            stop_requested: false,
            complete_requested: false,
            stop_phrase_hit: false,
            print_requested,
            cancelled: false,
            transcribing_started: false,
            outcome: None,
            phrase_detector: stop_phrase::Detector::new(),
        }
    }
}

impl Inner {
    fn config_snapshot(&self) -> EngineConfig {
        self.config
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    fn emit(&self, event: VoiceEvent) {
        self.events.emit(event);
    }

    fn emit_state(&self, state: DictationState, id: Option<String>) {
        self.emit(VoiceEvent::state(state, id));
    }
}

/// Owns microphone capture, the transcription engine, processing, history and
/// the event bus for one engine process. Clone is cheap and shares state.
#[derive(Clone)]
pub struct DictationController {
    inner: Arc<Inner>,
}

impl DictationController {
    /// Builds a controller over the paths and config, using `input` for
    /// microphone capture and `transcriber` for speech recognition.
    pub fn new<I, T>(paths: EnginePaths, config: EngineConfig, input: I, transcriber: T) -> Self
    where
        I: AudioInput + 'static,
        T: Transcriber + 'static,
    {
        let processor = Arc::new(DefaultProcessor::from_paths(&paths));
        let history = History::from_paths(&paths, config.history_retention);
        Self::with_parts(
            paths,
            config,
            Arc::new(input),
            Arc::new(transcriber),
            processor,
            history,
        )
    }

    fn with_parts(
        _paths: EnginePaths,
        config: EngineConfig,
        input: Arc<dyn AudioInput>,
        transcriber: Arc<dyn Transcriber>,
        processor: Arc<dyn Processor>,
        history: History,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                config: Mutex::new(config),
                input,
                transcriber,
                processor,
                history,
                events: EventBus::new(),
                slot: Arc::new(DictationSlot::new()),
                next_id: AtomicU64::new(1),
                state: Mutex::new(ControllerState {
                    active: None,
                    last_outcome: None,
                }),
            }),
        }
    }

    /// Builds a controller opening the real cpal/ALSA input from
    /// `config.audio`.
    pub fn with_cpal<T>(paths: EnginePaths, config: EngineConfig, transcriber: T) -> Self
    where
        T: Transcriber + 'static,
    {
        let input = crate::audio::CpalAudioInput::from_settings(&config.audio);
        Self::new(paths, config, input, transcriber)
    }

    /// Builds a controller whose transcriber runs on a parked
    /// [`TranscriptionEngine`] for the config's model/device.
    pub fn with_engine(paths: EnginePaths, config: EngineConfig) -> Result<Self, DictationError> {
        let transcriber = EngineTranscriber::from_paths(&paths, &config)?;
        let input = crate::audio::CpalAudioInput::from_settings(&config.audio);
        Ok(Self::new(paths, config, input, transcriber))
    }

    fn mutate_inner(mut self, change: impl FnOnce(&mut Inner)) -> Self {
        {
            let inner = Arc::get_mut(&mut self.inner)
                .expect("builders must be called before the controller is shared");
            change(inner);
        }
        self
    }

    /// Replaces the processing stage (tests or a future transformation host).
    pub fn with_processor<P>(self, processor: P) -> Self
    where
        P: Processor + 'static,
    {
        let processor: Arc<dyn Processor> = Arc::new(processor);
        self.mutate_inner(move |inner| inner.processor = processor)
    }

    /// Shares an existing history store.
    pub fn with_history(self, history: History) -> Self {
        self.mutate_inner(move |inner| inner.history = history)
    }

    /// Shares an existing event bus so SSE subscribers can be attached before
    /// the controller starts.
    pub fn with_events(self, events: EventBus) -> Self {
        self.mutate_inner(move |inner| inner.events = events)
    }

    /// Shares the active-dictation slot with pushed-audio `/dictations`.
    pub fn with_slot(self, slot: Arc<DictationSlot>) -> Self {
        self.mutate_inner(move |inner| inner.slot = slot)
    }

    /// The event bus (subscribe for future events).
    pub fn events(&self) -> &EventBus {
        &self.inner.events
    }

    /// Registers a subscriber for future dictation events.
    pub fn subscribe(&self) -> Receiver<VoiceEvent> {
        self.inner.events.subscribe()
    }

    /// Shared history handle used by the controller.
    pub fn history(&self) -> History {
        self.inner.history.clone()
    }

    /// Shared active dictation slot.
    pub fn slot(&self) -> Arc<DictationSlot> {
        self.inner.slot.clone()
    }

    /// Input devices visible to the configured capture input.
    pub fn devices(&self) -> Vec<crate::audio::AudioDevice> {
        self.inner.input.devices()
    }

    /// Current saved engine config.
    pub fn config(&self) -> EngineConfig {
        self.inner.config_snapshot()
    }

    /// Replaces the engine config for subsequent starts and processing.
    pub fn set_config(&self, config: EngineConfig) {
        let cleanup_enabled = config.clean_up_what_i_say;
        *self
            .inner
            .config
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = config;
        cleanup::reconcile(cleanup_enabled);
    }

    /// Current dictation state and active id, if any.
    pub fn status(&self) -> DictationStatus {
        let active = self
            .inner
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .active
            .clone();
        match active {
            Some(run) => {
                let transcribing = run
                    .shared
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .transcribing_started;
                DictationStatus {
                    state: if transcribing {
                        DictationState::Transcribing
                    } else {
                        DictationState::Listening
                    },
                    id: Some(run.id.clone()),
                }
            }
            None => DictationStatus {
                state: DictationState::Idle,
                id: None,
            },
        }
    }

    /// Starts one dictation asynchronously. Refused with `dictation-busy`
    /// while another dictation (microphone or pushed-audio) is active.
    pub fn start(&self, request: StartRequest) -> Result<StartResponse, DictationError> {
        let config = self.inner.config_snapshot();
        let id = self
            .inner
            .next_id
            .fetch_add(1, Ordering::Relaxed)
            .to_string();
        if !self.inner.slot.try_acquire(&id) {
            return Err(DictationError::busy());
        }
        let phrase = config.labs.stop_phrase.then(|| {
            voice_prompt::accepted_phrase_or(
                &config.labs.stop_phrase_text,
                stop_phrase::DEFAULT_PHRASE,
            )
        });
        let auto_stop = request.auto_stop;
        let print_requested = request.print;
        let capture_config = CaptureConfig::from_settings(&config.audio);
        let run = Arc::new(Run {
            id: id.clone(),
            request,
            stop_phrase: phrase,
            capture_config,
            started_at: Instant::now(),
            shared: Mutex::new(RunState::new(auto_stop, print_requested)),
            cv: Condvar::new(),
        });
        {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if state.active.is_some() {
                drop(state);
                self.inner.slot.release(&id);
                return Err(DictationError::busy());
            }
            state.active = Some(Arc::clone(&run));
            state.last_outcome = None;
        }
        self.inner
            .emit_state(DictationState::Listening, Some(id.clone()));
        // Warm the model and cleanup tagger behind the speaker.
        self.inner.transcriber.prewarm();
        if config.clean_up_what_i_say {
            cleanup::prepare(true, &config.transcription.language);
        }
        let inner = Arc::clone(&self.inner);
        let capture_run = Arc::clone(&run);
        let capture = thread::Builder::new()
            .name("omarchy-dive-capture".into())
            .spawn(move || capture_worker(inner, capture_run));
        if let Err(error) = capture {
            let message = format!("could not start the capture thread: {error}");
            self.cancel();
            self.inner
                .emit(VoiceEvent::error("capture-failed", &message, Some(id)));
            return Err(DictationError::new("capture-failed", message));
        }
        let inner = Arc::clone(&self.inner);
        let completion_run = Arc::clone(&run);
        let completion = thread::Builder::new()
            .name("omarchy-dive-dictation".into())
            .spawn(move || completion_worker(inner, completion_run));
        if let Err(error) = completion {
            let message = format!("could not start the dictation thread: {error}");
            self.cancel();
            return Err(DictationError::new("dictation-failed", message));
        }
        Ok(StartResponse {
            id,
            state: DictationState::Listening,
        })
    }

    /// Stops the active dictation and returns its outcome, waiting up to
    /// `timeout` for capture, transcription and processing to finish. This is
    /// the only path (besides an enabled stop phrase) that completes a
    /// dictation; a `silence` event never stops it by itself.
    pub fn stop(&self, timeout: Duration) -> Result<DictationOutcome, DictationError> {
        self.stop_with_print(timeout, false)
    }

    /// Stops the active dictation, optionally marking its history entry as
    /// `printed` (as `voice dictate stop --print` asks the engine to do).
    pub fn stop_with_print(
        &self,
        timeout: Duration,
        print: bool,
    ) -> Result<DictationOutcome, DictationError> {
        let (run, previous) = {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if let Some(run) = state.active.clone() {
                (Some(run), None)
            } else {
                (None, state.last_outcome.take())
            }
        };
        if let Some((_id, outcome)) = previous {
            // The completion worker already released the slot atomically
            // before publishing the cached outcome; never release here, or a
            // pushed-audio dictation that reused the id would lose its slot.
            return Ok(outcome);
        }
        let Some(run) = run else {
            return Err(DictationError::no_active());
        };
        let deadline = Instant::now() + timeout;
        {
            let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
            if print {
                st.print_requested = true;
            }
            st.stop_requested = true;
            st.complete_requested = true;
            run.cv.notify_all();
        }
        let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
        loop {
            if let Some(outcome) = st.outcome.clone() {
                drop(st);
                {
                    let mut state = self
                        .inner
                        .state
                        .lock()
                        .unwrap_or_else(|error| error.into_inner());
                    if state
                        .last_outcome
                        .as_ref()
                        .is_some_and(|(id, _)| id == &run.id)
                    {
                        state.last_outcome = None;
                    }
                }
                return Ok(outcome);
            }
            if st.cancelled {
                return Err(DictationError::new(
                    "cancelled",
                    "the dictation was cancelled",
                ));
            }
            let now = Instant::now();
            if now >= deadline {
                return Ok(DictationOutcome::error(
                    "timeout",
                    "timed out waiting for the dictation to finish",
                ));
            }
            let remaining = deadline.saturating_duration_since(now);
            let (guard, _) = run
                .cv
                .wait_timeout(st, remaining)
                .unwrap_or_else(|error| error.into_inner());
            st = guard;
        }
    }

    /// Cancels the active dictation and discards its audio and partial work.
    /// No history entry or outcome is kept. A cached stop-phrase outcome is
    /// cleared too, so a later `stop` reports no active dictation.
    pub fn cancel(&self) {
        let run = {
            let mut state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let run = state.active.take();
            state.last_outcome = None;
            if let Some(run) = &run {
                {
                    let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
                    st.cancelled = true;
                    st.stop_requested = true;
                    run.cv.notify_all();
                }
                self.inner.slot.release(&run.id);
            }
            run
        };
        if let Some(run) = run {
            self.inner
                .emit_state(DictationState::Idle, Some(run.id.clone()));
        }
    }
}

fn capture_worker(inner: Arc<Inner>, run: Arc<Run>) {
    if run
        .shared
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .cancelled
    {
        finish_capture(&run, None);
        return;
    }
    let stream = inner.input.start_with_config(&run.capture_config);
    let mut stream: Box<dyn AudioStream> = match stream {
        Ok(stream) => stream,
        Err(error) => {
            if !run
                .shared
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .cancelled
            {
                let code = error.code().to_owned();
                let message = error.to_string();
                record_capture_error(&inner, &run, &code, message);
            }
            finish_capture(&run, None);
            return;
        }
    };
    if run
        .shared
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .cancelled
    {
        finish_capture(&run, None);
        return;
    }
    let mut session = inner.transcriber.begin(&run.request.context);
    let mut last_delivery = Instant::now();
    let mut release_deadline: Option<Instant> = None;
    let mut last_partial: Option<(String, String)> = None;
    loop {
        let (cancelled, stop_requested) = {
            let st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
            (st.cancelled, st.stop_requested)
        };
        if cancelled {
            break;
        }
        if stop_requested && release_deadline.is_none() {
            release_deadline = Some(Instant::now() + RELEASE_TAIL);
        }
        if let Some(deadline) = release_deadline
            && Instant::now() >= deadline
        {
            break;
        }
        let event = stream.recv_timeout(CAPTURE_POLL);
        match event {
            AudioStreamEvent::Chunk {
                samples,
                captured_through: _,
            } => {
                last_delivery = Instant::now();
                if samples.is_empty() {
                    continue;
                }
                let cancelled_now = run
                    .shared
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .cancelled;
                if cancelled_now {
                    break;
                }
                if let Some(session) = session.as_mut() {
                    session.feed(&samples);
                }
                let partial = session.as_mut().and_then(|session| session.take_partial());
                let partial_changed = match &partial {
                    Some(partial)
                        if last_partial.as_ref()
                            != Some(&(partial.stable.clone(), partial.tentative.clone())) =>
                    {
                        last_partial = Some((partial.stable.clone(), partial.tentative.clone()));
                        Some(partial.clone())
                    }
                    _ => None,
                };
                let step = {
                    let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
                    if st.cancelled {
                        break;
                    }
                    let step = st.capture.push(&samples);
                    if let Some(partial) = &partial {
                        st.capture.note_partial(&partial.stable, &partial.tentative);
                        if !st.complete_requested
                            && !st.stop_phrase_hit
                            && let Some(phrase) = &run.stop_phrase
                            && st.phrase_detector.observe(
                                &partial.stable,
                                &partial.tentative,
                                phrase,
                            )
                        {
                            st.stop_phrase_hit = true;
                            st.stop_requested = true;
                            st.complete_requested = true;
                            run.cv.notify_all();
                        }
                    }
                    step
                };
                inner.emit(VoiceEvent::level(
                    step.levels.rms_db(),
                    step.levels.peak_db(),
                    Some(run.id.clone()),
                ));
                if step.speech_start {
                    inner.emit(VoiceEvent::speech_start(Some(run.id.clone())));
                }
                if step.silence {
                    inner.emit(VoiceEvent::silence(Some(run.id.clone())));
                }
                if let Some(partial) = partial_changed {
                    inner.emit(VoiceEvent::partial(
                        partial.stable,
                        partial.tentative,
                        Some(run.id.clone()),
                    ));
                }
            }
            AudioStreamEvent::StreamFailed(message) => {
                let (cancelled_now, stop_now) = {
                    let st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
                    (st.cancelled, st.stop_requested)
                };
                if stop_now || cancelled_now {
                    break;
                }
                match inner.input.start_with_config(&run.capture_config) {
                    Ok(reopened) => {
                        tracing::warn!(
                            error = %message,
                            "microphone stream failed; reopened the input"
                        );
                        stream = reopened;
                        last_delivery = Instant::now();
                    }
                    Err(error) => {
                        record_capture_error(
                            &inner,
                            &run,
                            "microphone-lost",
                            format!("{message}; could not reopen: {error}"),
                        );
                        break;
                    }
                }
            }
            AudioStreamEvent::Disconnected => {
                let (cancelled_now, stop_now) = {
                    let st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
                    (st.cancelled, st.stop_requested)
                };
                if stop_now || cancelled_now {
                    break;
                }
                match inner.input.start_with_config(&run.capture_config) {
                    Ok(reopened) => {
                        tracing::warn!("microphone disconnected; reopened the input");
                        stream = reopened;
                        last_delivery = Instant::now();
                    }
                    Err(error) => {
                        record_capture_error(
                            &inner,
                            &run,
                            "microphone-lost",
                            format!("microphone disconnected; could not reopen: {error}"),
                        );
                        break;
                    }
                }
            }
            AudioStreamEvent::Timeout => {
                let (cancelled_now, stop_now) = {
                    let st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
                    (st.cancelled, st.stop_requested)
                };
                if cancelled_now {
                    break;
                }
                if stop_now {
                    // Keep draining the release tail until the top-of-loop
                    // deadline expires; a 20 ms poll timeout must not end it.
                    continue;
                }
                if last_delivery.elapsed() >= STREAM_STALL_TIMEOUT {
                    match inner.input.start_with_config(&run.capture_config) {
                        Ok(reopened) => {
                            tracing::warn!(
                                "microphone stopped delivering audio; reopened the input"
                            );
                            stream = reopened;
                            last_delivery = Instant::now();
                        }
                        Err(error) => {
                            record_capture_error(
                                &inner,
                                &run,
                                "microphone-lost",
                                format!("microphone stopped delivering audio: {error}"),
                            );
                            break;
                        }
                    }
                }
            }
        }
    }
    finish_capture(&run, session);
}

fn record_capture_error(inner: &Inner, run: &Run, code: &str, message: String) {
    {
        let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
        if st.cancelled {
            return;
        }
        st.capture_error = Some(DictationError::new(code, message.clone()));
        // A failed capture cannot produce dictation: finish now so the slot is
        // released and clients receive error + idle instead of a hung session.
        st.stop_requested = true;
        st.complete_requested = true;
        run.cv.notify_all();
    }
    inner.emit(VoiceEvent::error(code, message, Some(run.id.clone())));
}

fn finish_capture(run: &Run, session: Option<Box<dyn TranscriptionSession>>) {
    let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
    if st.session.is_none() {
        st.session = session;
    }
    st.capture_done = true;
    run.cv.notify_all();
}

enum PendingOutcome {
    Ok {
        transcript: String,
        raw_transcript: String,
        duration_ms: u64,
        processing: Option<ProcessingObservation>,
        model: Option<String>,
        inference_ms: u64,
    },
    NoSpeech,
    Error {
        code: String,
        message: String,
        emit_error: bool,
    },
}

fn completion_worker(inner: Arc<Inner>, run: Arc<Run>) {
    let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
    loop {
        if st.cancelled {
            return;
        }
        if st.complete_requested && st.capture_done {
            break;
        }
        st = run.cv.wait(st).unwrap_or_else(|error| error.into_inner());
    }
    if st.cancelled {
        return;
    }
    let capture_error = st.capture_error.clone();
    let has_no_speech = st.capture.has_no_speech();
    let duration_ms = st.capture.duration_ms().min(MAX_DICTATION_DURATION_MS);
    let samples = st.capture.take_samples();
    let session = st.session.take();
    let stop_phrase_hit = st.stop_phrase_hit;
    let print_requested = st.print_requested;
    st.transcribing_started = capture_error.is_none();
    drop(st);

    if capture_error.is_none() {
        // Linearize the transcribing transition with cancel: either cancel wins
        // (no transcribing event) or this completion does (cancel's idle comes
        // after).
        let state = inner
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let active = state
            .active
            .as_ref()
            .is_some_and(|active| active.id == run.id);
        let cancelled = run
            .shared
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .cancelled;
        if !active || cancelled {
            return;
        }
        inner.emit_state(DictationState::Transcribing, Some(run.id.clone()));
    }

    let config = inner.config_snapshot();
    let request = &run.request;
    let pending = if let Some(error) = capture_error {
        PendingOutcome::Error {
            code: error.code,
            message: error.message,
            emit_error: false,
        }
    } else if has_no_speech {
        PendingOutcome::NoSpeech
    } else {
        let started = Instant::now();
        let streamed = session.and_then(|session| match session.finish(samples.clone()) {
            Ok(result) if !result.text.trim().is_empty() => Some(result),
            Ok(_) => None,
            Err(error) => {
                tracing::warn!(%error, "live dictation stream failed; transcribing the clip offline");
                None
            }
        });
        let transcribed = match streamed {
            Some(result) => Ok(result),
            None => inner
                .transcriber
                .transcribe(samples.clone(), &request.context),
        };
        let inference_ms = started.elapsed().as_millis() as u64;
        match transcribed {
            Err(message) => PendingOutcome::Error {
                code: "transcription-failed".into(),
                message,
                emit_error: true,
            },
            Ok(result) => {
                let mut raw_text = result.text;
                if stop_phrase_hit && let Some(phrase) = &run.stop_phrase {
                    raw_text = stop_phrase::strip_finished(raw_text, Some(phrase));
                }
                if raw_text.trim().is_empty() {
                    PendingOutcome::NoSpeech
                } else {
                    let (final_text, processing) = if request.raw {
                        (raw_text.clone(), None)
                    } else {
                        let processed = inner.processor.process(
                            &raw_text,
                            &request.context,
                            Source::Dictation,
                            &config,
                        );
                        (processed.text, processed.observation)
                    };
                    PendingOutcome::Ok {
                        transcript: final_text,
                        raw_transcript: raw_text,
                        duration_ms,
                        processing,
                        model: result.model,
                        inference_ms,
                    }
                }
            }
        }
    };

    // Finalize atomically under the controller state lock: cancellation and
    // history recording are linearized before any result/idle event or
    // outcome is published, and the slot is released before last_outcome is
    // visible to a later stop.
    let mut state = inner
        .state
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let active = state
        .active
        .as_ref()
        .is_some_and(|active| active.id == run.id);
    let cancelled = run
        .shared
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .cancelled;
    if !active || cancelled {
        return;
    }
    let mut emit_error = false;
    let outcome = match pending {
        PendingOutcome::Ok {
            transcript,
            raw_transcript,
            duration_ms,
            processing,
            model,
            inference_ms,
        } => {
            let kind = if print_requested {
                HistoryKind::Printed
            } else if run.request.raw {
                HistoryKind::Raw
            } else {
                HistoryKind::Dictation
            };
            let total_ms = run.started_at.elapsed().as_millis() as u64;
            let draft = HistoryDraft {
                kind,
                raw_text: raw_transcript.clone(),
                final_text: transcript.clone(),
                ocr_prompt: None,
                application: run.request.context.application.clone(),
                processing: processing.clone(),
                audio_ms: duration_ms,
                inference_ms,
                total_ms,
                model,
            };
            let entry_id = match inner.history.record(draft) {
                Ok(id) => id,
                Err(error) => {
                    tracing::warn!(%error, "could not record dictation history");
                    None
                }
            };
            DictationOutcome::Ok {
                transcript,
                raw_transcript,
                duration_ms,
                entry_id,
                processing,
            }
        }
        PendingOutcome::NoSpeech => DictationOutcome::NoSpeech,
        PendingOutcome::Error {
            code,
            message,
            emit_error: should_emit,
        } => {
            emit_error = should_emit;
            DictationOutcome::Error { code, message }
        }
    };
    match &outcome {
        DictationOutcome::Ok {
            transcript,
            raw_transcript,
            duration_ms,
            entry_id,
            processing,
        } => {
            inner.emit(VoiceEvent::result(
                Some(run.id.clone()),
                transcript.clone(),
                raw_transcript.clone(),
                *duration_ms,
                *entry_id,
                processing.clone(),
            ));
        }
        DictationOutcome::Error { code, message } if emit_error => {
            inner.emit(VoiceEvent::error(
                code.clone(),
                message.clone(),
                Some(run.id.clone()),
            ));
        }
        _ => {}
    }
    inner.emit_state(DictationState::Idle, Some(run.id.clone()));
    state.active = None;
    inner.slot.release(&run.id);
    state.last_outcome = Some((run.id.clone(), outcome.clone()));
    {
        let mut st = run.shared.lock().unwrap_or_else(|error| error.into_inner());
        if !st.cancelled {
            st.outcome = Some(outcome);
        }
        run.cv.notify_all();
    }
    drop(state);
}

impl fmt::Debug for DictationController {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("DictationController")
            .field("status", &self.status())
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::sync::mpsc::Receiver;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use super::*;
    use crate::audio::{
        AudioDevice, AudioError, AudioStream, AudioStreamEvent, CaptureConfig, CaptureInstant,
    };
    use crate::config::{AudioSettings, EngineConfig, TextReplacement};
    use crate::dictation::events::{DictationState, DictationStatus, VoiceEvent};
    use crate::dictation::processor::{Processed, Source};
    use crate::transcription::engine::{Command, Partial};

    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "omarchy-dive-controller-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn paths(&self) -> EnginePaths {
            EnginePaths {
                config: self.0.join("dive-voice.json"),
                data_dir: self.0.join("data"),
                models_dir: self.0.join("models"),
                legacy_hex_models_dir: self.0.join("hex-models"),
                history: self.0.join("data").join("history.json"),
                runtime_dir: self.0.join("run"),
                discovery: self.0.join("run").join("voice.json"),
                transforms_dir: self.0.join("transforms"),
            }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Default)]
    struct FakeShared {
        pending: VecDeque<AudioStreamEvent>,
        latest: Option<(u64, std::sync::mpsc::Sender<AudioStreamEvent>)>,
        next_stream_id: u64,
        delivered: usize,
        start_error: Option<AudioError>,
        start_calls: usize,
        drop_count: usize,
        configs: Vec<CaptureConfig>,
    }

    #[derive(Clone, Default)]
    struct FakeCapture {
        shared: Arc<Mutex<FakeShared>>,
    }

    impl FakeCapture {
        fn new() -> Self {
            Self::default()
        }

        fn failing(error: AudioError) -> Self {
            let capture = Self::new();
            capture.set_start_error(Some(error));
            capture
        }

        fn set_start_error(&self, error: Option<AudioError>) {
            self.shared.lock().unwrap().start_error = error;
        }

        fn push_event(&self, event: AudioStreamEvent) {
            let mut shared = self.shared.lock().unwrap();
            if let Some((id, sender)) = shared.latest.take() {
                match sender.send(event) {
                    Ok(()) => shared.latest = Some((id, sender)),
                    Err(error) => shared.pending.push_back(error.0),
                }
            } else {
                shared.pending.push_back(event);
            }
        }

        fn push_chunk(&self, samples: &[f32]) {
            self.push_event(AudioStreamEvent::Chunk {
                samples: samples.to_vec(),
                captured_through: CaptureInstant::now(),
            });
        }

        fn start_calls(&self) -> usize {
            self.shared.lock().unwrap().start_calls
        }

        fn drop_count(&self) -> usize {
            self.shared.lock().unwrap().drop_count
        }

        fn has_open_stream(&self) -> bool {
            self.shared.lock().unwrap().latest.is_some()
        }

        fn wait_open_stream(&self) -> bool {
            wait_for(|| self.has_open_stream(), Duration::from_millis(500))
        }

        fn delivered(&self) -> usize {
            self.shared.lock().unwrap().delivered
        }

        fn wait_delivered(&self, count: usize) -> bool {
            wait_for(|| self.delivered() >= count, Duration::from_millis(500))
        }

        fn configs(&self) -> Vec<CaptureConfig> {
            self.shared.lock().unwrap().configs.clone()
        }
    }

    struct FakeStream {
        id: u64,
        receiver: Receiver<AudioStreamEvent>,
        shared: Arc<Mutex<FakeShared>>,
    }

    impl AudioStream for FakeStream {
        fn recv_timeout(&mut self, timeout: Duration) -> AudioStreamEvent {
            match self.receiver.recv_timeout(timeout) {
                Ok(event) => {
                    self.shared.lock().unwrap().delivered += 1;
                    event
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => AudioStreamEvent::Timeout,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    AudioStreamEvent::Disconnected
                }
            }
        }
    }

    impl Drop for FakeStream {
        fn drop(&mut self) {
            let mut shared = self.shared.lock().unwrap();
            if shared.latest.as_ref().is_some_and(|(id, _)| *id == self.id) {
                shared.latest = None;
            }
            shared.drop_count += 1;
        }
    }

    impl AudioInput for FakeCapture {
        fn start(&self) -> Result<Box<dyn AudioStream>, AudioError> {
            self.start_with_config(&CaptureConfig::default())
        }

        fn start_with_config(
            &self,
            config: &CaptureConfig,
        ) -> Result<Box<dyn AudioStream>, AudioError> {
            let mut shared = self.shared.lock().unwrap();
            shared.start_calls += 1;
            shared.configs.push(config.clone());
            if let Some(error) = shared.start_error.clone() {
                return Err(error);
            }
            shared.next_stream_id += 1;
            let id = shared.next_stream_id;
            let (sender, receiver) = std::sync::mpsc::channel();
            let pending: Vec<_> = shared.pending.drain(..).collect();
            shared.latest = Some((id, sender.clone()));
            drop(shared);
            for event in pending {
                let _ = sender.send(event);
            }
            Ok(Box::new(FakeStream {
                id,
                receiver,
                shared: Arc::clone(&self.shared),
            }))
        }

        fn devices(&self) -> Vec<AudioDevice> {
            Vec::new()
        }
    }

    struct FakeTranscriberState {
        text: String,
        language: Option<String>,
        model: Option<String>,
        error: Option<String>,
        transcribe_calls: usize,
        prewarm_calls: usize,
        clips: Vec<Vec<f32>>,
        session_finish_text: Option<String>,
        session_finish_error: Option<String>,
        pending_partials: VecDeque<PartialTranscript>,
        latest_partial: Option<PartialTranscript>,
        sessions_started: usize,
        session_feeds: usize,
        session_finish_calls: usize,
    }

    #[derive(Clone)]
    struct FakeTranscriber {
        state: Arc<Mutex<FakeTranscriberState>>,
    }

    impl FakeTranscriber {
        fn new(text: impl Into<String>) -> Self {
            Self {
                state: Arc::new(Mutex::new(FakeTranscriberState {
                    text: text.into(),
                    language: Some("en".into()),
                    model: Some("parakeet".into()),
                    error: None,
                    transcribe_calls: 0,
                    prewarm_calls: 0,
                    clips: Vec::new(),
                    session_finish_text: None,
                    session_finish_error: None,
                    pending_partials: VecDeque::new(),
                    latest_partial: None,
                    sessions_started: 0,
                    session_feeds: 0,
                    session_finish_calls: 0,
                })),
            }
        }

        fn with_session(
            &self,
            finish_text: impl Into<String>,
            partials: impl IntoIterator<Item = (&'static str, &'static str)>,
        ) {
            let mut state = self.state.lock().unwrap();
            state.session_finish_text = Some(finish_text.into());
            state.pending_partials = partials
                .into_iter()
                .map(|(stable, tentative)| PartialTranscript {
                    stable: stable.into(),
                    tentative: tentative.into(),
                })
                .collect();
        }

        fn set_error(&self, error: Option<&str>) {
            self.state.lock().unwrap().error = error.map(str::to_owned);
        }

        fn transcribe_calls(&self) -> usize {
            self.state.lock().unwrap().transcribe_calls
        }

        fn prewarm_calls(&self) -> usize {
            self.state.lock().unwrap().prewarm_calls
        }

        fn clips(&self) -> Vec<Vec<f32>> {
            self.state.lock().unwrap().clips.clone()
        }

        fn session_finish_calls(&self) -> usize {
            self.state.lock().unwrap().session_finish_calls
        }

        fn session_feeds(&self) -> usize {
            self.state.lock().unwrap().session_feeds
        }
    }

    struct FakeSession {
        state: Arc<Mutex<FakeTranscriberState>>,
    }

    impl TranscriptionSession for FakeSession {
        fn feed(&mut self, samples: &[f32]) {
            let mut state = self.state.lock().unwrap();
            state.session_feeds += samples.len();
            if state.latest_partial.is_none() {
                state.latest_partial = state.pending_partials.pop_front();
            }
        }

        fn take_partial(&mut self) -> Option<PartialTranscript> {
            self.state.lock().unwrap().latest_partial.take()
        }

        fn finish(self: Box<Self>, _clip: Vec<f32>) -> Result<TranscriptionResult, String> {
            let mut state = self.state.lock().unwrap();
            state.session_finish_calls += 1;
            if let Some(error) = state.session_finish_error.clone() {
                return Err(error);
            }
            Ok(TranscriptionResult {
                text: state
                    .session_finish_text
                    .clone()
                    .unwrap_or_else(|| state.text.clone()),
                language: state.language.clone(),
                model: state.model.clone(),
            })
        }
    }

    impl Transcriber for FakeTranscriber {
        fn begin(&self, _context: &ContextSnapshot) -> Option<Box<dyn TranscriptionSession>> {
            let mut state = self.state.lock().unwrap();
            if state.session_finish_text.is_none() && state.pending_partials.is_empty() {
                return None;
            }
            state.sessions_started += 1;
            Some(Box::new(FakeSession {
                state: Arc::clone(&self.state),
            }))
        }

        fn transcribe(
            &self,
            clip: Vec<f32>,
            _context: &ContextSnapshot,
        ) -> Result<TranscriptionResult, String> {
            let mut state = self.state.lock().unwrap();
            state.transcribe_calls += 1;
            state.clips.push(clip);
            if let Some(error) = state.error.clone() {
                return Err(error);
            }
            Ok(TranscriptionResult {
                text: state.text.clone(),
                language: state.language.clone(),
                model: state.model.clone(),
            })
        }

        fn prewarm(&self) {
            self.state.lock().unwrap().prewarm_calls += 1;
        }
    }

    struct FakeProcessor {
        calls: Arc<AtomicUsize>,
        transform: Box<dyn Fn(&str) -> String + Send + Sync>,
    }

    impl FakeProcessor {
        fn prefix(prefix: &'static str) -> (Self, Arc<AtomicUsize>) {
            let calls = Arc::new(AtomicUsize::new(0));
            (
                Self {
                    calls: Arc::clone(&calls),
                    transform: Box::new(move |text| format!("{prefix}{text}")),
                },
                calls,
            )
        }
    }

    impl Processor for FakeProcessor {
        fn process(
            &self,
            raw_text: &str,
            _context: &ContextSnapshot,
            _source: Source,
            _config: &EngineConfig,
        ) -> Processed {
            self.calls.fetch_add(1, Ordering::AcqRel);
            Processed {
                text: (self.transform)(raw_text),
                nothing: false,
                observation: Some(ProcessingObservation {
                    profile: "Fake mode".into(),
                    latency_ms: 1,
                    model: None,
                    fallback: None,
                }),
                transformations: Vec::new(),
            }
        }
    }

    fn tone(ms: u64, amplitude: f32) -> Vec<f32> {
        let count = (16_000u64 * ms / 1_000) as usize;
        (0..count)
            .map(|index| {
                let phase = 2.0 * std::f32::consts::PI * 440.0 * index as f32 / 16_000.0;
                phase.sin() * amplitude
            })
            .collect()
    }

    fn quiet(ms: u64) -> Vec<f32> {
        vec![0.0; (16_000u64 * ms / 1_000) as usize]
    }

    fn controller(
        config: EngineConfig,
        capture: &FakeCapture,
        transcriber: &FakeTranscriber,
    ) -> (DictationController, TempDir) {
        let dir = TempDir::new();
        let controller =
            DictationController::new(dir.paths(), config, capture.clone(), transcriber.clone());
        (controller, dir)
    }

    fn controller_with_processor(
        config: EngineConfig,
        capture: &FakeCapture,
        transcriber: &FakeTranscriber,
        processor: FakeProcessor,
    ) -> (DictationController, TempDir) {
        let dir = TempDir::new();
        let controller =
            DictationController::new(dir.paths(), config, capture.clone(), transcriber.clone())
                .with_processor(processor);
        (controller, dir)
    }

    fn wait_for<F>(mut condition: F, timeout: Duration) -> bool
    where
        F: FnMut() -> bool,
    {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if condition() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        condition()
    }

    fn receive_until(
        receiver: &Receiver<VoiceEvent>,
        timeout: Duration,
        mut matches: impl FnMut(&VoiceEvent) -> bool,
    ) -> Vec<VoiceEvent> {
        let deadline = Instant::now() + timeout;
        let mut seen = Vec::new();
        loop {
            if seen.iter().any(&mut matches) {
                return seen;
            }
            let now = Instant::now();
            if now >= deadline {
                panic!("timed out waiting for event; saw {seen:?}");
            }
            match receiver.recv_timeout(deadline - now) {
                Ok(event) => seen.push(event),
                Err(error) => panic!("event channel ended before match: {error}; saw {seen:?}"),
            }
        }
    }

    fn busy_hold(controller: &DictationController) {
        assert!(controller.slot().is_busy());
    }

    #[test]
    fn start_stop_returns_processed_transcript_and_records_history() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello world");
        let (processor, processor_calls) = FakeProcessor::prefix("processed: ");
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        let events = controller.subscribe();
        let context = ContextSnapshot {
            application: Some("Zed".into()),
            window_title: Some("main.rs".into()),
            ..Default::default()
        };

        let started = controller
            .start(StartRequest::new().context(context.clone()))
            .unwrap();
        assert_eq!(started.id, "1");
        assert_eq!(started.state, "listening");
        assert_eq!(
            controller.status(),
            DictationStatus {
                state: DictationState::Listening,
                id: Some("1".into())
            }
        );
        busy_hold(&controller);
        assert_eq!(transcriber.prewarm_calls(), 1);

        capture.push_chunk(&tone(500, 0.25));
        assert!(capture.wait_delivered(1));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            raw_transcript,
            duration_ms,
            entry_id,
            processing,
        } = outcome
        else {
            panic!("expected ok outcome, got {outcome:?}");
        };
        assert_eq!(transcript, "processed: hello world");
        assert_eq!(raw_transcript, "hello world");
        assert_eq!(duration_ms, 500);
        assert_eq!(processor_calls.load(Ordering::Acquire), 1);
        assert_eq!(transcriber.transcribe_calls(), 1);
        assert_eq!(processing.as_ref().unwrap().profile, "Fake mode");
        let entry_id = entry_id.expect("history entry id");
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());

        let entries = controller.history().search("");
        assert_eq!(entries.len(), 1);
        let entry = &entries[0];
        assert_eq!(entry.id, entry_id);
        assert_eq!(entry.kind, HistoryKind::Dictation);
        assert_eq!(entry.raw_text, "hello world");
        assert_eq!(entry.final_text, "processed: hello world");
        assert_eq!(entry.application.as_deref(), Some("Zed"));
        assert_eq!(entry.audio_ms, 500);
        assert_eq!(entry.processing.as_ref().unwrap().profile, "Fake mode");

        let seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(
                event,
                VoiceEvent::State {
                    state: DictationState::Idle,
                    ..
                }
            )
        });
        let listening = seen
            .iter()
            .find(|event| {
                matches!(
                    event,
                    VoiceEvent::State {
                        state: DictationState::Listening,
                        ..
                    }
                )
            })
            .unwrap();
        assert_eq!(listening.id(), Some("1"));
        assert!(
            seen.iter()
                .any(|event| matches!(event, VoiceEvent::Level { .. }) && event.id() == Some("1"))
        );
        assert!(seen.iter().any(|event| matches!(
            event,
            VoiceEvent::State {
                state: DictationState::Transcribing,
                ..
            }
        )));
        let result = seen
            .iter()
            .find(|event| matches!(event, VoiceEvent::Result { .. }))
            .unwrap();
        assert_eq!(result.id(), Some("1"));
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(json["transcript"], "processed: hello world");
        assert_eq!(json["rawTranscript"], "hello world");
        assert_eq!(json["durationMs"], 500);
        assert_eq!(json["entryId"], entry_id);
        assert!(
            seen.iter().all(|event| event.id() == Some("1")),
            "every event carries the active dictation id: {seen:?}"
        );
    }

    #[test]
    fn raw_skips_processor_and_records_raw_history() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("raw words");
        let (processor, processor_calls) = FakeProcessor::prefix("processed: ");
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        let started = controller.start(StartRequest::new().raw(true)).unwrap();
        assert_eq!(started.id, "1");
        capture.push_chunk(&tone(250, 0.25));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            raw_transcript,
            processing,
            entry_id,
            ..
        } = outcome
        else {
            panic!("expected ok, got {outcome:?}");
        };
        assert_eq!(transcript, "raw words");
        assert_eq!(raw_transcript, "raw words");
        assert!(processing.is_none());
        assert_eq!(processor_calls.load(Ordering::Acquire), 0);
        assert!(entry_id.is_some());
        let entries = controller.history().search("");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, HistoryKind::Raw);
        assert_eq!(entries[0].final_text, "raw words");
        assert!(entries[0].processing.is_none());
    }

    #[test]
    fn printed_dictation_records_printed_kind() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("printed words");
        let (processor, _) = FakeProcessor::prefix("processed: ");
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        controller.start(StartRequest::new().print(true)).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        assert!(matches!(outcome, DictationOutcome::Ok { .. }));
        let entries = controller.history().search("");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, HistoryKind::Printed);
        assert_eq!(entries[0].final_text, "processed: printed words");
    }

    #[test]
    fn stop_with_print_marks_active_history_entry_printed() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("stopped words");
        let (processor, _) = FakeProcessor::prefix("processed: ");
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        let outcome = controller
            .stop_with_print(Duration::from_secs(2), true)
            .unwrap();
        assert!(matches!(outcome, DictationOutcome::Ok { .. }));
        let entries = controller.history().search("");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, HistoryKind::Printed);
    }

    #[test]
    fn default_processor_applies_global_replacements_offline() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello there");
        let mut config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        config
            .dictation_processing
            .default_mode
            .replacements
            .push(TextReplacement {
                matched_phrase: "hello".into(),
                output: "hi".into(),
            });
        let (controller, _dir) = controller(config, &capture, &transcriber);
        controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            raw_transcript,
            ..
        } = outcome
        else {
            panic!("expected ok, got {outcome:?}");
        };
        assert_eq!(raw_transcript, "hello there");
        assert_eq!(transcript, "hi there");
        assert_eq!(transcriber.transcribe_calls(), 1);
        assert_eq!(transcriber.clips()[0].len(), 4_000);
    }

    #[test]
    fn near_silent_and_digital_silence_return_no_speech_without_history_or_result_events() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("should not be used");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let events = controller.subscribe();

        // Digital silence: all zeros.
        let started = controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&quiet(500));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        assert_eq!(outcome, DictationOutcome::NoSpeech);
        assert_eq!(transcriber.transcribe_calls(), 0);
        assert!(controller.history().search("").is_empty());
        assert_eq!(controller.status().state, DictationState::Idle);
        let seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(
                event,
                VoiceEvent::State {
                    state: DictationState::Idle,
                    ..
                }
            )
        });
        assert!(
            !seen
                .iter()
                .any(|event| matches!(event, VoiceEvent::Result { .. } | VoiceEvent::Error { .. })),
            "no inconsistent result/error event: {seen:?}"
        );
        assert!(
            seen.iter()
                .all(|event| event.id() == Some(started.id.as_str()) || event.id().is_none())
        );

        // Near-silent quiet tone (-60 dBFS) below the level gate.
        let quiet_tone: Vec<f32> = (0..8_000)
            .map(|index| if index % 2 == 0 { 0.001 } else { -0.001 })
            .collect();
        let second = controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&quiet_tone);
        assert_eq!(
            controller.stop(Duration::from_secs(2)).unwrap(),
            DictationOutcome::NoSpeech
        );
        assert_eq!(transcriber.transcribe_calls(), 0);
        assert!(
            transcriber.clips().is_empty(),
            "neither near-silent clip reached the transcriber"
        );
        assert!(controller.history().search("").is_empty());
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());
        let second_seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(
                event,
                VoiceEvent::State {
                    state: DictationState::Idle,
                    ..
                }
            ) && event.id() == Some(second.id.as_str())
        });
        assert!(
            !second_seen
                .iter()
                .any(|event| matches!(event, VoiceEvent::Result { .. } | VoiceEvent::Error { .. })),
            "no inconsistent result/error event for near-silence: {second_seen:?}"
        );
        assert!(
            second_seen
                .iter()
                .all(|event| event.id() == Some(second.id.as_str()) || event.id().is_none())
        );
    }

    #[test]
    fn cancel_discards_audio_history_and_frees_the_slot() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let started = controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        assert!(capture.wait_delivered(1));
        controller.cancel();
        assert_eq!(controller.status().state, DictationState::Idle);
        assert_eq!(controller.status().id, None);
        assert!(!controller.slot().is_busy());
        assert!(controller.history().search("").is_empty());
        assert_eq!(transcriber.transcribe_calls(), 0);
        let error = controller.stop(Duration::from_secs(1)).unwrap_err();
        assert_eq!(error.code, "no-active-dictation");

        // A new dictation after cancel works and is the only one recorded.
        assert!(wait_for(
            || capture.drop_count() >= 1,
            Duration::from_millis(500)
        ));
        let next = controller.start(StartRequest::new()).unwrap();
        assert_ne!(next.id, started.id);
        assert!(capture.wait_open_stream());
        capture.push_chunk(&tone(250, 0.25));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        assert!(matches!(outcome, DictationOutcome::Ok { .. }));
        assert_eq!(controller.history().search("").len(), 1);
    }

    #[test]
    fn second_start_while_active_returns_dictation_busy() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let first = controller.start(StartRequest::new()).unwrap();
        let busy = controller.start(StartRequest::new()).unwrap_err();
        assert_eq!(busy.code, "dictation-busy");
        assert_eq!(
            controller.slot().holder().as_deref(),
            Some(first.id.as_str())
        );

        // A pushed-audio dictation holding the shared slot blocks mic start.
        controller.cancel();
        let slot = controller.slot();
        assert!(slot.try_acquire("pushed-1"));
        let busy = controller.start(StartRequest::new()).unwrap_err();
        assert_eq!(busy.code, "dictation-busy");
        assert!(slot.release("pushed-1"));
        let started = controller.start(StartRequest::new()).unwrap();
        assert_eq!(started.state, DictationState::Listening);
        controller.cancel();
    }

    #[test]
    fn silence_event_is_emitted_once_after_speech_but_never_auto_stops_or_records() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("spoken words");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let events = controller.subscribe();
        let auto_stop = SilenceAutoStop {
            enabled: true,
            silence_ms: 100,
            ..SilenceAutoStop::dive_defaults()
        };
        let started = controller
            .start(StartRequest::new().auto_stop(auto_stop))
            .unwrap();

        // Leading silence never emits speech-start or silence.
        capture.push_chunk(&quiet(300));
        std::thread::sleep(Duration::from_millis(30));
        // Two loud frames (100 ms) emit speech-start once.
        capture.push_chunk(&tone(100, 0.25));
        // 100 ms quiet emits silence once; more quiet never re-emits it.
        capture.push_chunk(&quiet(300));

        let seen = receive_until(&events, Duration::from_millis(1000), |event| {
            matches!(event, VoiceEvent::Silence { .. })
        });
        let speech_starts = seen
            .iter()
            .filter(|event| matches!(event, VoiceEvent::SpeechStart { .. }))
            .count();
        assert_eq!(speech_starts, 1, "speech-start once: {seen:?}");
        let silences = seen
            .iter()
            .filter(|event| matches!(event, VoiceEvent::Silence { .. }))
            .count();
        assert_eq!(silences, 1, "silence once: {seen:?}");
        assert!(
            seen.iter()
                .filter(|event| matches!(
                    event,
                    VoiceEvent::SpeechStart { .. } | VoiceEvent::Silence { .. }
                ))
                .all(|event| event.id() == Some(started.id.as_str()))
        );

        // The silence event did not stop, transcribe, or record anything.
        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(
            controller.status(),
            DictationStatus {
                state: DictationState::Listening,
                id: Some(started.id.clone())
            }
        );
        assert_eq!(transcriber.transcribe_calls(), 0);
        assert!(controller.history().search("").is_empty());

        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok { transcript, .. } = outcome else {
            panic!("expected ok after client stop, got {outcome:?}");
        };
        assert_eq!(transcript, "spoken words");
        assert_eq!(controller.history().search("").len(), 1);
    }

    #[test]
    fn partial_events_are_tagged_and_live_session_finish_is_used() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("offline fallback");
        transcriber.with_session("hello partial", [("hello", "wor")]);
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let (controller, _dir) = controller(config, &capture, &transcriber);
        let events = controller.subscribe();
        let started = controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(200, 0.25));
        let seen = receive_until(&events, Duration::from_millis(1000), |event| {
            matches!(event, VoiceEvent::Partial { .. })
        });
        let partial = seen
            .iter()
            .find(|event| matches!(event, VoiceEvent::Partial { .. }))
            .unwrap();
        assert_eq!(partial.id(), Some(started.id.as_str()));
        let json = serde_json::to_value(partial).unwrap();
        assert_eq!(json["type"], "partial");
        assert_eq!(json["stable"], "hello");
        assert_eq!(json["tentative"], "wor");
        assert!(transcriber.session_feeds() >= 3_200);

        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            raw_transcript,
            ..
        } = outcome
        else {
            panic!("expected ok, got {outcome:?}");
        };
        assert_eq!(raw_transcript, "hello partial");
        assert_eq!(transcript, "hello partial");
        assert_eq!(transcriber.session_finish_calls(), 1);
        assert_eq!(transcriber.transcribe_calls(), 0, "stream finish succeeded");
    }

    #[test]
    fn stop_phrase_partial_auto_completes_and_strips_phrase() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("unused");
        transcriber.with_session(
            "we ship friday. stop dictation.",
            [("we ship friday. stop dictation.", "")],
        );
        let mut config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        config.labs.stop_phrase = true;
        config.labs.stop_phrase_text = "stop dictation".into();
        let (processor, _calls) = FakeProcessor::prefix("processed: ");
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        let events = controller.subscribe();
        let started = controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(500, 0.25));

        // The phrase triggers the controller's completion path on its own.
        assert!(wait_for(
            || controller.status().state == DictationState::Idle && !controller.slot().is_busy(),
            Duration::from_secs(2)
        ));
        let seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(
                event,
                VoiceEvent::State {
                    state: DictationState::Idle,
                    ..
                }
            )
        });
        assert!(
            seen.iter()
                .all(|event| event.id() == Some(started.id.as_str()))
        );
        assert!(
            seen.iter()
                .any(|event| matches!(event, VoiceEvent::Result { .. }))
        );
        assert_eq!(transcriber.session_finish_calls(), 1);

        // The outcome is still retrievable through stop, with the phrase
        // stripped before processing.
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            raw_transcript,
            ..
        } = outcome
        else {
            panic!("expected ok, got {outcome:?}");
        };
        assert_eq!(raw_transcript, "we ship friday.");
        assert_eq!(transcript, "processed: we ship friday.");
        assert_eq!(controller.history().search("").len(), 1);
    }

    #[test]
    fn stop_phrase_does_not_fire_when_lab_is_off() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("unused");
        transcriber.with_session(
            "we ship friday. stop dictation.",
            [("we ship friday. stop dictation.", "")],
        );
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let calls = Arc::new(AtomicUsize::new(0));
        let processor = FakeProcessor {
            calls,
            transform: Box::new(|text| text.to_owned()),
        };
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        let started = controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(500, 0.25));
        assert!(capture.wait_delivered(1));
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(
            controller.status(),
            DictationStatus {
                state: DictationState::Listening,
                id: Some(started.id.clone())
            }
        );
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            raw_transcript,
            ..
        } = outcome
        else {
            panic!("expected ok, got {outcome:?}");
        };
        assert_eq!(raw_transcript, "we ship friday. stop dictation.");
        assert_eq!(transcript, "we ship friday. stop dictation.");
    }

    #[test]
    fn microphone_open_failure_finalizes_with_error_idle_and_releases_slot() {
        let capture = FakeCapture::failing(AudioError::NoDevice);
        let transcriber = FakeTranscriber::new("unused");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let events = controller.subscribe();
        let started = controller.start(StartRequest::new()).unwrap();
        // The controller must finish on its own instead of leaving capture hung
        // and the slot busy until someone stops or cancels it.
        assert!(wait_for(
            || controller.status().state == DictationState::Idle && !controller.slot().is_busy(),
            Duration::from_secs(2)
        ));
        let seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(
                event,
                VoiceEvent::State {
                    state: DictationState::Idle,
                    ..
                }
            )
        });
        let error = seen
            .iter()
            .find(|event| matches!(event, VoiceEvent::Error { .. }))
            .unwrap();
        assert_eq!(error.id(), Some(started.id.as_str()));
        let json = serde_json::to_value(error).unwrap();
        assert_eq!(json["type"], "error");
        assert_eq!(json["code"], "microphone-unavailable");
        assert!(
            seen.iter()
                .all(|event| event.id() == Some(started.id.as_str())),
            "every event is tagged with the failed dictation id: {seen:?}"
        );
        assert!(
            !seen
                .iter()
                .any(|event| matches!(event, VoiceEvent::Result { .. }))
        );
        assert!(
            !seen.iter().any(|event| matches!(
                event,
                VoiceEvent::State {
                    state: DictationState::Transcribing,
                    ..
                }
            )),
            "capture failure does not enter transcribing: {seen:?}"
        );
        // The failed outcome is cached and returned by stop, without double error events.
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Error { code, message } = outcome else {
            panic!("expected error, got {outcome:?}");
        };
        assert_eq!(code, "microphone-unavailable");
        assert!(message.contains("no microphone"), "{message}");
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());
        assert!(controller.history().search("").is_empty());
        let errors = seen
            .iter()
            .filter(|event| matches!(event, VoiceEvent::Error { .. }))
            .count();
        assert_eq!(errors, 1);
    }

    #[test]
    fn stream_failure_reopens_input_and_continues_capture() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("recovered speech");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        capture.push_event(AudioStreamEvent::StreamFailed("device glitch".into()));
        assert!(wait_for(
            || capture.start_calls() >= 2 && capture.has_open_stream(),
            Duration::from_millis(500)
        ));
        capture.push_chunk(&tone(250, 0.25));
        assert!(capture.wait_delivered(3));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            duration_ms,
            ..
        } = outcome
        else {
            panic!("expected ok, got {outcome:?}");
        };
        assert_eq!(transcript, "recovered speech");
        assert_eq!(duration_ms, 500);
        assert!(
            capture.start_calls() >= 2,
            "the input reopened after failure"
        );
        assert!(capture.drop_count() >= 1, "old stream was dropped");
    }

    #[test]
    fn microphone_loss_without_reopen_returns_microphone_lost() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("unused");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let events = controller.subscribe();
        let started = controller.start(StartRequest::new()).unwrap();
        // Wait until the capture stream is open before failing it.
        assert!(capture.wait_open_stream());
        capture.set_start_error(Some(AudioError::Open("unplugged".into())));
        capture.push_event(AudioStreamEvent::StreamFailed("device gone".into()));
        let seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(event, VoiceEvent::Error { .. })
        });
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Error { code, message } = outcome else {
            panic!("expected error, got {outcome:?}");
        };
        assert_eq!(code, "microphone-lost");
        assert!(message.contains("device gone"), "{message}");
        let errors: Vec<_> = seen
            .iter()
            .filter(|event| matches!(event, VoiceEvent::Error { .. }))
            .collect();
        assert_eq!(errors.len(), 1, "capture error is emitted once: {errors:?}");
        assert_eq!(errors[0].id(), Some(started.id.as_str()));
        assert_eq!(controller.status().state, DictationState::Idle);
    }

    #[test]
    fn transcription_error_returns_error_outcome_and_error_event() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("unused");
        transcriber.set_error(Some("model failed"));
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let events = controller.subscribe();
        let started = controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Error { code, message } = outcome else {
            panic!("expected error, got {outcome:?}");
        };
        assert_eq!(code, "transcription-failed");
        assert!(message.contains("model failed"));
        assert!(controller.history().search("").is_empty());
        let seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(event, VoiceEvent::Error { .. })
        });
        let error = seen
            .iter()
            .find(|event| matches!(event, VoiceEvent::Error { .. }))
            .unwrap();
        assert_eq!(error.id(), Some(started.id.as_str()));
        assert_eq!(controller.status().state, DictationState::Idle);
    }

    #[test]
    fn stop_without_active_dictation_is_refused() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("unused");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let error = controller.stop(Duration::from_secs(1)).unwrap_err();
        assert_eq!(error.code, "no-active-dictation");
        assert_eq!(controller.status().state, DictationState::Idle);
        assert_eq!(controller.status().id, None);
    }

    #[test]
    fn start_waits_serially_and_slot_is_released_after_each_outcome() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let first = controller.start(StartRequest::new()).unwrap();
        assert_eq!(
            controller.slot().holder().as_deref(),
            Some(first.id.as_str())
        );
        assert_eq!(
            controller.status(),
            DictationStatus {
                state: DictationState::Listening,
                id: Some(first.id.clone())
            }
        );
        capture.push_chunk(&tone(250, 0.25));
        assert!(capture.wait_delivered(1));
        let first_outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            raw_transcript,
            duration_ms,
            entry_id,
            ..
        } = first_outcome
        else {
            panic!("expected ok, got {first_outcome:?}");
        };
        assert_eq!(raw_transcript, "hello");
        assert_eq!(duration_ms, 250);
        assert!(entry_id.is_some());
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());
        assert_eq!(controller.history().search("").len(), 1);

        let second = controller.start(StartRequest::new()).unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(
            controller.slot().holder().as_deref(),
            Some(second.id.as_str())
        );
        capture.push_chunk(&tone(250, 0.25));
        assert!(capture.wait_delivered(2));
        let second_outcome = controller.stop(Duration::from_secs(2)).unwrap();
        let DictationOutcome::Ok {
            raw_transcript,
            entry_id,
            ..
        } = second_outcome
        else {
            panic!("expected ok, got {second_outcome:?}");
        };
        assert_eq!(raw_transcript, "hello");
        assert!(entry_id.is_some());
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());
        let history = controller.history().search("");
        assert_eq!(history.len(), 2);
        assert!(history.iter().all(|entry| entry.final_text == "hello"));
        assert_ne!(history[0].id, history[1].id);
    }

    #[test]
    fn cancelled_during_start_is_discarded_without_events_or_history() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let events = controller.subscribe();
        let started = controller.start(StartRequest::new()).unwrap();
        controller.cancel();
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());
        // Let any in-flight open from the cancelled run settle before
        // starting the next dictation; the cancelled worker may never open.
        std::thread::sleep(Duration::from_millis(50));
        let starts_before = capture.start_calls();
        let next = controller.start(StartRequest::new()).unwrap();
        assert_ne!(started.id, next.id);
        assert!(wait_for(
            || capture.start_calls() > starts_before && capture.has_open_stream(),
            Duration::from_millis(500)
        ));
        capture.push_chunk(&tone(250, 0.25));
        let outcome = controller.stop(Duration::from_secs(2)).unwrap();
        assert!(matches!(outcome, DictationOutcome::Ok { .. }));
        assert_eq!(controller.history().search("").len(), 1);
        let next_id = next.id.clone();
        let seen = receive_until(&events, Duration::from_millis(500), |event| {
            matches!(
                event,
                VoiceEvent::State {
                    state: DictationState::Idle,
                    ..
                }
            ) && event.id() == Some(next_id.as_str())
        });
        assert!(
            seen.iter()
                .any(|event| event.id() == Some(next_id.as_str()))
        );
    }

    #[test]
    fn already_cancelled_capture_worker_emits_nothing_after_cancel() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        let events = controller.subscribe();
        let _started = controller.start(StartRequest::new()).unwrap();
        controller.cancel();
        std::thread::sleep(Duration::from_millis(50));
        while let Ok(event) = events.try_recv() {
            assert!(
                !matches!(event, VoiceEvent::Result { .. } | VoiceEvent::Error { .. }),
                "cancelled dictation must not emit outcome events: {event:?}"
            );
        }
        assert!(controller.history().search("").is_empty());
        assert_eq!(transcriber.transcribe_calls(), 0);
    }

    #[test]
    fn release_tail_keeps_trailing_chunks_across_stop_poll_timeouts() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("tail kept");
        let (controller, _dir) = controller(EngineConfig::default(), &capture, &transcriber);
        controller.start(StartRequest::new()).unwrap();
        assert!(capture.wait_open_stream());
        capture.push_chunk(&tone(200, 0.25));
        assert!(capture.wait_delivered(1));

        let stopping = controller.clone();
        let stop_thread = std::thread::spawn(move || stopping.stop(Duration::from_secs(3)));
        // Several 20 ms capture poll timeouts elapse while stopping before the
        // trailing chunk arrives (within the 120 ms release tail).
        std::thread::sleep(Duration::from_millis(55));
        capture.push_chunk(&tone(200, 0.25));
        let outcome = stop_thread.join().unwrap().unwrap();
        let DictationOutcome::Ok {
            transcript,
            duration_ms,
            ..
        } = outcome
        else {
            panic!("expected ok, got {outcome:?}");
        };
        assert_eq!(transcript, "tail kept");
        assert_eq!(
            duration_ms, 400,
            "the trailing chunk after poll timeouts stayed in the clip"
        );
    }

    #[test]
    fn cached_stop_phrase_outcome_does_not_release_a_nested_slot_holder() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("unused");
        transcriber.with_session("ship it stop dictation.", [("ship it stop dictation.", "")]);
        let config = EngineConfig {
            clean_up_what_i_say: false,
            labs: crate::config::LabsSettings {
                stop_phrase: true,
                stop_phrase_text: "stop dictation".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let calls = Arc::new(AtomicUsize::new(0));
        let processor = FakeProcessor {
            calls,
            transform: Box::new(|text| text.to_owned()),
        };
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        let started = controller.start(StartRequest::new()).unwrap();
        assert_eq!(started.id, "1");
        capture.push_chunk(&tone(250, 0.25));
        assert!(wait_for(
            || controller.status().state == DictationState::Idle && !controller.slot().is_busy(),
            Duration::from_secs(2)
        ));
        // A pushed-audio dictation reuses the same id while holding the slot.
        let slot = controller.slot();
        assert!(slot.try_acquire(&started.id));
        let outcome = controller.stop(Duration::from_secs(1)).unwrap();
        let DictationOutcome::Ok {
            transcript,
            raw_transcript,
            ..
        } = outcome
        else {
            panic!("expected cached ok outcome, got {outcome:?}");
        };
        assert_eq!(raw_transcript, "ship it");
        assert_eq!(transcript, "ship it");
        assert_eq!(
            slot.holder().as_deref(),
            Some(started.id.as_str()),
            "collecting the cached mic outcome must not release the pushed holder"
        );
        assert!(slot.is_busy());
        assert!(slot.release(&started.id));
    }

    #[test]
    fn cancel_clears_cached_stop_phrase_outcome() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("unused");
        transcriber.with_session("ship it stop dictation.", [("ship it stop dictation.", "")]);
        let config = EngineConfig {
            clean_up_what_i_say: false,
            labs: crate::config::LabsSettings {
                stop_phrase: true,
                stop_phrase_text: "stop dictation".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let calls = Arc::new(AtomicUsize::new(0));
        let processor = FakeProcessor {
            calls,
            transform: Box::new(|text| text.to_owned()),
        };
        let (controller, _dir) =
            controller_with_processor(config, &capture, &transcriber, processor);
        controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        assert!(wait_for(
            || controller.status().state == DictationState::Idle && !controller.slot().is_busy(),
            Duration::from_secs(2)
        ));
        controller.cancel();
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());
        let error = controller.stop(Duration::from_secs(1)).unwrap_err();
        assert_eq!(error.code, "no-active-dictation");
    }

    #[test]
    fn set_config_re_resolves_audio_capture_settings_on_next_start() {
        let capture = FakeCapture::new();
        let transcriber = FakeTranscriber::new("hello");
        let first_config = EngineConfig {
            audio: AudioSettings {
                microphone: Some("Mic A".into()),
                avoid_bluetooth_microphone: true,
                release_microphone_while_idle: false,
            },
            clean_up_what_i_say: false,
            ..Default::default()
        };
        let (controller, _dir) = controller(first_config, &capture, &transcriber);
        controller.start(StartRequest::new()).unwrap();
        assert!(capture.wait_open_stream());
        controller.cancel();
        assert!(wait_for(
            || capture.drop_count() >= 1,
            Duration::from_millis(500)
        ));

        let second_config = EngineConfig {
            audio: AudioSettings {
                microphone: Some("Mic B".into()),
                avoid_bluetooth_microphone: false,
                release_microphone_while_idle: false,
            },
            clean_up_what_i_say: false,
            ..Default::default()
        };
        controller.set_config(second_config);
        let starts_before = capture.start_calls();
        controller.start(StartRequest::new()).unwrap();
        assert!(wait_for(
            || capture.start_calls() > starts_before && capture.has_open_stream(),
            Duration::from_millis(500)
        ));
        controller.cancel();

        let configs = capture.configs();
        assert_eq!(configs.len(), 2);
        assert_eq!(configs[0].microphone.as_deref(), Some("Mic A"));
        assert!(configs[0].avoid_bluetooth_microphone);
        assert_eq!(configs[1].microphone.as_deref(), Some("Mic B"));
        assert!(!configs[1].avoid_bluetooth_microphone);
    }

    #[test]
    fn from_paths_enables_live_text_and_with_engine_starts() {
        let dir = TempDir::new();
        let config = EngineConfig::default();
        let transcriber = EngineTranscriber::from_paths(&dir.paths(), &config).unwrap();
        assert!(transcriber.live_text_enabled());
        let controller = DictationController::with_engine(dir.paths(), config).unwrap();
        assert_eq!(controller.status().state, DictationState::Idle);
        assert_eq!(controller.status().id, None);
    }

    #[test]
    fn engine_transcriber_publishes_live_text_partials_through_session() {
        let (engine, commands) = TranscriptionEngine::for_test();
        let transcriber = EngineTranscriber::from_engine(engine);
        assert!(transcriber.live_text_enabled());
        let mut session = transcriber
            .begin(&ContextSnapshot::default())
            .expect("live stream opens");
        let Command::Begin { partials, .. } = commands.try_recv().expect("begin command") else {
            panic!("expected begin command");
        };
        let partials = partials.expect("live text partials were enabled");
        assert!(partials.publish(Partial {
            stable: "hel".into(),
            tentative: "lo".into(),
        }));
        let partial = session.take_partial().expect("partial was published");
        assert_eq!(partial.stable, "hel");
        assert_eq!(partial.tentative, "lo");
    }

    struct BlockingTranscriber {
        entered: std::sync::mpsc::Sender<()>,
        release: Arc<(Mutex<bool>, std::sync::Condvar)>,
        text: String,
    }

    impl Transcriber for BlockingTranscriber {
        fn transcribe(
            &self,
            _clip: Vec<f32>,
            _context: &ContextSnapshot,
        ) -> Result<TranscriptionResult, String> {
            let _ = self.entered.send(());
            let (lock, cv) = &*self.release;
            let mut released = lock.lock().unwrap();
            while !*released {
                released = cv.wait(released).unwrap();
            }
            Ok(TranscriptionResult {
                text: self.text.clone(),
                language: Some("en".into()),
                model: None,
            })
        }
    }

    #[test]
    fn cancel_during_transcription_discards_history_and_result_events() {
        let capture = FakeCapture::new();
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let release = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let transcriber = BlockingTranscriber {
            entered: entered_tx,
            release: Arc::clone(&release),
            text: "late result".into(),
        };
        let dir = TempDir::new();
        let controller = DictationController::new(
            dir.paths(),
            EngineConfig::default(),
            capture.clone(),
            transcriber,
        );
        let events = controller.subscribe();
        controller.start(StartRequest::new()).unwrap();
        capture.push_chunk(&tone(250, 0.25));
        assert!(capture.wait_delivered(1));

        let stopping = controller.clone();
        let stop_thread = std::thread::spawn(move || stopping.stop(Duration::from_secs(3)));
        entered_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("transcription started");
        controller.cancel();
        {
            let (lock, cv) = &*release;
            *lock.lock().unwrap() = true;
            cv.notify_all();
        }
        let stop_result = stop_thread.join().unwrap();
        assert!(
            matches!(&stop_result, Err(error) if error.code == "cancelled"),
            "stop racing cancel returns cancelled: {stop_result:?}"
        );
        std::thread::sleep(Duration::from_millis(50));

        assert!(controller.history().search("").is_empty());
        assert_eq!(controller.status().state, DictationState::Idle);
        assert!(!controller.slot().is_busy());
        let drained: Vec<_> = std::iter::from_fn(|| events.try_recv().ok()).collect();
        assert!(
            !drained
                .iter()
                .any(|event| matches!(event, VoiceEvent::Result { .. } | VoiceEvent::Error { .. })),
            "a cancelled completion emits no result/error: {drained:?}"
        );
        let idle_events = drained
            .iter()
            .filter(|event| {
                matches!(
                    event,
                    VoiceEvent::State {
                        state: DictationState::Idle,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(
            idle_events, 1,
            "only cancel emits the idle state: {drained:?}"
        );
    }
}
