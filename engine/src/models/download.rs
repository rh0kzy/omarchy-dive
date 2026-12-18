//! Hugging Face endpoint validation and artifact download setup, adapted
//! from Hex `src/transcription/hf_endpoint.rs` and `models.rs`.

use std::path::Path;
use std::sync::OnceLock;
use std::sync::atomic::AtomicBool;

use super::definitions::GgufArtifact;
use super::{ModelError, Result};

/// The endpoint model downloads go to when `HF_ENDPOINT` is unset.
pub const DEFAULT_HF_ENDPOINT: &str = "https://huggingface.co";

struct Endpoint {
    url: String,
    host: String,
}

fn current() -> &'static Endpoint {
    static ENDPOINT: OnceLock<Endpoint> = OnceLock::new();
    ENDPOINT.get_or_init(|| {
        let value = std::env::var("HF_ENDPOINT").ok();
        let url = match parse_endpoint(value.as_deref()) {
            Ok(Some(url)) => url,
            Ok(None) | Err(_) => DEFAULT_HF_ENDPOINT.to_owned(),
        };
        let host = crate::net::host(&url);
        Endpoint { url, host }
    })
}

/// The endpoint without a trailing slash, read once per process at the
/// first model download.
pub fn hf_endpoint() -> &'static str {
    &current().url
}

/// The host name of [`hf_endpoint`], for failure guidance.
pub fn hf_endpoint_host() -> &'static str {
    &current().host
}

/// `Ok(None)` for unset or blank; `Err` names why a value is refused.
pub(crate) fn parse_endpoint(
    value: Option<&str>,
) -> std::result::Result<Option<String>, &'static str> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let url = url::Url::parse(value).map_err(|_| "not a URL")?;
    if url.scheme() != "https" {
        return Err("not an https URL");
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("no host");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("contains a user name or password");
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("contains a query or fragment");
    }
    Ok(Some(url.as_str().trim_end_matches('/').to_owned()))
}

/// The artifact's pinned URL under the active endpoint.
pub fn download_url(artifact: &GgufArtifact) -> String {
    artifact.download_url_from(hf_endpoint())
}

/// Fetches `artifact` into `partial`, resuming existing bytes.
pub(crate) fn fetch_artifact(
    artifact: &GgufArtifact,
    partial: &Path,
    canceled: &AtomicBool,
    progress: impl FnMut(u64),
) -> Result<()> {
    let url = download_url(artifact);
    let user_agent = format!("omarchy-dive-voice/{}", crate::VERSION);
    crate::net::download(
        &crate::net::Download {
            url: &url,
            user_agent: &user_agent,
            size: Some(artifact.bytes),
            canceled: Some(canceled),
        },
        partial,
        progress,
    )
    .map_err(|error| ModelError::msg(error.to_string()))
}
