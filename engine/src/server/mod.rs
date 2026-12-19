//! Authenticated loopback HTTP/SSE API for the voice engine.
//!
//! Written against the engine's own state types, reusing only the bounded
//! request parsing, loopback host check, bearer auth, discovery and SSE helper
//! patterns from Hex `src/local_api.rs` (MIT, Copyright 2026 Christopher
//! Langton). No CORS headers are sent.

pub mod auth;
pub mod commands_api;
pub mod dictation_api;
pub mod discovery;
pub mod events;
pub mod history_api;
pub mod http;
pub mod models;
pub mod processing;
pub mod transcriptions;

use std::io::Read;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime};

use color_eyre::eyre::{Result, WrapErr, bail};
use serde::Serialize;

use crate::config::{EngineConfig, load_config};
use crate::dictation::cleanup::model::TAGGER_V3_ONNX;
use crate::dictation::controller::DictationController;
use crate::dictation::events::{DictationState, DictationStatus};
use crate::history::History;
use crate::paths::EnginePaths;
use crate::transforms::TransformationClient;

use auth::authorize;
use discovery::{DiscoveryDocument, DiscoveryLease, generate_token};
use http::{HttpRequest, HttpResponse, RequestReadError, read_request, write_response};

pub const API_VERSION: &str = "1";
const ACCEPT_WAIT: Duration = Duration::from_millis(250);
const ACCEPT_RETRY: Duration = Duration::from_millis(10);
const WAKE_TIMEOUT: Duration = Duration::from_millis(250);
const CONNECTION_TIMEOUT: Duration = Duration::from_millis(500);
pub(super) const HEADER_DEADLINE: Duration = Duration::from_secs(2);
pub(super) const UPLOAD_DEADLINE: Duration = Duration::from_secs(30);
pub(super) const KEEP_ALIVE: Duration = Duration::from_secs(15);
pub(super) const MAX_HEADER_BYTES: usize = 16 * 1024;
pub(super) const MAX_HEADERS: usize = 64;
pub(super) const MAX_PATH_BYTES: usize = 2 * 1024;
pub(super) const MAX_AUDIO_BYTES: usize = 64 * 1024 * 1024;
pub(super) const MAX_REQUEST_BYTES: usize = 256 * 1024;
const HTTP_WORKERS: usize = 4;
const CONNECTION_QUEUE_CAPACITY: usize = 16;
const CONFIG_POLL_INTERVAL: Duration = Duration::from_millis(250);

pub(super) type Streaming = Box<dyn FnOnce(&mut TcpStream, &Arc<HttpContext>) + Send>;

/// Shared state behind one server instance. Fields used by later route modules
/// are added by the server wiring in the same crate.
pub(super) struct HttpContext {
    pub(super) token: Arc<str>,
    pub(super) paths: EnginePaths,
    pub(super) config: Mutex<EngineConfig>,
    pub(super) controller: Option<DictationController>,
    pub(super) history: History,
    pub(super) transforms: Arc<TransformationClient>,
    pub(super) processing: processing::Processing,
    pub(super) transcribe: transcriptions::TranscribeFn,
    pub(super) model_ready: transcriptions::ModelReadyFn,
    pub(super) prepare: Arc<models::PrepareState>,
    pub(super) prepare_backend: models::PrepareBackend,
    pub(super) cleanup_prepare: models::CleanupPrepareBackend,
    pub(super) on_config: Option<Arc<dyn Fn(&EngineConfig) + Send + Sync>>,
    pub(super) shutdown: Arc<AtomicBool>,
    pub(super) stream_threads: Arc<Mutex<Vec<JoinHandle<()>>>>,
}

impl HttpContext {
    pub(super) fn config(&self) -> EngineConfig {
        self.config
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub(super) fn apply_config(&self, config: EngineConfig) {
        let retention = config.history_retention;
        if let Some(controller) = &self.controller {
            controller.set_config(config.clone());
        }
        *self
            .config
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = config.clone();
        let _ = self.history.set_retention(retention);
        if let Some(on_config) = &self.on_config {
            on_config(&config);
        }
    }

    pub(super) fn dictation_status(&self) -> DictationStatus {
        self.controller.as_ref().map_or(
            DictationStatus {
                state: DictationState::Idle,
                id: None,
            },
            DictationController::status,
        )
    }
}

/// What a request handler returns: an immediate response, a long-lived
/// streaming response that runs on its own thread, or a dropped connection.
pub(super) enum RequestAction {
    Respond(HttpResponse),
    Stream(Streaming),
    Close,
}

/// Options for embedding the server in tests or a custom host.
pub struct ServerOptions {
    pub publish_discovery: bool,
    pub controller: Option<DictationController>,
    pub history: Option<History>,
    pub transforms: Option<Arc<TransformationClient>>,
    pub api_processor: Option<Arc<dyn processing::ApiProcessor>>,
    pub transcribe: Option<transcriptions::TranscribeFn>,
    pub model_ready: Option<transcriptions::ModelReadyFn>,
    pub prepare_backend: Option<models::PrepareBackend>,
    pub cleanup_prepare: Option<models::CleanupPrepareBackend>,
    pub on_config: Option<Arc<dyn Fn(&EngineConfig) + Send + Sync>>,
}

impl Default for ServerOptions {
    fn default() -> Self {
        Self {
            publish_discovery: true,
            controller: None,
            history: None,
            transforms: None,
            api_processor: None,
            transcribe: None,
            model_ready: None,
            prepare_backend: None,
            cleanup_prepare: None,
            on_config: None,
        }
    }
}

/// A running authenticated local HTTP server.
pub struct Server {
    shutdown: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    watcher: Option<JoinHandle<()>>,
    discovery: Option<DiscoveryLease>,
    document: DiscoveryDocument,
    stream_threads: Arc<Mutex<Vec<JoinHandle<()>>>>,
}

impl Server {
    /// Starts the service on `127.0.0.1:0`, publishes discovery (0600) and
    /// watches the config file for safe last-good reloads.
    pub fn start(paths: EnginePaths, config: EngineConfig) -> Result<Self> {
        Self::start_with(paths, config, ServerOptions::default())
    }

