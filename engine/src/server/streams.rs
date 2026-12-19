//! `/streams`: bounded pushed 16 kHz mono audio transcribed live on the
//! shared engine model (contract from Hex `docs/streams.md`, MIT). Scheduling,
//! windows and leases live in `crate::transcription::stream`.

use std::net::TcpStream;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::Deserialize;

use crate::transcription::stream::{
    CreateError, End, LEASE, PushError, SAMPLE_RATE, SampleFormat, Stream,
};

use super::HttpContext;
use super::discovery::generate_token;
use super::http::{
    HttpRequest, HttpResponse, body_read_response, read_body_bounded, write_keep_alive, write_sse,
    write_sse_headers,
};
use super::{KEEP_ALIVE, RequestAction, Streaming};

const MAX_CREATE_BYTES: usize = 1024;
/// About 4 s of f32 audio per request; pushes of 100 ms to 1 s are typical.
pub(super) const MAX_AUDIO_BYTES: usize = 256 * 1024;
const AUDIO_TIMEOUT: Duration = Duration::from_secs(5);
const FINISH_TIMEOUT: Duration = Duration::from_secs(120);

fn stream_path(path: &str) -> Option<(u64, &str)> {
    let mut parts = path.strip_prefix("/streams/")?.split('/');
    let id = parts.next()?.parse().ok()?;
    let action = parts.next()?;
    (parts.next().is_none()).then_some((id, action))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateRequest {
    sample_format: String,
    sample_rate: u32,
    model: Option<String>,
    language: Option<String>,
}

fn create(stream: &mut TcpStream, request: &HttpRequest, context: &HttpContext) -> HttpResponse {
    if !request.has_content_type("application/json") {
        return HttpResponse::code(415, "unsupported-content-type");
    }
    let Some(content_length) = request.content_length else {
        return HttpResponse::code(411, "length-required");
    };
    if content_length > MAX_CREATE_BYTES {
        return HttpResponse::code(413, "request-too-large");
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
    let Ok(request) = serde_json::from_slice::<CreateRequest>(&body) else {
        return HttpResponse::code(400, "invalid-request");
    };
    if request.sample_rate as usize != SAMPLE_RATE {
        return HttpResponse::code(400, "unsupported-sample-rate");
    }
    let Some(format) = SampleFormat::parse(&request.sample_format) else {
        return HttpResponse::code(400, "unsupported-sample-format");
    };
    let model = match request
        .model
        .as_deref()
        .map(str::parse::<crate::models::TranscriptionModelId>)
    {
        None => None,
        Some(Ok(model)) => Some(model),
        Some(Err(_)) => return HttpResponse::code(400, "unknown-model"),
    };
    let (engine, selection) = match (context.stream_engine)() {
        Ok(engine) => engine,
        Err(code) => return HttpResponse::code(503, code),
    };
    if model.is_some_and(|model| model != selection.model)
        || request
            .language
            .as_ref()
            .is_some_and(|language| *language != selection.language)
    {
        return HttpResponse::json(
            409,
            &serde_json::json!({
                "code": "model-mismatch",
                "model": selection.model.as_str(),
                "language": selection.language,
            }),
        );
    }
    let owner_token = match generate_token() {
        Ok(token) => token,
        Err(error) => {
            tracing::error!(%error, "could not generate stream owner token");
            return HttpResponse::code(500, "token-generation-failed");
        }
    };
    match context
        .streams
        .create(engine, format, selection, owner_token.clone())
    {
        Ok(stream) => HttpResponse::json(
            201,
            &serde_json::json!({
                "id": stream.id,
                "ownerToken": owner_token,
                "model": stream.selection.model.as_str(),
                "language": stream.selection.language,
                "sampleRate": SAMPLE_RATE,
                "sampleFormat": format.name(),
                "partials": stream.partials,
                "leaseMs": context.stream_lease.as_millis() as u64,
            }),
        ),
        Err(CreateError::Busy) => HttpResponse::code(409, "stream-busy"),
        Err(CreateError::Spawn) => HttpResponse::code(500, "stream-start-failed"),
    }
}

fn audio(
    stream: &mut TcpStream,
    request: &HttpRequest,
    target: &Stream,
    context: &HttpContext,
) -> HttpResponse {
    if !request.has_content_type("application/octet-stream") {
        return HttpResponse::code(415, "unsupported-content-type");
    }
    let Some(content_length) = request.content_length else {
        return HttpResponse::code(411, "length-required");
    };
    if content_length > MAX_AUDIO_BYTES {
        return HttpResponse::code(413, "audio-too-large");
    }
    let mut body = request.body_prefix.clone();
    if let Err(error) = read_body_bounded(
        stream,
        content_length,
        &mut body,
        &context.shutdown,
        MAX_AUDIO_BYTES,
        AUDIO_TIMEOUT,
    ) {
        return body_read_response(error);
    }
    let Some(samples) = target.format.decode(&body) else {
        return HttpResponse::code(400, "invalid-audio");
    };
    match target.push(&samples) {
        Ok(()) => HttpResponse::empty(204),
        Err(PushError::Ended) => HttpResponse::code(409, "stream-ended"),
        Err(PushError::Finishing) => HttpResponse::code(409, "stream-finishing"),
        Err(PushError::BacklogFull) => HttpResponse::code(429, "stream-backlog-full"),
    }
}

fn finish(context: &HttpContext, request: &HttpRequest, target: &Stream) -> HttpResponse {
    let processing = match super::processing::wanted(&request.path) {
        Ok(true) => match super::processing::gate(&context.processing) {
            Ok(guard) => Some(guard),
            Err(response) => return response,
        },
        Ok(false) => None,
        Err(code) => return HttpResponse::code(400, code),
    };
    let stop = || context.shutdown.load(Ordering::Acquire);
    match target.finish(FINISH_TIMEOUT, &stop) {
        Some(End::Final {
            text,
            segments,
            duration_ms,
        }) => {
            let mut response = serde_json::json!({
                "text": &text,
                "segments": segments,
                "durationMs": duration_ms,
            });
            if processing.is_some() {
                let config = context.config();
                super::processing::attach(
                    &mut response,
                    processing.as_ref(),
                    &text,
                    &target.selection.language,
                    &crate::dictation::context::ContextSnapshot::default(),
                    &config,
                    &context.shutdown,
                );
            }
            HttpResponse::json(200, &response)
        }
        Some(End::Failed { code, message }) => HttpResponse::json(
            409,
            &serde_json::json!({ "code": code, "message": message }),
        ),
        Some(End::Cancelled) => HttpResponse::code(409, "stream-cancelled"),
        None if stop() => HttpResponse::code(503, "shutting-down"),
        None => HttpResponse::code(504, "stream-finish-timeout"),
    }
}

fn events(stream: &mut TcpStream, target: &Arc<Stream>, context: &HttpContext) {
    if write_sse_headers(stream).is_err() {
        return;
    }
    let ready = serde_json::json!({
        "type": "ready",
        "id": target.id,
        "model": target.selection.model.as_str(),
        "language": target.selection.language,
        "sampleFormat": target.format.name(),
        "partials": target.partials,
    });
    if write_sse(stream, &ready).is_err() {
        return;
    }
    let stop = || context.shutdown.load(Ordering::Acquire);
    let mut writer = match stream.try_clone() {
        Ok(stream) => stream,
        Err(_) => return,
    };
    let mut keep_alive = match stream.try_clone() {
        Ok(stream) => stream,
        Err(_) => return,
    };
    target.subscribe(
        KEEP_ALIVE,
        &stop,
        &mut |event| write_sse(&mut writer, event).is_ok(),
        &mut || write_keep_alive(&mut keep_alive).is_ok(),
    );
}

/// Routes `/streams` requests; returns `None` for paths outside it.
pub(super) fn handle(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &Arc<HttpContext>,
) -> Option<RequestAction> {
    let path = request.path_without_query();
    if !path.starts_with("/streams") {
        return None;
    }
    let method = request.method.as_str();
    if method == "POST" && path == "/streams" {
        return Some(RequestAction::Respond(create(stream, request, context)));
    }
    let Some((id, action)) = stream_path(path) else {
        return Some(RequestAction::Respond(HttpResponse::code(404, "not_found")));
    };
    let target = request.stream_token.as_deref().and_then(|token| {
        context
            .streams
            .get(id)
            .filter(|stream| stream.owned_by(token))
    });
    let Some(target) = target else {
        return Some(RequestAction::Respond(HttpResponse::code(
            404,
            "stream-not-found",
        )));
    };
    let action_response = match (method, action) {
        ("POST", "audio") => Some(RequestAction::Respond(audio(
            stream, request, &target, context,
        ))),
        ("GET", "events") => {
            let target = target.clone();
            let streaming: Streaming = Box::new(move |stream, context| {
                events(stream, &target, context);
            });
            return Some(RequestAction::Stream(streaming));
        }
        ("POST", "finish") => Some(RequestAction::Respond(finish(context, request, &target))),
        ("POST", "cancel") => {
            target.cancel();
            Some(RequestAction::Respond(HttpResponse::empty(204)))
        }
        ("POST", "heartbeat") => Some(RequestAction::Respond(if target.heartbeat() {
            HttpResponse::empty(204)
        } else {
            HttpResponse::code(409, "stream-ended")
        })),
        _ => Some(RequestAction::Respond(HttpResponse::code(404, "not_found"))),
    };
    action_response
}

/// Lease duration used by the server's `Streams`; exposed for tests/options.
pub(super) fn default_lease() -> Duration {
    LEASE
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_paths_need_a_numeric_id_and_one_action() {
        assert_eq!(stream_path("/streams/7/audio"), Some((7, "audio")));
        assert_eq!(stream_path("/streams/x/audio"), None);
        assert_eq!(stream_path("/streams/7"), None);
        assert_eq!(stream_path("/streams/7/audio/x"), None);
        assert_eq!(stream_path("/streams"), None);
    }
}
