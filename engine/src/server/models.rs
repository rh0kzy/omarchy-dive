//! Model catalog, devices, preparation SSE, cancellation and custom-model
//! management. Adapted in shape from Hex `src/local_api/model_prepare.rs`
//! (MIT, Copyright 2026 Christopher Langton).

use std::collections::VecDeque;
use std::net::TcpStream;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, TryRecvError};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::json;

use crate::config::{EngineConfig, TranscriptionDevice, TranscriptionSelection};
use crate::dictation::cleanup;
use crate::dictation::cleanup::model::TAGGER_V3_ONNX;
use crate::models::{
    CustomStatus, ModelDefinition, ModelRef, TranscriptionModelId, catalog_models,
    custom_definition, custom_models, custom_status, definition, import_custom, is_known_language,
    model_path, remove_model, rename_custom, repair_custom, resolve_model_file, verify_installed,
};
use crate::paths::EnginePaths;
use crate::transcription::local_transcriber::LocalTranscriber;

use super::HttpContext;
use super::http::{
    BodyReadError, HttpRequest, HttpResponse, body_read_response, read_body_bounded,
    write_keep_alive, write_sse, write_sse_headers,
};
use super::{RequestAction, Streaming, UPLOAD_DEADLINE};

const MAX_MODEL_BODY_BYTES: usize = super::MAX_REQUEST_BYTES;
const PREPARE_KEEP_ALIVE: Duration = Duration::from_secs(5);
const PREPARE_POLL: Duration = Duration::from_millis(50);
const PREPARE_CANCEL_GRACE: Duration = Duration::from_millis(250);
const PREPARE_JOIN_GRACE: Duration = Duration::from_millis(250);

/// One progress stage reported over the SSE prepare stream.
#[derive(Clone, Debug)]
pub enum PrepareProgress {
    Downloading {
        downloaded_bytes: u64,
        total_bytes: u64,
    },
    Verifying,
    Loading,
}

/// Model preparation backend seam (default downloads/verifies/loads; tests
/// substitute a fake that emits progress without touching the network).
pub type PrepareBackend = Arc<
    dyn Fn(
            &EnginePaths,
            &ModelRef,
            &TranscriptionSelection,
            TranscriptionDevice,
            &AtomicBool,
            &dyn Fn(PrepareProgress),
        ) -> Result<(), String>
        + Send
        + Sync,
>;

/// Cleanup-v3 preparation backend seam.
pub type CleanupPrepareBackend = Arc<
    dyn Fn(&EnginePaths, &AtomicBool, &dyn Fn(PrepareProgress)) -> Result<(), String> + Send + Sync,
>;

pub struct PrepareState {
    busy: AtomicBool,
    cancel: Mutex<Option<Arc<AtomicBool>>>,
}

impl Default for PrepareState {
    fn default() -> Self {
        Self {
            busy: AtomicBool::new(false),
            cancel: Mutex::new(None),
        }
    }
}

impl PrepareState {
    pub(super) fn cancel(&self) -> bool {
        let guard = self
            .cancel
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(cancel) = guard.as_ref() {
            cancel.store(true, Ordering::Release);
            true
        } else {
            false
        }
    }

    fn begin(self: &Arc<Self>) -> Option<(Arc<AtomicBool>, PrepareGuard)> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()?;
        let cancel = Arc::new(AtomicBool::new(false));
        *self
            .cancel
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(cancel.clone());
        Some((
            cancel.clone(),
            PrepareGuard {
                state: Arc::clone(self),
                cancel,
            },
        ))
    }
}

/// Releases the prepare slot when the streaming request finishes.
struct PrepareGuard {
    state: Arc<PrepareState>,
    cancel: Arc<AtomicBool>,
}

impl Drop for PrepareGuard {
    fn drop(&mut self) {
        {
            let mut guard = self
                .state
                .cancel
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if guard
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &self.cancel))
            {
                *guard = None;
            }
        }
        self.state.busy.store(false, Ordering::Release);
    }
}