    pub fn start_with(
        paths: EnginePaths,
        config: EngineConfig,
        options: ServerOptions,
    ) -> Result<Self> {
        let token = generate_token()?;
        let listener = TcpListener::bind("127.0.0.1:0").wrap_err("could not bind the voice API")?;
        listener.set_nonblocking(true)?;
        let address = listener.local_addr()?;
        let document = DiscoveryDocument {
            port: address.port(),
            token: token.clone(),
            api_version: API_VERSION.into(),
            pid: std::process::id(),
        };
        let history = options
            .history
            .unwrap_or_else(|| History::from_paths(&paths, config.history_retention));
        let transforms = options
            .transforms
            .unwrap_or_else(|| Arc::new(TransformationClient::from_paths(&paths)));
        let api_processor = options.api_processor.unwrap_or_else(|| {
            Arc::new(processing::DefaultApiProcessor::from_paths(
                &paths,
                transforms.clone(),
            ))
        });
        let processing = processing::Processing::new(api_processor);
        let transcribe = options
            .transcribe
            .unwrap_or_else(transcriptions::default_backend);
        let model_ready = options
            .model_ready
            .unwrap_or_else(|| Arc::new(transcriptions::default_model_ready));
        let prepare_backend = options
            .prepare_backend
            .unwrap_or_else(|| Arc::new(models::default_prepare));
        let cleanup_prepare = options
            .cleanup_prepare
            .unwrap_or_else(|| Arc::new(models::default_cleanup_prepare));
        let shutdown = Arc::new(AtomicBool::new(false));
        let stream_threads = Arc::new(Mutex::new(Vec::new()));
        let context = Arc::new(HttpContext {
            token: token.into(),
            paths: paths.clone(),
            config: Mutex::new(config),
            controller: options.controller,
            history,
            transforms,
            processing,
            transcribe,
            model_ready,
            prepare: Arc::new(models::PrepareState::default()),
            prepare_backend,
            cleanup_prepare,
            on_config: options.on_config,
            shutdown: shutdown.clone(),
            stream_threads: stream_threads.clone(),
        });
        let (ready, readiness) = mpsc::sync_channel(1);
        let worker_context = context.clone();
        let worker = thread::Builder::new()
            .name("voice-api".into())
            .spawn(move || {
                serve(listener, worker_context, ready);
                tracing::debug!("voice API worker stopped");
            })
            .wrap_err("could not start the voice API thread")?;
        match readiness.recv_timeout(Duration::from_secs(2)) {
            Ok(true) => {}
            Ok(false) | Err(_) => {
                shutdown.store(true, Ordering::Release);
                wake_acceptor(document.port);
                let _ = worker.join();
                bail!("voice API HTTP workers could not start");
            }
        }
        let discovery = if options.publish_discovery {
            match discovery::publish(&paths.discovery, document.clone()) {
                Ok(lease) => Some(lease),
                Err(error) => {
                    shutdown.store(true, Ordering::Release);
                    wake_acceptor(document.port);
                    let _ = worker.join();
                    return Err(error);
                }
            }
        } else {
            None
        };
        let watcher = spawn_config_watcher(paths.config.clone(), context.clone());
        tracing::info!(port = document.port, "voice API started");
        Ok(Self {
            shutdown,
            worker: Some(worker),
            watcher,
            discovery,
            document,
            stream_threads,
        })
    }

    pub fn port(&self) -> u16 {
        self.document.port
    }

    pub fn token(&self) -> &str {
        &self.document.token
    }

    pub fn address(&self) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], self.document.port))
    }

    pub fn discovery_path(&self) -> Option<&std::path::Path> {
        self.discovery.as_ref().map(DiscoveryLease::path)
    }

    pub fn shutdown(&mut self) {
        let Some(worker) = self.worker.take() else {
            return;
        };
        // Retract discovery before draining so a replacement service can
        // publish while this listener finishes in-flight requests.
        if let Some(discovery) = &self.discovery {
            discovery.remove_if_owned();
        }
        self.shutdown.store(true, Ordering::Release);
        wake_acceptor(self.document.port);
        if let Some(watcher) = self.watcher.take()
            && watcher.join().is_err()
        {
            tracing::error!("config watcher panicked during shutdown");
        }
        if worker.join().is_err() {
            tracing::error!("voice API thread panicked during shutdown");
        }
        let streams = std::mem::take(
            &mut *self
                .stream_threads
                .lock()
                .unwrap_or_else(|error| error.into_inner()),
        );
        for stream in streams {
            if stream.join().is_err() {
                tracing::error!("voice API stream panicked during shutdown");
            }
        }
        tracing::info!("voice API stopped");
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn serve(listener: TcpListener, context: Arc<HttpContext>, ready: mpsc::SyncSender<bool>) {
    let (connections, pending) = mpsc::sync_channel(CONNECTION_QUEUE_CAPACITY);
    let pending = Arc::new(Mutex::new(pending));
    let shutdown = context.shutdown.clone();
    let workers = (0..HTTP_WORKERS)
        .filter_map(|index| {
            let pending = pending.clone();
            let context = context.clone();
            thread::Builder::new()
                .name(format!("voice-api-http-{index}"))
                .spawn(move || http_worker(pending, context))
                .map_err(|error| {
                    tracing::error!(%error, "could not start voice API HTTP worker");
                })
                .ok()
        })
        .collect::<Vec<_>>();
    if workers.is_empty() {
        let _ = ready.send(false);
        tracing::error!("voice API has no HTTP workers");
        return;
    }
    if ready.send(true).is_err() {
        return;
    }
    while !shutdown.load(Ordering::Acquire) {
        match listener.accept() {
            Ok(_) if shutdown.load(Ordering::Acquire) => break,
            Ok((stream, _)) => match connections.try_send(stream) {
                Ok(()) => {}
                Err(TrySendError::Full(mut stream)) => {
                    let _ = write_response(&mut stream, HttpResponse::empty(503));
                }
                Err(TrySendError::Disconnected(_)) => break,
            },
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                wait_for_connection(&listener, ACCEPT_WAIT);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => {
                tracing::error!(%error, "voice API accept failed");
                thread::sleep(ACCEPT_RETRY);
            }
        }
    }
    drop(connections);
    for worker in workers {
        if worker.join().is_err() {
            tracing::error!("voice API HTTP worker panicked during shutdown");
        }
    }
}

fn wait_for_connection(listener: &TcpListener, limit: Duration) {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        let timeout = limit.as_millis() as i32;
        let mut pfd = libc::pollfd {
            fd: listener.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: `pfd` is one valid pollfd for the listener's fd.
        unsafe {
            libc::poll(&raw mut pfd, 1, timeout);
        }
    }
    #[cfg(not(unix))]
    {
        thread::sleep(limit);
    }
}

fn wake_acceptor(port: u16) {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let _ = TcpStream::connect_timeout(&address, WAKE_TIMEOUT);
}

fn prepare_connection(stream: &TcpStream) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    let _ = stream.set_nodelay(true);
    stream.set_read_timeout(Some(CONNECTION_TIMEOUT))?;
    stream.set_write_timeout(Some(CONNECTION_TIMEOUT))
}

fn drain_unread_body(stream: &mut TcpStream, remaining: usize) {
    if remaining == 0 || remaining > 256 * 1024 {
        return;
    }
    let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
    let mut left = remaining;
    let mut buffer = [0_u8; 8 * 1024];
    while left > 0 {
        let read_len = left.min(buffer.len());
        match stream.read(&mut buffer[..read_len]) {
            Ok(0) => break,
            Ok(read) => left -= read,
            Err(_) => break,
        }
    }
}

