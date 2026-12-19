//! Output processing shared by `POST /processing`, `/transcriptions?process=global`
//! and `/streams/{id}/finish?process=global`. API output processing is always
//! enabled in the engine (there is no `api_processing` lab gate); one run at a
//! time is admitted before any audio/JSON body is read.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;

use crate::compat::TransformClient;
use crate::config::EngineConfig;
use crate::dictation::context::ContextSnapshot;
use crate::dictation::modes::ModeRuntime;
use crate::dictation::processor::{Dictionary, PipelineDeps};
use crate::paths::EnginePaths;
use crate::rewrite::RewriteClient;

use super::http::HttpResponse;

/// The engine's API processor: raw transcript, language, caller context and
/// current config, returning the Global-mode API text. Failed optional stages
/// keep their input.
pub trait ApiProcessor: Send + Sync {
    fn process(
        &self,
        raw: &str,
        language: &str,
        context: &ContextSnapshot,
        config: &EngineConfig,
        cancelled: &AtomicBool,
    ) -> String;
}

/// Production processor over the shared transformation client and rewrite
/// callback client.
#[derive(Clone)]
pub struct DefaultApiProcessor {
    rewrite: RewriteClient,
    transformations: Arc<dyn TransformClient>,
}

impl DefaultApiProcessor {
    pub fn from_paths(paths: &EnginePaths, transformations: Arc<dyn TransformClient>) -> Self {
        Self {
            rewrite: RewriteClient::from_paths(paths),
            transformations,
        }
    }
}

impl ApiProcessor for DefaultApiProcessor {
    fn process(
        &self,
        raw: &str,
        language: &str,
        context: &ContextSnapshot,
        config: &EngineConfig,
        cancelled: &AtomicBool,
    ) -> String {
        // Warm or auto-install the cleanup tagger behind the request; missing
        // models fall back to the corrected transcript inside the stage.
        crate::dictation::cleanup::prepare(config.clean_up_what_i_say, language);
        let dictionary = Dictionary::new(config.vocabulary.clone());
        let runtime = ModeRuntime::from_config(&config.dictation_processing, &dictionary);
        let deps = PipelineDeps {
            labs: config.labs.clone(),
            clean_up_what_i_say: config.clean_up_what_i_say,
            rewrite: self.rewrite.clone(),
            transformations: Arc::clone(&self.transformations),
        };
        runtime
            .process_api_cancellable(raw, language, context, cancelled, context.source, &deps)
            .text
    }
}

/// One processing slot across the local API.
#[derive(Clone)]
pub(super) struct Processing {
    processor: Arc<dyn ApiProcessor>,
    busy: Arc<AtomicBool>,
}

impl Processing {
    pub(super) fn new(processor: Arc<dyn ApiProcessor>) -> Self {
        Self {
            processor,
            busy: Arc::new(AtomicBool::new(false)),
        }
    }

    fn begin(&self) -> Option<Guard> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Guard {
                processor: Arc::clone(&self.processor),
                busy: Arc::clone(&self.busy),
            })
    }
}

/// One admitted processing run; dropping it frees the slot even when the
/// client disconnects mid-body.
pub(super) struct Guard {
    processor: Arc<dyn ApiProcessor>,
    busy: Arc<AtomicBool>,
}

impl Guard {
    pub(super) fn text(
        &self,
        raw: &str,
        language: &str,
        context: &ContextSnapshot,
        config: &EngineConfig,
        cancelled: &AtomicBool,
    ) -> String {
        self.processor
            .process(raw, language, context, config, cancelled)
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::Release);
    }
}

/// Claims the one processing slot or returns `429 queue-full`.
pub(super) fn gate(processing: &Processing) -> Result<Guard, HttpResponse> {
    processing
        .begin()
        .ok_or_else(|| HttpResponse::code(429, "queue-full"))
}

/// Adds `processed` to a transcription response when the request asked for it.
pub(super) fn attach(
    body: &mut serde_json::Value,
    guard: Option<&Guard>,
    raw: &str,
    language: &str,
    context: &ContextSnapshot,
    config: &EngineConfig,
    cancelled: &AtomicBool,
) {
    if let Some(guard) = guard {
        body["processed"] =
            serde_json::Value::String(guard.text(raw, language, context, config, cancelled));
    }
}

/// Whether a request's query asked for output processing. `process=global` is
/// the only mode; `true` and `1` are aliases. Any other value, or a repeated
/// parameter, is `invalid-request`.
pub(super) fn wanted(path: &str) -> Result<bool, &'static str> {
    let query = path
        .split_once('?')
        .map(|(_, query)| query)
        .unwrap_or_default();
    let mut wanted = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if name != "process" {
            continue;
        }
        if wanted.is_some() {
            return Err("invalid-request");
        }
        match value.as_ref() {
            "global" | "true" | "1" => wanted = Some(true),
            _ => return Err("invalid-request"),
        }
    }
    Ok(wanted.unwrap_or(false))
}

