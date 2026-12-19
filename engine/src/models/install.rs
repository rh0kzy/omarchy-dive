//! Model path resolution, verification, resumable download/install, legacy
//! Hex reuse and removal guards.

use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use fs2::FileExt;

pub use super::custom::remove_model;
use super::definitions::{GgufArtifact, ModelDefinition, ModelRuntime};
use super::verify;
use super::{ModelError, Result};
use crate::paths::EnginePaths;

fn gguf_artifact(model: &ModelDefinition) -> Option<&GgufArtifact> {
    match &model.runtime {
        ModelRuntime::Gguf(artifact) => Some(artifact),
        ModelRuntime::AppleSpeech => None,
    }
}

/// Where `model`'s file lives in the engine's own models folder.
pub fn model_path(paths: &EnginePaths, model: &ModelDefinition) -> PathBuf {
    let artifact =
        gguf_artifact(model).unwrap_or_else(|| panic!("{} has no GGUF model file", model.name));
    paths.models_dir.join(artifact.local_name())
}

/// Whether `model` is installed: its file has the pinned byte length and a
/// matching `.verified.json` receipt. Does not rehash.
pub fn installed(paths: &EnginePaths, model: &ModelDefinition) -> bool {
    let Some(artifact) = gguf_artifact(model) else {
        return false;
    };
    let path = model_path(paths, model);
    fs::metadata(&path).is_ok_and(|metadata| metadata.len() == artifact.bytes)
        && verify::artifact_receipt_matches(&path, artifact)
}

/// Checks an already installed model, rehashing only when its receipt is
/// missing or stale, and writes a fresh receipt. Never downloads or replaces
/// the file.
pub fn verify_installed(
    paths: &EnginePaths,
    model: &ModelDefinition,
    canceled: &AtomicBool,
) -> Result<PathBuf> {
    verify::check_canceled(canceled)?;
    if let super::catalog::TranscriptionModelId::Custom(id) = model.id {
        return super::custom::verify_custom(paths, id, canceled);
    }
    let Some(artifact) = gguf_artifact(model) else {
        return Err(ModelError::msg(format!(
            "{} is managed by the system and has no model file to verify",
            model.name
        )));
    };
    let path = model_path(paths, model);
    verify_installed_at(&path, model, artifact, canceled)?;
    Ok(path)
}

fn verify_installed_at(
    path: &Path,
    model: &ModelDefinition,
    artifact: &GgufArtifact,
    canceled: &AtomicBool,
) -> Result<()> {
    verify::check_canceled(canceled)?;
    if !path.is_file() {
        if model.id.is_custom() {
            return Err(ModelError::msg(format!(
                "{} is missing. Import it again.",
                model.name
            )));
        }
        return Err(ModelError::msg(format!(
            "{} is no longer installed; run `omarchy-dive voice model install {}`",
            model.name,
            model.id.as_str()
        )));
    }
    let directory = path.parent().expect("model directory");
    let _lock = lock_downloads(directory, canceled, || {})?;
    if !verify::artifact_receipt_matches(path, artifact) {
        verify::verify_artifact(path, artifact, &model.name, canceled)?;
        verify::write_artifact_receipt(path, artifact)?;
    }
    Ok(())
}

/// Resolves a model file to load: the engine's own copy when present and
/// valid, else a matching read-only file in Hex's legacy models folder
/// (`$XDG_DATA_HOME/hex/models`). Never writes to Hex's folder.
pub fn resolve_model_file(paths: &EnginePaths, model: &ModelDefinition) -> Option<PathBuf> {
    let artifact = gguf_artifact(model)?;
    let own = model_path(paths, model);
    if file_valid_for(&own, artifact, true) {
        return Some(own);
    }
    let legacy = legacy_hex_models_dir(paths)?.join(artifact.local_name());
    if legacy != own && file_valid_for(&legacy, artifact, true) {
        return Some(legacy);
    }
    None
}

/// Hex's models folder beside the engine's data folder, when one exists.
pub fn legacy_hex_models_dir(paths: &EnginePaths) -> Option<PathBuf> {
    Some(paths.legacy_hex_models_dir.clone())
}

