//! Engine configuration: the supported subset of Hex's persisted `settings.json`.
//!
//! The engine only reads this file. The CLI/daemon write it atomically and
//! the engine keeps its last good snapshot when a reload fails to parse.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::models::TranscriptionModelId;
use crate::paths::EnginePaths;

/// Default `voice_prompt_phrase` from Hex (`dictation::voice_prompt`).
pub const DEFAULT_VOICE_PROMPT_PHRASE: &str = "rewrite this";
/// Default `stop_phrase_text` from Hex (`dictation::stop_phrase`).
pub const DEFAULT_STOP_PHRASE: &str = "stop dictation";
/// Default `unload_idle_minutes` from Hex (`app_settings::labs`).
pub const DEFAULT_UNLOAD_IDLE_MINUTES: u32 = 15;
/// Default `keep_microphone_open_seconds` from Hex (`app_settings::labs`).
pub const DEFAULT_KEEP_MICROPHONE_OPEN_SECONDS: u32 = 60;
/// The choices Hex offers for `unload_idle_minutes`.
pub const UNLOAD_IDLE_MINUTES: [u32; 5] = [1, 5, 15, 30, 60];
/// The choices Hex offers for `keep_microphone_open_seconds`.
pub const KEEP_MICROPHONE_OPEN_SECONDS: [u32; 5] = [30, 60, 180, 300, 1_800];

/// The engine's persisted configuration.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct EngineConfig {
    pub transcription: TranscriptionSelection,
    pub transcription_device: TranscriptionDevice,
    pub clean_up_what_i_say: bool,
    #[serde(serialize_with = "serialize_saved_vocabulary")]
    pub vocabulary: Vec<VocabularyEntry>,
    pub vocabulary_boost: VocabularyBoost,
    pub dictation_processing: DictationProcessingSettings,
    pub history_retention: HistoryRetention,
    pub labs: LabsSettings,
    pub audio: AudioSettings,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            transcription: TranscriptionSelection::default(),
            transcription_device: TranscriptionDevice::Auto,
            clean_up_what_i_say: true,
            vocabulary: Vec::new(),
            vocabulary_boost: VocabularyBoost::Normal,
            dictation_processing: DictationProcessingSettings::default(),
            history_retention: HistoryRetention::default(),
            labs: LabsSettings::default(),
            audio: AudioSettings::default(),
        }
    }
}

/// A model and language selected for dictation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct TranscriptionSelection {
    pub model: TranscriptionModelId,
    pub language: String,
}

impl Default for TranscriptionSelection {
    fn default() -> Self {
        Self {
            model: TranscriptionModelId::default(),
            language: "en".into(),
        }
    }
}

/// Where the speech model runs (Linux).
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TranscriptionDevice {
    #[default]
    Auto,
    Gpu,
    Cpu,
}

/// How a normal dictation's text is written (Hex Labs › Dictation style).
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DictationStyle {
    /// Full sentences: fillers trimmed, each sentence capitalized and ended,
    /// and informal English contractions written out.
    #[default]
    Polished,
    /// Texting: sentences may start lowercase, "I" is "i", an opening
    /// interjection loses its comma, and a short message its final period.
    Casual,
    /// Concise lines, with a list when several items are said.
    Notes,
    /// Exactly as the speech model wrote it.
    Verbatim,
}

impl DictationStyle {
    /// Every choice, in the order the window shows them.
    pub const ALL: [Self; 4] = [Self::Polished, Self::Casual, Self::Notes, Self::Verbatim];

    /// The English label the window shows.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Polished => "Polished",
            Self::Casual => "Casual",
            Self::Notes => "Notes",
            Self::Verbatim => "Verbatim",
        }
    }

    /// What the choice does, in one line under the label.
    pub const fn hint(self) -> &'static str {
        match self {
            Self::Polished => "Full sentences, fillers trimmed",
            Self::Casual => "Texting: lowercase start, no final period",
            Self::Notes => "Short lines, a list for several items",
            Self::Verbatim => "Exact words from the model",
        }
    }
}