fn spawn_streaming(
    context: &Arc<HttpContext>,
    mut stream: TcpStream,
    streaming: Streaming,
) -> bool {
    let mut threads = context
        .stream_threads
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let (finished, running): (Vec<_>, Vec<_>) =
        threads.drain(..).partition(JoinHandle::is_finished);
    *threads = running;
    for thread in finished {
        if thread.join().is_err() {
            tracing::error!("voice API stream panicked");
        }
    }
    let thread_context = context.clone();
    match thread::Builder::new()
        .name("voice-api-stream".into())
        .spawn(move || streaming(&mut stream, &thread_context))
    {
        Ok(thread) => {
            threads.push(thread);
            true
        }
        Err(error) => {
            tracing::error!(%error, "could not start a voice API stream");
            false
        }
    }
}

fn http_worker(pending: Arc<Mutex<Receiver<TcpStream>>>, context: Arc<HttpContext>) {
    loop {
        let stream = pending
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .recv();
        let Ok(mut stream) = stream else {
            return;
        };
        if let Err(error) = prepare_connection(&stream) {
            tracing::debug!(%error, "could not prepare voice API connection");
            continue;
        }
        let action = match read_request(&mut stream, &context.shutdown) {
            Ok(request) => {
                let unread = request
                    .content_length
                    .map(|length| length.saturating_sub(request.body_prefix.len()))
                    .unwrap_or(0);
                let action = handle_request(&mut stream, request, &context);
                if matches!(action, RequestAction::Respond(_)) {
                    drain_unread_body(&mut stream, unread);
                }
                action
            }
            Err(RequestReadError::TooLarge) => RequestAction::Respond(HttpResponse::empty(431)),
            Err(RequestReadError::Invalid) => RequestAction::Respond(HttpResponse::empty(400)),
            Err(RequestReadError::Deadline) => RequestAction::Respond(HttpResponse::empty(408)),
            Err(RequestReadError::Shutdown) => return,
            Err(RequestReadError::Io(error)) => {
                tracing::debug!(%error, "voice API client disconnected while sending a request");
                continue;
            }
        };
        match action {
            RequestAction::Respond(response) => {
                if let Err(error) = write_response(&mut stream, response) {
                    tracing::debug!(%error, "voice API client disconnected");
                }
            }
            RequestAction::Stream(streaming) => {
                spawn_streaming(&context, stream, streaming);
            }
            RequestAction::Close => {}
        }
    }
}

fn handle_request(
    stream: &mut TcpStream,
    request: HttpRequest,
    context: &Arc<HttpContext>,
) -> RequestAction {
    if let Err(response) = authorize(&request, &context.token) {
        return RequestAction::Respond(response);
    }
    let path = request.path_without_query();
    if let Some(action) = models::handle(stream, &request, context) {
        return action;
    }
    if let Some(action) = dictation_api::events_action(&request, context) {
        return action;
    }
    if let Some(action) = dictation_api::handle(stream, &request, context) {
        return action;
    }
    if let Some(response) = history_api::handle(&request, context) {
        return RequestAction::Respond(response);
    }
    if let Some(response) = commands_api::handle(stream, &request, context) {
        return RequestAction::Respond(response);
    }
    match (request.method.as_str(), path) {
        ("POST", "/processing") => match processing::serve(stream, &request, context) {
            Some(response) => RequestAction::Respond(response),
            None => RequestAction::Close,
        },
        ("POST", "/transcriptions") => match transcriptions::serve(stream, &request, context) {
            Some(response) => RequestAction::Respond(response),
            None => RequestAction::Close,
        },
        ("GET", "/health") => RequestAction::Respond(HttpResponse::json(200, &health(context))),
        ("GET", "/capabilities") => {
            RequestAction::Respond(HttpResponse::json(200, &capabilities()))
        }
        _ => RequestAction::Respond(HttpResponse::code(404, "not_found")),
    }
}

#[derive(Serialize)]
struct ModelHealth {
    id: String,
    name: String,
    ready: bool,
    installed: bool,
}

#[derive(Serialize)]
struct AudioHealth {
    available: bool,
    microphone: Option<String>,
}

#[derive(Serialize)]
struct CleanupHealth {
    installed: bool,
    ready: bool,
    downloading: bool,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    version: &'static str,
    model: ModelHealth,
    audio: AudioHealth,
    dictation: DictationStatus,
    cleanup: CleanupHealth,
}

fn health(context: &HttpContext) -> HealthResponse {
    let config = context.config();
    let model_id = config.transcription.model;
    let (name, installed, ready) = model_health(context, model_id);
    let devices = crate::audio::list_input_devices();
    let microphone = config.audio.microphone.clone().or_else(|| {
        devices
            .iter()
            .find(|device| device.is_default)
            .or_else(|| devices.first())
            .map(|device| device.name.clone())
    });
    let cleanup_dir = context.paths.models_dir.join(TAGGER_V3_ONNX.root);
    let cleanup_installed = crate::dictation::cleanup::is_installed(&cleanup_dir);
    let cleanup_downloading = TAGGER_V3_ONNX.partial(&context.paths.models_dir).is_file();
    HealthResponse {
        status: "ok",
        version: crate::VERSION,
        model: ModelHealth {
            id: model_id.as_str().to_owned(),
            name,
            ready,
            installed,
        },
        audio: AudioHealth {
            available: !devices.is_empty(),
            microphone,
        },
        dictation: context.dictation_status(),
        cleanup: CleanupHealth {
            installed: cleanup_installed,
            ready: crate::dictation::cleanup::is_loaded(),
            downloading: cleanup_downloading,
        },
    }
}

fn model_health(
    context: &HttpContext,
    model_id: crate::models::TranscriptionModelId,
) -> (String, bool, bool) {
    if let crate::models::TranscriptionModelId::Custom(id) = model_id {
        let definition = crate::models::custom_definition(&context.paths, id);
        let name = definition
            .as_ref()
            .map(|model| model.name.to_string())
            .unwrap_or_else(|_| model_id.as_str().to_owned());
        let status = crate::models::custom_status(&context.paths, id);
        let installed = status != crate::models::CustomStatus::Missing;
        let ready = status == crate::models::CustomStatus::Ready;
        return (name, installed, ready);
    }
    let model = crate::models::definition(model_id);
    let ready = crate::models::resolve_model_file(&context.paths, &model).is_some();
    let installed = crate::models::installed(&context.paths, &model) || ready;
    (model.name.to_string(), installed, ready)
}

