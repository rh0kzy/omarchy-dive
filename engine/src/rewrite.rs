//! AI rewrite callback client: reads the daemon's owner-only `rewrite.json`
//! discovery at request time and posts one prompt to its loopback server.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::paths::EnginePaths;

const MAX_DISCOVERY_BYTES: u64 = 64 * 1024;

/// How one rewrite callback call is addressed. `endpoint` overrides the
/// discovery file, mostly for tests; otherwise the file is reread on every
/// request so a restarted daemon is picked up without restarting the engine.
#[derive(Clone, Debug, Default)]
pub struct RewriteClient {
    pub endpoint: Option<(String, String)>,
    pub discovery_path: Option<PathBuf>,
}

#[derive(Deserialize)]
struct Discovery {
    url: String,
    token: String,
}

#[derive(Serialize)]
struct Request<'a> {
    prompt: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
    #[serde(rename = "deadlineMs")]
    deadline_ms: u64,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Response {
    Success { text: String },
    Error { error: String },
}

impl RewriteClient {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_endpoint(url: impl Into<String>, token: impl Into<String>) -> Self {
        Self {
            endpoint: Some((url.into(), token.into())),
            discovery_path: None,
        }
    }

    pub fn with_discovery(path: impl Into<PathBuf>) -> Self {
        Self {
            endpoint: None,
            discovery_path: Some(path.into()),
        }
    }

    pub fn from_paths(paths: &EnginePaths) -> Self {
        Self::with_discovery(paths.rewrite_discovery())
    }

    fn discovery_path(&self) -> Result<PathBuf, String> {
        if let Some(path) = &self.discovery_path {
            return Ok(path.clone());
        }
        EnginePaths::from_env()
            .map(|paths| paths.rewrite_discovery())
            .map_err(|error| format!("rewrite callback discovery is unavailable: {error}"))
    }

    /// Resolves the callback endpoint from the fixed test endpoint or the
    /// discovery file as it is right now.
    pub fn resolve_endpoint(&self) -> Result<(String, String), String> {
        if let Some(endpoint) = &self.endpoint {
            return Ok(endpoint.clone());
        }
        let path = self.discovery_path()?;
        let contents = read_bounded(&path).map_err(|error| {
            format!(
                "rewrite callback discovery {} is unavailable: {error}",
                path.display()
            )
        })?;
        let discovery: Discovery = serde_json::from_slice(&contents)
            .map_err(|error| format!("rewrite callback discovery is malformed: {error}"))?;
        let url = discovery.url.trim().to_owned();
        let token = discovery.token.trim().to_owned();
        if url.is_empty() || token.is_empty() {
            return Err(
                "rewrite callback discovery is malformed: url and token are required".into(),
            );
        }
        Ok((url, token))
    }

    /// One request to the daemon's `/rewrite` callback. Returns the model's
    /// text or a fallback reason; never panics on an unavailable callback.
    pub fn rewrite(
        &self,
        prompt: &str,
        model: Option<&str>,
        deadline: Duration,
        cancelled: &AtomicBool,
    ) -> Result<String, String> {
        if cancelled.load(Ordering::Acquire) {
            return Err("rewrite callback was cancelled".into());
        }
        if deadline.is_zero() {
            return Err("rewrite callback timed out: no time left".into());
        }
        let (url, token) = self.resolve_endpoint()?;
        let deadline_ms = deadline.as_millis().max(1) as u64;
        let body = serde_json::to_vec(&Request {
            prompt,
            model,
            deadline_ms,
        })
        .map_err(|error| format!("could not encode the rewrite request: {error}"))?;
        let target = format!("{}/rewrite", url.trim_end_matches('/'));
        let agent = ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .http_status_as_error(false)
                .timeout_global(Some(deadline))
                .timeout_connect(Some(deadline))
                .timeout_recv_response(Some(deadline))
                .timeout_recv_body(Some(deadline))
                .build(),
        );
        let response = agent
            .post(&target)
            .header("Authorization", format!("Bearer {token}"))
            .header("Content-Type", "application/json")
            .send(&body)
            .map_err(|error| match error {
                ureq::Error::Timeout(_) => "rewrite callback timed out".into(),
                other => format!("rewrite callback failed: {other}"),
            })?;
        if cancelled.load(Ordering::Acquire) {
            return Err("rewrite callback was cancelled".into());
        }
        let status = response.status().as_u16();
        let mut response = response;
        let bytes = response
            .body_mut()
            .with_config()
            .limit(1024 * 1024)
            .read_to_vec()
            .map_err(|error| format!("rewrite callback response failed: {error}"))?;
        let parsed: Result<Response, _> = serde_json::from_slice(&bytes);
        match (status, parsed) {
            (200..300, Ok(Response::Success { text })) => Ok(text),
            (_, Ok(Response::Error { error })) => Err(format!("rewrite failed: {error}")),
            (status, Ok(Response::Success { .. })) => {
                Err(format!("rewrite callback answered HTTP {status}"))
            }
            (200, Err(_)) => Err("rewrite callback returned an invalid response".into()),
            (status, Err(_)) => Err(format!("rewrite callback answered HTTP {status}")),
        }
    }
}