pub(super) fn default_prepare(
    paths: &EnginePaths,
    model: &ModelRef,
    selection: &TranscriptionSelection,
    device: TranscriptionDevice,
    cancel: &AtomicBool,
    progress: &dyn Fn(PrepareProgress),
) -> Result<(), String> {
    crate::models::download_and_install(paths, model, cancel, |downloaded, total| {
        progress(PrepareProgress::Downloading {
            downloaded_bytes: downloaded,
            total_bytes: total,
        });
    })
    .map_err(|error| format!("{error:#}"))?;
    if cancel.load(Ordering::Acquire) {
        return Err("model download canceled".into());
    }
    progress(PrepareProgress::Verifying);
    verify_installed(paths, model, cancel).map_err(|error| format!("{error:#}"))?;
    if cancel.load(Ordering::Acquire) {
        return Err("model download canceled".into());
    }
    progress(PrepareProgress::Loading);
    let mut transcriber =
        LocalTranscriber::load(paths, selection, device, cancel).map_err(|e| format!("{e:#}"))?;
    transcriber.prewarm().map_err(|e| format!("{e:#}"))?;
    drop(transcriber);
    Ok(())
}

pub(super) fn default_cleanup_prepare(
    paths: &EnginePaths,
    cancel: &AtomicBool,
    progress: &dyn Fn(PrepareProgress),
) -> Result<(), String> {
    let folder = paths.models_dir.join(TAGGER_V3_ONNX.root);
    let total = TAGGER_V3_ONNX.bytes;
    if !cleanup::is_installed(&folder) {
        let partial = TAGGER_V3_ONNX.partial(&paths.models_dir);
        let downloaded = std::fs::metadata(&partial)
            .map(|metadata| metadata.len().min(total))
            .unwrap_or(0);
        progress(PrepareProgress::Downloading {
            downloaded_bytes: downloaded,
            total_bytes: total,
        });
        cleanup::model::install_folder(
            &TAGGER_V3_ONNX,
            &paths.models_dir,
            cleanup::is_installed,
            |partial| cleanup::model::download_cleanup_archive(&TAGGER_V3_ONNX, partial, cancel),
        )
        .map_err(|error| error.to_string())?;
    } else {
        progress(PrepareProgress::Downloading {
            downloaded_bytes: total,
            total_bytes: total,
        });
    }
    if cancel.load(Ordering::Acquire) {
        return Err("model download canceled".into());
    }
    progress(PrepareProgress::Verifying);
    if !cleanup::is_installed(&folder) {
        return Err("the cleanup model bundle is invalid".into());
    }
    progress(PrepareProgress::Loading);
    cleanup::warm();
    Ok(())
}

fn progress_event(progress: &PrepareProgress) -> serde_json::Value {
    match progress {
        PrepareProgress::Downloading {
            downloaded_bytes,
            total_bytes,
        } => {
            let percent = if *total_bytes > 0 {
                (*downloaded_bytes as f64 * 100.0 / *total_bytes as f64).clamp(0.0, 100.0)
            } else {
                0.0
            };
            json!({
                "type": "downloading",
                "downloadedBytes": downloaded_bytes,
                "totalBytes": total_bytes,
                "percent": percent,
            })
        }
        PrepareProgress::Verifying => json!({ "type": "verifying" }),
        PrepareProgress::Loading => json!({ "type": "loading" }),
    }
}

fn error_event(code: &str, message: &str) -> serde_json::Value {
    json!({
        "type": "error",
        "code": code,
        "message": message,
        "error": { "code": code, "message": message },
    })
}

fn prepare_error_code(message: &str, cancelled: bool) -> &'static str {
    if cancelled || message.to_ascii_lowercase().contains("cancel") {
        return "cancelled";
    }
    let lower = message.to_ascii_lowercase();
    if lower.contains("checksum") || lower.contains("expected") {
        "verification-failed"
    } else if lower.contains("load") || lower.contains("model") {
        "load-failed"
    } else {
        "download-failed"
    }
}