fn file_valid_for(path: &Path, artifact: &GgufArtifact, allow_hash: bool) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if metadata.len() != artifact.bytes {
        return false;
    }
    if verify::artifact_receipt_matches(path, artifact) {
        return true;
    }
    allow_hash
        && verify::sha256_hex(path, None).is_ok_and(|digest| digest == artifact.sha256.as_ref())
}

/// Downloads and installs `model`'s pinned artifact with resume, verifying
/// its byte length and SHA-256 before the atomic rename and receipt write.
/// A failed verification never leaves a partial as the installed model.
pub fn download_and_install(
    paths: &EnginePaths,
    model: &ModelDefinition,
    canceled: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
) -> Result<PathBuf> {
    if model.id.is_custom() {
        let total = gguf_artifact(model).map_or(0, |artifact| artifact.bytes);
        progress(total, total);
        let path = verify_installed(paths, model, canceled)?;
        crate::transcription::speech_detector::after_model_install(paths);
        return Ok(path);
    }
    let artifact = gguf_artifact(model);
    let path = download_and_install_with(
        paths,
        model,
        canceled,
        progress,
        |url, partial, canceled, on_bytes| {
            let artifact = artifact.expect("checked GGUF artifact");
            let _ = url;
            super::download::fetch_artifact(artifact, partial, canceled, on_bytes)
        },
    )?;
    crate::transcription::speech_detector::after_model_install(paths);
    Ok(path)
}

/// [`download_and_install`] with the network fetch injected, so tests run
/// offline against tiny synthetic artifacts.
pub(crate) fn download_and_install_with(
    paths: &EnginePaths,
    model: &ModelDefinition,
    canceled: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
    mut fetch: impl FnMut(&str, &Path, &AtomicBool, &mut dyn FnMut(u64)) -> Result<()>,
) -> Result<PathBuf> {
    let Some(artifact) = gguf_artifact(model) else {
        return Err(ModelError::msg(format!(
            "{} is managed by the system and cannot be downloaded",
            model.name
        )));
    };
    verify::check_canceled(canceled)?;
    let directory = paths.models_dir.clone();
    verify::create_private_dir_all(&directory)?;
    let destination = model_path(paths, model);
    let partial = destination.with_extension("gguf.partial");
    let total = artifact.bytes;
    let _lock = lock_downloads(&directory, canceled, || {
        if let Ok(metadata) = fs::metadata(&partial) {
            progress(metadata.len().min(total), total);
        }
    })?;
    verify::check_canceled(canceled)?;
    delete_set_aside_in(&directory);
    if destination.exists() {
        if verify::artifact_receipt_matches(&destination, artifact) {
            progress(total, total);
            return Ok(destination);
        }
        match verify::verify_artifact(&destination, artifact, &model.name, canceled) {
            Ok(()) => {
                verify::write_artifact_receipt(&destination, artifact)?;
                progress(total, total);
                return Ok(destination);
            }
            Err(error) if canceled.load(Ordering::Relaxed) => return Err(error),
            Err(_) => {}
        }
    }
    let mut partial_len = fs::metadata(&partial).ok().map(|metadata| metadata.len());
    if partial_len.is_some_and(|len| len > total) {
        fs::remove_file(&partial)?;
        partial_len = None;
    }
    progress(partial_len.unwrap_or(0), total);
    if partial_len == Some(total) {
        match verify_and_promote_partial(
            &partial,
            &destination,
            &directory,
            artifact,
            &model.name,
            canceled,
        ) {
            Ok(()) => {
                progress(total, total);
                return Ok(destination);
            }
            Err(error) if canceled.load(Ordering::Relaxed) => return Err(error),
            Err(_) => {
                fs::remove_file(&partial)?;
                progress(0, total);
            }
        }
    }
    {
        let url = super::download::download_url(artifact);
        let mut on_bytes = |written: u64| progress(written, total);
        if let Err(error) = fetch(&url, &partial, canceled, &mut on_bytes) {
            verify::check_canceled(canceled)?;
            let host = super::download::hf_endpoint_host();
            return Err(ModelError::msg(format!(
                "{error}\n\nCheck your connection, then retry, or choose a model file. \
                 On a managed network, ask IT to allow downloads from {host} and \
                 its download CDN. Download progress is kept for retry."
            )));
        }
    }
    verify::check_canceled(canceled)?;
    if let Err(error) = verify_and_promote_partial(
        &partial,
        &destination,
        &directory,
        artifact,
        &model.name,
        canceled,
    ) {
        if !canceled.load(Ordering::Relaxed) {
            let _ = fs::remove_file(&partial);
        }
        return Err(error);
    }
    progress(total, total);
    Ok(destination)
}

