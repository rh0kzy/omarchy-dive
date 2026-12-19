//! Microphone dictation control (`/dictation/*`) for Dive's daemon and CLI.
//! The engine only emits `speech-start`/`silence`; the client is the single
//! stop owner and calls `/dictation/stop` when it wants auto-stop.

use std::net::TcpStream;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use serde::Deserialize;

use crate::dictation::controller::{DictationError, DictationOutcome, StartRequest};
use crate::dictation::events::DictationStatus;

use super::HttpContext;
use super::http::{
    BodyReadError, HttpRequest, HttpResponse, body_read_response, read_body_bounded,
};
use super::{MAX_REQUEST_BYTES, RequestAction, Streaming, UPLOAD_DEADLINE};

const DEFAULT_STOP_TIMEOUT_MS: u64 = 65_000;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct StopRequest {
    print: bool,
    timeout_ms: Option<u64>,
}

fn read_optional_json<T>(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &HttpContext,
) -> Result<T, HttpResponse>
where
    T: for<'de> Deserialize<'de> + Default,
{
    let Some(content_length) = request.content_length else {
        return Ok(T::default());
    };
    if content_length > MAX_REQUEST_BYTES {
        return Err(HttpResponse::code(413, "request-too-large"));
    }
    if content_length == 0 {
        return Ok(T::default());
    }
    if request.content_type.is_some() && !request.has_content_type("application/json") {
        return Err(HttpResponse::code(415, "unsupported-content-type"));
    }
    let mut body = request.body_prefix.clone();
    if let Err(error) = read_body_bounded(
        stream,
        content_length,
        &mut body,
        &context.shutdown,
        MAX_REQUEST_BYTES,
        UPLOAD_DEADLINE,
    ) {
        return Err(match error {
            BodyReadError::Shutdown => HttpResponse::empty(503),
            error => body_read_response(error),
        });
    }
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(T::default());
    }
    serde_json::from_slice::<T>(&body).map_err(|_| HttpResponse::code(400, "invalid-request"))
}

fn outcome_response(outcome: DictationOutcome) -> HttpResponse {
    HttpResponse::json(200, &outcome)
}

fn error_response(error: DictationError) -> HttpResponse {
    let status = match error.code.as_str() {
        "dictation-busy" => 409,
        "no-active-dictation" | "cancelled" => 409,
        "microphone-unavailable" | "microphone-lost" | "audio-unavailable" => 503,
        _ => 500,
    };
    HttpResponse::error(status, &error.code, &error.message)
}

/// Routes `/dictation/*` requests; returns `None` for paths outside it.
pub(super) fn handle(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &HttpContext,
) -> Option<RequestAction> {
    let path = request.path_without_query();
    if !path.starts_with("/dictation") {
        return None;
    }
    let method = request.method.as_str();
    let Some(controller) = context.controller.as_ref() else {
        return Some(RequestAction::Respond(HttpResponse::code(
            503,
            "engine-unavailable",
        )));
    };
    let response = match (method, path) {
        ("POST", "/dictation/start") => {
            let body = match read_optional_json::<StartRequest>(stream, request, context) {
                Ok(body) => body,
                Err(response) => return Some(RequestAction::Respond(response)),
            };
            match controller.start(body) {
                Ok(started) => HttpResponse::json(200, &started),
                Err(error) if error.code == "dictation-busy" => {
                    HttpResponse::code(409, "dictation-busy")
                }
                Err(error) => error_response(error),
            }
        }
        ("POST", "/dictation/stop") => {
            let body = match read_optional_json::<StopRequest>(stream, request, context) {
                Ok(body) => body,
                Err(response) => return Some(RequestAction::Respond(response)),
            };
            let _ = body.print;
            let timeout_ms = body
                .timeout_ms
                .unwrap_or(DEFAULT_STOP_TIMEOUT_MS)
                .clamp(1, 10 * 60 * 1_000);
            match controller.stop(Duration::from_millis(timeout_ms)) {
                Ok(outcome) => outcome_response(outcome),
                Err(error) => error_response(error),
            }
        }
        ("POST", "/dictation/cancel") => {
            controller.cancel();
            HttpResponse::json(200, &serde_json::json!({ "ok": true }))
        }
        ("GET", "/dictation/status") => {
            let status: DictationStatus = controller.status();
            HttpResponse::json(200, &status)
        }
        _ => HttpResponse::code(404, "not_found"),
    };
    Some(RequestAction::Respond(response))
}

pub(super) fn events_action(request: &HttpRequest, context: &HttpContext) -> Option<RequestAction> {
    if request.method != "GET" || request.path_without_query() != "/events" {
        return None;
    }
    let Some(controller) = context.controller.clone() else {
        return Some(RequestAction::Respond(HttpResponse::code(
            503,
            "engine-unavailable",
        )));
    };
    let shutdown: std::sync::Arc<AtomicBool> = context.shutdown.clone();
    let streaming: Streaming = Box::new(move |stream, _context| {
        super::events::stream(stream, &controller, &shutdown);
    });
    Some(RequestAction::Stream(streaming))
}