struct PrepareShared {
    inner: Mutex<PrepareInner>,
    changed: Condvar,
}

struct PrepareInner {
    queue: VecDeque<PrepareProgress>,
}

impl PrepareShared {
    fn new() -> Self {
        Self {
            inner: Mutex::new(PrepareInner {
                queue: VecDeque::new(),
            }),
            changed: Condvar::new(),
        }
    }

    fn push(&self, progress: PrepareProgress) {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if matches!(progress, PrepareProgress::Downloading { .. })
            && matches!(
                inner.queue.back(),
                Some(PrepareProgress::Downloading { .. })
            )
        {
            *inner.queue.back_mut().expect("checked back") = progress;
        } else {
            inner.queue.push_back(progress);
        }
        self.changed.notify_all();
    }

    fn drain(&self) -> Vec<PrepareProgress> {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.queue.drain(..).collect()
    }
}

fn write_prepare_progress(
    stream: &mut TcpStream,
    shared: &PrepareShared,
    last_keep_alive: &mut Instant,
) -> bool {
    for event in shared.drain() {
        if write_sse(stream, &progress_event(&event)).is_err() {
            return false;
        }
        *last_keep_alive = Instant::now();
    }
    true
}

fn stream_prepare(
    stream: &mut TcpStream,
    context: &HttpContext,
    cancel: Arc<AtomicBool>,
    guard: PrepareGuard,
    run: impl FnOnce(&Arc<AtomicBool>, &dyn Fn(PrepareProgress)) -> Result<(), String> + Send + 'static,
) {
    if write_sse_headers(stream).is_err() {
        return;
    }
    let shared = Arc::new(PrepareShared::new());
    let (result_sender, result_receiver) = mpsc::sync_channel(1);
    let worker_shared = shared.clone();
    let worker_cancel = cancel.clone();
    let worker = thread::Builder::new()
        .name("voice-model-prepare".into())
        .spawn(move || {
            let progress = |event: PrepareProgress| worker_shared.push(event);
            let result = run(&worker_cancel, &progress);
            let _ = result_sender.send(result);
        });
    let Ok(worker) = worker else {
        let _ = write_sse(
            stream,
            &error_event("internal", "Model preparation stopped unexpectedly."),
        );
        return;
    };

    let mut last_keep_alive = Instant::now();
    let mut cancel_deadline: Option<Instant> = None;
    let mut terminal: Option<(Result<(), String>, Option<&'static str>)> = None;
    let mut client_connected = true;
    loop {
        if context.shutdown.load(Ordering::Acquire) {
            cancel.store(true, Ordering::Release);
            break;
        }
        if !write_prepare_progress(stream, &shared, &mut last_keep_alive) {
            cancel.store(true, Ordering::Release);
            client_connected = false;
            break;
        }
        match result_receiver.try_recv() {
            Ok(result) => {
                let _ = write_prepare_progress(stream, &shared, &mut last_keep_alive);
                terminal = Some((result, None));
                break;
            }
            Err(TryRecvError::Disconnected) => {
                let _ = write_prepare_progress(stream, &shared, &mut last_keep_alive);
                terminal = Some((
                    Err("Model preparation stopped unexpectedly.".into()),
                    Some("internal"),
                ));
                break;
            }
            Err(TryRecvError::Empty) => {}
        }
        if cancel.load(Ordering::Acquire) {
            let deadline =
                *cancel_deadline.get_or_insert_with(|| Instant::now() + PREPARE_CANCEL_GRACE);
            if Instant::now() >= deadline {
                terminal = Some((
                    Err("Model preparation was cancelled.".into()),
                    Some("cancelled"),
                ));
                break;
            }
        }
        if last_keep_alive.elapsed() >= PREPARE_KEEP_ALIVE {
            if write_keep_alive(stream).is_err() {
                cancel.store(true, Ordering::Release);
                client_connected = false;
                break;
            }
            last_keep_alive = Instant::now();
        }
        let timeout = cancel_deadline
            .map(|deadline| {
                deadline
                    .saturating_duration_since(Instant::now())
                    .min(PREPARE_POLL)
            })
            .unwrap_or(PREPARE_POLL);
        let inner = shared
            .inner
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if inner.queue.is_empty() && timeout > Duration::ZERO {
            let _ = shared.changed.wait_timeout(inner, timeout);
        }
    }
    if client_connected && let Some((result, forced_code)) = terminal {
        match result {
            Ok(()) => {
                let _ = write_sse(stream, &json!({ "type": "ok" }));
            }
            Err(message) => {
                let code = forced_code.unwrap_or_else(|| {
                    prepare_error_code(&message, cancel.load(Ordering::Acquire))
                });
                tracing::error!(code, %message, "model preparation failed");
                let _ = write_sse(stream, &error_event(code, &message));
            }
        }
    }
    let join_deadline = Instant::now() + PREPARE_JOIN_GRACE;
    while !worker.is_finished() && Instant::now() < join_deadline {
        thread::sleep(Duration::from_millis(5));
    }
    if worker.is_finished() {
        if worker.join().is_err() {
            tracing::error!("model prepare worker panicked");
        }
    } else {
        tracing::warn!("model prepare worker did not stop promptly; detaching");
        drop(worker);
    }
    drop(guard);
}

fn read_json<T: for<'de> Deserialize<'de>>(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &HttpContext,
) -> Result<T, HttpResponse> {
    if !request.has_content_type("application/json") {
        return Err(HttpResponse::code(415, "unsupported-content-type"));
    }
    let Some(content_length) = request.content_length else {
        return Err(HttpResponse::code(411, "length-required"));
    };
    if content_length > MAX_MODEL_BODY_BYTES {
        return Err(HttpResponse::code(413, "request-too-large"));
    }
    let mut body = request.body_prefix.clone();
    if let Err(error) = read_body_bounded(
        stream,
        content_length,
        &mut body,
        &context.shutdown,
        MAX_MODEL_BODY_BYTES,
        UPLOAD_DEADLINE,
    ) {
        return Err(match error {
            BodyReadError::Shutdown => HttpResponse::empty(503),
            error => body_read_response(error),
        });
    }
    serde_json::from_slice::<T>(&body).map_err(|_| HttpResponse::code(400, "invalid-request"))
}

fn model_info(paths: &EnginePaths, model: &ModelDefinition) -> serde_json::Value {
    let (installed, ready) = if let TranscriptionModelId::Custom(id) = model.id {
        let status = custom_status(paths, id);
        (
            status != CustomStatus::Missing,
            status == CustomStatus::Ready,
        )
    } else {
        let installed_own = model_path(paths, model).is_file();
        let ready = resolve_model_file(paths, model).is_some();
        (installed_own || ready, ready)
    };
    let languages: Vec<String> = model
        .presentation_languages()
        .into_iter()
        .map(str::to_owned)
        .collect();
    json!({
        "id": model.id.as_str(),
        "name": model.name,
        "languages": languages,
        "streams": model.streams,
        "installed": installed,
        "ready": ready,
        "sizeBytes": model.download_bytes(),
        "wordErrorRate": model.word_error_rate,
    })
}

fn models_response(
    paths: &EnginePaths,
    config: &EngineConfig,
    language: Option<&str>,
) -> serde_json::Value {
    let mut models = Vec::new();
    for model in catalog_models() {
        models.push(model_info(paths, &model));
    }
    for imported in custom_models(paths) {
        models.push(model_info(paths, &imported.definition));
    }
    let _ = language;
    json!({
        "models": models,
        "selected": {
            "model": config.transcription.model.as_str(),
            "language": config.transcription.language,
        },
        "device": device_name(config.transcription_device),
    })
}

fn device_name(device: TranscriptionDevice) -> &'static str {
    match device {
        TranscriptionDevice::Auto => "auto",
        TranscriptionDevice::Gpu => "gpu",
        TranscriptionDevice::Cpu => "cpu",
    }
}

