//! External pushed-audio dictations (`/dictations`), sharing the controller's
//! single `DictationSlot`: one active dictation across microphone
//! `/dictation/*` and pushed `/dictations`. The client pushes 16 kHz mono
//! f32le (or WAV) audio; levels and live partials stream as SSE, and `finish`
//! returns a raw transcript (no output processing).

use std::collections::VecDeque;
use std::io::Cursor;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::json;

use crate::audio::measure_levels;
use crate::config::TranscriptionSelection;
use crate::dictation::controller::{DictationSlot, TranscriptionSession};
use crate::transcription::service::{AudioClip, AudioError};
use crate::transcription::stream::SampleFormat;
use crate::transcription::transcript::TimestampLevel;

use super::auth::constant_time_eq;
use super::discovery::generate_token;
use super::http::{
    BodyReadError, HttpRequest, HttpResponse, body_read_response, read_body_bounded,
    write_keep_alive, write_sse, write_sse_headers, write_stream_headers,
};
use super::transcriptions::TranscribeError;
use super::{KEEP_ALIVE, RequestAction, Streaming};

const MAX_SOURCE_BYTES: usize = 128;
const MAX_CREATE_BYTES: usize = 1024;
const MAX_PUSH_AUDIO_BYTES: usize = 256 * 1024;
const AUDIO_TIMEOUT: Duration = Duration::from_secs(5);
const SAMPLE_RATE: usize = 16_000;
const MAX_DICTATION_SAMPLES: usize = 30 * 60 * SAMPLE_RATE;
/// Per-dictation level/partials/audio backlog; a slow SSE client drops
/// newest observations rather than growing memory for the whole dictation.
const OBSERVATION_QUEUE: usize = 8;

/// Creates live transcription sessions for pushed dictations that ask for
/// partials. Production wires the shared engine; tests substitute a fake.
pub type DictationSessionFactory =
    Arc<dyn Fn() -> Option<Box<dyn TranscriptionSession>> + Send + Sync>;

struct Observations<T> {
    pending: VecDeque<T>,
    sender: Option<SyncSender<T>>,
    taken: bool,
}

impl<T> Default for Observations<T> {
    fn default() -> Self {
        Self {
            pending: VecDeque::new(),
            sender: None,
            taken: false,
        }
    }
}

impl<T> Observations<T> {
    fn push(&mut self, item: T) {
        if let Some(sender) = &self.sender {
            // Bounded like Hex's observation channels: a stalled reader drops
            // newer observations and never blocks capture or grows memory.
            let _ = sender.try_send(item);
        } else if !self.taken && self.pending.len() < OBSERVATION_QUEUE {
            self.pending.push_back(item);
        }
    }

    fn take(&mut self) -> Option<(Vec<T>, Receiver<T>)> {
        if self.taken {
            return None;
        }
        self.taken = true;
        let pending = self.pending.drain(..).collect();
        let (sender, receiver) = mpsc::sync_channel(OBSERVATION_QUEUE);
        self.sender = Some(sender);
        Some((pending, receiver))
    }

    fn close(&mut self) {
        self.sender = None;
    }
}

#[derive(Clone, Debug)]
enum PushedEnd {
    Finished {
        transcript: String,
        duration_ms: u64,
    },
    Cancelled,
    Failed {
        code: String,
        message: String,
    },
}

enum PushedPhase {
    Live { deadline: Instant },
    Finishing,
    Ended(PushedEnd),
}

struct PushedState {
    phase: PushedPhase,
    samples: Vec<f32>,
    session: Option<Box<dyn TranscriptionSession>>,
    levels: Observations<serde_json::Value>,
    partials: Option<Observations<serde_json::Value>>,
    audio: Observations<Vec<f32>>,
    last_partial: Option<(String, String)>,
}

struct PushedDictation {
    id: u64,
    owner_token: String,
    _source: String,
    slot: Arc<DictationSlot>,
    slot_key: String,
    lease: Duration,
    state: Mutex<PushedState>,
    changed: Condvar,
}

impl PushedDictation {
    fn end_locked(&self, state: &mut PushedState, end: PushedEnd) -> PushedEnd {
        if let PushedPhase::Ended(existing) = &state.phase {
            return existing.clone();
        }
        state.phase = PushedPhase::Ended(end.clone());
        state.session = None;
        state.levels.close();
        if let Some(partials) = state.partials.as_mut() {
            partials.close();
        }
        state.audio.close();
        state.samples.clear();
        self.slot.release(&self.slot_key);
        self.changed.notify_all();
        end
    }