fn verify_and_promote_partial(
    partial: &Path,
    destination: &Path,
    directory: &Path,
    artifact: &GgufArtifact,
    name: &str,
    canceled: &AtomicBool,
) -> Result<()> {
    verify::check_canceled(canceled)?;
    verify::verify_artifact(partial, artifact, name, canceled)?;
    verify::sync_file(partial)?;
    replace_file(partial, destination)?;
    verify::sync_directory(directory)?;
    verify::write_artifact_receipt(destination, artifact)?;
    Ok(())
}

fn replace_file(from: &Path, to: &Path) -> Result<()> {
    fs::rename(from, to)?;
    Ok(())
}

fn delete_set_aside_in(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().ends_with(".set-aside") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn lock_downloads(
    directory: &Path,
    canceled: &AtomicBool,
    mut waiting: impl FnMut(),
) -> Result<File> {
    verify::create_private_dir_all(directory)?;
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let lock = options.open(directory.join(".download.lock"))?;
    loop {
        verify::check_canceled(canceled)?;
        match lock.try_lock_exclusive() {
            Ok(()) => return Ok(lock),
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                waiting();
                thread::sleep(Duration::from_millis(100));
            }
            Err(error) => return Err(error.into()),
        }
    }
}

/// Removes `model`'s downloaded file and receipt. Catalog models are refused
/// here (`remove_model`); custom imports delegate to `custom::remove_custom`.
pub fn remove_installed(paths: &EnginePaths, model: &ModelDefinition) -> Result<()> {
    remove_model(paths, model.id)
}

#[cfg(test)]
mod tests {
    use std::borrow::Cow;
    use std::collections::HashMap;
    use std::fs;
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::Duration;

    use sha2::{Digest, Sha256};

