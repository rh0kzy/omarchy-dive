//! Pinned cleanup tagger artifact download and atomic folder installation,
//! adapted from Hex `src/dictation/cleanup/model.rs`.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use fs2::FileExt;

use super::archive::{self, Limits};

pub use super::archive::CleanupError;
pub type Result<T> = std::result::Result<T, CleanupError>;

/// One pinned model archive.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Artifact {
    /// The `anomalyco/hex` release that carries the archive.
    pub tag: &'static str,
    pub asset: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
    /// The one folder the archive holds.
    pub root: &'static str,
    /// What the package and the compiled model are called here.
    pub name: &'static str,
}

/// The v3.1 tagger on Linux: INT8 ONNX + BPE tokenizer + runtime.json.
pub const TAGGER_V3_ONNX: Artifact = Artifact {
    tag: "model-cleanup-tagger-3",
    asset: "HexCleanupTagger-3-onnx.zip",
    bytes: 26_975_342,
    sha256: "e8e468e3e36b45a0c62f6aab136a49ecb0de451e43690f02bffe5303140c42ce",
    root: "cleanup-v3",
    name: "HexCleanupTagger-3-onnx",
};

/// The package unpacks to 28.5 MB in seven entries; anything far from that
/// is not this model.
pub const LIMITS: Limits = Limits {
    entries: 64,
    bytes: 64 << 20,
};

impl Artifact {
    pub fn url(&self) -> String {
        format!(
            "https://github.com/anomalyco/hex/releases/download/{}/{}",
            self.tag, self.asset
        )
    }

    pub fn partial(&self, folder: &Path) -> PathBuf {
        folder.join(format!("{}.partial", self.asset))
    }
}

/// Whether the file at `archive` is the pinned one, byte for byte.
pub fn verify_archive(artifact: &Artifact, archive: &Path) -> Result<()> {
    let length = fs::metadata(archive)?.len();
    if length != artifact.bytes {
        return Err(CleanupError::msg(format!(
            "downloaded {length} bytes for the cleanup model, expected {}",
            artifact.bytes
        )));
    }
    let digest = crate::models::verify::sha256_hex(archive, None)
        .map_err(|error| CleanupError::msg(error.to_string()))?;
    if digest != artifact.sha256 {
        return Err(CleanupError::msg("checksum mismatch for the cleanup model"));
    }
    Ok(())
}

fn remove_dir(path: &Path) -> Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(CleanupError::msg(format!(
                "could not clear {}: {error}",
                path.file_name().unwrap_or_default().to_string_lossy()
            )))
        }
        _ => Ok(()),
    }
}

fn write_private_file(path: &Path, contents: &[u8]) -> Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(contents)?;
    file.sync_all()?;
    Ok(())
}

fn lock_install(models_dir: &Path) -> Result<File> {
    fs::create_dir_all(models_dir)?;
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let lock = options.open(models_dir.join(".cleanup-v3.install.lock"))?;
    lock.lock_exclusive()?;
    Ok(lock)
}

pub fn pin_matches(folder: &Path, artifact: &Artifact) -> bool {
    fs::read_to_string(folder.join(".pin")).is_ok_and(|pin| pin == artifact.sha256)
}

fn unpack_archive_into_target(
    artifact: &Artifact,
    models_dir: &Path,
    target: &Path,
    archive_path: &Path,
    is_ready: &impl Fn(&Path) -> bool,
) -> Result<PathBuf> {
    let staging = models_dir.join(format!(".{}.unpacking", artifact.name));
    remove_dir(&staging)?;
    fs::create_dir_all(&staging)?;
    let result = (|| -> Result<()> {
        archive::unpack(archive_path, &staging, artifact.root, LIMITS)?;
        let extracted = staging.join(artifact.root);
        write_private_file(&extracted.join(".pin"), artifact.sha256.as_bytes())?;
        if !is_ready(&extracted) {
            return Err(CleanupError::msg("the cleanup model bundle is invalid"));
        }
        remove_dir(target)?;
        fs::rename(&extracted, target)?;
        Ok(())
    })();
    let _ = remove_dir(&staging);
    result?;
    let _ = crate::models::verify::sync_directory(models_dir);
    Ok(target.to_path_buf())
}