    fn end(&self, end: PushedEnd) -> PushedEnd {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        self.end_locked(&mut state, end)
    }

    fn expire_if_needed(&self, now: Instant) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if matches!(state.phase, PushedPhase::Live { deadline } if now >= deadline) {
            self.end_locked(
                &mut state,
                PushedEnd::Failed {
                    code: "lease-expired".into(),
                    message: "no audio or heartbeat within the lease".into(),
                },
            );
            true
        } else {
            false
        }
    }

    fn cancel(&self) -> PushedEnd {
        self.end(PushedEnd::Cancelled)
    }

    fn heartbeat(&self) -> bool {
        if self.expire_if_needed(Instant::now()) {
            return false;
        }
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        match &mut state.phase {
            PushedPhase::Live { deadline } => {
                *deadline = Instant::now() + self.lease;
                true
            }
            PushedPhase::Finishing => true,
            PushedPhase::Ended(_) => false,
        }
    }

    fn end_code(end: &PushedEnd) -> &'static str {
        match end {
            PushedEnd::Finished { .. } => "dictation-ended",
            PushedEnd::Cancelled => "dictation-cancelled",
            PushedEnd::Failed { code, .. } if code == "lease-expired" => "lease-expired",
            PushedEnd::Failed { .. } => "dictation-failed",
        }
    }

    fn push_audio(&self, samples: Vec<f32>) -> Result<(), (u16, &'static str)> {
        let now = Instant::now();
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if let PushedPhase::Ended(end) = &state.phase {
            let code = Self::end_code(end);
            return Err((409, code));
        }
        if matches!(state.phase, PushedPhase::Finishing) {
            return Err((409, "dictation-finishing"));
        }
        if matches!(state.phase, PushedPhase::Live { deadline } if now >= deadline) {
            self.end_locked(
                &mut state,
                PushedEnd::Failed {
                    code: "lease-expired".into(),
                    message: "no audio or heartbeat within the lease".into(),
                },
            );
            return Err((409, "lease-expired"));
        }
        if state.samples.len() + samples.len() > MAX_DICTATION_SAMPLES {
            return Err((413, "audio-too-large"));
        }
        if let PushedPhase::Live { deadline } = &mut state.phase {
            *deadline = now + self.lease;
        }
        let levels = measure_levels(&samples);
        state.levels.push(json!({
            "rmsDb": levels.rms_db(),
            "peakDb": levels.peak_db(),
        }));
        let mut partial = None;
        if let Some(session) = state.session.as_mut() {
            session.feed(&samples);
            partial = session.take_partial();
        }
        if let Some(partial) = partial {
            let key = (partial.stable.clone(), partial.tentative.clone());
            if state.last_partial.as_ref() != Some(&key) {
                state.last_partial = Some(key);
                if let Some(partials) = state.partials.as_mut() {
                    partials.push(json!({
                        "stable": partial.stable,
                        "tentative": partial.tentative,
                    }));
                }
            }
        }
        state.audio.push(samples.clone());
        state.samples.extend(samples);
        Ok(())
    }

    fn monitor(self: Arc<Self>, shutdown: Arc<AtomicBool>) {
        loop {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            if matches!(state.phase, PushedPhase::Ended(_)) {
                return;
            }
            if shutdown.load(Ordering::Acquire) {
                self.end_locked(
                    &mut state,
                    PushedEnd::Failed {
                        code: "shutting-down".into(),
                        message: "the engine is shutting down".into(),
                    },
                );
                return;
            }
            let now = Instant::now();
            let deadline = match state.phase {
                PushedPhase::Live { deadline } => deadline,
                PushedPhase::Finishing => now + Duration::from_millis(100),
                PushedPhase::Ended(_) => return,
            };
            if now >= deadline && matches!(state.phase, PushedPhase::Live { .. }) {
                self.end_locked(
                    &mut state,
                    PushedEnd::Failed {
                        code: "lease-expired".into(),
                        message: "no audio or heartbeat within the lease".into(),
                    },
                );
                return;
            }
            let wait = deadline
                .saturating_duration_since(now)
                .min(Duration::from_millis(100));
            let (next, _) = self
                .changed
                .wait_timeout(state, wait)
                .unwrap_or_else(|error| error.into_inner());
            state = next;
        }
    }
}