fn query_language(path: &str) -> Result<Option<String>, &'static str> {
    let query = path
        .split_once('?')
        .map(|(_, query)| query)
        .unwrap_or_default();
    let mut language = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if name != "language" {
            continue;
        }
        if language.is_some() || value.is_empty() {
            return Err("invalid-request");
        }
        language = Some(value.into_owned());
    }
    Ok(language)
}

fn prepare_language(path: &str) -> Result<String, &'static str> {
    match query_language(path)? {
        Some(language) => {
            if !is_known_language(&language) {
                return Err("unsupported-model");
            }
            Ok(language)
        }
        None => Ok("en".into()),
    }
}

fn parse_model_id(raw: &str, paths: &EnginePaths) -> Option<ModelRef> {
    let id = raw.parse::<TranscriptionModelId>().ok()?;
    if id == TranscriptionModelId::AppleSpeech {
        return None;
    }
    if let TranscriptionModelId::Custom(custom) = id {
        return custom_definition(paths, custom).ok();
    }
    let model = definition(id);
    model.runtime.is_gguf().then_some(model)
}

fn devices_response(paths: &EnginePaths, config: &EngineConfig) -> serde_json::Value {
    let _ = paths;
    let devices = crate::audio::list_input_devices();
    let current = config.audio.microphone.clone().or_else(|| {
        devices
            .iter()
            .find(|device| device.is_default)
            .or_else(|| devices.first())
            .map(|device| device.name.clone())
    });
    let devices_json: Vec<serde_json::Value> = devices
        .iter()
        .map(|device| {
            json!({
                "id": device.name,
                "name": device.name,
                "current": current.as_deref() == Some(device.name.as_str()),
                "default": device.is_default,
                "bluetooth": device.is_bluetooth,
            })
        })
        .collect();
    json!({
        "current": current,
        "device": device_name(config.transcription_device),
        "selected": {
            "model": config.transcription.model.as_str(),
            "language": config.transcription.language,
        },
        "devices": devices_json,
    })
}