/// The optional `language` query parameter, validated like Hex's `/processing`.
/// `None` means malformed or repeated.
pub(super) fn language_query(path: &str) -> Option<Option<String>> {
    let query = path
        .split_once('?')
        .map(|(_, query)| query)
        .unwrap_or_default();
    let mut language = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if name != "language" {
            continue;
        }
        if language.is_some() || !valid_language(&value) {
            return None;
        }
        language = Some(value.into_owned());
    }
    Some(language)
}

pub(super) fn valid_language(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 16
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Body {
    text: String,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    context: Option<ContextSnapshot>,
}

pub(super) fn serve(
    stream: &mut std::net::TcpStream,
    request: &super::http::HttpRequest,
    context: &super::HttpContext,
) -> Option<HttpResponse> {
    match wanted(&request.path) {
        Ok(true) => {}
        Ok(false) | Err(_) => return Some(HttpResponse::code(400, "invalid-request")),
    }
    let query_language = match language_query(&request.path) {
        Some(language) => language,
        None => return Some(HttpResponse::code(400, "invalid-request")),
    };
    let guard = match gate(&context.processing) {
        Ok(guard) => guard,
        Err(response) => return Some(response),
    };
    if !request.has_content_type("application/json") {
        return Some(HttpResponse::code(415, "unsupported-content-type"));
    }
    let Some(content_length) = request.content_length else {
        return Some(HttpResponse::code(411, "length-required"));
    };
    if content_length > super::MAX_REQUEST_BYTES {
        return Some(HttpResponse::code(413, "request-too-large"));
    }
    let mut body = request.body_prefix.clone();
    if let Err(error) = super::http::read_body_bounded(
        stream,
        content_length,
        &mut body,
        &context.shutdown,
        super::MAX_REQUEST_BYTES,
        super::UPLOAD_DEADLINE,
    ) {
        return match error {
            super::http::BodyReadError::Shutdown => None,
            error => Some(super::http::body_read_response(error)),
        };
    }
    let Ok(body) = serde_json::from_slice::<Body>(&body) else {
        return Some(HttpResponse::code(400, "invalid-request"));
    };
    let language = match body.language {
        Some(language) => {
            if !valid_language(&language) {
                return Some(HttpResponse::code(400, "invalid-request"));
            }
            language
        }
        None => query_language.unwrap_or_else(|| "en".into()),
    };
    let context_snapshot = body.context.unwrap_or_default();
    let config = context.config();
    let processed = guard.text(
        &body.text,
        &language,
        &context_snapshot,
        &config,
        &context.shutdown,
    );
    Some(HttpResponse::json(
        200,
        &serde_json::json!({ "text": body.text, "processed": processed }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn process_query_accepts_only_global_aliases_and_refuses_repeats() {
        for path in [
            "/processing?process=global",
            "/processing?process=true",
            "/processing?process=1",
            "/processing?process=1&language=de",
        ] {
            assert_eq!(wanted(path), Ok(true), "{path}");
        }
        for path in [
            "/processing?process=",
            "/processing?process=local",
            "/processing?process=GLOBAL",
            "/processing?process=global&process=global",
            "/processing?process=global&process=1",
        ] {
            assert_eq!(wanted(path), Err("invalid-request"), "{path}");
        }
        assert_eq!(wanted("/processing"), Ok(false));
    }

    #[test]
    fn default_api_processor_honors_context_source() {
        let root = std::env::temp_dir().join(format!(
            "omarchy-dive-processing-source-{}",
            std::process::id()
        ));
        let paths = EnginePaths {
            config: root.join("config.json"),
            data_dir: root.join("data"),
            models_dir: root.join("models"),
            legacy_hex_models_dir: root.join("legacy"),
            history: root.join("history.json"),
            runtime_dir: root.join("run"),
            discovery: root.join("run/voice.json"),
            transforms_dir: root.join("transforms"),
        };
        let processor =
            DefaultApiProcessor::from_paths(&paths, Arc::new(crate::compat::NoopTransformClient));
        let config = EngineConfig {
            clean_up_what_i_say: false,
            labs: crate::config::LabsSettings {
                tech_words: true,
                ..Default::default()
            },
            ..EngineConfig::default()
        };
        let cancelled = AtomicBool::new(false);
        let typed = ContextSnapshot {
            source: crate::dictation::processor::Source::TypedText,
            ..Default::default()
        };
        assert_eq!(
            processor.process("open a p r for the api", "en", &typed, &config, &cancelled),
            "open a p r for the api"
        );
        let dictation = ContextSnapshot {
            source: crate::dictation::processor::Source::Dictation,
            ..Default::default()
        };
        assert_eq!(
            processor.process(
                "open a p r for the api",
                "en",
                &dictation,
                &config,
                &cancelled
            ),
            "open a PR for the API"
        );
    }

    #[test]
    fn language_query_defaults_and_rejects_malformed_or_repeated() {
        assert_eq!(language_query("/processing"), Some(None));
        assert_eq!(
            language_query("/processing?process=global&language=de"),
            Some(Some("de".into()))
        );
        assert_eq!(language_query("/processing?language=en&language=de"), None);
        assert_eq!(language_query("/processing?language="), None);
        assert_eq!(language_query("/processing?language=en_US"), None);
    }
}
