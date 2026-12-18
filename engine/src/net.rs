//! Engine HTTPS: model downloads through one blocking ureq client.
//!
//! Adapted from Hex `src/net.rs` and `src/net/download.rs` (MIT, Copyright
//! 2026 Christopher Langton): platform TLS and trusted roots through
//! `native-tls`, resumable ranged pieces into a `.partial` file, and
//! failures named for people.

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

use crate::models::{ModelError, Result};

/// Bytes asked for by the first request, and by the next after a failure.
const FIRST_PIECE: u64 = 8 << 20;
/// The most asked for in one request.
const MAX_PIECE: u64 = 64 << 20;
/// How long one piece may take: a first piece slower than about 27 KB/s fails.
const PIECE_TIME: Duration = Duration::from_secs(300);
/// A piece that arrives this quickly doubles the next one.
const GROW_UNDER: Duration = Duration::from_secs(60);
const ATTEMPTS: u32 = 3;

/// What a caller adds to [`agent`]'s settings.
pub type Config = ureq::config::ConfigBuilder<ureq::typestate::AgentScope>;

/// An agent for requests to `url`, with platform TLS and roots and the
/// proxy the environment configures.
pub fn agent(url: &str, configure: impl FnOnce(Config) -> Config) -> ureq::Agent {
    let _ = url;
    ureq::Agent::new_with_config(configure(base()).build())
}

fn base() -> Config {
    ureq::Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .timeout_connect(Some(Duration::from_secs(15)))
}

/// The host of `url`, for messages and logs (never the path or query).
pub fn host(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "the server".into())
}

/// Why a request failed, in a person's words, without the URL.
pub fn reason(error: &ureq::Error) -> String {
    match error {
        ureq::Error::StatusCode(407) => "the proxy needs a sign-in the engine can't give".into(),
        ureq::Error::StatusCode(code) => format!("the server answered HTTP {code}"),
        ureq::Error::HostNotFound => "the name couldn't be looked up (DNS)".into(),
        ureq::Error::Tls(detail) => tls(detail),
        ureq::Error::NativeTls(detail) => tls(detail),
        ureq::Error::Io(detail) if looks_like_tls(&detail.to_string()) => tls(detail),
        ureq::Error::Timeout(_) => "the connection timed out".into(),
        ureq::Error::ConnectionFailed => "the connection failed".into(),
        ureq::Error::Io(detail) => format!("the connection failed ({detail})"),
        error => error.to_string(),
    }
}

fn tls(detail: impl std::fmt::Display) -> String {
    format!("the certificate isn't trusted or the secure connection failed ({detail})")
}

fn looks_like_tls(detail: &str) -> bool {
    let detail = detail.to_ascii_lowercase();
    [
        "certificate",
        "tls",
        "ssl",
        "handshake",
        "trust",
        "x509",
        "schannel",
    ]
    .iter()
    .any(|word| detail.contains(word))
}

/// `"Couldn't reach `host`: `reason`"`.
pub fn unreachable(url: &str, error: &ureq::Error) -> String {
    format!("Couldn't reach {}: {}", host(url), reason(error))
}

/// One file to fetch.
pub struct Download<'a> {
    pub url: &'a str,
    pub user_agent: &'a str,
    /// The file's size, when known in advance; the download stops there.
    pub size: Option<u64>,
    pub canceled: Option<&'a AtomicBool>,
}

/// Fetches `download` into `partial`, appending to what it already holds.
/// `progress` hears the file's length as it grows.
pub fn download(
    download: &Download<'_>,
    partial: &Path,
    mut progress: impl FnMut(u64),
) -> Result<()> {
    let canceled = || {
        download
            .canceled
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
    };
    let mut file: Option<File> = None;
    let mut have = std::fs::metadata(partial).map_or(0, |metadata| metadata.len());
    let mut location = download.url.to_owned();
    let mut connection = None;
    let mut size = FIRST_PIECE;
    let mut failures = 0;
    loop {
        progress(have);
        if download.size.is_some_and(|size| have >= size) {
            if let Some(open) = file.as_ref() {
                open.sync_all()?;
            }
            return Ok(());
        }
        if canceled() {
            return Err(ModelError::msg("download canceled"));
        }
        let started = Instant::now();
        match piece(
            download,
            &location,
            size,
            &mut connection,
            partial,
            &mut file,
            &mut have,
            &canceled,
            &mut progress,
        ) {
            Ok(Piece::More(final_url)) => {
                location = final_url;
                failures = 0;
                if started.elapsed() < GROW_UNDER {
                    size = (size * 2).min(MAX_PIECE);
                }
            }
            Ok(Piece::Done) => {
                if let Some(open) = file.as_ref() {
                    open.sync_all()?;
                }
                return Ok(());
            }
            Err(error) if canceled() => return Err(error),
            Err(error) => {
                failures += 1;
                if failures >= ATTEMPTS {
                    return Err(error);
                }
                location = download.url.to_owned();
                connection = None;
                size = FIRST_PIECE;
                std::thread::sleep(Duration::from_secs(2));
            }
        }
    }
}