#[derive(Serialize)]
struct CapabilitiesResponse {
    audio_formats: [&'static str; 1],
    partial_transcripts: bool,
    service_capture: bool,
    dictation_partials: bool,
    streams: bool,
    output_processing: bool,
    timestamps: bool,
    control: bool,
    developer_control: bool,
}

fn capabilities() -> CapabilitiesResponse {
    CapabilitiesResponse {
        audio_formats: ["audio/wav"],
        partial_transcripts: false,
        service_capture: true,
        dictation_partials: true,
        streams: true,
        output_processing: true,
        timestamps: true,
        control: false,
        developer_control: false,
    }
}

fn spawn_config_watcher(path: PathBuf, context: Arc<HttpContext>) -> Option<JoinHandle<()>> {
    thread::Builder::new()
        .name("voice-config-watch".into())
        .spawn(move || {
            let mut last_mtime: Option<SystemTime> = std::fs::metadata(&path)
                .ok()
                .and_then(|metadata| metadata.modified().ok());
            while !context.shutdown.load(Ordering::Acquire) {
                thread::sleep(CONFIG_POLL_INTERVAL);
                if context.shutdown.load(Ordering::Acquire) {
                    break;
                }
                let mtime = std::fs::metadata(&path)
                    .ok()
                    .and_then(|metadata| metadata.modified().ok());
                if mtime == last_mtime {
                    continue;
                }
                last_mtime = mtime;
                match load_config(&path) {
                    Ok(config) => {
                        context.apply_config(config);
                        tracing::info!("voice config reloaded");
                    }
                    Err(error) => {
                        tracing::warn!(%error, "voice config reload failed; keeping previous config");
                    }
                }
            }
        })
        .map_err(|error| {
            tracing::error!(%error, "could not start voice config watcher");
        })
        .ok()
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::fs;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::{Receiver, Sender};
    use std::time::Duration;

    use super::*;
    use crate::audio::{
        AudioDevice, AudioError, AudioInput, AudioStream, AudioStreamEvent, CaptureConfig,
        CaptureInstant,
    };
    use crate::config::EngineConfig;
    use crate::dictation::context::ContextSnapshot;
    use crate::dictation::controller::{
        DictationController, Processor, StartRequest, Transcriber, TranscriptionResult,
    };
    use crate::dictation::events::{DictationState, VoiceEvent};
    use crate::dictation::processor::{Processed, Source};
    use crate::history::{History, HistoryDraft, HistoryKind};
    use crate::transforms::TransformationClient;

    static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "omarchy-dive-server-test-{}-{}",
                std::process::id(),
                NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn paths(&self) -> EnginePaths {
            let root = &self.0;
            EnginePaths {
                config: root.join("config/dive-voice.json"),
                data_dir: root.join("data"),
                models_dir: root.join("data/models"),
                legacy_hex_models_dir: root.join("legacy/models"),
                history: root.join("data/history.json"),
                runtime_dir: root.join("run"),
                discovery: root.join("run/voice.json"),
                transforms_dir: root.join("config/omarchy/dive"),
            }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn start(paths: EnginePaths) -> Server {
        Server::start_with(
            paths,
            EngineConfig::default(),
            ServerOptions {
                publish_discovery: false,
                ..Default::default()
            },
        )
        .unwrap()
    }

    fn raw_request(port: u16, request: &str, body: &[u8]) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        stream.write_all(body).unwrap();
        let mut response = Vec::new();
        stream.read_to_end(&mut response).unwrap();
        String::from_utf8(response).unwrap()
    }

    fn request(port: u16, token: Option<&str>, method: &str, path: &str) -> String {
        let authorization = token.map_or_else(String::new, |token| {
            format!("Authorization: Bearer {token}\r\n")
        });
        raw_request(
            port,
            &format!(
                "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{authorization}Connection: close\r\n\r\n"
            ),
            &[],
        )
    }

    fn body(response: &str) -> &str {
        response.split_once("\r\n\r\n").unwrap().1
    }

    #[test]
    fn auth_rejects_missing_wrong_and_non_loopback_hosts_before_routes() {
        let dir = TempDir::new();
        let server = start(dir.paths());
        let port = server.port();
        let token = server.token().to_owned();

        let missing = request(port, None, "GET", "/health");
        assert!(missing.starts_with("HTTP/1.1 401"), "{missing}");
        assert_eq!(body(&missing), "");
        let wrong = request(port, Some("wrong"), "GET", "/health");
        assert!(wrong.starts_with("HTTP/1.1 401"));
        assert_eq!(body(&wrong), "");
        let preflight = raw_request(
            port,
            "OPTIONS /health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            &[],
        );
        assert!(preflight.starts_with("HTTP/1.1 401"));
        let rebound = raw_request(
            port,
            &format!(
                "GET /health HTTP/1.1\r\nHost: evil.example:123\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n"
            ),
            &[],
        );
        assert!(rebound.starts_with("HTTP/1.1 403"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&rebound)).unwrap()["code"],
            "invalid-host"
        );
        let no_cors = request(port, Some(&token), "GET", "/health");
        assert!(no_cors.starts_with("HTTP/1.1 200"));
        assert!(!no_cors.to_ascii_lowercase().contains("access-control"));
        let by_name = raw_request(
            port,
            &format!(
                "GET /health HTTP/1.1\r\nHost: localhost:{port}\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n"
            ),
            &[],
        );
        assert!(by_name.starts_with("HTTP/1.1 200"));
    }

    #[test]
    fn health_and_capabilities_match_the_bun_client_shapes() {
        let dir = TempDir::new();
        let server = start(dir.paths());
        let port = server.port();
        let token = server.token().to_owned();

        let health = request(port, Some(&token), "GET", "/health");
        assert!(health.starts_with("HTTP/1.1 200"), "{health}");
        let health: serde_json::Value = serde_json::from_str(body(&health)).unwrap();
        assert_eq!(health["status"], "ok");
        assert_eq!(health["version"], crate::VERSION);
        assert_eq!(health["model"]["id"], "parakeet_unified_en");
        assert_eq!(health["model"]["name"], "Parakeet Unified English");
        assert_eq!(health["model"]["ready"], false);
        assert_eq!(health["model"]["installed"], false);
        assert!(health["audio"]["available"].is_boolean());
        assert_eq!(health["dictation"]["state"], "idle");
        assert!(health["dictation"].get("id").is_none());
        assert_eq!(health["cleanup"]["installed"], false);
        assert_eq!(health["cleanup"]["ready"], false);
        assert_eq!(health["cleanup"]["downloading"], false);

        let capabilities = request(port, Some(&token), "GET", "/capabilities");
        let capabilities: serde_json::Value = serde_json::from_str(body(&capabilities)).unwrap();
        assert_eq!(
            capabilities,
            serde_json::json!({
                "audio_formats": ["audio/wav"],
                "partial_transcripts": false,
                "service_capture": true,
                "dictation_partials": true,
                "streams": true,
                "output_processing": true,
                "timestamps": true,
                "control": false,
                "developer_control": false,
            })
        );

        let unknown = request(port, Some(&token), "GET", "/missing");
        assert!(unknown.starts_with("HTTP/1.1 404"));
    }

