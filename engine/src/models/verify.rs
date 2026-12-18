//! Size/SHA-256 verification and `.verified.json` receipts, adapted from Hex
//! `src/transcription/models.rs` and `src/transcription/custom_models.rs`.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::definitions::GgufArtifact;
use super::{ModelError, Result};

/// The receipt every model file has: the size and digest checked, and the
/// modification time that proves the file is still that one.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct VerificationReceipt {
    pub bytes: u64,
    pub sha256: String,
    pub modified_ns: u64,
}

/// Where a model file's receipt lives: Hex names it by replacing the file's
/// extension with `gguf.verified.json`.
pub fn receipt_path(model_path: &Path) -> PathBuf {
    model_path.with_extension("gguf.verified.json")
}

pub(crate) fn modified_ns(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos()
        .try_into()
        .ok()
}

pub(crate) fn check_canceled(canceled: &AtomicBool) -> Result<()> {
    if canceled.load(Ordering::Relaxed) {
        return Err(ModelError::msg("model download canceled"));
    }
    Ok(())
}

/// Stream `path` through SHA-256 and return the lowercase hex digest,
/// honoring `canceled` between chunks.
pub fn sha256_hex(path: &Path, canceled: Option<&AtomicBool>) -> Result<String> {
    let mut file = File::open(path)?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        if let Some(canceled) = canceled {
            check_canceled(canceled)?;
        }
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

/// Verifies `path` is exactly `artifact`'s pinned byte length and digest.
pub fn verify_artifact(
    path: &Path,
    artifact: &GgufArtifact,
    name: &str,
    canceled: &AtomicBool,
) -> Result<()> {
    let metadata = fs::metadata(path)?;
    if metadata.len() != artifact.bytes {
        return Err(ModelError::msg(format!(
            "downloaded {} bytes for {}, expected {}",
            metadata.len(),
            name,
            artifact.bytes
        )));
    }
    if sha256_hex(path, Some(canceled))? != artifact.sha256.as_ref() {
        return Err(ModelError::msg(format!("checksum mismatch for {name}")));
    }
    Ok(())
}

pub(crate) fn artifact_receipt_matches(path: &Path, artifact: &GgufArtifact) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    let Ok(receipt) = fs::read(receipt_path(path))
        .and_then(|data| serde_json::from_slice::<VerificationReceipt>(&data).map_err(Into::into))
    else {
        return false;
    };
    metadata.len() == artifact.bytes
        && receipt.bytes == artifact.bytes
        && receipt.sha256 == artifact.sha256.as_ref()
        && modified_ns(&metadata).is_some_and(|modified| modified == receipt.modified_ns)
}

pub(crate) fn write_artifact_receipt(path: &Path, artifact: &GgufArtifact) -> Result<()> {
    let metadata = fs::metadata(path)?;
    let receipt = VerificationReceipt {
        bytes: artifact.bytes,
        sha256: artifact.sha256.as_ref().to_owned(),
        modified_ns: modified_ns(&metadata)
            .ok_or_else(|| ModelError::msg("model modification time is unavailable"))?,
    };
    write_json_atomically(&receipt_path(path), &receipt)
}

pub(crate) fn write_json_atomically(path: &Path, value: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    write_bytes_atomically(path, &bytes)
}

/// Publishes `bytes` at `path` through an owner-only temporary file and an
/// atomic rename, syncing both the file and its directory.
pub(crate) fn write_bytes_atomically(path: &Path, bytes: &[u8]) -> Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let temp = parent.join(format!(
        ".{name}.{}.{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| -> Result<()> {
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        sync_directory(parent)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

pub(crate) fn create_private_dir_all(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub(crate) fn sync_file(path: &Path) -> Result<()> {
    File::open(path)?.sync_all()?;
    Ok(())
}

pub(crate) fn sync_directory(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        File::open(dir)?.sync_all()?;
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
    Ok(())
}