fn parse_model_action(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix("/models/")?;
    let (id, action) = rest.split_once('/')?;
    if id.is_empty() || action.is_empty() || action.contains('/') {
        return None;
    }
    Some((id.to_owned(), action.to_owned()))
}

#[derive(Deserialize)]
struct ImportBody {
    path: String,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct RenameBody {
    name: String,
}

/// Routes `/models` requests. Returns `None` when the path isn't a models
/// route so the caller can continue routing.
pub(super) fn handle(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &Arc<HttpContext>,
) -> Option<RequestAction> {
    let path = request.path_without_query();
    let method = request.method.as_str();
    if !path.starts_with("/models") {
        return None;
    }
    if method == "GET" && path == "/models" {
        let language = match query_language(&request.path) {
            Ok(language) => language,
            Err(code) => return Some(RequestAction::Respond(HttpResponse::code(400, code))),
        };
        if let Some(language) = language.as_deref()
            && !is_known_language(language)
        {
            return Some(RequestAction::Respond(HttpResponse::code(
                400,
                "unsupported-language",
            )));
        }
        let config = context.config();
        return Some(RequestAction::Respond(HttpResponse::json(
            200,
            &models_response(&context.paths, &config, language.as_deref()),
        )));
    }
    if method == "GET" && path == "/models/devices" {
        let config = context.config();
        return Some(RequestAction::Respond(HttpResponse::json(
            200,
            &devices_response(&context.paths, &config),
        )));
    }
    if method == "POST" && path == "/models/cancel" {
        let cancelled = context.prepare.cancel();
        return Some(RequestAction::Respond(HttpResponse::json(
            200,
            &json!({ "ok": true, "cancelled": cancelled }),
        )));
    }
    if method == "POST" && path == "/models/import" {
        let body = match read_json::<ImportBody>(stream, request, context) {
            Ok(body) => body,
            Err(response) => return Some(RequestAction::Respond(response)),
        };
        if body.path.trim().is_empty() {
            return Some(RequestAction::Respond(HttpResponse::code(
                400,
                "invalid-request",
            )));
        }
        let imported = import_custom(&context.paths, Path::new(&body.path), body.name.as_deref());
        return Some(RequestAction::Respond(match imported {
            Ok(id) => {
                let value = match id {
                    TranscriptionModelId::Custom(custom) => {
                        custom_definition(&context.paths, custom).ok().map_or_else(
                            || json!({ "id": id.as_str(), "name": id.as_str() }),
                            |model| model_info(&context.paths, &model),
                        )
                    }
                    _ => json!({ "id": id.as_str(), "name": id.as_str() }),
                };
                HttpResponse::json(200, &json!({ "model": value }))
            }
            Err(error) => HttpResponse::code_message(400, "import-failed", &error.to_string()),
        }));
    }
    if method == "POST" && path == "/models/cleanup-v3/prepare" {
        let Some((cancel, guard)) = context.prepare.begin() else {
            return Some(RequestAction::Respond(HttpResponse::code(
                409,
                "prepare-busy",
            )));
        };
        let run = {
            let backend = context.cleanup_prepare.clone();
            let paths = context.paths.clone();
            move |cancel: &Arc<AtomicBool>, progress: &dyn Fn(PrepareProgress)| {
                backend(&paths, cancel, progress)
            }
        };
        let streaming: Streaming = Box::new(move |stream, context| {
            stream_prepare(stream, context, cancel, guard, run);
        });
        return Some(RequestAction::Stream(streaming));
    }
    if method == "DELETE"
        && let Some(raw_id) = path
            .strip_prefix("/models/")
            .filter(|id| !id.is_empty() && !id.contains('/'))
    {
        let Ok(id) = raw_id.parse::<TranscriptionModelId>() else {
            return Some(RequestAction::Respond(HttpResponse::code(
                404,
                "unknown-model",
            )));
        };
        if context.config().transcription.model == id {
            return Some(RequestAction::Respond(HttpResponse::code(
                409,
                "model-selected",
            )));
        }
        return Some(RequestAction::Respond(
            match remove_model(&context.paths, id) {
                Ok(()) => HttpResponse::json(200, &json!({ "ok": true })),
                Err(error) => HttpResponse::code_message(400, "remove-failed", &error.to_string()),
            },
        ));
    }
    let Some((raw_id, action)) = parse_model_action(path) else {
        return Some(RequestAction::Respond(HttpResponse::code(404, "not_found")));
    };
    match (method, action.as_str()) {
        ("POST", "prepare") => {
            let Some(model) = parse_model_id(&raw_id, &context.paths) else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    404,
                    "unknown-model",
                )));
            };
            let language = match prepare_language(&request.path) {
                Ok(language) => language,
                Err(code) => return Some(RequestAction::Respond(HttpResponse::code(400, code))),
            };
            if !model.supports_language(&language) {
                return Some(RequestAction::Respond(HttpResponse::code(
                    400,
                    "unsupported-model",
                )));
            }
            let selection = TranscriptionSelection {
                model: model.id,
                language,
            };
            let Some((cancel, guard)) = context.prepare.begin() else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    409,
                    "prepare-busy",
                )));
            };
            let run = {
                let backend = context.prepare_backend.clone();
                let paths = context.paths.clone();
                let device = context.config().transcription_device;
                move |cancel: &Arc<AtomicBool>, progress: &dyn Fn(PrepareProgress)| {
                    backend(&paths, &model, &selection, device, cancel, progress)
                }
            };
            let streaming: Streaming = Box::new(move |stream, context| {
                stream_prepare(stream, context, cancel, guard, run);
            });
            Some(RequestAction::Stream(streaming))
        }
        ("POST", "rename") => {
            let body = match read_json::<RenameBody>(stream, request, context) {
                Ok(body) => body,
                Err(response) => return Some(RequestAction::Respond(response)),
            };
            let Ok(id) = raw_id.parse::<TranscriptionModelId>() else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    404,
                    "unknown-model",
                )));
            };
            let TranscriptionModelId::Custom(id) = id else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    400,
                    "not-custom",
                )));
            };
            Some(RequestAction::Respond(
                match rename_custom(&context.paths, id, &body.name) {
                    Ok(()) => HttpResponse::json(200, &json!({ "ok": true })),
                    Err(error) => {
                        HttpResponse::code_message(400, "rename-failed", &error.to_string())
                    }
                },
            ))
        }
        ("POST", "repair") => {
            let Ok(id) = raw_id.parse::<TranscriptionModelId>() else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    404,
                    "unknown-model",
                )));
            };
            let result = match id {
                TranscriptionModelId::Custom(id) => {
                    repair_custom(&context.paths, id, &AtomicBool::new(false))
                }
                TranscriptionModelId::AppleSpeech => {
                    return Some(RequestAction::Respond(HttpResponse::code(
                        404,
                        "unknown-model",
                    )));
                }
                _ => verify_installed(&context.paths, &definition(id), &AtomicBool::new(false))
                    .map(|_| ()),
            };
            Some(RequestAction::Respond(match result {
                Ok(()) => HttpResponse::json(200, &json!({ "ok": true })),
                Err(error) => HttpResponse::code_message(400, "repair-failed", &error.to_string()),
            }))
        }
        ("DELETE", "remove") => {
            let Ok(id) = raw_id.parse::<TranscriptionModelId>() else {
                return Some(RequestAction::Respond(HttpResponse::code(
                    404,
                    "unknown-model",
                )));
            };
            if context.config().transcription.model == id {
                return Some(RequestAction::Respond(HttpResponse::code(
                    409,
                    "model-selected",
                )));
            }
            Some(RequestAction::Respond(
                match remove_model(&context.paths, id) {
                    Ok(()) => HttpResponse::json(200, &json!({ "ok": true })),
                    Err(error) => {
                        HttpResponse::code_message(400, "remove-failed", &error.to_string())
                    }
                },
            ))
        }
        _ => Some(RequestAction::Respond(HttpResponse::code(404, "not_found"))),
    }
}