enum Piece {
    More(String),
    Done,
}

type Connection = Option<(String, ureq::Agent)>;

#[allow(clippy::too_many_arguments)]
fn piece(
    download: &Download<'_>,
    url: &str,
    size: u64,
    connection: &mut Connection,
    partial: &Path,
    file_slot: &mut Option<File>,
    have: &mut u64,
    canceled: &impl Fn() -> bool,
    progress: &mut impl FnMut(u64),
) -> Result<Piece> {
    let start_offset = *have;
    let end = download
        .size
        .map_or(start_offset + size, |whole| whole.min(start_offset + size))
        .saturating_sub(1);
    let host = self::host(url);
    if connection
        .as_ref()
        .is_some_and(|(made_for, _)| *made_for != host)
    {
        *connection = None;
    }
    let (_, agent) = connection.get_or_insert_with(|| {
        let agent = self::agent(url, |config| {
            config
                .https_only(true)
                .max_redirects(10)
                .timeout_recv_response(Some(Duration::from_secs(60)))
                .timeout_recv_body(Some(PIECE_TIME))
        });
        (host, agent)
    });
    let response = agent
        .get(url)
        .header("User-Agent", download.user_agent)
        .header("Range", format!("bytes={start_offset}-{end}"))
        .call();
    let mut response = match response {
        Ok(response) => response,
        Err(ureq::Error::StatusCode(416)) if start_offset > 0 && download.size.is_none() => {
            return Ok(Piece::Done);
        }
        Err(error) => return Err(ModelError::msg(unreachable(download.url, &error))),
    };
    let final_url = ureq::ResponseExt::get_uri(&response).to_string();
    let status = response.status().as_u16();
    let whole = match status {
        206 => {
            let start = response
                .headers()
                .get("content-range")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.strip_prefix("bytes "))
                .and_then(|value| value.split_once('-'))
                .and_then(|(start, _)| start.parse::<u64>().ok());
            if start != Some(start_offset) {
                return Err(ModelError::msg(
                    "the server sent a different part of the file than asked for",
                ));
            }
            false
        }
        200 => true,
        status => {
            return Err(ModelError::msg(unreachable(
                download.url,
                &ureq::Error::StatusCode(status),
            )));
        }
    };
    let file = match file_slot {
        Some(open) => open,
        None => {
            let mut options = OpenOptions::new();
            options.write(true).create(true).truncate(false);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            file_slot.insert(options.open(partial)?)
        }
    };
    if whole {
        file.set_len(0)?;
        file.seek(SeekFrom::Start(0))?;
        *have = 0;
    } else {
        file.seek(SeekFrom::Start(*have))?;
    }
    let mut reader = response.body_mut().with_config().limit(u64::MAX).reader();
    let mut buffer = vec![0; 64 * 1024];
    let mut written = *have;
    loop {
        if canceled() {
            return Err(ModelError::msg("download canceled"));
        }
        let read = reader
            .read(&mut buffer)
            .map_err(|error| ModelError::msg(unreachable(download.url, &ureq::Error::Io(error))))?;
        if read == 0 {
            break;
        }
        if download
            .size
            .is_some_and(|size| written + read as u64 > size)
        {
            return Err(ModelError::msg("the server sent more than the file's size"));
        }
        file.write_all(&buffer[..read])?;
        written += read as u64;
        *have = written;
        progress(written);
    }
    file.flush()?;
    if whole || download.size.is_some_and(|size| written >= size) {
        return Ok(Piece::Done);
    }
    if download.size.is_none() && written < end + 1 {
        return Ok(Piece::Done);
    }
    Ok(Piece::More(final_url))
}
