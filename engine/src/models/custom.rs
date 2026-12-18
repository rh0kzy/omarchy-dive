//! Imported GGUF speech models: header validation, copy, rename, repair and
//! removal, adapted from Hex `src/transcription/custom_models.rs` and
//! `src/transcription/gguf_header.rs`.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::catalog::TranscriptionModelId;
use super::definitions::{GgufArtifact, ModelDefinition, ModelRef, ModelRuntime};
use super::languages::{LANGUAGES, OTHER_LANGUAGES};
use super::verify::{self, receipt_path};
use super::{ModelError, Result};
use crate::paths::EnginePaths;

const PREFIX: &str = "custom-";
const DIGITS: usize = 16;
const MAX_NAME_CHARS: usize = 64;
/// A generous ceiling well above any speech model: a source file larger than
/// this is refused before copying or hashing.
const MAX_MODEL_FILE_BYTES: u64 = 16 << 30;

/// The model families the runtime handles, with the names people know.
pub const ARCHITECTURES: [(&str, &str); 8] = [
    ("parakeet", "Parakeet"),
    ("whisper", "Whisper"),
    ("qwen3_asr", "Qwen3-ASR"),
    ("cohere_asr", "Cohere Transcribe"),
    ("cohere_v2", "Cohere Transcribe 2"),
    ("sensevoice", "SenseVoice"),
    ("gigaam", "GigaAM"),
    ("granite_speech5_ctc", "Granite Speech"),
];

/// The header key a Parakeet with a language prompt (`target_lang`) carries.
const PROMPT_LOCALES: &str = "stt.parakeet.prompt.dictionary.locales";

/// The header key a GigaAM conditioned on a language embedding carries.
const GIGAAM_LANGUAGE_CODES: &str = "stt.gigaam.language.codes";

fn known_language(code: &str) -> Option<&'static str> {
    LANGUAGES
        .iter()
        .chain(OTHER_LANGUAGES.iter())
        .find_map(|(candidate, _)| (*candidate == code).then_some(*candidate))
}

pub fn is_known_language(code: &str) -> bool {
    known_language(code).is_some()
}

/// Whether the header declares a language prompt the runtime reads.
fn declares_language_prompt(architecture: &str, header: &GgufHeader) -> bool {
    let key = match architecture {
        "parakeet" => PROMPT_LOCALES,
        "gigaam" => GIGAAM_LANGUAGE_CODES,
        _ => return false,
    };
    header
        .string_arrays
        .get(key)
        .is_some_and(|codes| !codes.is_empty())
}

fn takes_language_hint(architecture: &str, language_prompt: bool) -> bool {
    language_prompt || !matches!(architecture, "parakeet" | "gigaam" | "granite_speech5_ctc")
}

fn detects_language(architecture: &str, declared: bool) -> bool {
    declared || architecture == "granite_speech5_ctc"
}

/// An imported model's stable ID: `custom-` and the first 16 hex digits of
/// the file's SHA-256.
#[derive(Clone, Copy, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct CustomModelId([u8; PREFIX.len() + DIGITS]);

impl CustomModelId {
    pub fn from_sha256(sha256: &str) -> Self {
        Self::parse(&format!("{PREFIX}{}", &sha256[..DIGITS])).expect("a SHA-256 is hex")
    }

    pub fn parse(text: &str) -> Option<Self> {
        let digits = text.strip_prefix(PREFIX)?;
        (digits.len() == DIGITS
            && digits
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
        .then(|| {
            let mut id = [0_u8; PREFIX.len() + DIGITS];
            id.copy_from_slice(text.as_bytes());
            Self(id)
        })
    }

    pub fn as_str(&self) -> &str {
        std::str::from_utf8(&self.0).expect("a custom model ID is ASCII")
    }

    pub fn digits(&self) -> &str {
        &self.as_str()[PREFIX.len()..]
    }
}

impl std::fmt::Debug for CustomModelId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl std::fmt::Display for CustomModelId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// What the import's metadata declared, saved beside the file.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Manifest {
    pub name: String,
    pub metadata_name: String,
    pub architecture: String,
    pub variant: String,
    pub languages: Vec<String>,
    pub detects_language: bool,
    pub bytes: u64,
    pub sha256: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    pub imported_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default)]
    pub k_quants: bool,
    #[serde(default)]
    pub language_prompt: bool,
}

/// The receipt every model file has: the size and digest checked, and the
/// modification time that proves the file is still that one.
#[derive(Debug, Deserialize, Serialize)]
pub struct CustomReceipt {
    pub bytes: u64,
    pub sha256: String,
    pub modified_ns: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inode: Option<u64>,
}

impl CustomReceipt {
    pub fn of(file: &Path, sha256: String) -> Result<Self> {
        let metadata = fs::metadata(file)?;
        Ok(Self {
            bytes: metadata.len(),
            sha256,
            modified_ns: verify::modified_ns(&metadata)
                .ok_or_else(|| ModelError::msg("the file's modification time is unavailable"))?,
            inode: inode(&metadata),
        })
    }

    pub fn holds(&self, metadata: &fs::Metadata) -> bool {
        self.bytes == metadata.len()
            && verify::modified_ns(metadata) == Some(self.modified_ns)
            && (self.inode.is_none() || self.inode == inode(metadata))
    }
}

fn inode(metadata: &fs::Metadata) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(metadata.ino())
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        None
    }
}

/// Whether an imported model can run.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CustomStatus {
    Ready,
    /// Its file or manifest is gone.
    Missing,
    /// Its file is not the one imported (size or modification time).
    Changed,
}

/// One imported model, as the picker, CLI and local API show it.
#[derive(Clone)]
pub struct Imported {
    pub id: CustomModelId,
    pub definition: ModelRef,
    pub status: CustomStatus,
    pub sha256: String,
    pub source: String,
    pub license: Option<String>,
}

pub fn directory(paths: &EnginePaths) -> PathBuf {
    paths.models_dir.join("custom")
}

fn model_file(paths: &EnginePaths, id: CustomModelId) -> PathBuf {
    directory(paths).join(format!("{}.gguf", id.digits()))
}

fn manifest_file(paths: &EnginePaths, id: CustomModelId) -> PathBuf {
    directory(paths).join(format!("{}.json", id.digits()))
}

/// Where an import's file is: the engine's copy, or a found path it records.
fn located(paths: &EnginePaths, id: CustomModelId, manifest: &Manifest) -> PathBuf {
    manifest
        .path
        .clone()
        .unwrap_or_else(|| model_file(paths, id))
}

fn build(id: CustomModelId, manifest: &Manifest) -> ModelDefinition {
    let languages: Vec<&'static str> = manifest
        .languages
        .iter()
        .filter_map(|code| known_language(code))
        .collect();
    let languages: Cow<'static, [&'static str]> = if languages.is_empty() {
        Cow::Borrowed(&["en"])
    } else {
        Cow::Owned(languages)
    };
    let architecture = ARCHITECTURES
        .iter()
        .find(|(name, _)| *name == manifest.architecture)
        .map_or("unknown", |(name, _)| *name);
    let artifact = GgufArtifact {
        filename: Cow::Owned(manifest.path.as_ref().map_or_else(
            || format!("custom/{}.gguf", id.digits()),
            |path| path.to_string_lossy().into_owned(),
        )),
        stored_as: None,
        revision: "",
        repository: "",
        bytes: manifest.bytes,
        sha256: Cow::Owned(manifest.sha256.clone()),
        architecture,
        variant: Cow::Owned(manifest.variant.clone()),
    };
    ModelDefinition {
        id: TranscriptionModelId::Custom(id),
        name: Cow::Owned(manifest.name.clone()),
        realtime: "Unknown",
        word_error_rate: None,
        streams: false,
        runtime: ModelRuntime::Gguf(Cow::Owned(artifact)),
        languages,
        accepts_language_hint: takes_language_hint(architecture, manifest.language_prompt),
        supports_language_detection: detects_language(architecture, manifest.detects_language),
    }
}

fn placeholder_manifest() -> Manifest {
    Manifest {
        name: "Imported model".into(),
        metadata_name: String::new(),
        architecture: String::new(),
        variant: String::new(),
        languages: vec!["en".into()],
        detects_language: false,
        bytes: 0,
        sha256: "0".repeat(64),
        source: String::new(),
        license: None,
        repository: None,
        imported_at: 0,
        path: None,
        origin: None,
        k_quants: false,
        language_prompt: false,
    }
}