/// Returns catalog + custom rows without going through HTTP (useful tests).
pub fn model_rows(paths: &EnginePaths, config: &EngineConfig) -> serde_json::Value {
    models_response(paths, config, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_progress_serializes_type_bytes_and_percent() {
        let downloading = progress_event(&PrepareProgress::Downloading {
            downloaded_bytes: 50,
            total_bytes: 200,
        });
        assert_eq!(downloading["type"], "downloading");
        assert_eq!(downloading["downloadedBytes"], 50);
        assert_eq!(downloading["totalBytes"], 200);
        assert_eq!(downloading["percent"], 25.0);
        assert_eq!(
            progress_event(&PrepareProgress::Verifying)["type"],
            "verifying"
        );
        assert_eq!(progress_event(&PrepareProgress::Loading)["type"], "loading");
    }

    #[test]
    fn error_events_match_the_cli_failure_consumer_shape() {
        let event = error_event("verification-failed", "bad checksum");
        assert_eq!(event["type"], "error");
        assert_eq!(event["message"], "bad checksum");
        assert_eq!(event["error"]["code"], "verification-failed");
        assert_eq!(
            prepare_error_code("checksum mismatch", false),
            "verification-failed"
        );
        assert_eq!(
            prepare_error_code("model download canceled", false),
            "cancelled"
        );
        assert_eq!(prepare_error_code("something", true), "cancelled");
    }
}