fn read_bounded(path: &Path) -> std::io::Result<Vec<u8>> {
    let file = fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.take(MAX_DISCOVERY_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_DISCOVERY_BYTES {
        return Err(std::io::Error::other("discovery file is too large"));
    }
    Ok(bytes)
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::Duration;

    #[derive(Clone, Debug)]
    pub(crate) struct RecordedRequest {
        pub request_line: String,
        pub headers: String,
        pub body: Vec<u8>,
    }

    pub(crate) struct MockServer {
        pub url: String,
        pub requests: Arc<Mutex<Vec<RecordedRequest>>>,
    }

    /// One-request loopback HTTP server. `delay` delays the response after
    /// reading the request so timeout behavior can be tested.
    pub(crate) fn spawn(status: u16, body: &str, delay: Duration) -> MockServer {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&requests);
        let body = body.to_owned();
        thread::spawn(move || {
            let (mut stream, _) = match listener.accept() {
                Ok(pair) => pair,
                Err(_) => return,
            };
            let mut buffer = Vec::new();
            let mut chunk = [0_u8; 4096];
            let header_end = loop {
                let read = match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => return,
                    Ok(read) => read,
                };
                buffer.extend_from_slice(&chunk[..read]);
                if let Some(index) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                    break index + 4;
                }
            };
            let headers = String::from_utf8_lossy(&buffer[..header_end]).into_owned();
            let content_length = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            while buffer.len() < header_end + content_length {
                let read = match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => read,
                };
                buffer.extend_from_slice(&chunk[..read]);
            }
            let request_line = headers.lines().next().unwrap_or_default().to_owned();
            recorded.lock().unwrap().push(RecordedRequest {
                request_line,
                headers,
                body: buffer[header_end..header_end + content_length].to_vec(),
            });
            if !delay.is_zero() {
                thread::sleep(delay);
            }
            let reason = if status == 200 { "OK" } else { "Error" };
            let response = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
        });
        MockServer {
            url: format!("http://{address}"),
            requests,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;
    use std::time::{Duration, Instant};

    use super::test_support::spawn;
    use super::*;

    #[test]
    fn posts_prompt_bearer_json_and_returns_text() {
        let server = spawn(200, r#"{"text":"rewritten"}"#, Duration::ZERO);
        let client = RewriteClient::with_endpoint(server.url.clone(), "secret");
        let text = client
            .rewrite(
                "Rewrite this.",
                None,
                Duration::from_secs(5),
                &AtomicBool::new(false),
            )
            .unwrap();
        assert_eq!(text, "rewritten");
        let requests = server.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].request_line, "POST /rewrite HTTP/1.1");
        let headers = requests[0].headers.to_ascii_lowercase();
        assert!(
            headers.contains("authorization: bearer secret"),
            "{headers}"
        );
        assert!(
            headers.contains("content-type: application/json"),
            "{headers}"
        );
        let body: serde_json::Value = serde_json::from_slice(&requests[0].body).unwrap();
        assert_eq!(body["prompt"], "Rewrite this.");
        assert!(body["deadlineMs"].as_u64().is_some());
        assert!(
            body.get("model").is_none(),
            "model must be omitted when None: {body}"
        );
    }

    #[test]
    fn sends_model_only_when_present() {
        let server = spawn(200, r#"{"text":"ok"}"#, Duration::ZERO);
        let client = RewriteClient::with_endpoint(server.url.clone(), "t");
        client
            .rewrite(
                "p",
                Some("openai/gpt-4o-mini"),
                Duration::from_secs(5),
                &AtomicBool::new(false),
            )
            .unwrap();
        let requests = server.requests.lock().unwrap();
        let body: serde_json::Value = serde_json::from_slice(&requests[0].body).unwrap();
        assert_eq!(body["model"], "openai/gpt-4o-mini");
    }

    #[test]
    fn server_error_and_error_body_return_errors() {
        let server = spawn(500, r#"{"error":"provider failed"}"#, Duration::ZERO);
        let client = RewriteClient::with_endpoint(server.url.clone(), "t");
        let error = client
            .rewrite("p", None, Duration::from_secs(5), &AtomicBool::new(false))
            .unwrap_err();
        assert!(error.contains("provider failed"), "{error}");

        let server = spawn(500, r#"{"unexpected":true}"#, Duration::ZERO);
        let client = RewriteClient::with_endpoint(server.url.clone(), "t");
        let error = client
            .rewrite("p", None, Duration::from_secs(5), &AtomicBool::new(false))
            .unwrap_err();
        assert!(error.contains("HTTP 500"), "{error}");
    }

    #[test]
    fn timeout_and_cancellation_fail_without_hanging() {
        let server = spawn(200, r#"{"text":"late"}"#, Duration::from_millis(500));
        let client = RewriteClient::with_endpoint(server.url.clone(), "t");
        let started = Instant::now();
        let error = client
            .rewrite(
                "p",
                None,
                Duration::from_millis(100),
                &AtomicBool::new(false),
            )
            .unwrap_err();
        assert!(error.contains("timed out"), "{error}");
        assert!(started.elapsed() < Duration::from_millis(450));

        let cancelled = AtomicBool::new(true);
        let error = client
            .rewrite("p", None, Duration::from_secs(5), &cancelled)
            .unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
    }

    #[test]
    fn reads_the_discovery_file_at_request_time() {
        let dir = std::env::temp_dir().join(format!(
            "omarchy-dive-rewrite-discovery-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("rewrite.json");
        let first = spawn(200, r#"{"text":"one"}"#, Duration::ZERO);
        std::fs::write(
            &path,
            serde_json::json!({"url": first.url, "token": "first-token"}).to_string(),
        )
        .unwrap();
        let client = RewriteClient::with_discovery(path.clone());
        assert_eq!(
            client
                .rewrite("p", None, Duration::from_secs(5), &AtomicBool::new(false))
                .unwrap(),
            "one"
        );
        let second = spawn(200, r#"{"text":"two"}"#, Duration::ZERO);
        std::fs::write(
            &path,
            serde_json::json!({"url": second.url, "token": "second-token"}).to_string(),
        )
        .unwrap();
        assert_eq!(
            client
                .rewrite("p", None, Duration::from_secs(5), &AtomicBool::new(false))
                .unwrap(),
            "two"
        );
        let headers = first.requests.lock().unwrap()[0]
            .headers
            .to_ascii_lowercase();
        assert!(
            headers.contains("authorization: bearer first-token"),
            "{headers}"
        );
        let headers = second.requests.lock().unwrap()[0]
            .headers
            .to_ascii_lowercase();
        assert!(
            headers.contains("authorization: bearer second-token"),
            "{headers}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_or_malformed_discovery_is_an_error() {
        let dir = std::env::temp_dir().join(format!(
            "omarchy-dive-rewrite-missing-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("rewrite.json");
        let client = RewriteClient::with_discovery(path.clone());
        let error = client
            .rewrite("p", None, Duration::from_secs(1), &AtomicBool::new(false))
            .unwrap_err();
        assert!(error.contains("rewrite"), "{error}");
        std::fs::write(&path, "not json").unwrap();
        let error = client
            .rewrite("p", None, Duration::from_secs(1), &AtomicBool::new(false))
            .unwrap_err();
        assert!(error.contains("rewrite"), "{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