pub(crate) fn placeholder_definition(id: CustomModelId) -> ModelRef {
    ModelRef::Custom(Arc::new(build(id, &placeholder_manifest())))
}

fn read_manifest(path: &Path) -> Option<Manifest> {
    fs::read(path)
        .ok()
        .and_then(|data| serde_json::from_slice::<Manifest>(&data).ok())
}

/// The definition for an imported model `id`, from its manifest.
pub fn custom_definition(paths: &EnginePaths, id: CustomModelId) -> Result<ModelRef> {
    let manifest = read_manifest(&manifest_file(paths, id))
        .ok_or_else(|| ModelError::msg(format!("no imported model is {id}")))?;
    Ok(ModelRef::Custom(Arc::new(build(id, &manifest))))
}

/// Alias for [`custom_definition`].
pub fn definition(paths: &EnginePaths, id: CustomModelId) -> Result<ModelRef> {
    custom_definition(paths, id)
}

fn receipt_matches_copy(file: &Path, sha256: &str) -> bool {
    let Ok(metadata) = fs::metadata(file) else {
        return false;
    };
    let Ok(receipt) = fs::read(receipt_path(file))
        .and_then(|data| serde_json::from_slice::<CustomReceipt>(&data).map_err(Into::into))
    else {
        return false;
    };
    receipt.sha256 == sha256 && receipt.holds(&metadata)
}

/// Whether `file` is still the copy its receipt describes.
fn intact(file: &Path, sha256: &str) -> bool {
    receipt_matches_copy(file, sha256)
}

pub fn status(paths: &EnginePaths, id: CustomModelId) -> CustomStatus {
    let Some(manifest) = read_manifest(&manifest_file(paths, id)) else {
        return CustomStatus::Missing;
    };
    let file = located(paths, id, &manifest);
    let Ok(metadata) = fs::metadata(&file) else {
        return CustomStatus::Missing;
    };
    let receipt_path = receipt_path(&model_file(paths, id));
    let Ok(receipt) = fs::read(receipt_path)
        .and_then(|data| serde_json::from_slice::<CustomReceipt>(&data).map_err(Into::into))
    else {
        return CustomStatus::Changed;
    };
    if receipt.sha256 == manifest.sha256
        && receipt.bytes == manifest.bytes
        && receipt.holds(&metadata)
    {
        CustomStatus::Ready
    } else {
        CustomStatus::Changed
    }
}

pub fn is_registered(paths: &EnginePaths, id: CustomModelId) -> bool {
    manifest_file(paths, id).is_file()
}

/// Every import and found file in use, ready or not, by name.
pub fn custom_models(paths: &EnginePaths) -> Vec<Imported> {
    let dir = directory(paths);
    let Ok(files) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut models = Vec::new();
    for file in files.flatten() {
        let path = file.path();
        let Some(id) = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|_| {
                path.extension()
                    .is_some_and(|extension| extension == "json")
            })
            .and_then(|stem| CustomModelId::parse(&format!("{PREFIX}{stem}")))
        else {
            continue;
        };
        let Some(manifest) = read_manifest(&path) else {
            continue;
        };
        let definition = ModelRef::Custom(Arc::new(build(id, &manifest)));
        models.push(Imported {
            id,
            definition,
            status: status(paths, id),
            sha256: manifest.sha256,
            source: manifest.source,
            license: manifest.license,
        });
    }
    models.sort_by(|left, right| {
        left.definition
            .name
            .to_lowercase()
            .cmp(&right.definition.name.to_lowercase())
            .then(left.id.as_str().cmp(right.id.as_str()))
    });
    models
}

/// The family name people know for `architecture`.
pub fn family(architecture: &str) -> &str {
    ARCHITECTURES
        .iter()
        .find(|(name, _)| *name == architecture)
        .map_or(architecture, |(_, family)| family)
}

/// What an import declares, once its header passes every check.
#[derive(Debug, PartialEq)]
pub struct Profile {
    pub name: String,
    pub architecture: String,
    pub variant: String,
    pub languages: Vec<String>,
    pub detects_language: bool,
    pub license: Option<String>,
    pub repository: Option<String>,
    pub k_quants: bool,
    pub language_prompt: bool,
}

/// The tensor types a caller can run.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct TensorTypes {
    pub k_quants: bool,
}

impl TensorTypes {
    /// F32, F16, and Q8_0: the Vulkan/CPU subset every build runs.
    pub const STANDARD: Self = Self { k_quants: false };

    /// Also the K quants, where the backend has their kernels.
    pub const WITH_K_QUANTS: Self = Self { k_quants: true };

    fn allows(self, kind: u32) -> bool {
        let listed = |types: &[(u32, &str)]| types.iter().any(|(id, _)| *id == kind);
        listed(&SUPPORTED_TENSOR_TYPES) || (self.k_quants && listed(&K_QUANT_TENSOR_TYPES))
    }

    pub const fn names(self) -> &'static str {
        if self.k_quants {
            "F32, F16, Q8_0, Q4_K, Q5_K, and Q6_K"
        } else {
            "F32, F16, and Q8_0"
        }
    }

    pub const fn platform(self) -> &'static str {
        if !self.k_quants {
            "on this computer"
        } else {
            "on the CPU"
        }
    }
}

const SUPPORTED_TENSOR_TYPES: [(u32, &str); 3] = [(0, "F32"), (1, "F16"), (8, "Q8_0")];
const K_QUANT_TENSOR_TYPES: [(u32, &str); 3] = [(12, "Q4_K"), (13, "Q5_K"), (14, "Q6_K")];

fn profile(header: &GgufHeader, file_name: &str, types: TensorTypes) -> Result<Profile> {
    let Some(architecture) = header.string("general.architecture") else {
        return Err(ModelError::msg(
            "it has no general.architecture, so Hex can't tell which model family it is",
        ));
    };
    if !ARCHITECTURES.iter().any(|(name, _)| *name == architecture) {
        return Err(ModelError::msg(format!(
            "its architecture is {architecture}, so it was made for another program. Hex runs \
             only GGUF files converted with transcribe.cpp (Parakeet, Whisper, Qwen3-ASR, \
             Cohere Transcribe, SenseVoice, GigaAM, or Granite Speech); for a model in \
             Hex's list, download it from the list instead"
        )));
    }
    let Some(variant) = header.string("stt.variant") else {
        return Err(ModelError::msg(format!(
            "it has no stt.variant; convert it with transcribe.cpp's converter for {}",
            family(architecture)
        )));
    };
    if header.tensor_types.is_empty() {
        return Err(ModelError::msg("it has no tensors"));
    }
    let unsupported = header.unsupported_tensor_types(types);
    if !unsupported.is_empty() {
        return Err(ModelError::msg(format!(
            "it has {} tensors; Hex runs only {} weights {}. \
             Quantize it to Q8_0 with transcribe-quantize",
            unsupported.join(", "),
            types.names(),
            types.platform()
        )));
    }
    let mut languages: Vec<String> = Vec::new();
    for language in header
        .string_arrays
        .get("general.languages")
        .into_iter()
        .flatten()
    {
        let language = language.trim().to_lowercase();
        if is_known_language(&language) && !languages.contains(&language) {
            languages.push(language);
        }
    }
    if languages.is_empty() {
        return Err(ModelError::msg(
            "its general.languages names no language Hex knows",
        ));
    }
    Ok(Profile {
        name: header
            .string("general.name")
            .map_or_else(|| file_name.to_owned(), clamp_name),
        architecture: architecture.to_owned(),
        variant: variant.to_owned(),
        languages,
        detects_language: header.bool("stt.capability.lang_detect"),
        license: header.string("general.license").map(str::to_owned),
        repository: header.string("general.repo_url").map(str::to_owned),
        k_quants: header.uses_k_quants(),
        language_prompt: declares_language_prompt(architecture, header),
    })
}

fn clamp_name(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_NAME_CHARS)
        .collect()
}

fn display_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    )
}

fn file_stem(path: &Path) -> String {
    path.file_stem().map_or_else(
        || "Imported model".into(),
        |stem| stem.to_string_lossy().into_owned(),
    )
}