/// Downloads the cleanup archive into `partial`, resuming what an earlier try
/// left there, and cancelling cleanly when `canceled` is set.
pub fn download_cleanup_archive(
    artifact: &Artifact,
    partial: &Path,
    canceled: &AtomicBool,
) -> Result<()> {
    let url = artifact.url();
    let user_agent = format!("omarchy-dive-voice/{}", crate::VERSION);
    crate::net::download(
        &crate::net::Download {
            url: &url,
            user_agent: &user_agent,
            size: Some(artifact.bytes),
            canceled: Some(canceled),
        },
        partial,
        |_| {},
    )
    .map_err(|error| CleanupError::msg(error.to_string()))
}

/// Installs a v3 model archive (`cleanup-v3/`) into `models_dir/cleanup-v3`
/// unless `is_ready` already sees an installed folder there. `fetch_archive`
/// downloads into the given partial path; an offline failure keeps that
/// partial for the next attempt.
pub fn install_folder(
    artifact: &Artifact,
    models_dir: &Path,
    is_ready: impl Fn(&Path) -> bool,
    fetch_archive: impl FnOnce(&Path) -> Result<()>,
) -> Result<PathBuf> {
    let _lock = lock_install(models_dir)?;
    let target = models_dir.join(artifact.root);
    if pin_matches(&target, artifact) && is_ready(&target) {
        return Ok(target);
    }
    let partial = artifact.partial(models_dir);
    if fs::metadata(&partial).is_ok_and(|metadata| metadata.len() > artifact.bytes) {
        fs::remove_file(&partial)?;
    }
    fetch_archive(&partial)?;
    if let Err(error) = verify_archive(artifact, &partial) {
        let _ = fs::remove_file(&partial);
        return Err(error);
    }
    let result = unpack_archive_into_target(artifact, models_dir, &target, &partial, &is_ready);
    let _ = fs::remove_file(&partial);
    result
}

/// Fetches and installs [`TAGGER_V3_ONNX`], resuming a partial download.
pub fn fetch_and_install_cleanup_bundle(
    models_dir: &Path,
    is_ready: impl Fn(&Path) -> bool,
    canceled: &AtomicBool,
) -> Result<PathBuf> {
    install_folder(&TAGGER_V3_ONNX, models_dir, is_ready, |partial| {
        download_cleanup_archive(&TAGGER_V3_ONNX, partial, canceled)
    })
}

/// Verifies an already downloaded archive against `artifact` and installs it
/// atomically under `models_dir/<root>` with its `.pin`.
pub fn install_archive_with_artifact(
    artifact: &Artifact,
    models_dir: &Path,
    archive_path: &Path,
    is_ready: impl Fn(&Path) -> bool,
) -> Result<PathBuf> {
    let _lock = lock_install(models_dir)?;
    let target = models_dir.join(artifact.root);
    if pin_matches(&target, artifact) && is_ready(&target) {
        return Ok(target);
    }
    verify_archive(artifact, archive_path)?;
    unpack_archive_into_target(artifact, models_dir, &target, archive_path, &is_ready)
}