/// One saved vocabulary term and the spellings a transcript may show instead.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(from = "SavedVocabularyEntry")]
pub struct VocabularyEntry {
    pub term: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sounds_like: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum SavedVocabularyEntry {
    Term(String),
    Entry {
        term: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        sounds_like: Vec<String>,
    },
}

impl From<SavedVocabularyEntry> for VocabularyEntry {
    fn from(saved: SavedVocabularyEntry) -> Self {
        match saved {
            SavedVocabularyEntry::Term(term) => Self {
                term,
                sounds_like: Vec::new(),
            },
            SavedVocabularyEntry::Entry { term, sounds_like } => Self { term, sounds_like },
        }
    }
}

/// Writes a vocabulary list the way Hex's `settings.json` does: a term with
/// no sounds-like spellings as a plain string, otherwise `{term, sounds_like}`.
fn serialize_saved_vocabulary<S: serde::Serializer>(
    entries: &[VocabularyEntry],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_seq(entries.iter().map(|entry| {
        if entry.sounds_like.is_empty() {
            SavedVocabularyEntry::Term(entry.term.clone())
        } else {
            SavedVocabularyEntry::Entry {
                term: entry.term.clone(),
                sounds_like: entry.sounds_like.clone(),
            }
        }
    }))
}

/// How readily transcription swaps heard words for a vocabulary term.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VocabularyBoost {
    Off,
    Light,
    #[default]
    Normal,
    Strong,
}

impl VocabularyBoost {
    pub const ALL: [Self; 4] = [Self::Off, Self::Light, Self::Normal, Self::Strong];
}

/// One configured phrase and the text that replaces it.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct TextReplacement {
    pub matched_phrase: String,
    pub output: String,
}

/// The output pipeline's Global mode and user-defined modes.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct DictationProcessingSettings {
    pub default_mode: DictationMode,
    pub modes: Vec<DictationMode>,
}

impl Default for DictationProcessingSettings {
    fn default() -> Self {
        Self {
            default_mode: DictationMode {
                name: "Global".into(),
                ..Default::default()
            },
            modes: Vec::new(),
        }
    }
}

/// One processing mode: matches, replacements, transformations and rewrite.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct DictationMode {
    pub name: String,
    pub applications: Vec<String>,
    pub browser_hosts: Vec<String>,
    pub replacements: Vec<TextReplacement>,
    pub transformations: Vec<String>,
    pub post_processing: DictationPostProcessing,
    #[serde(serialize_with = "serialize_saved_vocabulary")]
    pub vocabulary: Vec<VocabularyEntry>,
    /// Rewrite this mode's dictations into plain, neutral wording.
    pub neutral_voice: bool,
    /// Restructure this mode's dictations into a short prompt for an agent.
    pub prompt_rewrite: bool,
}

/// Persisted AI-rewrite settings for one mode.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct DictationPostProcessing {
    pub enabled: bool,
    pub prompt: String,
    /// Optional `provider/model` key.
    pub model: Option<String>,
    pub variant: Option<String>,
    pub deadline_seconds: u64,
    /// Dictations under this many words paste without the rewrite. 0 always rewrites.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub skip_under_words: u32,
}

fn is_zero(words: &u32) -> bool {
    *words == 0
}

impl Default for DictationPostProcessing {
    fn default() -> Self {
        Self {
            enabled: false,
            prompt: "Rewrite the transcript into clear, natural text while preserving the speaker's intended meaning.".into(),
            model: None,
            variant: None,
            deadline_seconds: 30,
            skip_under_words: 0,
        }
    }
}

/// How long successful results remain in retained history.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryRetention {
    Off,
    Day,
    #[default]
    Week,
    Month,
    Forever,
}

impl HistoryRetention {
    /// Entries exactly at the cutoff remain visible. Off preserves old entries.
    pub fn cutoff(self, now_ms: u64) -> Option<u64> {
        self.max_age_ms().map(|age| now_ms.saturating_sub(age))
    }

    pub const ALL: [Self; 5] = [Self::Off, Self::Day, Self::Week, Self::Month, Self::Forever];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Off => "Off",
            Self::Day => "24 hours",
            Self::Week => "7 days",
            Self::Month => "30 days",
            Self::Forever => "Forever",
        }
    }

    pub const fn is_off(self) -> bool {
        matches!(self, Self::Off)
    }

    pub const fn max_age_ms(self) -> Option<u64> {
        const HOUR_MS: u64 = 60 * 60 * 1_000;
        match self {
            Self::Off | Self::Forever => None,
            Self::Day => Some(24 * HOUR_MS),
            Self::Week => Some(7 * 24 * HOUR_MS),
            Self::Month => Some(30 * 24 * HOUR_MS),
        }
    }
}