/// Checks `path` without copying it: what an import would say, or why it
/// would refuse.
pub fn check(path: &Path, types: TensorTypes) -> Result<String> {
    let header = read_gguf_header(path).map_err(|error| {
        ModelError::msg(format!("{} can't be imported: {error}", display_name(path)))
    })?;
    let profile = profile(&header, &file_stem(path), types).map_err(|error| {
        ModelError::msg(format!("{} can't be imported: {error}", display_name(path)))
    })?;
    Ok(format!(
        "{} ({}, {}, {} languages)",
        profile.name,
        family(&profile.architecture),
        profile.variant,
        profile.languages.len()
    ))
}

/// Imports the GGUF at `source`: checks its header, copies it into
/// `models/custom/` while hashing it, checks the copy again, and records it.
/// The original is never changed or removed. Importing the same file again
/// keeps the first import (renamed to `name` when given). On failure or
/// cancellation only this import's partial copy is removed.
pub fn import_custom(
    paths: &EnginePaths,
    source: &Path,
    name: Option<&str>,
) -> Result<TranscriptionModelId> {
    import_custom_cancellable(paths, source, name, &AtomicBool::new(false))
}

pub fn import_custom_cancellable(
    paths: &EnginePaths,
    source: &Path,
    name: Option<&str>,
    canceled: &AtomicBool,
) -> Result<TranscriptionModelId> {
    verify::check_canceled(canceled)?;
    let requested_name = name.map(valid_name).transpose()?;
    let metadata = fs::metadata(source).map_err(|error| {
        ModelError::msg(format!(
            "{} can't be imported: {error}",
            display_name(source)
        ))
    })?;
    if metadata.len() > MAX_MODEL_FILE_BYTES {
        return Err(ModelError::msg(format!(
            "{} can't be imported: it is too large to import",
            display_name(source)
        )));
    }
    check(source, TensorTypes::STANDARD)?;
    let dir = directory(paths);
    verify::create_private_dir_all(&dir)?;
    let partial = dir.join(format!(
        ".import-{}-{}.partial",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos())
    ));
    let result = copy_and_record(
        paths,
        source,
        &partial,
        &dir,
        requested_name.as_deref(),
        canceled,
    );
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result.map(TranscriptionModelId::Custom)
}

fn copy_and_record(
    paths: &EnginePaths,
    source: &Path,
    partial: &Path,
    dir: &Path,
    name: Option<&str>,
    canceled: &AtomicBool,
) -> Result<CustomModelId> {
    let (bytes, sha256) = copy_hashing(source, partial, canceled).map_err(|error| {
        ModelError::msg(format!("could not copy {}: {error}", display_name(source)))
    })?;
    let header = read_gguf_header(partial)?;
    let profile = profile(&header, &file_stem(source), TensorTypes::STANDARD).map_err(|error| {
        ModelError::msg(format!(
            "{} can't be imported: {error}",
            display_name(source)
        ))
    })?;
    let normalized_name = name.map(str::to_owned);
    let id = CustomModelId::from_sha256(&sha256);
    let file = model_file(paths, id);
    let manifest_path = manifest_file(paths, id);
    let existing = read_manifest(&manifest_path).filter(|manifest| manifest.sha256 == sha256);
    if let Some(existing) = existing.clone().filter(|_| intact(&file, &sha256)) {
        let updated = Manifest {
            name: normalized_name
                .clone()
                .unwrap_or_else(|| existing.name.clone()),
            metadata_name: profile.name,
            architecture: profile.architecture,
            variant: profile.variant,
            languages: profile.languages,
            detects_language: profile.detects_language,
            k_quants: profile.k_quants,
            language_prompt: profile.language_prompt,
            ..existing
        };
        fs::remove_file(partial)?;
        verify::write_json_atomically(&manifest_path, &updated)?;
        return Ok(id);
    }
    let chosen_name = normalized_name.unwrap_or_else(|| {
        existing
            .as_ref()
            .map_or_else(|| profile.name.clone(), |existing| existing.name.clone())
    });
    let receipt = CustomReceipt::of(partial, sha256.clone())?;
    let manifest = Manifest {
        name: chosen_name,
        metadata_name: profile.name,
        architecture: profile.architecture,
        variant: profile.variant,
        languages: profile.languages,
        detects_language: profile.detects_language,
        bytes,
        sha256,
        source: display_name(source),
        license: profile.license,
        repository: profile.repository,
        imported_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs()),
        path: None,
        origin: None,
        k_quants: profile.k_quants,
        language_prompt: profile.language_prompt,
    };
    verify::sync_file(partial)?;
    fs::rename(partial, &file)?;
    let written = (|| -> Result<()> {
        verify::sync_directory(dir)?;
        verify::write_json_atomically(&receipt_path(&file), &receipt)?;
        verify::write_json_atomically(&manifest_path, &manifest)?;
        Ok(())
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&file);
        let _ = fs::remove_file(receipt_path(&file));
        let _ = fs::remove_file(partial);
        return Err(error);
    }
    Ok(id)
}

fn copy_hashing(source: &Path, destination: &Path, canceled: &AtomicBool) -> Result<(u64, String)> {
    let mut input = File::open(source)?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut output = options.open(destination)?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    let mut bytes = 0_u64;
    loop {
        if canceled.load(Ordering::Relaxed) {
            return Err(ModelError::msg("import canceled"));
        }
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
        output.write_all(&buffer[..read])?;
        bytes += read as u64;
    }
    output.flush()?;
    let sha256 = digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok((bytes, sha256))
}

fn valid_name(name: &str) -> Result<String> {
    let name = clamp_name(name);
    if name.is_empty() {
        return Err(ModelError::msg("an imported model's name can't be empty"));
    }
    Ok(name)
}

/// Checks the engine's copy of an import again: when its contents still
/// match the digest recorded at import, the receipt is rewritten.
pub fn repair_custom(paths: &EnginePaths, id: CustomModelId, canceled: &AtomicBool) -> Result<()> {
    let manifest = read_manifest(&manifest_file(paths, id))
        .ok_or_else(|| ModelError::msg(format!("no imported model is {id}")))?;
    let file = located(paths, id, &manifest);
    if !file.is_file() {
        return Err(ModelError::msg(format!(
            "{} is missing. Import it again, or remove it.",
            manifest.name
        )));
    }
    verify::check_canceled(canceled)?;
    if verify::sha256_hex(&file, Some(canceled))? != manifest.sha256 {
        return Err(ModelError::msg(format!(
            "{} no longer matches the file that was imported. Import it again, or remove it.",
            manifest.name
        )));
    }
    verify::write_json_atomically(
        &receipt_path(&model_file(paths, id)),
        &CustomReceipt::of(&file, manifest.sha256)?,
    )?;
    Ok(())
}

/// Verifies an import before it loads: its receipt still holds, or a full
/// rehash matches the digest recorded when it was chosen.
pub fn verify_custom(
    paths: &EnginePaths,
    id: CustomModelId,
    canceled: &AtomicBool,
) -> Result<PathBuf> {
    let manifest = read_manifest(&manifest_file(paths, id))
        .ok_or_else(|| ModelError::msg(format!("no imported model is {id}")))?;
    if status(paths, id) != CustomStatus::Ready {
        repair_custom(paths, id, canceled)?;
    }
    Ok(located(paths, id, &manifest))
}

/// Renames an import; only the picker's name changes.
pub fn rename_custom(paths: &EnginePaths, id: CustomModelId, name: &str) -> Result<()> {
    let manifest = read_manifest(&manifest_file(paths, id))
        .ok_or_else(|| ModelError::msg(format!("no imported model is {id}")))?;
    let updated = Manifest {
        name: valid_name(name)?,
        ..manifest
    };
    verify::write_json_atomically(&manifest_file(paths, id), &updated)
}

