//! Owner-only discovery document for the local API.
//!
//! Adapted in shape from Hex `src/local_api/discovery.rs` (MIT, Copyright
//! 2026 Christopher Langton). The engine writes `voice.json` into its runtime
//! folder with mode 0600, replacing stale files atomically, and removes only
//! the generation it published.

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use color_eyre::eyre::{Result, bail, eyre};
use serde::{Deserialize, Serialize};

use super::API_VERSION;

const LIVE_PROBE_TIMEOUT: Duration = Duration::from_millis(150);

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryDocument {
    pub port: u16,
    pub token: String,
    pub api_version: String,
    pub pid: u32,
}

pub struct DiscoveryLease {
    path: PathBuf,
    document: DiscoveryDocument,
}

impl DiscoveryLease {
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn document(&self) -> &DiscoveryDocument {
        &self.document
    }

    pub fn remove_if_owned(&self) {
        remove_discovery_if_owned(&self.path, &self.document);
    }
}

impl Drop for DiscoveryLease {
    fn drop(&mut self) {
        self.remove_if_owned();
    }
}

pub(super) fn remove_discovery_if_owned(path: &Path, expected: &DiscoveryDocument) {
    let owned = fs::read(path)
        .ok()
        .and_then(|data| serde_json::from_slice::<DiscoveryDocument>(&data).ok())
        .is_some_and(|document| document == *expected);
    if owned
        && let Err(error) = fs::remove_file(path)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::error!(%error, path = %path.display(), "could not remove voice discovery file");
    }
}

pub(super) fn generate_token() -> Result<String> {
    let mut random = [0_u8; 32];
    fill_random(&mut random)?;
    let mut token = String::with_capacity(64);
    for byte in random {
        use std::fmt::Write as _;
        write!(token, "{byte:02x}").expect("writing to a string cannot fail");
    }
    Ok(token)
}

fn fill_random(buffer: &mut [u8]) -> Result<()> {
    #[cfg(unix)]
    {
        let mut offset = 0;
        while offset < buffer.len() {
            // SAFETY: `buffer` is a valid writable slice and the length passed
            // is the remaining capacity within it.
            let written = unsafe {
                libc::getrandom(
                    buffer[offset..].as_mut_ptr().cast(),
                    buffer.len() - offset,
                    0,
                )
            };
            if written > 0 {
                offset += written as usize;
                continue;
            }
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if offset == buffer.len() {
            return Ok(());
        }
    }
    let mut file =
        fs::File::open("/dev/urandom").map_err(|e| eyre!("could not open /dev/urandom: {e}"))?;
    file.read_exact(buffer)
        .map_err(|e| eyre!("could not read random bytes: {e}"))
}

/// Makes sure no live service already publishes at `path` before this one
/// does. A malformed or stale file is removed; a live one refuses startup.
pub(super) fn prepare_discovery_path(path: &Path) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| eyre!("discovery path has no parent"))?;
    create_private_dir(parent)?;
    let existing = match fs::read(path) {
        Ok(data) => serde_json::from_slice::<DiscoveryDocument>(&data).ok(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    if existing
        .as_ref()
        .is_some_and(|document| valid_discovery(document) && discovery_is_live(document))
    {
        bail!("another voice service appears to be running");
    }
    if let Err(error) = fs::remove_file(path)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(error.into());
    }
    Ok(())
}

fn create_private_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub(super) fn valid_discovery(document: &DiscoveryDocument) -> bool {
    document.api_version == API_VERSION && document.port != 0
}

pub(super) fn discovery_is_live(document: &DiscoveryDocument) -> bool {
    document.port != 0
        && document.pid != 0
        && process_is_alive(document.pid)
        && TcpStream::connect_timeout(
            &SocketAddr::from(([127, 0, 0, 1], document.port)),
            LIVE_PROBE_TIMEOUT,
        )
        .is_ok()
}

#[cfg(unix)]
fn process_is_alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid, 0) == 0 }
}

#[cfg(not(unix))]
fn process_is_alive(_pid: u32) -> bool {
    false
}

pub(super) fn write_discovery(path: &Path, document: &DiscoveryDocument) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| eyre!("discovery path has no parent"))?;
    create_private_dir(parent)?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("voice.json");
    let temporary = path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()));
    if let Err(error) = fs::remove_file(&temporary)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(error.into());
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = (|| -> Result<()> {
        let mut file = options.open(&temporary)?;
        let mut data = serde_json::to_vec(document)?;
        data.push(b'\n');
        file.write_all(&data)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(error) = fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(&temporary);
            return Err(error.into());
        }
    }
    if let Err(error) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(error.into());
    }
    if let Ok(directory) = fs::File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}

/// Writes a discovery document to `path`, returning a lease that removes it on
/// drop when this process still owns that exact generation.
pub(super) fn publish(path: &Path, document: DiscoveryDocument) -> Result<DiscoveryLease> {
    prepare_discovery_path(path)?;
    write_discovery(path, &document)?;
    Ok(DiscoveryLease {
        path: path.to_path_buf(),
        document,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "omarchy-dive-server-discovery-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn tokens_are_64_lowercase_hex_characters_and_distinct() {
        let first = generate_token().unwrap();
        let second = generate_token().unwrap();
        assert_eq!(first.len(), 64);
        assert!(
            first
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        );
        assert_ne!(first, second);
    }

    #[test]
    fn discovery_is_owner_only_and_stale_files_are_replaced() {
        let dir = TempDir::new();
        let runtime = dir.0.join("run");
        let path = runtime.join("voice.json");
        fs::create_dir_all(&runtime).unwrap();
        fs::write(&path, b"not json").unwrap();
        let stale = DiscoveryDocument {
            port: 1,
            token: generate_token().unwrap(),
            api_version: API_VERSION.into(),
            pid: 999_999_999,
        };
        write_discovery(&path, &stale).unwrap();
        let live = DiscoveryDocument {
            port: 1,
            token: generate_token().unwrap(),
            api_version: API_VERSION.into(),
            pid: std::process::id(),
        };
        let lease = publish(&path, live.clone()).unwrap();
        assert_eq!(fs::read(&path).unwrap(), {
            let mut data = serde_json::to_vec(&live).unwrap();
            data.push(b'\n');
            data
        });
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
            let dir_mode = fs::metadata(&runtime).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
        }
        lease.remove_if_owned();
        assert!(!path.exists());
    }

    #[test]
    fn a_newer_generation_is_not_removed_by_an_older_lease() {
        let dir = TempDir::new();
        let path = dir.0.join("run").join("voice.json");
        let first = DiscoveryDocument {
            port: 4000,
            token: generate_token().unwrap(),
            api_version: API_VERSION.into(),
            pid: std::process::id(),
        };
        let lease = publish(&path, first.clone()).unwrap();
        let replacement = DiscoveryDocument {
            port: 4001,
            token: generate_token().unwrap(),
            api_version: API_VERSION.into(),
            pid: std::process::id(),
        };
        write_discovery(&path, &replacement).unwrap();
        drop(lease);
        let current: DiscoveryDocument = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(current, replacement);
    }
}