/// The supported `labs` switches, with Hex's names and defaults; unknown keys
/// are ignored on load.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct LabsSettings {
    pub spoken_formatting: bool,
    pub spoken_symbols: bool,
    pub filler_words: bool,
    pub tech_words: bool,
    pub italian_cleanup: bool,
    pub dictation_style: bool,
    pub dictation_style_choice: DictationStyle,
    pub stop_phrase: bool,
    pub stop_phrase_text: String,
    pub skip_short_rewrites: bool,
    pub voice_prompt: bool,
    pub voice_prompt_phrase: String,
    pub unload_idle: bool,
    pub unload_idle_minutes: u32,
    pub keep_microphone_open: bool,
    pub keep_microphone_open_seconds: u32,
    pub parakeet_ultra: bool,
    pub vocabulary_spellings: bool,
    pub sound_alike_vocabulary: bool,
}

impl Default for LabsSettings {
    fn default() -> Self {
        Self {
            spoken_formatting: false,
            spoken_symbols: false,
            filler_words: false,
            tech_words: false,
            italian_cleanup: false,
            dictation_style: false,
            dictation_style_choice: DictationStyle::Polished,
            stop_phrase: false,
            stop_phrase_text: DEFAULT_STOP_PHRASE.into(),
            skip_short_rewrites: false,
            voice_prompt: false,
            voice_prompt_phrase: DEFAULT_VOICE_PROMPT_PHRASE.into(),
            unload_idle: false,
            unload_idle_minutes: DEFAULT_UNLOAD_IDLE_MINUTES,
            keep_microphone_open: false,
            keep_microphone_open_seconds: DEFAULT_KEEP_MICROPHONE_OPEN_SECONDS,
            parakeet_ultra: false,
            vocabulary_spellings: false,
            sound_alike_vocabulary: false,
        }
    }
}

/// Listener options grouped under `audio` in `dive-voice.json`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct AudioSettings {
    pub microphone: Option<String>,
    /// System default records from the built-in microphone, else another real
    /// input, rather than a Bluetooth default.
    pub avoid_bluetooth_microphone: bool,
    pub release_microphone_while_idle: bool,
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            microphone: None,
            avoid_bluetooth_microphone: true,
            release_microphone_while_idle: false,
        }
    }
}

/// A configuration load failure with the file's path for diagnostics.
#[derive(Clone, Debug, Eq, Error, PartialEq)]
pub enum ConfigError {
    #[error("failed to read voice config {path}: {message}")]
    Read { path: PathBuf, message: String },
    #[error("invalid voice config {path}: {message}")]
    Parse { path: PathBuf, message: String },
}

/// Loads one configuration file. A missing or empty file yields defaults;
/// malformed JSON is an error. This function never writes.
pub fn load_config(path: impl AsRef<Path>) -> Result<EngineConfig, ConfigError> {
    let path = path.as_ref();
    let contents = match std::fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(EngineConfig::default());
        }
        Err(error) => {
            return Err(ConfigError::Read {
                path: path.to_path_buf(),
                message: error.to_string(),
            });
        }
    };
    if contents.trim().is_empty() {
        return Ok(EngineConfig::default());
    }
    let parse_error = |error: &serde_json::Error| ConfigError::Parse {
        path: path.to_path_buf(),
        message: error.to_string(),
    };
    let value: serde_json::Value =
        serde_json::from_str(&contents).map_err(|error| ConfigError::Parse {
            path: path.to_path_buf(),
            message: error.to_string(),
        })?;
    if !value.is_object() {
        return Err(ConfigError::Parse {
            path: path.to_path_buf(),
            message: "expected a JSON object".into(),
        });
    }
    serde_json::from_value(value).map_err(|error| parse_error(&error))
}

/// Keeps the last good [`EngineConfig`] across reloads and retains the latest
/// [`ConfigError`] as a diagnostic. Never writes the configuration file.
#[derive(Clone, Debug)]
pub struct ConfigLoader {
    path: PathBuf,
    last_good: EngineConfig,
    last_error: Option<ConfigError>,
}

