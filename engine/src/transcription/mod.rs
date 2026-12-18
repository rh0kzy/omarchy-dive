#![allow(dead_code)]
//! Local GGUF transcription, streaming, speech detection and file decoding,
//! adapted from Hex (MIT, Copyright 2026 Christopher Langton).

pub(crate) mod cjk_spacing;
pub mod engine;
pub mod file_transcript;
pub(crate) mod gguf_header;
pub mod gguf_session;
pub mod gpu_health;
pub mod local_transcriber;
pub(crate) mod pause_segmenter;
pub mod pieces;
pub(crate) mod prompt_echo;
pub mod service;
pub mod speech_detector;
pub mod stream;
pub(crate) mod stream_tuning;
pub(crate) mod subtitle_credits;
pub mod transcript;

pub use transcript::{Heard, TimestampLevel, Transcript, TranscriptSegment};

/// Silence after a Unified English clip (400 ms at 16 kHz), so the model has
/// the context to emit the final word and its closing punctuation.
pub(crate) const UNIFIED_ENGLISH_TRAILING_SILENCE_SAMPLES: usize = 6_400;

use color_eyre::eyre::{Result, bail};

use crate::config::TranscriptionSelection;
use crate::models::{
    ModelRef, ModelRuntime, TranscriptionModelId, custom, definition, is_known_language,
};
use crate::paths::EnginePaths;

/// Validates a saved selection against the catalog and resolves an imported
/// model's manifest from `paths`.
pub fn validate_selection(
    paths: &EnginePaths,
    selection: &TranscriptionSelection,
) -> Result<ModelRef> {
    if !is_known_language(&selection.language) {
        bail!("unsupported transcription language: {}", selection.language);
    }
    let model = match selection.model {
        TranscriptionModelId::Custom(id) => custom::custom_definition(paths, id)?,
        TranscriptionModelId::AppleSpeech => bail!("Apple Speech is unavailable on Linux"),
        id => definition(id),
    };
    let ModelRuntime::Gguf(_) = &model.runtime else {
        bail!("{} is unavailable", model.name);
    };
    if !model.supports_language(&selection.language) {
        bail!(
            "{} does not support {}",
            model.name,
            crate::models::languages::language_name(&selection.language)
        );
    }
    Ok(model)
}

/// Matches Hex's chunk window limits for a model's architecture.
pub(crate) fn max_audio_chunk_samples(architecture: &str, max_audio_ms: i64) -> Option<usize> {
    let maximum_ms = match (architecture, max_audio_ms) {
        ("cohere_asr" | "cohere_v2", limit) if limit > 0 => limit.min(35_000),
        ("cohere_asr" | "cohere_v2", _) => 35_000,
        ("whisper", limit) if limit > 0 => limit.min(30_000),
        ("whisper", _) => 30_000,
        (_, limit) => limit,
    };
    usize::try_from(maximum_ms)
        .ok()
        .filter(|milliseconds| *milliseconds > 0)?
        .checked_mul(16)
}

use serde::{Deserialize, Serialize};

/// Where a loaded speech model runs, for status and settings.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct SpeechBackend {
    pub kind: String,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub crash_fallback: bool,
}

/// Pads a GGUF clip as dictation prepares it: the backend's minimum duration,
/// then the model's trailing silence. Applied after any pause cut.
pub(crate) fn pad_gguf_samples(samples: &mut Vec<f32>, model: Option<TranscriptionModelId>) {
    crate::dictation::pad_for_parakeet(samples);
    samples.resize(samples.len() + trailing_silence_samples(model), 0.0);
}

pub(crate) fn trailing_silence_samples(model: Option<TranscriptionModelId>) -> usize {
    if model == Some(TranscriptionModelId::ParakeetUnifiedEnglish) {
        UNIFIED_ENGLISH_TRAILING_SILENCE_SAMPLES
    } else {
        0
    }
}

pub(crate) fn requires_closing_mark(model: Option<TranscriptionModelId>) -> bool {
    model == Some(TranscriptionModelId::ParakeetUnifiedEnglish)
}