/// Starts installing Cleanup Tagger v3.1 in the background unless an install
/// is already running or failed within the last minute (offline cooldown).
pub fn start_install() {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    const RETRY_COOLDOWN: Duration = Duration::from_secs(60);
    static INSTALLING: AtomicBool = AtomicBool::new(false);
    static LAST_FAILURE: Mutex<Option<Instant>> = Mutex::new(None);

    if LAST_FAILURE
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .is_some_and(|at| at.elapsed() < RETRY_COOLDOWN)
        || INSTALLING.swap(true, std::sync::atomic::Ordering::AcqRel)
    {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("omarchy-dive-cleanup-model".into())
        .spawn(|| {
            let installed = crate::paths::EnginePaths::from_env()
                .map_err(|error| CleanupError::msg(error.to_string()))
                .and_then(|paths| {
                    fetch_and_install_cleanup_bundle(
                        &paths.models_dir,
                        super::v2::is_installed,
                        &AtomicBool::new(false),
                    )
                });
            INSTALLING.store(false, std::sync::atomic::Ordering::Release);
            match installed {
                Ok(_) => {
                    *LAST_FAILURE
                        .lock()
                        .unwrap_or_else(|error| error.into_inner()) = None;
                    super::v2::warm();
                }
                Err(_) => {
                    *LAST_FAILURE
                        .lock()
                        .unwrap_or_else(|error| error.into_inner()) = Some(Instant::now());
                }
            }
        });
    if spawned.is_err() {
        INSTALLING.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// Verifies and installs the pinned cleanup tagger archive.
pub fn install_cleanup_bundle(
    models_dir: &Path,
    archive_path: &Path,
    is_ready: impl Fn(&Path) -> bool,
) -> Result<PathBuf> {
    install_archive_with_artifact(&TAGGER_V3_ONNX, models_dir, archive_path, is_ready)
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::fs;
    use std::path::Path;

    use sha2::{Digest, Sha256};

    use super::super::archive::tests::{Scratch, archive, file};
    use super::*;

    fn digest(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn synthetic_artifact(zip: &[u8], sha: &str) -> Artifact {
        let sha: &'static str = Box::leak(sha.to_owned().into_boxed_str());
        Artifact {
            tag: "model-cleanup-tagger-3",
            asset: "HexCleanupTagger-3-onnx.zip",
            bytes: zip.len() as u64,
            sha256: sha,
            root: "cleanup-v3",
            name: "HexCleanupTagger-3-onnx",
        }
    }

    fn ready(dir: &Path) -> bool {
        dir.join("tokenizer.json").is_file() && dir.join("cleanup_tagger_v3.int8.onnx").is_file()
    }

    #[test]
    fn v3_folder_installs_once_and_resumes_cleanly_when_offline() {
        let zip = archive(&[
            file("cleanup-v3/tokenizer.json", b"{}"),
            file("cleanup-v3/runtime.json", b"{}"),
            file("cleanup-v3/cleanup_tagger_v3.int8.onnx", &[9; 2048]),
        ]);
        let sha = digest(&zip);
        let artifact = synthetic_artifact(&zip, &sha);
        let scratch = Scratch::new("v3-install");
        let legacy = scratch.0.join("cleanup-v2");
        fs::create_dir(&legacy).unwrap();
        fs::write(legacy.join("runtime.json"), b"legacy").unwrap();

        // Offline failure keeps partial and leaves cleanup-v3 absent.
        let err = install_folder(&artifact, &scratch.0, ready, |partial| {
            fs::write(partial, &zip[..64])?;
            Err(CleanupError::msg("offline"))
        })
        .unwrap_err();
        assert_eq!(err.to_string(), "offline");
        assert!(!ready(&scratch.0.join("cleanup-v3")));

        // Next attempt finishes and unpacks atomically.
        let folder = install_folder(&artifact, &scratch.0, ready, |partial| {
            assert_eq!(fs::read(partial)?.len(), 64);
            Ok(fs::write(partial, &zip)?)
        })
        .unwrap();
        assert!(ready(&folder));
        assert!(pin_matches(&folder, &artifact));
        assert_eq!(folder, scratch.0.join("cleanup-v3"));
        assert_eq!(fs::read(legacy.join("runtime.json")).unwrap(), b"legacy");
        assert_eq!(
            install_folder(&artifact, &scratch.0, ready, |_| panic!(
                "refetched installed model"
            ))
            .unwrap(),
            folder
        );
        // A stale receipt forces a fresh verified install even if all filenames exist.
        fs::write(folder.join(".pin"), "old-pin").unwrap();
        let fetched = Cell::new(false);
        install_folder(&artifact, &scratch.0, ready, |partial| {
            fetched.set(true);
            Ok(fs::write(partial, &zip)?)
        })
        .unwrap();
        assert!(fetched.get());
        assert!(pin_matches(&folder, &artifact));
        assert_eq!(
            TAGGER_V3_ONNX.url(),
            "https://github.com/anomalyco/hex/releases/download/model-cleanup-tagger-3/HexCleanupTagger-3-onnx.zip"
        );
    }

    #[test]
    fn pinned_cleanup_artifact_constants_match_design() {
        assert_eq!(TAGGER_V3_ONNX.tag, "model-cleanup-tagger-3");
        assert_eq!(TAGGER_V3_ONNX.asset, "HexCleanupTagger-3-onnx.zip");
        assert_eq!(TAGGER_V3_ONNX.bytes, 26_975_342);
        assert_eq!(
            TAGGER_V3_ONNX.sha256,
            "e8e468e3e36b45a0c62f6aab136a49ecb0de451e43690f02bffe5303140c42ce"
        );
        assert_eq!(TAGGER_V3_ONNX.root, "cleanup-v3");
        assert_eq!(
            TAGGER_V3_ONNX.url(),
            "https://github.com/anomalyco/hex/releases/download/model-cleanup-tagger-3/HexCleanupTagger-3-onnx.zip"
        );
        assert_eq!(LIMITS.entries, 64);
        assert_eq!(LIMITS.bytes, 64 << 20);
    }

    #[test]
    fn archive_install_verifies_pin_and_rejects_bad_size_checksum_and_traversal() {
        let zip = archive(&[
            file("cleanup-v3/tokenizer.json", b"{}"),
            file("cleanup-v3/runtime.json", b"{}"),
            file("cleanup-v3/cleanup_tagger_v3.int8.onnx", &[3; 512]),
        ]);
        let sha = digest(&zip);
        let artifact = synthetic_artifact(&zip, &sha);
        let scratch = Scratch::new("v3-archive");
        let models = scratch.0.join("models");
        fs::create_dir_all(&models).unwrap();
        let archive_path = scratch.0.join("downloaded.zip");

        // Wrong byte length is rejected.
        fs::write(&archive_path, &zip[..zip.len() - 5]).unwrap();
        let error = install_archive_with_artifact(&artifact, &models, &archive_path, ready)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("bytes for the cleanup model, expected"),
            "{error}"
        );
        assert!(!models.join("cleanup-v3").exists());

        // Same length, wrong digest is rejected.
        let mut tampered = zip.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 1;
        fs::write(&archive_path, &tampered).unwrap();
        let error = install_archive_with_artifact(&artifact, &models, &archive_path, ready)
            .unwrap_err()
            .to_string();
        assert_eq!(error, "checksum mismatch for the cleanup model");
        assert!(!models.join("cleanup-v3").exists());

        // Traversal entries are rejected with no file written outside.
        let evil = archive(&[file("cleanup-v3/../../evil", b"evil")]);
        let evil_sha = digest(&evil);
        let evil_artifact = synthetic_artifact(&evil, &evil_sha);
        fs::write(&archive_path, &evil).unwrap();
        let error = install_archive_with_artifact(&evil_artifact, &models, &archive_path, ready)
            .unwrap_err()
            .to_string();
        assert_eq!(error, "the archive holds a file outside cleanup-v3");
        assert!(!models.join("cleanup-v3").exists());
        assert!(!models.join("evil").exists());
        assert!(!scratch.0.join("evil").exists());
        assert!(!models.join("cleanup-v3").exists());

        // Valid archive installs with its pin; a second call needs no archive.
        fs::write(&archive_path, &zip).unwrap();
        let installed =
            install_archive_with_artifact(&artifact, &models, &archive_path, ready).unwrap();
        assert_eq!(installed, models.join("cleanup-v3"));
        assert!(ready(&installed));
        assert!(pin_matches(&installed, &artifact));
        assert_eq!(
            fs::read_to_string(installed.join(".pin")).unwrap(),
            artifact.sha256
        );
        fs::remove_file(&archive_path).unwrap();
        assert_eq!(
            install_archive_with_artifact(&artifact, &models, &archive_path, ready).unwrap(),
            installed
        );
    }

    #[test]
    fn install_cleanup_bundle_uses_the_pinned_artifact_and_rejects_unpinned_archives() {
        let scratch = Scratch::new("v3-pinned");
        let models = scratch.0.join("models");
        fs::create_dir_all(&models).unwrap();
        let archive_path = scratch.0.join("fake.zip");
        fs::write(&archive_path, b"not the pinned archive").unwrap();
        let error = install_cleanup_bundle(&models, &archive_path, ready).unwrap_err();
        assert!(
            error.to_string().contains("bytes for the cleanup model"),
            "{error}"
        );
        assert!(!models.join("cleanup-v3").exists());
    }
}