impl ConfigLoader {
    /// Loads `path` immediately, keeping defaults if the first load fails.
    pub fn new(path: impl Into<PathBuf>) -> Self {
        let mut loader = Self {
            path: path.into(),
            last_good: EngineConfig::default(),
            last_error: None,
        };
        loader.reload();
        loader
    }

    /// Loads from the engine's resolved config path.
    pub fn from_paths(paths: &EnginePaths) -> Self {
        Self::new(&paths.config)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The last good configuration (or defaults before any successful load).
    pub fn config(&self) -> &EngineConfig {
        &self.last_good
    }

    /// The most recent reload's error, cleared by a successful reload.
    pub fn error(&self) -> Option<&ConfigError> {
        self.last_error.as_ref()
    }

    /// Re-reads the file and returns the last good configuration. A read or
    /// parse error leaves the previous configuration in place.
    pub fn reload(&mut self) -> &EngineConfig {
        match load_config(&self.path) {
            Ok(config) => {
                self.last_good = config;
                self.last_error = None;
            }
            Err(error) => self.last_error = Some(error),
        }
        &self.last_good
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;
    use crate::paths::EnginePaths;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "omarchy-dive-voice-config-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn file(&self, name: &str, contents: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::write(&path, contents).unwrap();
            path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect()
    }

    fn defaults() -> EngineConfig {
        EngineConfig::default()
    }

    #[test]
    fn empty_file_yields_defaults() {
        let dir = TempDir::new();
        let path = dir.file("dive-voice.json", "");
        assert_eq!(load_config(&path).unwrap(), defaults());

        let missing = dir.0.join("missing.json");
        assert_eq!(load_config(&missing).unwrap(), defaults());
        assert!(!missing.exists());
    }

    #[test]
    fn default_values_match_hex_supported_subset() {
        let config = defaults();
        assert_eq!(
            config.transcription.model,
            crate::models::TranscriptionModelId::ParakeetUnifiedEnglish
        );
        assert_eq!(config.transcription.model.as_str(), "parakeet_unified_en");
        assert_eq!(config.transcription.language, "en");
        assert_eq!(config.transcription_device, TranscriptionDevice::Auto);
        assert!(config.clean_up_what_i_say);
        assert!(config.vocabulary.is_empty());
        assert_eq!(config.vocabulary_boost, VocabularyBoost::Normal);
        assert_eq!(config.history_retention, HistoryRetention::Week);
        assert_eq!(config.dictation_processing.default_mode.name, "Global");
        assert!(config.dictation_processing.modes.is_empty());

        let labs = &config.labs;
        assert!(!labs.spoken_formatting);
        assert!(!labs.spoken_symbols);
        assert!(!labs.filler_words);
        assert!(!labs.tech_words);
        assert!(!labs.italian_cleanup);
        assert!(!labs.dictation_style);
        assert_eq!(labs.dictation_style_choice, DictationStyle::Polished);
        assert!(!labs.stop_phrase);
        assert_eq!(labs.stop_phrase_text, "stop dictation");
        assert!(!labs.skip_short_rewrites);
        assert!(!labs.voice_prompt);
        assert_eq!(labs.voice_prompt_phrase, "rewrite this");
        assert!(!labs.unload_idle);
        assert_eq!(labs.unload_idle_minutes, 15);
        assert!(!labs.keep_microphone_open);
        assert_eq!(labs.keep_microphone_open_seconds, 60);
        assert!(!labs.parakeet_ultra);
        assert!(!labs.vocabulary_spellings);
        assert!(!labs.sound_alike_vocabulary);

        let audio = &config.audio;
        assert_eq!(audio.microphone, None);
        assert!(audio.avoid_bluetooth_microphone);
        assert!(!audio.release_microphone_while_idle);
    }

    #[test]
    fn unknown_keys_are_ignored() {
        let dir = TempDir::new();
        let path = dir.file(
            "dive-voice.json",
            r#"{
                "unknown_top": 1,
                "clean_up_what_i_say": false,
                "audio": {"microphone": "USB Mic", "future_audio": true},
                "dictation_processing": {"default_mode": {"name": "Global", "future_field": 2}, "future": 3},
                "labs": {
                    "spoken_formatting": true,
                    "spoken_symbols": true,
                    "when": "the lab ship date"
                }
            }"#,
        );
        let config = load_config(&path).unwrap();
        assert!(!config.clean_up_what_i_say);
        assert!(config.labs.spoken_formatting);
        assert!(config.labs.spoken_symbols);
        assert!(!config.labs.filler_words);
        assert_eq!(config.audio.microphone.as_deref(), Some("USB Mic"));
        assert!(config.audio.avoid_bluetooth_microphone);
        assert_eq!(config.dictation_processing.default_mode.name, "Global");
    }