fn remove_file_ignoring_missing(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// Removes the engine's copy of an import, its receipt, and its manifest.
/// The file it was imported from is not touched.
pub fn remove_custom(paths: &EnginePaths, id: CustomModelId) -> Result<()> {
    let manifest = read_manifest(&manifest_file(paths, id));
    let in_place = manifest
        .as_ref()
        .is_some_and(|manifest| manifest.path.is_some());
    let copy = model_file(paths, id);
    if in_place {
        remove_file_ignoring_missing(&receipt_path(&copy))?;
    } else {
        remove_file_ignoring_missing(&copy)?;
        remove_file_ignoring_missing(&receipt_path(&copy))?;
        remove_file_ignoring_missing(&copy.with_extension("gguf.partial"))?;
    }
    remove_file_ignoring_missing(&manifest_file(paths, id))?;
    let _ = verify::sync_directory(&directory(paths));
    Ok(())
}

/// Removes a custom import by transcription id; catalog models are refused.
pub fn remove_model(paths: &EnginePaths, id: TranscriptionModelId) -> Result<()> {
    let TranscriptionModelId::Custom(id) = id else {
        return Err(ModelError::msg(format!(
            "{} is a catalog model and cannot be removed",
            id.as_str()
        )));
    };
    remove_custom(paths, id)
}

/// Removes custom model files only through [`remove_model`]; rejects catalog
/// model definitions here too.
pub fn remove_import(paths: &EnginePaths, id: CustomModelId) -> Result<()> {
    remove_custom(paths, id)
}

impl ModelDefinition {
    /// Whether this model is a custom import; kept as a small helper for
    /// callers dispatching on definitions.
    pub fn is_custom(&self) -> bool {
        self.id.is_custom()
    }
}

// --- GGUF header reading -------------------------------------------------

const MAGIC: &[u8; 4] = b"GGUF";
const MAX_KEYS: u64 = 1 << 20;
const MAX_TENSORS: u64 = 1 << 20;
const MAX_STRING: u64 = 1 << 24;
const MAX_ARRAY: u64 = 1 << 26;
const MAX_DIMS: u32 = 8;
const MAX_METADATA_DEPTH: usize = 32;
const DEFAULT_ALIGNMENT: u64 = 32;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GgufHeader {
    pub version: u32,
    pub strings: BTreeMap<String, String>,
    pub bools: BTreeMap<String, bool>,
    pub string_arrays: BTreeMap<String, Vec<String>>,
    /// Tensor count per ggml type id.
    pub tensor_types: BTreeMap<u32, usize>,
    pub data_end: u64,
}

impl GgufHeader {
    pub fn string(&self, key: &str) -> Option<&str> {
        self.strings
            .get(key)
            .map(String::as_str)
            .filter(|value| !value.trim().is_empty())
    }

    pub fn bool(&self, key: &str) -> bool {
        self.bools.get(key).copied().unwrap_or(false)
    }

    pub fn unsupported_tensor_types(&self, types: TensorTypes) -> Vec<String> {
        self.tensor_types
            .iter()
            .filter(|(kind, _)| !types.allows(**kind))
            .map(|(kind, count)| format!("{} ({count})", type_name(*kind)))
            .collect()
    }

    pub fn uses_k_quants(&self) -> bool {
        K_QUANT_TENSOR_TYPES
            .iter()
            .any(|(kind, _)| self.tensor_types.contains_key(kind))
    }
}

/// Reads the header of the GGUF at `path`.
fn read_gguf_header(path: &Path) -> Result<GgufHeader> {
    let file = File::open(path)?;
    let length = file.metadata()?.len();
    let mut reader = Reader {
        inner: BufReader::new(file),
    };
    let header = reader.header()?;
    if header.data_end > length {
        return Err(ModelError::msg(format!(
            "the file is cut short: its tensors need {} bytes, it has {length}",
            header.data_end
        )));
    }
    Ok(header)
}

struct Reader<R> {
    inner: R,
}

impl<R: Read + Seek> Reader<R> {
    fn header(&mut self) -> Result<GgufHeader> {
        let mut magic = [0_u8; 4];
        self.inner
            .read_exact(&mut magic)
            .map_err(|_| ModelError::msg("it is not a GGUF file"))?;
        if &magic != MAGIC {
            return Err(ModelError::msg("it is not a GGUF file"));
        }
        let version = self.u32()?;
        if !(2..=3).contains(&version) {
            return Err(ModelError::msg(format!(
                "it is GGUF version {version}; Hex reads versions 2 and 3"
            )));
        }
        let tensors = self.u64()?;
        let keys = self.u64()?;
        if tensors > MAX_TENSORS || keys > MAX_KEYS {
            return Err(ModelError::msg(
                "its header is too large to be a speech model",
            ));
        }
        let mut header = GgufHeader {
            version,
            ..Default::default()
        };
        let mut alignment = DEFAULT_ALIGNMENT;
        for _ in 0..keys {
            let key = self.string()?;
            let kind = self.u32()?;
            match kind {
                8 => {
                    let value = self.string()?;
                    header.strings.insert(key, value);
                }
                7 => {
                    let value = self.u8()? != 0;
                    header.bools.insert(key, value);
                }
                4 => {
                    let value = self.u32()?;
                    if key == "general.alignment" {
                        alignment = u64::from(value);
                    }
                }
                9 => {
                    let item = self.u32()?;
                    let count = self.u64()?;
                    if count > MAX_ARRAY {
                        return Err(ModelError::msg(format!("its metadata {key} is too long")));
                    }
                    if item == 8 {
                        let mut values = Vec::new();
                        for _ in 0..count {
                            values.push(self.string()?);
                        }
                        header.string_arrays.insert(key, values);
                    } else {
                        for _ in 0..count {
                            self.skip_value_at(item, 1)?;
                        }
                    }
                }
                kind => self.skip_value(kind)?,
            }
        }
        if alignment == 0 || !alignment.is_power_of_two() {
            return Err(ModelError::msg(format!(
                "its general.alignment ({alignment}) is invalid"
            )));
        }
        let mut extent = 0_u64;
        for _ in 0..tensors {
            let name = self.string()?;
            let dimensions = self.u32()?;
            if dimensions == 0 || dimensions > MAX_DIMS {
                return Err(ModelError::msg(format!(
                    "tensor {name} has {dimensions} dimensions"
                )));
            }
            let mut elements = 1_u64;
            for _ in 0..dimensions {
                elements = elements
                    .checked_mul(self.u64()?)
                    .ok_or_else(|| ModelError::msg(format!("tensor {name} is too large")))?;
            }
            let kind = self.u32()?;
            let offset = self.u64()?;
            *header.tensor_types.entry(kind).or_default() += 1;
            if let Some(bytes) = tensor_bytes(kind, elements) {
                extent =
                    extent.max(offset.checked_add(bytes).ok_or_else(|| {
                        ModelError::msg(format!("tensor {name} is out of range"))
                    })?);
            }
        }
        let position = self.inner.stream_position()?;
        let data_start = position
            .div_ceil(alignment)
            .checked_mul(alignment)
            .ok_or_else(|| ModelError::msg("its tensors are out of range"))?;
        header.data_end = data_start
            .checked_add(extent)
            .ok_or_else(|| ModelError::msg("its tensors are out of range"))?;
        Ok(header)
    }

    fn skip_value(&mut self, kind: u32) -> Result<()> {
        self.skip_value_at(kind, 0)
    }

    fn skip_value_at(&mut self, kind: u32, depth: usize) -> Result<()> {
        if depth > MAX_METADATA_DEPTH {
            return Err(ModelError::msg("its metadata nests arrays too deeply"));
        }
        let width = match kind {
            0 | 1 | 7 => 1,
            2 | 3 => 2,
            4..=6 => 4,
            10..=12 => 8,
            8 => {
                let length = self.u64()?;
                if length > MAX_STRING {
                    return Err(ModelError::msg(
                        "its metadata holds a string too long to read",
                    ));
                }
                return self.skip(length);
            }
            9 => {
                let item = self.u32()?;
                let count = self.u64()?;
                if count > MAX_ARRAY {
                    return Err(ModelError::msg(
                        "its metadata holds an array too long to read",
                    ));
                }
                for _ in 0..count {
                    self.skip_value_at(item, depth + 1)?;
                }
                return Ok(());
            }
            kind => {
                return Err(ModelError::msg(format!(
                    "its metadata has an unknown value type {kind}"
                )));
            }
        };
        self.skip(width)
    }

    fn skip(&mut self, bytes: u64) -> Result<()> {
        let skip = i64::try_from(bytes).map_err(|_| ModelError::msg("its header is corrupt"))?;
        self.inner.seek(SeekFrom::Current(skip))?;
        Ok(())
    }

    fn string(&mut self) -> Result<String> {
        let length = self.u64()?;
        if length > MAX_STRING {
            return Err(ModelError::msg(
                "its header holds a string too long to read",
            ));
        }
        let length = usize::try_from(length)
            .map_err(|_| ModelError::msg("its header holds a string too long to read"))?;
        let mut bytes = vec![0_u8; length];
        self.inner
            .read_exact(&mut bytes)
            .map_err(|_| ModelError::msg("its header is cut short"))?;
        String::from_utf8(bytes)
            .map_err(|_| ModelError::msg("its header holds text that isn't UTF-8"))
    }

    fn u8(&mut self) -> Result<u8> {
        Ok(self.array::<1>()?[0])
    }

    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.array()?))
    }

    fn u64(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.array()?))
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N]> {
        let mut bytes = [0_u8; N];
        self.inner
            .read_exact(&mut bytes)
            .map_err(|_| ModelError::msg("its header is cut short"))?;
        Ok(bytes)
    }
}