#[cfg(test)]
mod padding_tests {
    use super::{UNIFIED_ENGLISH_TRAILING_SILENCE_SAMPLES, pad_gguf_samples};
    use crate::models::TranscriptionModelId;

    #[test]
    fn unified_english_gets_trailing_silence_for_final_token_context() {
        let mut samples = vec![0.5; 32_000];
        pad_gguf_samples(
            &mut samples,
            Some(TranscriptionModelId::ParakeetUnifiedEnglish),
        );
        assert_eq!(
            samples.len(),
            32_000 + UNIFIED_ENGLISH_TRAILING_SILENCE_SAMPLES
        );
        assert!(samples[..32_000].iter().all(|sample| *sample == 0.5));
        assert!(samples[32_000..].iter().all(|sample| *sample == 0.0));
    }

    #[test]
    fn other_gguf_models_do_not_get_trailing_silence() {
        let mut samples = vec![0.5; 32_000];
        pad_gguf_samples(&mut samples, Some(TranscriptionModelId::ParakeetV2));
        assert_eq!(samples.len(), 32_000);
    }

    #[test]
    fn short_unified_input_is_minimum_padded_before_trailing_context() {
        let mut samples = vec![0.5; 1_600];
        pad_gguf_samples(
            &mut samples,
            Some(TranscriptionModelId::ParakeetUnifiedEnglish),
        );
        assert_eq!(
            samples.len(),
            24_000 + UNIFIED_ENGLISH_TRAILING_SILENCE_SAMPLES
        );
        assert!(samples[..1_600].iter().all(|sample| *sample == 0.5));
        assert!(samples[1_600..].iter().all(|sample| *sample == 0.0));
    }
}

#[cfg(test)]
mod selection_tests {
    use super::*;
    use crate::config::{TranscriptionDevice, TranscriptionSelection};
    use std::collections::HashMap;

    fn paths() -> EnginePaths {
        let root = std::env::temp_dir().join(format!(
            "omarchy-dive-transcription-selection-{}",
            std::process::id()
        ));
        EnginePaths {
            config: root.join("config.json"),
            data_dir: root.join("data"),
            models_dir: root.join("models"),
            legacy_hex_models_dir: root.join("legacy"),
            history: root.join("history.json"),
            runtime_dir: root.join("run"),
            discovery: root.join("run/voice.json"),
            transforms_dir: root.join("transforms"),
        }
    }

    #[test]
    fn selection_validation_checks_language_model_and_catalog() {
        let paths = paths();
        let valid = TranscriptionSelection::default();
        assert_eq!(
            validate_selection(&paths, &valid).unwrap().id.as_str(),
            "parakeet_unified_en"
        );
        let bad = TranscriptionSelection {
            language: "zz".into(),
            ..Default::default()
        };
        assert!(validate_selection(&paths, &bad).is_err());
        let apple = TranscriptionSelection {
            model: crate::models::TranscriptionModelId::AppleSpeech,
            language: "en".into(),
        };
        assert!(validate_selection(&paths, &apple).is_err());
        let unsupported = TranscriptionSelection {
            model: crate::models::TranscriptionModelId::ParakeetUnifiedEnglish,
            language: "fr".into(),
        };
        assert!(validate_selection(&paths, &unsupported).is_err());
        assert_eq!(TranscriptionDevice::default(), TranscriptionDevice::Auto);
    }

    #[test]
    fn chunk_limits_follow_the_model_architecture() {
        assert_eq!(max_audio_chunk_samples("whisper", 0), Some(30_000 * 16));
        assert_eq!(
            max_audio_chunk_samples("whisper", 60_000),
            Some(30_000 * 16)
        );
        assert_eq!(max_audio_chunk_samples("cohere_v2", 0), Some(35_000 * 16));
        assert_eq!(max_audio_chunk_samples("parakeet", 0), None);
        assert_eq!(
            max_audio_chunk_samples("parakeet", 20_000),
            Some(20_000 * 16)
        );
        let _ = HashMap::<(), ()>::new();
    }
}