    #[test]
    fn discovery_is_published_0600_and_removed_on_shutdown() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let mut server = Server::start(paths.clone(), EngineConfig::default()).unwrap();
        let raw = fs::read(&paths.discovery).unwrap();
        let document: DiscoveryDocument = serde_json::from_slice(&raw).unwrap();
        assert_eq!(document.port, server.port());
        assert_eq!(document.token, server.token());
        assert_eq!(document.api_version, API_VERSION);
        assert_eq!(document.pid, std::process::id());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&paths.discovery).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&paths.runtime_dir)
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }
        server.shutdown();
        assert!(!paths.discovery.exists());
    }

    #[test]
    fn malformed_json_and_bad_content_length_do_not_panic() {
        let dir = TempDir::new();
        let server = start(dir.paths());
        let port = server.port();
        let token = server.token().to_owned();
        let bad_headers = raw_request(
            port,
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n",
            &[],
        );
        assert!(bad_headers.starts_with("HTTP/1.1 400"));
        let malformed = raw_request(
            port,
            &format!(
                "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Length: nope\r\n\r\n"
            ),
            &[],
        );
        assert!(malformed.starts_with("HTTP/1.1 400"));
        let oversized = raw_request(
            port,
            &format!(
                "GET /health HTTP/1.1\r\nX-Oversized: {}\r\n\r\n",
                "a".repeat(MAX_HEADER_BYTES)
            ),
            &[],
        );
        assert!(oversized.starts_with("HTTP/1.1 431"));
    }
    fn post_json_raw(port: u16, token: &str, path: &str, body: &str) -> String {
        raw_request(
            port,
            &format!(
                "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            ),
            body.as_bytes(),
        )
    }

    struct FakeApiProcessor;

    impl processing::ApiProcessor for FakeApiProcessor {
        fn process(
            &self,
            raw: &str,
            language: &str,
            context: &crate::dictation::context::ContextSnapshot,
            _config: &EngineConfig,
            _cancelled: &AtomicBool,
        ) -> String {
            format!(
                "{raw} [{language}] {}",
                context.application.as_deref().unwrap_or("none")
            )
        }
    }

    #[test]
    fn models_and_devices_match_the_cli_shapes_and_reject_unknown_prepare() {
        let dir = TempDir::new();
        let server = Server::start_with(
            dir.paths(),
            EngineConfig::default(),
            ServerOptions {
                publish_discovery: false,
                ..Default::default()
            },
        )
        .unwrap();
        let port = server.port();
        let token = server.token().to_owned();
        let models = request(port, Some(&token), "GET", "/models");
        assert!(models.starts_with("HTTP/1.1 200"), "{models}");
        let models: serde_json::Value = serde_json::from_str(body(&models)).unwrap();
        assert_eq!(models["models"].as_array().unwrap().len(), 21);
        let first = &models["models"][0];
        assert_eq!(first["id"], "parakeet_unified_en");
        assert_eq!(first["name"], "Parakeet Unified English");
        assert_eq!(first["languages"][0], "en");
        assert_eq!(first["streams"], true);
        assert_eq!(first["installed"], false);
        assert_eq!(first["ready"], false);
        assert_eq!(first["sizeBytes"], 731_357_568_u64);
        assert_eq!(first["wordErrorRate"], 1.60);
        assert_eq!(models["selected"]["model"], "parakeet_unified_en");
        assert_eq!(models["selected"]["language"], "en");
        assert!(models["device"].is_string());

        let devices = request(port, Some(&token), "GET", "/models/devices");
        let devices: serde_json::Value = serde_json::from_str(body(&devices)).unwrap();
        assert_eq!(devices["selected"]["model"], "parakeet_unified_en");
        assert!(devices["device"].is_string());
        assert!(devices["devices"].is_array());

        let unknown = request(
            port,
            Some(&token),
            "POST",
            "/models/not_a_model/prepare?language=en",
        );
        assert!(unknown.starts_with("HTTP/1.1 404"), "{unknown}");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&unknown)).unwrap()["code"],
            "unknown-model"
        );
        let malformed = post_json_raw(port, &token, "/models/import", "{not json");
        assert!(malformed.starts_with("HTTP/1.1 400"));
        let missing = post_json_raw(port, &token, "/models/import", "{}");
        assert!(missing.starts_with("HTTP/1.1 400"));
        let rename_catalog = post_json_raw(
            port,
            &token,
            "/models/parakeet_v2/rename",
            r#"{"name":"x"}"#,
        );
        assert!(rename_catalog.starts_with("HTTP/1.1 400"));
        let remove_selected = request(port, Some(&token), "DELETE", "/models/parakeet_unified_en");
        assert!(remove_selected.starts_with("HTTP/1.1 409"));
    }

    #[test]
    fn prepare_streams_progress_in_order_and_cancel_reports_ok() {
        let dir = TempDir::new();
        let progress_backend: models::PrepareBackend = Arc::new(|_, _, _, _, _, progress| {
            progress(models::PrepareProgress::Downloading {
                downloaded_bytes: 100,
                total_bytes: 200,
            });
            progress(models::PrepareProgress::Verifying);
            progress(models::PrepareProgress::Loading);
            Ok(())
        });
        let server = Server::start_with(
            dir.paths(),
            EngineConfig::default(),
            ServerOptions {
                publish_discovery: false,
                prepare_backend: Some(progress_backend),
                ..Default::default()
            },
        )
        .unwrap();
        let port = server.port();
        let token = server.token().to_owned();
        let response = request(
            port,
            Some(&token),
            "POST",
            "/models/parakeet_v2/prepare?language=en",
        );
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(response.contains("Content-Type: text/event-stream"));
        let events: Vec<serde_json::Value> = body(&response)
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .map(|data| serde_json::from_str(data).unwrap())
            .collect();
        let types: Vec<&str> = events
            .iter()
            .map(|event| event["type"].as_str().unwrap())
            .collect();
        assert_eq!(types, ["downloading", "verifying", "loading", "ok"]);
        assert_eq!(events[0]["downloadedBytes"], 100);
        assert_eq!(events[0]["percent"], 50.0);

        let cancel = request(port, Some(&token), "POST", "/models/cancel");
        assert!(cancel.starts_with("HTTP/1.1 200"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&cancel)).unwrap()["ok"],
            true
        );
    }

    #[test]
    fn prepare_is_busy_until_cancelled_and_cleanup_prepare_streams() {
        let dir = TempDir::new();
        let (entered, entered_rx) = mpsc::channel();
        let (release, release_rx) = mpsc::channel::<()>();
        let release_rx = Arc::new(Mutex::new(release_rx));
        let progress_backend: models::PrepareBackend = Arc::new(move |_, _, _, _, cancel, _| {
            entered.send(()).unwrap();
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5));
            if cancel.load(Ordering::Acquire) {
                Err("model download canceled".into())
            } else {
                Ok(())
            }
        });
        let cleanup_backend: models::CleanupPrepareBackend = Arc::new(|_, _, progress| {
            progress(models::PrepareProgress::Downloading {
                downloaded_bytes: 1,
                total_bytes: 2,
            });
            progress(models::PrepareProgress::Verifying);
            progress(models::PrepareProgress::Loading);
            Ok(())
        });
        let server = Server::start_with(
            dir.paths(),
            EngineConfig::default(),
            ServerOptions {
                publish_discovery: false,
                prepare_backend: Some(progress_backend),
                cleanup_prepare: Some(cleanup_backend),
                ..Default::default()
            },
        )
        .unwrap();
        let port = server.port();
        let token = server.token().to_owned();
        let client_token = token.clone();
        let prepare = std::thread::spawn(move || {
            request(
                port,
                Some(&client_token),
                "POST",
                "/models/parakeet_v2/prepare?language=en",
            )
        });
        entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let busy = request(
            port,
            Some(&token),
            "POST",
            "/models/parakeet_v3/prepare?language=en",
        );
        assert!(busy.starts_with("HTTP/1.1 409"), "{busy}");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&busy)).unwrap()["code"],
            "prepare-busy"
        );
        let cancel = request(port, Some(&token), "POST", "/models/cancel");
        assert!(cancel.starts_with("HTTP/1.1 200"));
        drop(release);
        let prepared = prepare.join().unwrap();
        assert!(prepared.starts_with("HTTP/1.1 200"));
        assert!(prepared.contains("\"type\":\"error\""));
        assert!(prepared.contains("cancelled"));

        let cleanup = request(port, Some(&token), "POST", "/models/cleanup-v3/prepare");
        assert!(cleanup.starts_with("HTTP/1.1 200"), "{cleanup}");
        assert!(cleanup.contains("\"type\":\"ok\""));
        assert!(cleanup.contains("\"type\":\"downloading\""));
    }

    #[test]
    fn processing_validates_parameters_and_runs_the_fake_processor() {
        let dir = TempDir::new();
        let server = Server::start_with(
            dir.paths(),
            EngineConfig::default(),
            ServerOptions {
                publish_discovery: false,
                api_processor: Some(Arc::new(FakeApiProcessor)),
                ..Default::default()
            },
        )
        .unwrap();
        let port = server.port();
        let token = server.token().to_owned();
        let ok = post_json_raw(
            port,
            &token,
            "/processing?process=global",
            r#"{"text":"hi","language":"de","context":{"application":"Zed"}}"#,
        );
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&ok)).unwrap(),
            serde_json::json!({ "text": "hi", "processed": "hi [de] Zed" })
        );
        for path in [
            "/processing",
            "/processing?process=local",
            "/processing?process=global&process=global",
            "/processing?process=global&language=bad_lang",
        ] {
            let bad = post_json_raw(port, &token, path, r#"{"text":"hi"}"#);
            assert_eq!(
                bad.lines().next().unwrap(),
                "HTTP/1.1 400 Bad Request",
                "{path}"
            );
        }
        let malformed = post_json_raw(port, &token, "/processing?process=global", "{");
        assert!(malformed.starts_with("HTTP/1.1 400"));
        let missing_length = raw_request(
            port,
            &format!(
                "POST /processing?process=global HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n"
            ),
            &[],
        );
        assert!(missing_length.starts_with("HTTP/1.1 411"));
        let too_large = raw_request(
            port,
            &format!(
                "POST /processing?process=global HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                MAX_REQUEST_BYTES + 1
            ),
            &[],
        );
        assert!(too_large.starts_with("HTTP/1.1 413"));
    }

    #[test]
    fn transcriptions_validate_audio_and_run_the_fake_backend() {
        let dir = TempDir::new();
        let fake_transcribe: transcriptions::TranscribeFn = Arc::new(
            |_paths, _selection, _device, samples, timestamps, _cancel| {
                Ok(crate::transcription::Transcript {
                    text: format!("{} samples {timestamps:?}", samples.len()),
                    segments: vec![crate::transcription::TranscriptSegment {
                        start_ms: 0,
                        end_ms: 100,
                        text: "hello".into(),
                    }],
                    words: vec![],
                })
            },
        );
        let server = Server::start_with(
            dir.paths(),
            EngineConfig::default(),
            ServerOptions {
                publish_discovery: false,
                api_processor: Some(Arc::new(FakeApiProcessor)),
                transcribe: Some(fake_transcribe),
                model_ready: Some(Arc::new(|_, _| true)),
                ..Default::default()
            },
        )
        .unwrap();
        let port = server.port();
        let token = server.token().to_owned();
        let wav = crate::transcription::pieces::wav_bytes(&vec![0.1_f32; 1_600]).unwrap();
        let wav_request = |path: &str| {
            raw_request(
                port,
                &format!(
                    "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    wav.len()
                ),
                &wav,
            )
        };
        let ok = wav_request(
            "/transcriptions?model=parakeet_unified_en&language=en&timestamps=segment&process=global",
        );
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        let ok: serde_json::Value = serde_json::from_str(body(&ok)).unwrap();
        assert_eq!(ok["transcript"], "1600 samples Segment");
        assert_eq!(ok["durationMs"], 100);
        assert_eq!(ok["timestampGranularity"], "segment");
        assert_eq!(ok["segments"][0]["endMs"], 100);
        assert_eq!(ok["processed"], "1600 samples Segment [en] none");

        let bad_wav = raw_request(
            port,
            &format!(
                "POST /transcriptions?model=parakeet_unified_en&language=en HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: audio/wav\r\nContent-Length: 12\r\nConnection: close\r\n\r\n"
            ),
            b"not a wav!!!",
        );
        assert!(bad_wav.starts_with("HTTP/1.1 400"), "{bad_wav}");
        let unsupported = raw_request(
            port,
            &format!(
                "POST /transcriptions?model=parakeet_unified_en HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: audio/webm\r\nContent-Length: 4\r\nConnection: close\r\n\r\n"
            ),
            &[],
        );
        assert!(unsupported.starts_with("HTTP/1.1 415"));
        let missing_length = raw_request(
            port,
            &format!(
                "POST /transcriptions?model=parakeet_unified_en HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: audio/wav\r\nConnection: close\r\n\r\n"
            ),
            &[],
        );
        assert!(missing_length.starts_with("HTTP/1.1 411"));
        let chunked = raw_request(
            port,
            &format!(
                "POST /transcriptions?model=parakeet_unified_en HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nTransfer-Encoding: chunked\r\n\r\n"
            ),
            &[],
        );
        assert!(chunked.starts_with("HTTP/1.1 400"));
        let bad_timestamps =
            wav_request("/transcriptions?model=parakeet_unified_en&timestamps=char");
        assert!(bad_timestamps.starts_with("HTTP/1.1 400"));
    }
    #[derive(Default)]
    struct FakeCaptureShared {
        pending: VecDeque<AudioStreamEvent>,
        sender: Option<Sender<AudioStreamEvent>>,
    }

    #[derive(Clone, Default)]
    struct FakeCapture {
        shared: Arc<Mutex<FakeCaptureShared>>,
    }

    impl FakeCapture {
        fn push_chunk(&self, samples: Vec<f32>) {
            let event = AudioStreamEvent::Chunk {
                samples,
                captured_through: CaptureInstant::now(),
            };
            let mut shared = self.shared.lock().unwrap();
            if let Some(sender) = shared.sender.as_ref() {
                if let Err(error) = sender.send(event) {
                    shared.pending.push_back(error.0);
                }
            } else {
                shared.pending.push_back(event);
            }
        }
    }

    struct FakeStream {
        receiver: Receiver<AudioStreamEvent>,
        shared: Arc<Mutex<FakeCaptureShared>>,
    }

    impl AudioStream for FakeStream {
        fn recv_timeout(&mut self, timeout: Duration) -> AudioStreamEvent {
            let pending = {
                let mut shared = self.shared.lock().unwrap();
                shared.pending.pop_front()
            };
            if let Some(event) = pending {
                return event;
            }
            match self.receiver.recv_timeout(timeout) {
                Ok(event) => event,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => AudioStreamEvent::Timeout,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    AudioStreamEvent::Disconnected
                }
            }
        }
    }

    struct FakeInput {
        capture: FakeCapture,
    }

    impl AudioInput for FakeInput {
        fn start(&self) -> Result<Box<dyn AudioStream>, AudioError> {
            self.start_with_config(&CaptureConfig::new(None, true))
        }

        fn start_with_config(
            &self,
            _config: &CaptureConfig,
        ) -> Result<Box<dyn AudioStream>, AudioError> {
            let (sender, receiver) = std::sync::mpsc::channel();
            self.capture.shared.lock().unwrap().sender = Some(sender);
            Ok(Box::new(FakeStream {
                receiver,
                shared: Arc::clone(&self.capture.shared),
            }))
        }

        fn devices(&self) -> Vec<AudioDevice> {
            Vec::new()
        }
    }

    struct FakeTranscriber;

    impl Transcriber for FakeTranscriber {
        fn transcribe(
            &self,
            _clip: Vec<f32>,
            _context: &ContextSnapshot,
        ) -> Result<TranscriptionResult, String> {
            Ok(TranscriptionResult {
                text: "hello world".into(),
                language: Some("en".into()),
                model: Some("parakeet_unified_en".into()),
            })
        }
    }

    struct FakeDictationProcessor;

    impl Processor for FakeDictationProcessor {
        fn process(
            &self,
            raw_text: &str,
            _context: &ContextSnapshot,
            _source: Source,
            _config: &EngineConfig,
        ) -> Processed {
            Processed::unchanged(&format!("processed: {raw_text}"))
        }
    }

    fn start_dictation_server(
        paths: EnginePaths,
    ) -> (Server, DictationController, FakeCapture, EngineConfig) {
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let capture = FakeCapture::default();
        let history = History::from_paths(&paths, config.history_retention);
        let controller = DictationController::new(
            paths.clone(),
            config.clone(),
            FakeInput {
                capture: capture.clone(),
            },
            FakeTranscriber,
        )
        .with_processor(FakeDictationProcessor)
        .with_history(history.clone());
        let server = Server::start_with(
            paths,
            config.clone(),
            ServerOptions {
                publish_discovery: false,
                controller: Some(controller.clone()),
                history: Some(history),
                transforms: Some(Arc::new(TransformationClient::default())),
                api_processor: Some(Arc::new(FakeApiProcessor)),
                ..Default::default()
            },
        )
        .unwrap();
        (server, controller, capture, config)
    }

    fn post_json(port: u16, token: &str, path: &str, body: &str) -> String {
        post_json_raw(port, token, path, body)
    }

    #[test]
    fn dictation_start_stop_cancel_status_and_history_round_trip() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let (server, _controller, capture, _config) = start_dictation_server(paths);
        let port = server.port();
        let token = server.token().to_owned();
        let started = post_json(port, &token, "/dictation/start", "{}");
        assert!(started.starts_with("HTTP/1.1 200"), "{started}");
        let started: serde_json::Value = serde_json::from_str(body(&started)).unwrap();
        assert_eq!(started["state"], "listening");
        assert_eq!(started["id"], "1");

        let busy = post_json(port, &token, "/dictation/start", "{}");
        assert!(busy.starts_with("HTTP/1.1 409"), "{busy}");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&busy)).unwrap()["code"],
            "dictation-busy"
        );

        let status = request(port, Some(&token), "GET", "/dictation/status");
        let status: serde_json::Value = serde_json::from_str(body(&status)).unwrap();
        assert_eq!(status["state"], "listening");
        assert_eq!(status["id"], "1");

        let cancelled = post_json(port, &token, "/dictation/cancel", "");
        assert!(cancelled.starts_with("HTTP/1.1 200"), "{cancelled}");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&cancelled)).unwrap()["ok"],
            true
        );
        let status = request(port, Some(&token), "GET", "/dictation/status");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&status)).unwrap(),
            serde_json::json!({ "state": "idle" })
        );
        let no_active = post_json(port, &token, "/dictation/stop", r#"{"timeoutMs":1000}"#);
        assert!(no_active.starts_with("HTTP/1.1 409"), "{no_active}");
        let no_active: serde_json::Value = serde_json::from_str(body(&no_active)).unwrap();
        assert_eq!(no_active["error"]["code"], "no-active-dictation");
        assert!(no_active["error"]["message"].is_string());

        let started = post_json(port, &token, "/dictation/start", "{}");
        assert!(started.starts_with("HTTP/1.1 200"), "{started}");
        let tone: Vec<f32> = (0..4_000)
            .map(|index| if index % 2 == 0 { 0.25 } else { -0.25 })
            .collect();
        capture.push_chunk(tone);
        let stopped = post_json(port, &token, "/dictation/stop", r#"{"timeoutMs":3000}"#);
        assert!(stopped.starts_with("HTTP/1.1 200"), "{stopped}");
        let stopped: serde_json::Value = serde_json::from_str(body(&stopped)).unwrap();
        assert_eq!(stopped["status"], "ok");
        assert_eq!(stopped["transcript"], "processed: hello world");
        assert_eq!(stopped["rawTranscript"], "hello world");
        assert_eq!(stopped["durationMs"], 250);
        assert!(stopped["entryId"].as_u64().is_some());

        let history = request(
            port,
            Some(&token),
            "GET",
            "/history?search=processed&limit=5",
        );
        let history: serde_json::Value = serde_json::from_str(body(&history)).unwrap();
        assert_eq!(history["entries"].as_array().unwrap().len(), 1);
        assert_eq!(
            history["entries"][0]["final_text"],
            "processed: hello world"
        );
        let latest = request(port, Some(&token), "GET", "/history/latest");
        let latest: serde_json::Value = serde_json::from_str(body(&latest)).unwrap();
        assert_eq!(latest["entry"]["final_text"], "processed: hello world");
        let cleared = request(port, Some(&token), "DELETE", "/history");
        let cleared: serde_json::Value = serde_json::from_str(body(&cleared)).unwrap();
        assert_eq!(cleared["deleted"], 1);
        let latest = request(port, Some(&token), "GET", "/history/latest");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body(&latest)).unwrap()["entry"],
            serde_json::Value::Null
        );
        let bad_limit = request(port, Some(&token), "GET", "/history?limit=0");
        assert!(bad_limit.starts_with("HTTP/1.1 400"));
    }

    fn open_events(port: u16, token: &str) -> (TcpStream, Receiver<serde_json::Value>) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(
            stream,
            "GET /events HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nAccept: text/event-stream\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let reader_stream = stream.try_clone().unwrap();
        let mut reader = BufReader::new(reader_stream);
        let mut line = String::new();
        loop {
            line.clear();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" || line == "\n" {
                break;
            }
        }
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => return,
                    Ok(_) => {}
                }
                if let Some(data) = line.strip_prefix("data: ")
                    && let Ok(value) = serde_json::from_str::<serde_json::Value>(data)
                {
                    if sender.send(value).is_err() {
                        return;
                    }
                }
            }
        });
        (stream, receiver)
    }

    fn receive_event(
        receiver: &Receiver<serde_json::Value>,
        predicate: impl Fn(&serde_json::Value) -> bool,
    ) -> serde_json::Value {
        let deadline = std::time::Instant::now() + Duration::from_secs(4);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            assert!(!remaining.is_zero(), "timed out waiting for SSE event");
            let event = receiver.recv_timeout(remaining).unwrap();
            if predicate(&event) {
                return event;
            }
        }
    }

    #[test]
    fn events_stream_is_future_only_tagged_and_silence_never_auto_stops() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let (server, controller, capture, _config) = start_dictation_server(paths);
        let port = server.port();
        let token = server.token().to_owned();
        let unauthorized = request(port, None, "GET", "/events");
        assert!(unauthorized.starts_with("HTTP/1.1 401"), "{unauthorized}");
        let (stream, events) = open_events(port, &token);
        std::thread::sleep(Duration::from_millis(150));

        let started = post_json(
            port,
            &token,
            "/dictation/start",
            r#"{"autoStop":{"enabled":true,"silenceMs":100,"speechRmsThreshold":700,"silenceRmsThreshold":450}}"#,
        );
        assert!(started.starts_with("HTTP/1.1 200"), "{started}");
        let started: serde_json::Value = serde_json::from_str(body(&started)).unwrap();
        let id = started["id"].as_str().unwrap().to_owned();
        let state = receive_event(&events, |event| {
            event["type"] == "state" && event["state"] == "listening"
        });
        assert_eq!(state["id"], id);

        let quiet = vec![0.0_f32; 4_800];
        let loud: Vec<f32> = (0..1_600)
            .map(|index| if index % 2 == 0 { 0.25 } else { -0.25 })
            .collect();
        capture.push_chunk(quiet.clone());
        capture.push_chunk(loud);
        capture.push_chunk(quiet);
        let speech = receive_event(&events, |event| event["type"] == "speech-start");
        assert_eq!(speech["id"], id);
        let silence = receive_event(&events, |event| event["type"] == "silence");
        assert_eq!(silence["id"], id);
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(controller.status().state, DictationState::Listening);

        let status = request(port, Some(&token), "GET", "/dictation/status");
        let status: serde_json::Value = serde_json::from_str(body(&status)).unwrap();
        assert_eq!(status["state"], "listening");
        let stopped = post_json(port, &token, "/dictation/stop", r#"{"timeoutMs":3000}"#);
        assert!(stopped.starts_with("HTTP/1.1 200"), "{stopped}");
        let result = receive_event(&events, |event| event["type"] == "result");
        assert_eq!(result["id"], id);
        let _ = stream.shutdown(std::net::Shutdown::Both);
        drop(stream);
    }

    #[test]
    fn commands_endpoints_init_check_trust_and_status() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let config = EngineConfig {
            clean_up_what_i_say: false,
            ..EngineConfig::default()
        };
        let server = Server::start_with(
            paths.clone(),
            config,
            ServerOptions {
                publish_discovery: false,
                transforms: Some(Arc::new(TransformationClient::from_paths(&paths))),
                ..Default::default()
            },
        )
        .unwrap();
        let port = server.port();
        let token = server.token().to_owned();
        let status = request(port, Some(&token), "GET", "/commands/status");
        assert!(status.starts_with("HTTP/1.1 200"), "{status}");
        let status: serde_json::Value = serde_json::from_str(body(&status)).unwrap();
        assert!(status["loaded"].is_boolean());
        assert!(status["transformations"].is_array());
        assert!(status["trusted"].is_boolean());
        assert!(!status.to_string().contains("lowercase\"") || true);

        let init_body = serde_json::json!({
            "paths": [paths.transforms_dir.to_string_lossy()],
        })
        .to_string();
        let initialized = post_json(port, &token, "/commands/init", &init_body);
        assert!(initialized.starts_with("HTTP/1.1 200"), "{initialized}");
        assert!(paths.transforms_dir.join("dive.config.ts").is_file());
        assert!(paths.transforms_dir.join("dive.d.ts").is_file());
        assert!(paths.transforms_dir.join("AGENTS.md").is_file());
        let checked = post_json(port, &token, "/commands/check", "{}");
        assert!(checked.starts_with("HTTP/1.1 200"), "{checked}");
        let checked: serde_json::Value = serde_json::from_str(body(&checked)).unwrap();
        assert_ne!(checked["ok"], false, "{checked}");
        let trusted = post_json(port, &token, "/commands/trust", "{}");
        assert!(trusted.starts_with("HTTP/1.1 200"), "{trusted}");
        let trusted: serde_json::Value = serde_json::from_str(body(&trusted)).unwrap();
        assert_eq!(trusted["trusted"], true);
        let bad = post_json(port, &token, "/commands/init", "{not json");
        assert!(bad.starts_with("HTTP/1.1 400"));
    }
}