    #[test]
    fn malformed_json_returns_error() {
        let dir = TempDir::new();
        let path = dir.file("dive-voice.json", "{ not json");
        let error = load_config(&path).unwrap_err();
        assert!(matches!(&error, ConfigError::Parse { .. }));
        assert!(error.to_string().contains("dive-voice.json"));

        let wrong_shape = dir.file("array.json", "[]");
        assert!(matches!(
            load_config(&wrong_shape).unwrap_err(),
            ConfigError::Parse { .. }
        ));
    }

    #[test]
    fn parsed_labs_and_vocabulary_use_hex_json_names() {
        let dir = TempDir::new();
        let path = dir.file(
            "dive-voice.json",
            r#"{
                "vocabulary": ["Omarchy", {"term": "Hyprland", "sounds_like": ["high land"]}],
                "vocabulary_boost": "strong",
                "transcription_device": "cpu",
                "history_retention": "month",
                "labs": {
                    "spoken_symbols": true,
                    "filler_words": true,
                    "tech_words": true,
                    "italian_cleanup": true,
                    "dictation_style": true,
                    "dictation_style_choice": "casual",
                    "stop_phrase": true,
                    "stop_phrase_text": "finish up",
                    "skip_short_rewrites": true,
                    "voice_prompt": true,
                    "voice_prompt_phrase": "ask this",
                    "unload_idle": true,
                    "unload_idle_minutes": 5,
                    "keep_microphone_open": true,
                    "keep_microphone_open_seconds": 30,
                    "parakeet_ultra": true,
                    "vocabulary_spellings": true,
                    "sound_alike_vocabulary": true
                }
            }"#,
        );
        let config = load_config(&path).unwrap();
        assert_eq!(
            config.vocabulary,
            vec![
                VocabularyEntry {
                    term: "Omarchy".into(),
                    sounds_like: vec![],
                },
                VocabularyEntry {
                    term: "Hyprland".into(),
                    sounds_like: vec!["high land".into()],
                },
            ]
        );
        assert_eq!(config.vocabulary_boost, VocabularyBoost::Strong);
        assert_eq!(config.transcription_device, TranscriptionDevice::Cpu);
        assert_eq!(config.history_retention, HistoryRetention::Month);
        assert!(config.labs.spoken_symbols);
        assert!(config.labs.filler_words);
        assert!(config.labs.tech_words);
        assert!(config.labs.italian_cleanup);
        assert!(config.labs.dictation_style);
        assert_eq!(config.labs.dictation_style_choice, DictationStyle::Casual);
        assert!(config.labs.stop_phrase);
        assert_eq!(config.labs.stop_phrase_text, "finish up");
        assert!(config.labs.skip_short_rewrites);
        assert!(config.labs.voice_prompt);
        assert_eq!(config.labs.voice_prompt_phrase, "ask this");
        assert!(config.labs.unload_idle);
        assert_eq!(config.labs.unload_idle_minutes, 5);
        assert!(config.labs.keep_microphone_open);
        assert_eq!(config.labs.keep_microphone_open_seconds, 30);
        assert!(config.labs.parakeet_ultra);
        assert!(config.labs.vocabulary_spellings);
        assert!(config.labs.sound_alike_vocabulary);
    }

    #[test]
    fn env_overrides_resolve_expected_paths() {
        let base = env(&[
            ("HOME", "/home/u"),
            ("XDG_CONFIG_HOME", "/x/config"),
            ("XDG_DATA_HOME", "/x/data"),
            ("XDG_RUNTIME_DIR", "/run/user/1000"),
        ]);
        let paths = EnginePaths::resolve(&base).unwrap();
        assert_eq!(paths.config, Path::new("/x/config/omarchy/dive-voice.json"));
        assert_eq!(paths.data_dir, Path::new("/x/data/omarchy-dive"));
        assert_eq!(paths.models_dir, Path::new("/x/data/omarchy-dive/models"));
        assert_eq!(
            paths.history,
            Path::new("/x/data/omarchy-dive/history.json")
        );
        assert_eq!(paths.runtime_dir, Path::new("/run/user/1000/omarchy-dive"));
        assert_eq!(
            paths.discovery,
            Path::new("/run/user/1000/omarchy-dive/voice.json")
        );
        assert_eq!(paths.transforms_dir, Path::new("/x/config/omarchy/dive"));

        let overridden = env(&[
            ("HOME", "/home/u"),
            ("XDG_CONFIG_HOME", "/x/config"),
            ("XDG_DATA_HOME", "/x/data"),
            ("XDG_RUNTIME_DIR", "/run/user/1000"),
            ("OMARCHY_DIVE_VOICE_CONFIG", "/custom/voice.json"),
            ("OMARCHY_DIVE_DATA_DIR", "/custom/data"),
            ("OMARCHY_DIVE_VOICE_DISCOVERY", "/custom/discovery.json"),
        ]);
        let paths = EnginePaths::resolve(&overridden).unwrap();
        assert_eq!(paths.config, Path::new("/custom/voice.json"));
        assert_eq!(paths.data_dir, Path::new("/custom/data"));
        assert_eq!(paths.models_dir, Path::new("/custom/data/models"));
        assert_eq!(paths.history, Path::new("/custom/data/history.json"));
        assert_eq!(paths.runtime_dir, Path::new("/run/user/1000/omarchy-dive"));
        assert_eq!(paths.discovery, Path::new("/custom/discovery.json"));
        assert_eq!(paths.transforms_dir, Path::new("/x/config/omarchy/dive"));

        let home_only = env(&[("HOME", "/home/u"), ("XDG_RUNTIME_DIR", "/run/user/7")]);
        let paths = EnginePaths::resolve(&home_only).unwrap();
        assert_eq!(
            paths.config,
            Path::new("/home/u/.config/omarchy/dive-voice.json")
        );
        assert_eq!(
            paths.data_dir,
            Path::new("/home/u/.local/share/omarchy-dive")
        );
        assert_eq!(
            paths.transforms_dir,
            Path::new("/home/u/.config/omarchy/dive")
        );
    }

    #[test]
    fn missing_xdg_runtime_dir_errors_without_tmp_fallback() {
        let no_runtime = env(&[
            ("HOME", "/home/u"),
            ("XDG_CONFIG_HOME", "/x/config"),
            ("XDG_DATA_HOME", "/x/data"),
        ]);
        let error = EnginePaths::resolve(&no_runtime).unwrap_err();
        assert!(matches!(
            &error,
            crate::paths::PathsError::MissingRuntimeDir
        ));
        assert!(!error.to_string().contains("/tmp"));

        let empty_runtime = env(&[
            ("HOME", "/home/u"),
            ("XDG_CONFIG_HOME", "/x/config"),
            ("XDG_DATA_HOME", "/x/data"),
            ("XDG_RUNTIME_DIR", ""),
        ]);
        let error = EnginePaths::resolve(&empty_runtime).unwrap_err();
        assert!(matches!(
            &error,
            crate::paths::PathsError::MissingRuntimeDir
        ));
        assert!(!error.to_string().contains("/tmp"));
    }

    #[test]
    fn config_loader_keeps_last_good_config_and_records_diagnostics() {
        let dir = TempDir::new();
        let path = dir.file("dive-voice.json", r#"{"clean_up_what_i_say": false}"#);
        let mut loader = ConfigLoader::new(&path);
        assert!(!loader.config().clean_up_what_i_say);
        assert!(loader.error().is_none());

        fs::write(&path, "{ broken").unwrap();
        loader.reload();
        assert!(!loader.config().clean_up_what_i_say);
        assert!(matches!(loader.error(), Some(ConfigError::Parse { .. })));
        assert_eq!(fs::read_to_string(&path).unwrap(), "{ broken");

        fs::write(&path, r#"{"clean_up_what_i_say": true}"#).unwrap();
        loader.reload();
        assert!(loader.config().clean_up_what_i_say);
        assert!(loader.error().is_none());
    }
}