    use super::*;
    use crate::models::download;
    use crate::models::verify::{self, receipt_path};
    use crate::models::{
        GgufArtifact, ModelDefinition, ModelRuntime, SPEECH_DETECTOR_ARTIFACT, TranscriptionModelId,
    };
    use crate::paths::EnginePaths;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "omarchy-dive-voice-models-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn paths(&self) -> EnginePaths {
            let root = &self.0;
            EnginePaths {
                config: root.join("config/dive-voice.json"),
                data_dir: root.join("data/omarchy-dive"),
                models_dir: root.join("data/omarchy-dive/models"),
                legacy_hex_models_dir: root.join("data/hex/models"),
                history: root.join("data/omarchy-dive/history.json"),
                runtime_dir: root.join("run"),
                discovery: root.join("run/voice.json"),
                transforms_dir: root.join("config/omarchy/dive"),
            }
        }

        fn legacy_models(&self) -> PathBuf {
            self.0.join("data/hex/models")
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn fixture(content: &[u8]) -> ModelDefinition {
        let artifact = GgufArtifact {
            filename: Cow::Borrowed("fixture.gguf"),
            stored_as: None,
            revision: "rev",
            repository: "fixture/repo",
            bytes: content.len() as u64,
            sha256: Cow::Owned(sha256_hex(content)),
            architecture: "parakeet",
            variant: Cow::Borrowed("tdt-0.6b-fixture"),
        };
        ModelDefinition {
            id: TranscriptionModelId::ParakeetV3,
            name: Cow::Borrowed("the fixture"),
            realtime: "~33x",
            word_error_rate: None,
            streams: false,
            runtime: ModelRuntime::Gguf(Cow::Owned(artifact)),
            languages: Cow::Borrowed(&["en"]),
            accepts_language_hint: false,
            supports_language_detection: false,
        }
    }

    fn model_artifact(model: &ModelDefinition) -> &GgufArtifact {
        match &model.runtime {
            ModelRuntime::Gguf(artifact) => artifact,
            ModelRuntime::AppleSpeech => unreachable!("fixture is GGUF"),
        }
    }

    type Fetch<'a> = Box<
        dyn FnMut(&str, &Path, &AtomicBool, &mut dyn FnMut(u64)) -> crate::models::Result<()> + 'a,
    >;

    #[test]
    fn artifact_verification_checks_size_and_checksum() {
        let dir = TempDir::new();
        let model = fixture(b"hello");
        let path = dir.0.join("fixture.gguf");
        fs::write(&path, b"hello").unwrap();
        let canceled = AtomicBool::new(false);
        verify::verify_artifact(&path, model_artifact(&model), "the fixture", &canceled).unwrap();
        fs::write(&path, b"hello!").unwrap();
        let error =
            verify::verify_artifact(&path, model_artifact(&model), "the fixture", &canceled)
                .unwrap_err();
        assert!(error.to_string().contains("for the fixture, expected 5"));
        fs::write(&path, b"world").unwrap();
        let error =
            verify::verify_artifact(&path, model_artifact(&model), "the fixture", &canceled)
                .unwrap_err();
        assert_eq!(error.to_string(), "checksum mismatch for the fixture");
    }

    #[test]
    fn receipt_path_follows_hex_names_and_invalidates_on_change() {
        assert_eq!(
            receipt_path(Path::new("/m/foo.gguf")),
            PathBuf::from("/m/foo.gguf.verified.json")
        );
        assert_eq!(
            receipt_path(Path::new("/m/ggml-model-q5_0.bin")),
            PathBuf::from("/m/ggml-model-q5_0.gguf.verified.json")
        );

        let dir = TempDir::new();
        let model = fixture(b"hello");
        let path = dir.0.join("fixture.gguf");
        fs::write(&path, b"hello").unwrap();
        verify::write_artifact_receipt(&path, model_artifact(&model)).unwrap();
        assert!(verify::artifact_receipt_matches(
            &path,
            model_artifact(&model)
        ));
        std::thread::sleep(Duration::from_millis(2));
        fs::write(&path, b"world").unwrap();
        assert!(!verify::artifact_receipt_matches(
            &path,
            model_artifact(&model)
        ));
    }

    #[test]
    fn installed_requires_size_and_receipt_and_verification_rehashes() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let model = fixture(b"hello");
        fs::create_dir_all(&paths.models_dir).unwrap();
        let path = model_path(&paths, &model);
        assert_eq!(path, paths.models_dir.join("fixture.gguf"));
        assert!(!installed(&paths, &model));
        verify_installed(&paths, &model, &AtomicBool::new(false)).unwrap_err();
        assert!(!path.exists());
        fs::write(&path, b"hello").unwrap();
        assert!(!installed(&paths, &model));
        verify_installed(&paths, &model, &AtomicBool::new(false)).unwrap();
        assert!(installed(&paths, &model));
        assert!(verify::artifact_receipt_matches(
            &path,
            model_artifact(&model)
        ));
        std::thread::sleep(Duration::from_millis(2));
        fs::write(&path, b"world").unwrap();
        assert!(!installed(&paths, &model));
        assert!(verify_installed(&paths, &model, &AtomicBool::new(false)).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"world");
        assert!(!path.with_extension("gguf.partial").exists());
        let canceled = AtomicBool::new(true);
        assert!(verify_installed(&paths, &model, &canceled).is_err());
    }

    #[test]
    fn migration_style_receipt_is_trusted_and_skips_rehashing() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let content = b"migrated catalog model bytes";
        let model = fixture(content);
        fs::create_dir_all(&paths.models_dir).unwrap();
        let path = model_path(&paths, &model);
        // Same byte length as the artifact but different content: trusting the
        // migration receipt must short-circuit hashing.
        fs::write(&path, vec![b'x'; content.len()]).unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let modified_ns = verify::modified_ns(&metadata).unwrap();
        let receipt_json = format!(
            r#"{{"bytes":{},"sha256":"{}","modified_ns":{}}}"#,
            content.len(),
            sha256_hex(content),
            modified_ns
        );
        fs::write(receipt_path(&path), &receipt_json).unwrap();
        let parsed: verify::VerificationReceipt = serde_json::from_str(&receipt_json).unwrap();
        assert_eq!(
            parsed,
            verify::VerificationReceipt {
                bytes: content.len() as u64,
                sha256: sha256_hex(content),
                modified_ns,
            }
        );
        assert!(verify::artifact_receipt_matches(
            &path,
            model_artifact(&model)
        ));
        assert!(installed(&paths, &model));
        assert_eq!(resolve_model_file(&paths, &model), Some(path));
    }

    #[test]
    fn download_resumes_partial_verifies_promotes_and_writes_receipt() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let content = b"0123456789abcdef";
        let model = fixture(content);
        fs::create_dir_all(&paths.models_dir).unwrap();
        let destination = model_path(&paths, &model);
        let partial = destination.with_extension("gguf.partial");
        fs::write(&partial, &content[..6]).unwrap();

        let canceled = AtomicBool::new(false);
        let mut updates = Vec::new();
        let mut seen = None;
        let result = download_and_install_with(
            &paths,
            &model,
            &canceled,
            |downloaded, total| updates.push((downloaded, total)),
            |url, partial_path, _, on_bytes| {
                assert!(
                    url.ends_with("/fixture/repo/resolve/rev/fixture.gguf"),
                    "{url}"
                );
                seen = Some(fs::read(partial_path).unwrap());
                let existing = fs::read(partial_path).unwrap_or_default();
                let mut file = fs::OpenOptions::new()
                    .append(true)
                    .create(true)
                    .open(partial_path)
                    .unwrap();
                file.write_all(&content[existing.len()..]).unwrap();
                on_bytes(content.len() as u64);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(result, destination);
        assert_eq!(seen.as_deref(), Some(&content[..6]));
        assert_eq!(fs::read(&destination).unwrap(), content);
        assert!(!partial.exists());
        assert!(installed(&paths, &model));
        assert!(verify::artifact_receipt_matches(
            &destination,
            model_artifact(&model)
        ));
        assert_eq!(updates.first(), Some(&(6, content.len() as u64)));
        assert_eq!(
            updates.last(),
            Some(&(content.len() as u64, content.len() as u64))
        );
    }

    #[test]
    fn download_rejects_mismatched_bytes_and_removes_partial() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let content = b"expected content";
        let model = fixture(content);
        let destination = model_path(&paths, &model);
        let partial = destination.with_extension("gguf.partial");
        let canceled = AtomicBool::new(false);
        let error = download_and_install_with(
            &paths,
            &model,
            &canceled,
            |_, _| {},
            |_, partial_path, _, on_bytes| {
                fs::write(partial_path, b"expected contenX").unwrap();
                on_bytes(content.len() as u64);
                Ok(())
            },
        )
        .unwrap_err();
        assert!(
            error
                .to_string()
                .contains("checksum mismatch for the fixture"),
            "{error}"
        );
        assert!(!destination.exists());
        assert!(!partial.exists());
        assert!(!receipt_path(&destination).exists());
        assert!(!installed(&paths, &model));

        let error = download_and_install_with(
            &paths,
            &model,
            &canceled,
            |_, _| {},
            |_, partial_path, _, on_bytes| {
                fs::write(partial_path, b"short").unwrap();
                on_bytes(5);
                Ok(())
            },
        )
        .unwrap_err();
        assert!(
            error
                .to_string()
                .contains("downloaded 5 bytes for the fixture, expected 16"),
            "{error}"
        );
        assert!(!destination.exists());
        assert!(!partial.exists());
    }

    #[test]
    fn oversized_partial_is_discarded_and_offline_failure_keeps_partial_for_resume() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let content = b"0123456789abcdef";
        let model = fixture(content);
        let destination = model_path(&paths, &model);
        let partial = destination.with_extension("gguf.partial");
        fs::create_dir_all(&paths.models_dir).unwrap();
        fs::write(&partial, vec![9_u8; content.len() + 5]).unwrap();
        let saw = std::cell::Cell::new(false);
        download_and_install_with(
            &paths,
            &model,
            &AtomicBool::new(false),
            |_, _| {},
            |_, partial_path, _, on_bytes| {
                saw.set(fs::metadata(partial_path).is_err());
                fs::write(partial_path, content).unwrap();
                on_bytes(content.len() as u64);
                Ok(())
            },
        )
        .unwrap();
        assert!(saw.get());
        assert!(installed(&paths, &model));

        let model2 = {
            let artifact = GgufArtifact {
                filename: Cow::Borrowed("second.gguf"),
                stored_as: None,
                revision: "rev2",
                repository: "fixture/repo2",
                bytes: content.len() as u64,
                sha256: Cow::Owned(sha256_hex(content)),
                architecture: "whisper",
                variant: Cow::Borrowed("whisper-fixture"),
            };
            ModelDefinition {
                id: TranscriptionModelId::WhisperLargeV3Turbo,
                runtime: ModelRuntime::Gguf(Cow::Owned(artifact)),
                ..fixture(content)
            }
        };
        let destination2 = model_path(&paths, &model2);
        let partial2 = destination2.with_extension("gguf.partial");
        let error = download_and_install_with(
            &paths,
            &model2,
            &AtomicBool::new(false),
            |_, _| {},
            |_, partial_path, _, _| {
                fs::write(partial_path, &content[..4]).unwrap();
                Err(crate::models::ModelError::msg("offline"))
            },
        )
        .unwrap_err();
        assert!(error.to_string().contains("offline"), "{error}");
        assert!(!destination2.exists());
        assert_eq!(fs::read(&partial2).unwrap(), &content[..4]);
        assert!(!installed(&paths, &model2));
    }

    #[test]
    fn canceled_downloads_stop_before_io() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let model = fixture(b"hello");
        let fetch: Fetch<'_> = Box::new(|_, _, _, _| panic!("fetch called while canceled"));
        let error =
            download_and_install_with(&paths, &model, &AtomicBool::new(true), |_, _| {}, fetch)
                .unwrap_err();
        assert_eq!(error.to_string(), "model download canceled");
        assert!(!model_path(&paths, &model).exists());
    }

    #[test]
    fn existing_valid_model_is_verified_without_refetching_and_invalid_is_replaced() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let content = b"0123456789abcdef";
        let model = fixture(content);
        let destination = model_path(&paths, &model);
        fs::create_dir_all(&paths.models_dir).unwrap();
        fs::write(&destination, content).unwrap();
        // A complete, valid file without a receipt is checked once, no fetch.
        download_and_install_with(
            &paths,
            &model,
            &AtomicBool::new(false),
            |_, _| {},
            |_, _, _, _| panic!("valid existing model was refetched"),
        )
        .unwrap();
        assert!(installed(&paths, &model));

        // With a matching receipt the next call doesn't rehash or fetch either.
        download_and_install_with(
            &paths,
            &model,
            &AtomicBool::new(false),
            |_, _| {},
            |_, _, _, _| panic!("receipted model was refetched"),
        )
        .unwrap();

        // A changed destination is replaced by a verified download.
        fs::write(&destination, b"corrupt destination").unwrap();
        let fetched = std::cell::Cell::new(false);
        download_and_install_with(
            &paths,
            &model,
            &AtomicBool::new(false),
            |_, _| {},
            |_, partial_path, _, on_bytes| {
                fetched.set(true);
                fs::write(partial_path, content).unwrap();
                on_bytes(content.len() as u64);
                Ok(())
            },
        )
        .unwrap();
        assert!(fetched.get());
        assert_eq!(fs::read(&destination).unwrap(), content);
        assert!(installed(&paths, &model));
    }

    #[test]
    fn legacy_hex_model_is_reused_only_when_size_and_sha_match() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let content = b"legacy model bytes";
        let model = fixture(content);
        fs::create_dir_all(dir.legacy_models()).unwrap();
        let legacy = dir.legacy_models().join("fixture.gguf");
        fs::write(&legacy, content).unwrap();
        assert_eq!(resolve_model_file(&paths, &model), Some(legacy.clone()));
        assert!(legacy.is_file());

        fs::write(&legacy, b"short").unwrap();
        assert_eq!(resolve_model_file(&paths, &model), None);

        fs::write(&legacy, vec![b'x'; content.len()]).unwrap();
        assert_eq!(resolve_model_file(&paths, &model), None);

        // A valid own copy is preferred and gets its receipt; legacy is untouched.
        fs::write(&legacy, content).unwrap();
        let own = model_path(&paths, &model);
        fs::create_dir_all(own.parent().unwrap()).unwrap();
        fs::write(&own, content).unwrap();
        assert_eq!(resolve_model_file(&paths, &model), Some(own.clone()));
        verify_installed(&paths, &model, &AtomicBool::new(false)).unwrap();
        assert_eq!(resolve_model_file(&paths, &model), Some(own));
        assert_eq!(fs::read(&legacy).unwrap(), content);
    }

    #[test]
    fn removing_catalog_models_is_rejected_and_custom_removal_delegates() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let error = remove_model(&paths, TranscriptionModelId::ParakeetV3).unwrap_err();
        assert!(error.to_string().contains("catalog"), "{error}");
        let error = remove_installed(&paths, &fixture(b"hello")).unwrap_err();
        assert!(error.to_string().contains("catalog"), "{error}");
    }

    #[test]
    fn hf_endpoint_validation_and_pinned_urls() {
        assert_eq!(download::parse_endpoint(None), Ok(None));
        assert_eq!(download::parse_endpoint(Some("  ")), Ok(None));
        assert_eq!(
            download::parse_endpoint(Some("https://hf-mirror.com/")),
            Ok(Some("https://hf-mirror.com".into()))
        );
        assert_eq!(
            download::parse_endpoint(Some(" https://mirror.example:8443/hf ")),
            Ok(Some("https://mirror.example:8443/hf".into()))
        );
        for value in [
            "http://hf-mirror.com",
            "hf-mirror.com",
            "file:///tmp/models",
            "https://user:secret@hf-mirror.com",
            "https://hf-mirror.com/?x=1",
            "https://hf-mirror.com/#x",
        ] {
            assert!(download::parse_endpoint(Some(value)).is_err(), "{value}");
        }
        assert_eq!(
            crate::net::host(download::DEFAULT_HF_ENDPOINT),
            "huggingface.co"
        );
        assert_eq!(
            SPEECH_DETECTOR_ARTIFACT.download_url_from(download::DEFAULT_HF_ENDPOINT),
            "https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/\
             a9b2d61c20ae4ddf3644edb34969e8185a485448/silero-vad-v6.2-F32.gguf"
        );
        assert_eq!(SPEECH_DETECTOR_ARTIFACT.bytes, 1_241_056);
    }

    #[test]
    fn legacy_models_dir_follows_xdg_data_home_when_data_dir_is_overridden() {
        let dir = TempDir::new();
        let xdg_data = dir.0.join("xdg-data");
        let custom_data = dir.0.join("custom-dive-data");
        let mut env = HashMap::new();
        env.insert(
            "HOME".into(),
            dir.0.join("home").to_string_lossy().into_owned(),
        );
        env.insert(
            "XDG_DATA_HOME".into(),
            xdg_data.to_string_lossy().into_owned(),
        );
        env.insert(
            "OMARCHY_DIVE_DATA_DIR".into(),
            custom_data.to_string_lossy().into_owned(),
        );
        env.insert(
            "XDG_RUNTIME_DIR".into(),
            dir.0.join("run").to_string_lossy().into_owned(),
        );
        let paths = EnginePaths::resolve(&env).unwrap();
        assert_eq!(
            paths.legacy_hex_models_dir,
            xdg_data.join("hex").join("models")
        );
        assert_ne!(
            paths.legacy_hex_models_dir,
            custom_data.join("hex").join("models")
        );

        let content = b"legacy XDG bytes";
        let model = fixture(content);
        let legacy = paths.legacy_hex_models_dir.join("fixture.gguf");
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        fs::write(&legacy, content).unwrap();
        assert_eq!(resolve_model_file(&paths, &model), Some(legacy));
    }
}
