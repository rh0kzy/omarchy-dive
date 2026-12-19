//! Transformation command endpoints (`/commands/status|init|check|trust`)
//! wired to the one shared `TransformationClient` used by the dictation
//! processor and `/processing`.

use std::net::TcpStream;
use std::path::Path;

use serde::Deserialize;

use crate::transforms::initialize_workspace_at;

use super::HttpContext;
use super::http::{
    BodyReadError, HttpRequest, HttpResponse, body_read_response, read_body_bounded,
};
use super::{MAX_REQUEST_BYTES, UPLOAD_DEADLINE};

const MAX_INIT_PATHS: usize = 16;

#[derive(Deserialize, Default)]
#[serde(default)]
struct InitRequest {
    paths: Option<Vec<String>>,
}

#[derive(Default, Deserialize)]
struct Empty {}

fn read_optional_json<T: for<'de> Deserialize<'de> + Default>(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &HttpContext,
) -> Result<T, HttpResponse> {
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

fn failure(message: &str) -> HttpResponse {
    // The CLI treats a 200 `{ok:false,error}` as a reported command failure.
    HttpResponse::json(200, &serde_json::json!({ "ok": false, "error": message }))
}

pub(super) fn handle(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &HttpContext,
) -> Option<HttpResponse> {
    let path = request.path_without_query();
    if !path.starts_with("/commands") {
        return None;
    }
    let method = request.method.as_str();
    let response = match (method, path) {
        ("GET", "/commands/status") => HttpResponse::json(200, &context.transforms.status()),
        ("POST", "/commands/init") => {
            let body = match read_optional_json::<InitRequest>(stream, request, context) {
                Ok(body) => body,
                Err(response) => return Some(response),
            };
            let paths = match body.paths {
                Some(paths) if paths.len() > MAX_INIT_PATHS => {
                    return Some(HttpResponse::code(400, "invalid-request"));
                }
                Some(paths) => paths,
                None => vec![context.paths.transforms_dir.to_string_lossy().into_owned()],
            };
            let mut initialized = Vec::new();
            for raw in paths {
                let trimmed = raw.trim();
                if trimmed.is_empty() || trimmed.len() > 4096 {
                    return Some(HttpResponse::code(400, "invalid-request"));
                }
                if !initialized
                    .iter()
                    .any(|existing: &String| existing == trimmed)
                {
                    initialized.push(trimmed.to_owned());
                }
            }
            if initialized.is_empty() {
                initialized.push(context.paths.transforms_dir.to_string_lossy().into_owned());
            }
            let mut files = Vec::new();
            for path in &initialized {
                match initialize_workspace_at(Path::new(path)) {
                    Ok(written) => {
                        files.extend(
                            written
                                .into_iter()
                                .map(|path| path.to_string_lossy().into_owned()),
                        );
                    }
                    Err(error) => return Some(failure(&error)),
                }
            }
            let _ = files;
            HttpResponse::json(200, &context.transforms.status())
        }
        ("POST", "/commands/check") => {
            if let Err(response) = read_optional_json::<Empty>(stream, request, context) {
                return Some(response);
            }
            match context.transforms.check() {
                Ok(status) => HttpResponse::json(200, &status),
                Err(error) => failure(&error),
            }
        }
        ("POST", "/commands/trust") => {
            if let Err(response) = read_optional_json::<Empty>(stream, request, context) {
                return Some(response);
            }
            match context.transforms.trust() {
                Ok(status) => HttpResponse::json(200, &status),
                Err(error) => failure(&error),
            }
        }
        _ => HttpResponse::code(404, "not_found"),
    };
    Some(response)
}

#[cfg(test)]
mod tests {
    #[test]
    fn init_request_deserializes_paths_and_defaults() {
        let parsed: super::InitRequest =
            serde_json::from_str(r#"{"paths":["/tmp/dive"]}"#).unwrap();
        assert_eq!(parsed.paths, Some(vec!["/tmp/dive".into()]));
        let empty: super::InitRequest = serde_json::from_str("{}").unwrap();
        assert_eq!(empty.paths, None);
    }
}