type MonitorSpawner =
    Arc<dyn Fn(String, Box<dyn FnOnce() + Send>) -> std::io::Result<()> + Send + Sync>;

/// Registry of the single active pushed-audio dictation.
pub struct Dictations {
    slot: Arc<DictationSlot>,
    next_id: std::sync::atomic::AtomicU64,
    current: Mutex<Option<Arc<PushedDictation>>>,
    lease: Duration,
    session_factory: Option<DictationSessionFactory>,
    monitor_spawner: MonitorSpawner,
}

impl Dictations {
    pub fn new(
        slot: Arc<DictationSlot>,
        lease: Duration,
        session_factory: Option<DictationSessionFactory>,
    ) -> Self {
        Self {
            slot,
            next_id: std::sync::atomic::AtomicU64::new(0),
            current: Mutex::new(None),
            lease,
            session_factory,
            monitor_spawner: Arc::new(|name, work| {
                std::thread::Builder::new()
                    .name(name)
                    .spawn(work)
                    .map(|_| ())
            }),
        }
    }

    #[cfg(test)]
    fn with_monitor_spawner(mut self, spawner: MonitorSpawner) -> Self {
        self.monitor_spawner = spawner;
        self
    }

    fn start(
        self: &Arc<Self>,
        source: String,
        partials: bool,
        shutdown: Arc<AtomicBool>,
    ) -> Result<Arc<PushedDictation>, HttpResponse> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let slot_key = format!("pushed-{id}");
        if !self.slot.try_acquire(&slot_key) {
            return Err(HttpResponse::code(409, "dictation-busy"));
        }
        let owner_token = match generate_token() {
            Ok(token) => token,
            Err(error) => {
                self.slot.release(&slot_key);
                tracing::error!(%error, "could not generate dictation owner token");
                return Err(HttpResponse::code(500, "token-generation-failed"));
            }
        };
        let session = if partials {
            self.session_factory.as_ref().and_then(|factory| factory())
        } else {
            None
        };
        let dictation = Arc::new(PushedDictation {
            id,
            owner_token,
            _source: source,
            slot: Arc::clone(&self.slot),
            slot_key,
            lease: self.lease,
            state: Mutex::new(PushedState {
                phase: PushedPhase::Live {
                    deadline: Instant::now() + self.lease,
                },
                samples: Vec::new(),
                session,
                levels: Observations::default(),
                partials: partials.then(Observations::default),
                audio: Observations::default(),
                last_partial: None,
            }),
            changed: Condvar::new(),
        });
        let monitor = Arc::clone(&dictation);
        if let Err(error) = (self.monitor_spawner)(
            format!("voice-dictation-{id}"),
            Box::new(move || monitor.monitor(shutdown)),
        ) {
            tracing::error!(%error, "could not start pushed dictation lease monitor");
            let _ = dictation.end(PushedEnd::Failed {
                code: "shutting-down".into(),
                message: "the dictation lease monitor could not start".into(),
            });
            return Err(HttpResponse::json(
                500,
                &json!({
                    "code": "dictation-start-failed",
                    "message": "could not start the dictation lease monitor",
                }),
            ));
        }
        *self
            .current
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(Arc::clone(&dictation));
        Ok(dictation)
    }

    fn owned(&self, id: u64, token: &str) -> Option<Arc<PushedDictation>> {
        let current = self
            .current
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()?;
        (current.id == id && constant_time_eq(&current.owner_token, token)).then_some(current)
    }

    fn cancel_current(&self) {
        let current = self
            .current
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        if let Some(current) = current {
            current.cancel();
        }
    }

    /// Cancels any active pushed dictation (server shutdown).
    pub fn shutdown(&self) {
        self.cancel_current();
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct StartBody {
    source: String,
    partials: bool,
}

fn dictation_path(path: &str) -> Option<(u64, &str)> {
    let mut parts = path.strip_prefix("/dictations/")?.split('/');
    let id = parts.next()?.parse().ok()?;
    let action = parts.next()?;
    (parts.next().is_none()).then_some((id, action))
}

fn start_dictation(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &super::HttpContext,
) -> HttpResponse {
    if !request.has_content_type("application/json") {
        return HttpResponse::code(415, "unsupported-content-type");
    }
    let Some(content_length) = request.content_length else {
        return HttpResponse::code(411, "length-required");
    };
    if content_length > MAX_CREATE_BYTES {
        return HttpResponse::code(413, "source-too-large");
    }
    let mut body = request.body_prefix.clone();
    if let Err(error) = read_body_bounded(
        stream,
        content_length,
        &mut body,
        &context.shutdown,
        MAX_CREATE_BYTES,
        AUDIO_TIMEOUT,
    ) {
        return body_read_response(error);
    }
    let Ok(body) = serde_json::from_slice::<StartBody>(&body) else {
        return HttpResponse::code(400, "invalid-request");
    };
    let source = body.source.trim().to_owned();
    if source.is_empty() || source.len() > MAX_SOURCE_BYTES {
        return HttpResponse::code(400, "invalid-source");
    }
    match context
        .dictations
        .start(source, body.partials, context.shutdown.clone())
    {
        Ok(dictation) => HttpResponse::json(
            201,
            &json!({
                "id": dictation.id,
                "ownerToken": dictation.owner_token,
                "sampleRate": SAMPLE_RATE,
            }),
        ),
        Err(response) => response,
    }
}

fn decode_audio_request(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &super::HttpContext,
) -> Result<Vec<f32>, HttpResponse> {
    let wav = if request.has_content_type("application/octet-stream") {
        false
    } else if request.has_content_type("audio/wav") {
        true
    } else {
        return Err(HttpResponse::code(415, "unsupported-content-type"));
    };
    let Some(content_length) = request.content_length else {
        return Err(HttpResponse::code(411, "length-required"));
    };
    let maximum = if wav {
        super::MAX_AUDIO_BYTES
    } else {
        MAX_PUSH_AUDIO_BYTES
    };
    if content_length > maximum {
        return Err(HttpResponse::code(
            413,
            if wav {
                "resource-exhausted"
            } else {
                "audio-too-large"
            },
        ));
    }
    let mut body = request.body_prefix.clone();
    if let Err(error) = read_body_bounded(
        stream,
        content_length,
        &mut body,
        &context.shutdown,
        maximum,
        AUDIO_TIMEOUT,
    ) {
        return Err(match error {
            BodyReadError::Shutdown => HttpResponse::empty(503),
            error => body_read_response(error),
        });
    }
    if wav {
        match AudioClip::decode_wav(Cursor::new(body)) {
            Ok(clip) => Ok(clip.samples().to_vec()),
            Err(AudioError::ResourceExhausted) => {
                Err(HttpResponse::code(413, "resource-exhausted"))
            }
            Err(AudioError::Unsupported) => Err(HttpResponse::code(415, "unsupported-audio")),
            Err(AudioError::Invalid) => Err(HttpResponse::code(400, "invalid-audio")),
        }
    } else {
        SampleFormat::F32le
            .decode(&body)
            .ok_or_else(|| HttpResponse::code(400, "invalid-audio"))
    }
}

fn finish_dictation(
    dictation: &Arc<PushedDictation>,
    context: &super::HttpContext,
) -> HttpResponse {
    let now = Instant::now();
    let (samples, session) = {
        let mut state = dictation
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if matches!(state.phase, PushedPhase::Live { deadline } if now >= deadline) {
            dictation.end_locked(
                &mut state,
                PushedEnd::Failed {
                    code: "lease-expired".into(),
                    message: "no audio or heartbeat within the lease".into(),
                },
            );
        }
        match &state.phase {
            PushedPhase::Ended(PushedEnd::Finished {
                transcript,
                duration_ms,
            }) => {
                return HttpResponse::json(
                    200,
                    &json!({ "transcript": transcript, "durationMs": duration_ms }),
                );
            }
            PushedPhase::Ended(PushedEnd::Cancelled) => {
                return HttpResponse::code(409, "dictation-cancelled");
            }
            PushedPhase::Ended(PushedEnd::Failed { code, message }) => {
                return HttpResponse::json(409, &json!({ "code": code, "message": message }));
            }
            PushedPhase::Finishing => {
                return HttpResponse::code(409, "dictation-finishing");
            }
            PushedPhase::Live { .. } => {
                state.phase = PushedPhase::Finishing;
                let samples = std::mem::take(&mut state.samples);
                let session = state.session.take();
                (samples, session)
            }
        }
    };
    let duration_ms = (samples.len() * 1000 / SAMPLE_RATE) as u64;
    let transcribed = if let Some(session) = session {
        match session.finish(samples.clone()) {
            Ok(result) if !result.text.trim().is_empty() => Ok(result.text),
            _ => transcribe_raw(&samples, context),
        }
    } else {
        transcribe_raw(&samples, context)
    };
    match transcribed {
        Ok(transcript) => {
            let ended = dictation.end(PushedEnd::Finished {
                transcript: transcript.clone(),
                duration_ms,
            });
            match ended {
                PushedEnd::Finished {
                    transcript,
                    duration_ms,
                } => HttpResponse::json(
                    200,
                    &json!({ "transcript": transcript, "durationMs": duration_ms }),
                ),
                PushedEnd::Cancelled => HttpResponse::code(409, "dictation-cancelled"),
                PushedEnd::Failed { code, message } => {
                    HttpResponse::json(409, &json!({ "code": code, "message": message }))
                }
            }
        }
        Err(message) => {
            let _ = dictation.end(PushedEnd::Failed {
                code: "transcription-failed".into(),
                message: message.clone(),
            });
            HttpResponse::json(
                500,
                &json!({ "error": { "code": "transcription-failed", "message": message } }),
            )
        }
    }
}

fn transcribe_raw(samples: &[f32], context: &super::HttpContext) -> Result<String, String> {
    let config = context.config();
    let selection: TranscriptionSelection = config.transcription;
    match (context.transcribe)(
        &context.paths,
        &selection,
        config.transcription_device,
        samples,
        TimestampLevel::None,
        &context.shutdown,
    ) {
        Ok(transcript) => Ok(transcript.text),
        Err(TranscribeError::ModelLoadFailed(message)) | Err(TranscribeError::Failed(message)) => {
            Err(message)
        }
        Err(TranscribeError::UnsupportedTimestamps) => Err("timestamps are not supported".into()),
    }
}

fn sse_observations(
    stream: &mut TcpStream,
    pending: Vec<serde_json::Value>,
    receiver: Receiver<serde_json::Value>,
    shutdown: &Arc<AtomicBool>,
) {
    if write_sse_headers(stream).is_err() {
        return;
    }
    for event in pending {
        if write_sse(stream, &event).is_err() {
            return;
        }
    }
    let mut last_keep_alive = Instant::now();
    loop {
        if shutdown.load(Ordering::Acquire) {
            return;
        }
        match receiver.recv_timeout(Duration::from_millis(250)) {
            Ok(event) => {
                if write_sse(stream, &event).is_err() {
                    return;
                }
                last_keep_alive = Instant::now();
            }
            Err(RecvTimeoutError::Timeout) => {
                if last_keep_alive.elapsed() >= KEEP_ALIVE {
                    if write_keep_alive(stream).is_err() {
                        return;
                    }
                    last_keep_alive = Instant::now();
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn audio_stream(
    stream: &mut TcpStream,
    pending: Vec<Vec<f32>>,
    receiver: Receiver<Vec<f32>>,
    shutdown: &Arc<AtomicBool>,
) {
    if write_stream_headers(stream, "application/octet-stream").is_err() {
        return;
    }
    let write_chunk = |stream: &mut TcpStream, samples: &[f32]| -> std::io::Result<()> {
        let mut bytes = Vec::with_capacity(samples.len() * 4);
        for &sample in samples {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        std::io::Write::write_all(stream, &bytes)?;
        std::io::Write::flush(stream)
    };
    for samples in pending {
        if write_chunk(stream, &samples).is_err() {
            return;
        }
    }
    loop {
        if shutdown.load(Ordering::Acquire) {
            return;
        }
        match receiver.recv_timeout(Duration::from_millis(250)) {
            Ok(samples) => {
                if write_chunk(stream, &samples).is_err() {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Routes `/dictations` requests; returns `None` for paths outside it.
pub(super) fn handle(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &Arc<super::HttpContext>,
) -> Option<RequestAction> {
    let path = request.path_without_query();
    if !path.starts_with("/dictations") {
        return None;
    }
    let method = request.method.as_str();
    if method == "POST" && path == "/dictations" {
        return Some(RequestAction::Respond(start_dictation(
            stream, request, context,
        )));
    }
    let Some((id, action)) = dictation_path(path) else {
        return Some(RequestAction::Respond(HttpResponse::code(404, "not_found")));
    };
    let Some(owner_token) = request.dictation_token.as_deref() else {
        return Some(RequestAction::Respond(HttpResponse::code(
            404,
            "dictation-not-found",
        )));
    };
    let Some(dictation) = context.dictations.owned(id, owner_token) else {
        return Some(RequestAction::Respond(HttpResponse::code(
            404,
            "dictation-not-found",
        )));
    };
    match (method, action) {
        ("POST", "audio") => {
            let samples = match decode_audio_request(stream, request, context) {
                Ok(samples) => samples,
                Err(response) => return Some(RequestAction::Respond(response)),
            };
            let response = match dictation.push_audio(samples) {
                Ok(()) => HttpResponse::empty(204),
                Err((status, code)) => HttpResponse::code(status, code),
            };
            Some(RequestAction::Respond(response))
        }
        ("GET", "levels") => {
            let taken = {
                let mut state = dictation
                    .state
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                state.levels.take()
            };
            let Some((pending, receiver)) = taken else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    404,
                    "dictation-not-found",
                )));
            };
            let shutdown = context.shutdown.clone();
            let streaming: Streaming = Box::new(move |stream, _context| {
                sse_observations(stream, pending, receiver, &shutdown);
            });
            Some(RequestAction::Stream(streaming))
        }
        ("GET", "partials") => {
            let taken = {
                let mut state = dictation
                    .state
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                state.partials.as_mut().and_then(Observations::take)
            };
            let Some((pending, receiver)) = taken else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    404,
                    "dictation-not-found",
                )));
            };
            let shutdown = context.shutdown.clone();
            let streaming: Streaming = Box::new(move |stream, _context| {
                sse_observations(stream, pending, receiver, &shutdown);
            });
            Some(RequestAction::Stream(streaming))
        }
        ("GET", "audio") => {
            let taken = {
                let mut state = dictation
                    .state
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                state.audio.take()
            };
            let Some((pending, receiver)) = taken else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    404,
                    "dictation-not-found",
                )));
            };
            let shutdown = context.shutdown.clone();
            let streaming: Streaming = Box::new(move |stream, _context| {
                audio_stream(stream, pending, receiver, &shutdown);
            });
            Some(RequestAction::Stream(streaming))
        }
        ("POST", "finish") => Some(RequestAction::Respond(finish_dictation(
            &dictation, context,
        ))),
        ("POST", "cancel") => {
            dictation.cancel();
            Some(RequestAction::Respond(HttpResponse::empty(204)))
        }
        ("POST", "heartbeat") => Some(RequestAction::Respond(if dictation.heartbeat() {
            HttpResponse::empty(204)
        } else {
            HttpResponse::code(409, "dictation-ended")
        })),
        _ => Some(RequestAction::Respond(HttpResponse::code(404, "not_found"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observations_bound_pending_and_subscribed_queues() {
        let mut observations: Observations<u8> = Observations::default();
        for value in 0..100 {
            observations.push(value);
        }
        assert_eq!(observations.pending.len(), OBSERVATION_QUEUE);
        let (pending, receiver) = observations.take().expect("first take");
        assert_eq!(pending.len(), OBSERVATION_QUEUE);
        assert!(
            observations.take().is_none(),
            "second subscriber is refused"
        );
        for value in 0..100 {
            observations.push(value);
        }
        let received: Vec<u8> = receiver.try_iter().collect();
        assert_eq!(
            received.len(),
            OBSERVATION_QUEUE,
            "a slow subscriber's queue stays bounded"
        );
        observations.close();
        assert_eq!(receiver.try_iter().count(), 0);
    }

    #[test]
    fn monitor_spawn_failure_ends_dictation_and_releases_slot() {
        let slot = Arc::new(DictationSlot::new());
        let spawner: MonitorSpawner =
            Arc::new(|_, _| Err(std::io::Error::other("thread spawn failed")));
        let dictations = Arc::new(
            Dictations::new(Arc::clone(&slot), Duration::from_secs(10), None)
                .with_monitor_spawner(spawner),
        );
        let error = match dictations.start("test".into(), false, Arc::new(AtomicBool::new(false))) {
            Ok(_) => panic!("failed monitor spawn must refuse the start"),
            Err(error) => error,
        };
        assert_eq!(error.status, 500);
        assert!(String::from_utf8_lossy(&error.body).contains("dictation-start-failed"));
        assert!(!slot.is_busy(), "failed start must release the shared slot");
        assert!(dictations.current.lock().unwrap().is_none());
    }
}