/// Bytes a tensor of `kind` with `elements` takes, for the types the engine
/// runs.
fn tensor_bytes(kind: u32, elements: u64) -> Option<u64> {
    match kind {
        0 => elements.checked_mul(4),
        1 => elements.checked_mul(2),
        8 => elements.div_ceil(32).checked_mul(34),
        12 => elements.div_ceil(256).checked_mul(144),
        13 => elements.div_ceil(256).checked_mul(176),
        14 => elements.div_ceil(256).checked_mul(210),
        _ => None,
    }
}

fn type_name(kind: u32) -> String {
    const NAMES: [&str; 31] = [
        "F32", "F16", "Q4_0", "Q4_1", "Q4_2", "Q4_3", "Q5_0", "Q5_1", "Q8_0", "Q8_1", "Q2_K",
        "Q3_K", "Q4_K", "Q5_K", "Q6_K", "Q8_K", "IQ2_XXS", "IQ2_XS", "IQ3_XXS", "IQ1_S", "IQ4_NL",
        "IQ3_S", "IQ2_S", "IQ4_XS", "I8", "I16", "I32", "I64", "F64", "IQ1_M", "BF16",
    ];
    NAMES
        .get(kind as usize)
        .map_or_else(|| format!("type {kind}"), |name| (*name).to_owned())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    use super::*;
    use crate::models::install::{installed, model_path};
    use crate::models::{
        ModelRuntime, TranscriptionModelId, catalog, definition as catalog_definition,
    };
    use crate::paths::EnginePaths;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "omarchy-dive-voice-custom-test-{}-{}",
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
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Default)]
    struct GgufParts<'a> {
        strings: &'a [(&'a str, &'a str)],
        arrays: &'a [(&'a str, &'a [&'a str])],
        bools: &'a [(&'a str, bool)],
        tensors: &'a [(&'a str, u32, u64)],
    }

    fn gguf(
        strings: &[(&str, &str)],
        arrays: &[(&str, &[&str])],
        bools: &[(&str, bool)],
        tensors: &[(&str, u32, u64)],
    ) -> Vec<u8> {
        gguf_with(&GgufParts {
            strings,
            arrays,
            bools,
            tensors,
        })
    }

    fn gguf_with(parts: &GgufParts<'_>) -> Vec<u8> {
        fn string(out: &mut Vec<u8>, text: &str) {
            out.extend((text.len() as u64).to_le_bytes());
            out.extend(text.as_bytes());
        }
        let mut out = Vec::new();
        out.extend(b"GGUF");
        out.extend(3_u32.to_le_bytes());
        out.extend((parts.tensors.len() as u64).to_le_bytes());
        let keys = parts.strings.len() + parts.arrays.len() + parts.bools.len() + 1;
        out.extend((keys as u64).to_le_bytes());
        string(&mut out, "general.file_type");
        out.extend(10_u32.to_le_bytes());
        out.extend(7_u64.to_le_bytes());
        for (key, value) in parts.strings {
            string(&mut out, key);
            out.extend(8_u32.to_le_bytes());
            string(&mut out, value);
        }
        for (key, values) in parts.arrays {
            string(&mut out, key);
            out.extend(9_u32.to_le_bytes());
            out.extend(8_u32.to_le_bytes());
            out.extend((values.len() as u64).to_le_bytes());
            for value in *values {
                string(&mut out, value);
            }
        }
        for (key, value) in parts.bools {
            string(&mut out, key);
            out.extend(7_u32.to_le_bytes());
            out.push(u8::from(*value));
        }
        let mut offset = 0_u64;
        for (name, kind, elements) in parts.tensors {
            string(&mut out, name);
            out.extend(1_u32.to_le_bytes());
            out.extend(elements.to_le_bytes());
            out.extend(kind.to_le_bytes());
            out.extend(offset.to_le_bytes());
            offset += tensor_bytes(*kind, *elements).unwrap_or(4).div_ceil(32) * 32;
        }
        out.resize(out.len().div_ceil(32) * 32 + offset as usize, 0);
        out
    }

    fn parakeet(name: &str) -> Vec<u8> {
        gguf(
            &[
                ("general.architecture", "parakeet"),
                ("general.name", name),
                ("stt.variant", "tdt-0.6b-primeline"),
                ("general.license", "cc-by-4.0"),
            ],
            &[("general.languages", &["en", "de", "xx"])],
            &[("stt.capability.lang_detect", true)],
            &[("encoder.weight", 8, 64), ("norm", 0, 16)],
        )
    }

    fn k_quant(name: &str) -> Vec<u8> {
        gguf(
            &[
                ("general.architecture", "parakeet"),
                ("general.name", name),
                ("stt.variant", "tdt-0.6b-primeline"),
            ],
            &[("general.languages", &["en"])],
            &[],
            &[("encoder.weight", 14, 512), ("norm", 0, 16)],
        )
    }

    fn read_header(bytes: &[u8]) -> GgufHeader {
        let path = std::env::temp_dir().join(format!(
            "omarchy-dive-gguf-header-{}-{}.gguf",
            std::process::id(),
            ORDER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::write(&path, bytes).unwrap();
        let result = read_gguf_header(&path);
        let _ = fs::remove_file(path);
        result.unwrap()
    }

    static ORDER: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn ids_are_the_digest_prefix_and_parse_back() {
        let id = CustomModelId::from_sha256(&"ab12".repeat(16));
        assert_eq!(id.as_str(), "custom-ab12ab12ab12ab12");
        assert_eq!(CustomModelId::parse(id.as_str()), Some(id));
        assert_eq!(
            id.as_str().parse::<TranscriptionModelId>().unwrap(),
            TranscriptionModelId::Custom(id)
        );
        for bad in [
            "custom-AB12AB12AB12AB12",
            "custom-ab12",
            "parakeet_v3",
            "custom-ab12ab12ab12ab1z",
        ] {
            assert_eq!(CustomModelId::parse(bad), None, "{bad}");
        }
        assert!(
            "custom-ab12ab12ab12ab12"
                .parse::<TranscriptionModelId>()
                .is_ok()
        );
    }

    #[test]
    fn gguf_metadata_and_tensor_types_are_read_with_bounds() {
        let header = read_header(&gguf(
            &[
                ("general.architecture", "whisper"),
                ("stt.variant", "whisper-small"),
            ],
            &[("general.languages", &["en", "de"])],
            &[("stt.capability.lang_detect", true)],
            &[("a", 0, 8), ("b", 1, 8), ("c", 8, 64)],
        ));
        assert_eq!(header.string("general.architecture"), Some("whisper"));
        assert_eq!(header.string_arrays["general.languages"], ["en", "de"]);
        assert!(header.bool("stt.capability.lang_detect"));
        assert!(!header.bool("stt.capability.streaming"));
        assert_eq!(header.tensor_types, [(0, 1), (1, 1), (8, 1)].into());
        assert_eq!(
            header.unsupported_tensor_types(TensorTypes::STANDARD),
            Vec::<String>::new()
        );
        assert!(!header.uses_k_quants());

        let junk = read_header_error(b"PK\x03\x04 not a model").unwrap_err();
        assert_eq!(junk, "it is not a GGUF file");

        let mut cut = gguf(
            &[("general.architecture", "parakeet"), ("stt.variant", "v")],
            &[("general.languages", &["en"])],
            &[],
            &[("a", 0, 1024)],
        );
        cut.truncate(cut.len() - 100);
        assert!(read_header_error(&cut).is_err());
    }

    #[test]
    fn oversized_headers_are_refused() {
        let mut many_keys = Vec::new();
        many_keys.extend(b"GGUF");
        many_keys.extend(3_u32.to_le_bytes());
        many_keys.extend(0_u64.to_le_bytes());
        many_keys.extend((MAX_KEYS + 1).to_le_bytes());
        assert_eq!(
            read_header_error(&many_keys).unwrap_err(),
            "its header is too large to be a speech model"
        );

        let mut long_string = Vec::new();
        long_string.extend(b"GGUF");
        long_string.extend(3_u32.to_le_bytes());
        long_string.extend(0_u64.to_le_bytes());
        long_string.extend(1_u64.to_le_bytes());
        long_string.extend(2_u64.to_le_bytes());
        long_string.extend(b"k1");
        long_string.extend(8_u32.to_le_bytes());
        long_string.extend((MAX_STRING + 1).to_le_bytes());
        let error = read_header_error(&long_string).unwrap_err();
        assert!(error.contains("too long to read"), "{error}");

        let mut long_array = Vec::new();
        long_array.extend(b"GGUF");
        long_array.extend(3_u32.to_le_bytes());
        long_array.extend(0_u64.to_le_bytes());
        long_array.extend(1_u64.to_le_bytes());
        long_array.extend(2_u64.to_le_bytes());
        long_array.extend(b"k1");
        long_array.extend(9_u32.to_le_bytes());
        long_array.extend(8_u32.to_le_bytes());
        long_array.extend((MAX_ARRAY + 1).to_le_bytes());
        let error = read_header_error(&long_array).unwrap_err();
        assert!(error.contains("too long"), "{error}");
    }

    #[test]
    fn overflowing_tensor_extent_and_deeply_nested_arrays_are_refused() {
        let mut overflow = Vec::new();
        overflow.extend(b"GGUF");
        overflow.extend(3_u32.to_le_bytes());
        overflow.extend(1_u64.to_le_bytes()); // one tensor
        overflow.extend(0_u64.to_le_bytes()); // no metadata keys
        overflow.extend(1_u64.to_le_bytes());
        overflow.extend(b"a");
        overflow.extend(1_u32.to_le_bytes()); // one dimension
        overflow.extend((u64::MAX / 4).to_le_bytes());
        overflow.extend(0_u32.to_le_bytes()); // F32
        overflow.extend(0_u64.to_le_bytes()); // offset
        assert_eq!(
            read_header_error(&overflow).unwrap_err(),
            "its tensors are out of range"
        );

        let mut nested = Vec::new();
        nested.extend(b"GGUF");
        nested.extend(3_u32.to_le_bytes());
        nested.extend(0_u64.to_le_bytes()); // no tensors
        nested.extend(1_u64.to_le_bytes()); // one key
        nested.extend(1_u64.to_le_bytes());
        nested.extend(b"k");
        nested.extend(9_u32.to_le_bytes()); // array metadata
        nested.extend(9_u32.to_le_bytes()); // of arrays
        nested.extend(1_u64.to_le_bytes()); // one element
        for _ in 0..(MAX_METADATA_DEPTH + 4) {
            nested.extend(9_u32.to_le_bytes());
            nested.extend(1_u64.to_le_bytes());
        }
        assert_eq!(
            read_header_error(&nested).unwrap_err(),
            "its metadata nests arrays too deeply"
        );
    }

    fn read_header_error(bytes: &[u8]) -> std::result::Result<GgufHeader, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "omarchy-dive-gguf-header-err-{}-{}.gguf",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::write(&path, bytes).unwrap();
        let result = read_gguf_header(&path).map_err(|error| error.to_string());
        let _ = fs::remove_file(path);
        result
    }

    #[test]
    fn a_parakeet_header_gives_its_profile() {
        let header = read_header(&parakeet("Parakeet primeLine"));
        let profile = profile(&header, "file", TensorTypes::STANDARD).unwrap();
        assert_eq!(profile.name, "Parakeet primeLine");
        assert_eq!(profile.architecture, "parakeet");
        assert_eq!(profile.variant, "tdt-0.6b-primeline");
        assert_eq!(profile.languages, ["en", "de"]);
        assert!(profile.detects_language);
        assert_eq!(profile.license.as_deref(), Some("cc-by-4.0"));
        assert!(!profile.language_prompt);
        assert_eq!(family("gigaam"), "GigaAM");
        assert_eq!(family("cohere_v2"), "Cohere Transcribe 2");
    }

    #[test]
    fn every_catalog_family_is_accepted_and_language_hints_match() {
        for model in crate::models::MODELS {
            if let ModelRuntime::Gguf(artifact) = &model.runtime {
                let known = ARCHITECTURES
                    .iter()
                    .any(|(name, _)| *name == artifact.architecture);
                assert!(known, "{} can't be imported", artifact.architecture);
                if artifact.architecture != "parakeet" {
                    assert_eq!(
                        takes_language_hint(artifact.architecture, false),
                        model.accepts_language_hint,
                        "{}",
                        model.name
                    );
                }
            }
        }
        let header = read_header(&gguf(
            &[
                ("general.architecture", "granite_speech5_ctc"),
                ("general.name", "Granite Speech 5.0"),
                ("stt.variant", "granite-speech-5.0-470m-turboctc"),
            ],
            &[("general.languages", &["en", "fr", "ja"])],
            &[],
            &[("a", 8, 64)],
        ));
        let granite = profile(&header, "file", TensorTypes::STANDARD).unwrap();
        assert_eq!(family(&granite.architecture), "Granite Speech");
        assert!(!granite.detects_language);
        let manifest = manifest_for(&granite, "3c");
        let definition = build(CustomModelId::from_sha256(&manifest.sha256), &manifest);
        assert!(!definition.accepts_language_hint);
        assert!(definition.supports_language_detection);
    }

    fn manifest_for(profile: &Profile, prefix: &str) -> Manifest {
        Manifest {
            name: profile.name.clone(),
            metadata_name: profile.name.clone(),
            architecture: profile.architecture.clone(),
            variant: profile.variant.clone(),
            languages: profile.languages.clone(),
            detects_language: profile.detects_language,
            bytes: 1,
            sha256: prefix.repeat(32),
            source: "file".into(),
            license: profile.license.clone(),
            repository: profile.repository.clone(),
            imported_at: 0,
            path: None,
            origin: None,
            k_quants: false,
            language_prompt: profile.language_prompt,
        }
    }

    #[test]
    fn a_parakeet_with_a_language_prompt_and_gigaam_table_take_hints() {
        let header = read_header(&gguf(
            &[
                ("general.architecture", "parakeet"),
                ("general.name", "Norwegian Parakeet"),
                ("stt.variant", "parakeet-tdt-0.6b-v3"),
                ("stt.parakeet.prompt.field", "target_lang"),
            ],
            &[
                ("general.languages", &["nb", "nn"]),
                (PROMPT_LOCALES, &["nb", "nn"]),
            ],
            &[],
            &[("a", 8, 64)],
        ));
        let prompted = profile(&header, "file", TensorTypes::STANDARD).unwrap();
        assert_eq!(prompted.languages, ["nb", "nn"]);
        assert!(prompted.language_prompt);
        let manifest = manifest_for(&prompted, "2b");
        let definition = build(CustomModelId::from_sha256(&manifest.sha256), &manifest);
        assert_eq!(definition.language_choices(), ["nb", "nn"]);
        assert_eq!(definition.runtime_language_hint("nn"), Some("nn"));

        let header = read_header(&gguf(
            &[
                ("general.architecture", "gigaam"),
                ("general.name", "GigaAM"),
                ("stt.variant", "gigaam-multilingual-v2-e2e-rnnt"),
            ],
            &[
                ("general.languages", &["ru", "en"]),
                (GIGAAM_LANGUAGE_CODES, &["ru", "en"]),
            ],
            &[],
            &[("a", 8, 64)],
        ));
        let multilingual = profile(&header, "file", TensorTypes::STANDARD).unwrap();
        assert!(multilingual.language_prompt);
        let manifest = manifest_for(&multilingual, "4d");
        let definition = build(CustomModelId::from_sha256(&manifest.sha256), &manifest);
        assert!(definition.accepts_language_hint);
        assert_eq!(definition.runtime_language_hint("ru"), Some("ru"));
        let plain = profile(
            &read_header(&gguf(
                &[
                    ("general.architecture", "gigaam"),
                    ("general.name", "GigaAM v3"),
                    ("stt.variant", "gigaam-v3-e2e-rnnt"),
                ],
                &[("general.languages", &["ru"])],
                &[],
                &[("a", 8, 64)],
            )),
            "file",
            TensorTypes::STANDARD,
        )
        .unwrap();
        assert!(!plain.language_prompt);
        assert!(!takes_language_hint("gigaam", false));
    }

    #[test]
    fn unsupported_files_are_refused_with_a_reason() {
        let reason = |bytes: Vec<u8>, types: TensorTypes| {
            profile(&read_header(&bytes), "file", types)
                .unwrap_err()
                .to_string()
        };
        assert!(
            reason(
                gguf(
                    &[("general.architecture", "llama")],
                    &[],
                    &[],
                    &[("a", 0, 4)]
                ),
                TensorTypes::STANDARD
            )
            .contains("its architecture is llama")
        );
        let other = reason(
            gguf(
                &[("general.architecture", "sensevoice-small")],
                &[],
                &[],
                &[("a", 0, 4)],
            ),
            TensorTypes::STANDARD,
        );
        assert!(other.contains("made for another program"));
        assert!(other.contains("converted with transcribe.cpp"));
        assert!(
            reason(gguf(&[], &[], &[], &[("a", 0, 4)]), TensorTypes::STANDARD)
                .contains("no general.architecture")
        );
        assert!(
            reason(
                gguf(
                    &[("general.architecture", "whisper")],
                    &[],
                    &[],
                    &[("a", 0, 4)]
                ),
                TensorTypes::STANDARD
            )
            .contains("no stt.variant")
        );
        let quantized = gguf(
            &[
                ("general.architecture", "whisper"),
                ("stt.variant", "whisper-small"),
            ],
            &[("general.languages", &["en"])],
            &[],
            &[("a", 12, 256)],
        );
        let refused = reason(quantized.clone(), TensorTypes::STANDARD);
        assert!(refused.contains("Q4_K (1) tensors"), "{refused}");
        assert!(
            refused.contains("Hex runs only F32, F16, and Q8_0 weights on this computer"),
            "{refused}"
        );
        let accepted =
            profile(&read_header(&quantized), "file", TensorTypes::WITH_K_QUANTS).unwrap();
        assert!(accepted.k_quants);
        let legacy_quant = gguf(
            &[
                ("general.architecture", "whisper"),
                ("stt.variant", "whisper-small"),
            ],
            &[("general.languages", &["en"])],
            &[],
            &[("a", 6, 256)],
        );
        let refused = reason(legacy_quant, TensorTypes::WITH_K_QUANTS);
        assert!(refused.contains("Q5_0 (1) tensors"), "{refused}");
        assert!(
            refused.contains("Hex runs only F32, F16, Q8_0, Q4_K, Q5_K, and Q6_K"),
            "{refused}"
        );
        let no_languages = gguf(
            &[
                ("general.architecture", "whisper"),
                ("stt.variant", "whisper-small"),
            ],
            &[("general.languages", &["xx"])],
            &[],
            &[("a", 0, 4)],
        );
        assert!(reason(no_languages, TensorTypes::STANDARD).contains("no language Hex knows"));
    }

    fn custom_id(model: TranscriptionModelId) -> CustomModelId {
        match model {
            TranscriptionModelId::Custom(id) => id,
            other => panic!("expected a custom model id, got {}", other.as_str()),
        }
    }

    #[test]
    fn import_custom_accepts_fixture_and_records_manifest_and_definition() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let source = dir.0.join("primeline-Q8_0.gguf");
        let bytes = parakeet("Parakeet primeLine");
        fs::write(&source, &bytes).unwrap();
        let id = custom_id(import_custom(&paths, &source, None).unwrap());
        assert_eq!(
            id,
            CustomModelId::from_sha256(&crate::models::verify::sha256_hex(&source, None).unwrap())
        );
        assert!(source.is_file(), "the original stays");
        let definition = custom_definition(&paths, id).unwrap();
        assert_eq!(definition.name, "Parakeet primeLine");
        assert_eq!(definition.id, TranscriptionModelId::Custom(id));
        assert_eq!(definition.languages.as_ref(), ["en", "de"].as_slice());
        assert!(!definition.accepts_language_hint && !definition.streams);
        assert!(definition.supports_language_detection);
        let ModelRuntime::Gguf(artifact) = &definition.runtime else {
            unreachable!("imports are GGUF files")
        };
        assert_eq!(artifact.architecture, "parakeet");
        assert_eq!(artifact.variant, "tdt-0.6b-primeline");
        assert_eq!(artifact.bytes, bytes.len() as u64);
        assert_eq!(
            artifact.sha256.as_ref(),
            crate::models::verify::sha256_hex(&source, None).unwrap()
        );
        let copy = model_path(&paths, &definition);
        assert_eq!(
            copy,
            paths
                .models_dir
                .join("custom")
                .join(format!("{}.gguf", id.digits()))
        );
        assert!(copy.is_file());
        assert!(installed(&paths, &definition));
        assert!(receipt_path(&copy).is_file());
        let manifest_path = paths
            .models_dir
            .join("custom")
            .join(format!("{}.json", id.digits()));
        let manifest: Manifest =
            serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
        assert_eq!(manifest.name, "Parakeet primeLine");
        assert_eq!(manifest.metadata_name, "Parakeet primeLine");
        assert_eq!(manifest.architecture, "parakeet");
        assert_eq!(manifest.variant, "tdt-0.6b-primeline");
        assert_eq!(manifest.languages, ["en", "de"]);
        assert!(manifest.detects_language);
        assert_eq!(manifest.bytes, bytes.len() as u64);
        assert_eq!(manifest.source, "primeline-Q8_0.gguf");
        assert_eq!(manifest.license.as_deref(), Some("cc-by-4.0"));
        assert_eq!(status(&paths, id), CustomStatus::Ready);
        assert_eq!(custom_models(&paths).len(), 1);
        assert!(custom_models(&paths)[0].id == id);
    }

    #[test]
    fn import_custom_rejects_missing_bad_magic_and_oversized_files() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let missing = dir.0.join("missing.gguf");
        let error = import_custom(&paths, &missing, None).unwrap_err();
        assert!(error.to_string().contains("can't be imported"), "{error}");

        let bad = dir.0.join("bad.gguf");
        fs::write(&bad, b"PK\x03\x04 not a model").unwrap();
        let error = import_custom(&paths, &bad, None).unwrap_err();
        assert!(error.to_string().contains("not a GGUF file"), "{error}");
        assert!(error.to_string().contains("can't be imported"), "{error}");

        let oversized = dir.0.join("oversized.gguf");
        let mut header = Vec::new();
        header.extend(b"GGUF");
        header.extend(3_u32.to_le_bytes());
        header.extend(0_u64.to_le_bytes());
        header.extend((MAX_KEYS + 1).to_le_bytes());
        fs::write(&oversized, header).unwrap();
        let error = import_custom(&paths, &oversized, None).unwrap_err();
        assert!(error.to_string().contains("header is too large"), "{error}");
        assert!(custom_dir_is_empty(&paths));

        let huge = dir.0.join("huge.gguf");
        let file = fs::File::create(&huge).unwrap();
        file.set_len(MAX_MODEL_FILE_BYTES + 1).unwrap();
        drop(file);
        let error = import_custom(&paths, &huge, None).unwrap_err();
        assert!(error.to_string().contains("too large to import"), "{error}");
        assert!(custom_dir_is_empty(&paths));
    }

    #[test]
    fn invalid_name_and_manifest_write_failure_leave_no_orphans() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let source = dir.0.join("named.gguf");
        fs::write(&source, parakeet("Named")).unwrap();
        let error = import_custom(&paths, &source, Some("   ")).unwrap_err();
        assert!(error.to_string().contains("name can't be empty"), "{error}");
        assert!(custom_dir_is_empty(&paths));

        // A directory where the manifest must be written makes the atomic
        // manifest rename fail after the model copy and receipt exist.
        let sha = crate::models::verify::sha256_hex(&source, None).unwrap();
        let id = CustomModelId::from_sha256(&sha);
        let custom = paths.models_dir.join("custom");
        let blocked_manifest = custom.join(format!("{}.json", id.digits()));
        fs::create_dir_all(&blocked_manifest).unwrap();
        let error = import_custom(&paths, &source, Some("Blocked")).unwrap_err();
        assert!(!error.to_string().is_empty());
        let copy = custom.join(format!("{}.gguf", id.digits()));
        assert!(!copy.exists(), "failed manifest write left model copy");
        assert!(
            !receipt_path(&copy).exists(),
            "failed manifest write left receipt"
        );
        let entries: Vec<_> = fs::read_dir(&custom)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name())
            .collect();
        assert_eq!(entries.len(), 1, "{entries:?}");
        assert!(blocked_manifest.is_dir());
        fs::remove_dir_all(&custom).unwrap();
    }

    fn custom_dir_is_empty(paths: &EnginePaths) -> bool {
        fs::read_dir(paths.models_dir.join("custom"))
            .map(|entries| entries.flatten().next().is_none())
            .unwrap_or(true)
    }

    #[test]
    fn refused_or_canceled_import_leaves_nothing_behind() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let source = dir.0.join("llama.gguf");
        fs::write(
            &source,
            gguf(
                &[("general.architecture", "llama")],
                &[],
                &[],
                &[("a", 0, 4)],
            ),
        )
        .unwrap();
        let error = import_custom(&paths, &source, None).unwrap_err();
        assert!(
            error
                .to_string()
                .starts_with("llama.gguf can't be imported: its architecture is llama"),
            "{error}"
        );
        assert!(custom_dir_is_empty(&paths));

        let good = dir.0.join("good.gguf");
        fs::write(&good, parakeet("Good")).unwrap();
        let error =
            import_custom_cancellable(&paths, &good, None, &AtomicBool::new(true)).unwrap_err();
        assert!(error.to_string().contains("canceled"), "{error}");
        assert!(custom_dir_is_empty(&paths));

        let kq = dir.0.join("kquant.gguf");
        fs::write(&kq, k_quant("Parakeet Q6_K")).unwrap();
        let error = import_custom(&paths, &kq, None).unwrap_err();
        let reason = error.to_string();
        assert!(reason.contains("Q6_K (1) tensors"), "{reason}");
        assert!(reason.contains("Quantize it to Q8_0"), "{reason}");
        assert!(custom_dir_is_empty(&paths));
    }

    #[test]
    fn import_is_copied_recorded_renamed_repaired_and_removed_leaving_source() {
        let dir = TempDir::new();
        let paths = dir.paths();
        let source = dir.0.join("primeline-Q8_0.gguf");
        fs::write(&source, parakeet("Parakeet primeLine")).unwrap();
        let id = import_custom(&paths, &source, None).unwrap();
        let id = custom_id(id);

        assert_eq!(
            import_custom(&paths, &source, Some("primeLine")).unwrap(),
            TranscriptionModelId::Custom(id)
        );
        assert_eq!(custom_definition(&paths, id).unwrap().name, "primeLine");

        let copy = custom_copy_path(&paths, id);
        let receipt = receipt_path(&copy);
        let written = fs::read(&receipt).unwrap();
        fs::write(&receipt, br#"{"bytes":0,"sha256":"","modified_ns":0}"#).unwrap();
        assert_eq!(status(&paths, id), CustomStatus::Changed);
        repair_custom(&paths, id, &AtomicBool::new(false)).unwrap();
        assert_eq!(status(&paths, id), CustomStatus::Ready);
        assert_eq!(
            serde_json::from_slice::<CustomReceipt>(&fs::read(&receipt).unwrap())
                .unwrap()
                .sha256,
            serde_json::from_slice::<CustomReceipt>(&written)
                .unwrap()
                .sha256
        );

        let mut bytes = fs::read(&copy).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        fs::write(&copy, bytes).unwrap();
        assert_eq!(status(&paths, id), CustomStatus::Changed);
        assert!(
            repair_custom(&paths, id, &AtomicBool::new(false))
                .unwrap_err()
                .to_string()
                .contains("no longer matches")
        );

        fs::copy(&source, &copy).unwrap();
        repair_custom(&paths, id, &AtomicBool::new(false)).unwrap();
        assert_eq!(status(&paths, id), CustomStatus::Ready);
        verify_custom(&paths, id, &AtomicBool::new(false)).unwrap();

        // Importing the same file again restores a deleted copy under its name.
        fs::remove_file(&copy).unwrap();
        assert_eq!(status(&paths, id), CustomStatus::Missing);
        assert_eq!(
            import_custom(&paths, &source, None).unwrap(),
            TranscriptionModelId::Custom(id)
        );
        assert!(copy.is_file());
        assert_eq!(custom_definition(&paths, id).unwrap().name, "primeLine");

        rename_custom(&paths, id, "  German  Parakeet ").unwrap();
        assert_eq!(
            custom_definition(&paths, id).unwrap().name,
            "German Parakeet"
        );
        assert!(rename_custom(&paths, id, "  ").is_err());

        remove_custom(&paths, id).unwrap();
        assert_eq!(status(&paths, id), CustomStatus::Missing);
        assert!(custom_definition(&paths, id).is_err());
        assert_eq!(
            catalog::definition(TranscriptionModelId::Custom(id)).name,
            "Imported model"
        );
        assert!(source.is_file());
        assert!(custom_dir_is_empty(&paths));
        assert!(
            catalog_definition(TranscriptionModelId::ParakeetV3)
                .name
                .contains("Parakeet")
        );
    }

    fn custom_copy_path(paths: &EnginePaths, id: CustomModelId) -> PathBuf {
        paths
            .models_dir
            .join("custom")
            .join(format!("{}.gguf", id.digits()))
    }

    #[test]
    fn custom_removal_rejects_catalog_ids() {
        let dir = TempDir::new();
        let paths = dir.paths();
        for id in [
            TranscriptionModelId::ParakeetV3,
            TranscriptionModelId::ParakeetUnifiedEnglish,
            TranscriptionModelId::AppleSpeech,
        ] {
            let error = remove_model(&paths, id).unwrap_err();
            assert!(error.to_string().contains("catalog"), "{error}");
        }
    }

    #[test]
    fn a_receipt_survives_a_renumbered_volume_but_not_another_file() {
        let dir = TempDir::new();
        let file = dir.0.join("model.gguf");
        fs::write(&file, b"weights").unwrap();
        let metadata = fs::metadata(&file).unwrap();
        let receipt = CustomReceipt::of(&file, "ab".repeat(32)).unwrap();
        assert!(receipt.holds(&metadata));
        let modified_ns = crate::models::verify::modified_ns(&metadata).unwrap();
        let legacy = format!(
            r#"{{"bytes":{},"sha256":"","modified_ns":{modified_ns},"file_id":12345}}"#,
            metadata.len()
        );
        assert!(
            serde_json::from_str::<CustomReceipt>(&legacy)
                .unwrap()
                .holds(&metadata)
        );
        #[cfg(unix)]
        {
            let other = CustomReceipt {
                inode: receipt.inode.map(|inode| inode ^ 1),
                ..receipt
            };
            assert!(!other.holds(&metadata));
        }
    }

    #[cfg(unix)]
    #[test]
    fn imported_files_and_directories_are_owner_only() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new();
        let paths = dir.paths();
        let source = dir.0.join("private.gguf");
        fs::write(&source, parakeet("Private")).unwrap();
        let id = custom_id(import_custom(&paths, &source, Some("Mine")).unwrap());
        let custom = paths.models_dir.join("custom");
        let copy = custom_copy_path(&paths, id);
        let receipt = receipt_path(&copy);
        let manifest = custom.join(format!("{}.json", id.digits()));
        for file in [&copy, &receipt, &manifest] {
            let mode = fs::metadata(file).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "{}", file.display());
        }
        let dir_mode = fs::metadata(&custom).unwrap().permissions().mode();
        assert_eq!(dir_mode & 0o077, 0);
    }
}
