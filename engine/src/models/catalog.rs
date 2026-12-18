//! The Linux model catalog: Hex's `TranscriptionModelId`, catalog listing and
//! artifact accessors.

use std::str::FromStr;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::custom::{self, CustomModelId};
use super::definitions::{GgufArtifact, MODELS, ModelDefinition, ModelRef, ModelRuntime};

/// A catalog model, or one imported or found on this computer.
/// Saved as its wire name (`parakeet_v3`, `custom-<16 hex digits>`).
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub enum TranscriptionModelId {
    #[default]
    ParakeetUnifiedEnglish,
    ParakeetV2,
    ParakeetV3,
    Orukeet,
    FluidSpeechPro,
    WhisperLargeV3Turbo,
    Qwen3Asr06B,
    Qwen3Asr17B,
    QwenCleoAsr17B,
    IvritWhisperLargeV3Turbo,
    CohereTranscribe,
    CohereTranscribe2,
    CohereTranscribe2Nano,
    UnderdogBark3Pro,
    UnderdogBark3Clean,
    ParakeetUltra,
    Nemotron35Asr,
    GigaAmV3,
    NbWhisperMedium,
    KbWhisperMedium,
    GraniteSpeech5,
    AppleSpeech,
    Custom(CustomModelId),
}

/// The error returned when a name does not name a known model.
#[derive(Clone, Debug, Eq, Error, PartialEq)]
#[error("unknown transcription model: {0}")]
pub struct UnknownModelId(pub String);

impl Serialize for TranscriptionModelId {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for TranscriptionModelId {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        name.parse().map_err(serde::de::Error::custom)
    }
}

impl TranscriptionModelId {
    pub fn as_str(&self) -> &str {
        match self {
            Self::ParakeetUnifiedEnglish => "parakeet_unified_en",
            Self::ParakeetV2 => "parakeet_v2",
            Self::ParakeetV3 => "parakeet_v3",
            Self::Orukeet => "orukeet",
            Self::FluidSpeechPro => "fluid_speech_pro",
            Self::WhisperLargeV3Turbo => "whisper_large_v3_turbo",
            Self::Qwen3Asr06B => "qwen3_asr06_b",
            Self::Qwen3Asr17B => "qwen3_asr_1_7b",
            Self::QwenCleoAsr17B => "qwencleo_asr_1_7b",
            Self::IvritWhisperLargeV3Turbo => "ivrit_whisper_large_v3_turbo",
            Self::CohereTranscribe => "cohere_transcribe",
            Self::CohereTranscribe2 => "cohere_transcribe_2",
            Self::CohereTranscribe2Nano => "cohere_transcribe_2_nano",
            Self::UnderdogBark3Pro => "underdog_bark_3_pro",
            Self::UnderdogBark3Clean => "underdog_bark_3_clean",
            Self::ParakeetUltra => "parakeet_ultra",
            Self::Nemotron35Asr => "nemotron_3_5_asr",
            Self::GigaAmV3 => "gigaam_v3",
            Self::NbWhisperMedium => "nb_whisper_medium",
            Self::KbWhisperMedium => "kb_whisper_medium",
            Self::GraniteSpeech5 => "granite_speech_5",
            Self::AppleSpeech => "apple_speech",
            Self::Custom(id) => id.as_str(),
        }
    }

    pub const fn is_custom(self) -> bool {
        matches!(self, Self::Custom(_))
    }
}

impl FromStr for TranscriptionModelId {
    type Err = UnknownModelId;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "parakeet_unified_en" => Ok(Self::ParakeetUnifiedEnglish),
            "parakeet_v2" => Ok(Self::ParakeetV2),
            "parakeet_v3" => Ok(Self::ParakeetV3),
            "orukeet" => Ok(Self::Orukeet),
            "fluid_speech_pro" => Ok(Self::FluidSpeechPro),
            "whisper_large_v3_turbo" => Ok(Self::WhisperLargeV3Turbo),
            "qwen3_asr06_b" => Ok(Self::Qwen3Asr06B),
            "qwen3_asr_1_7b" => Ok(Self::Qwen3Asr17B),
            "qwencleo_asr_1_7b" => Ok(Self::QwenCleoAsr17B),
            "ivrit_whisper_large_v3_turbo" => Ok(Self::IvritWhisperLargeV3Turbo),
            "cohere_transcribe" => Ok(Self::CohereTranscribe),
            "cohere_transcribe_2" => Ok(Self::CohereTranscribe2),
            "cohere_transcribe_2_nano" => Ok(Self::CohereTranscribe2Nano),
            "underdog_bark_3_pro" => Ok(Self::UnderdogBark3Pro),
            "underdog_bark_3_clean" => Ok(Self::UnderdogBark3Clean),
            "parakeet_ultra" => Ok(Self::ParakeetUltra),
            "nemotron_3_5_asr" => Ok(Self::Nemotron35Asr),
            "gigaam_v3" => Ok(Self::GigaAmV3),
            "nb_whisper_medium" => Ok(Self::NbWhisperMedium),
            "kb_whisper_medium" => Ok(Self::KbWhisperMedium),
            "granite_speech_5" => Ok(Self::GraniteSpeech5),
            "apple_speech" => Ok(Self::AppleSpeech),
            _ => CustomModelId::parse(value)
                .map(Self::Custom)
                .ok_or_else(|| UnknownModelId(value.to_owned())),
        }
    }
}

pub fn definition(id: TranscriptionModelId) -> ModelRef {
    if let TranscriptionModelId::Custom(id) = id {
        return custom::placeholder_definition(id);
    }
    ModelRef::Static(
        MODELS
            .iter()
            .find(|model| model.id == id)
            .expect("every transcription model id has a definition"),
    )
}

/// Every model the Linux engine offers, in Hex's catalog order. Apple Speech
/// stays parseable and defined, but macOS-only, so it is not listed here.
pub fn catalog_models() -> Vec<ModelRef> {
    MODELS
        .iter()
        .filter(|model| model.id != TranscriptionModelId::AppleSpeech)
        .map(ModelRef::Static)
        .collect()
}

/// The hint `model` runs with in `language`: `None` for Auto, or for a model
/// that hears the language itself.
pub fn language_hint(model: TranscriptionModelId, language: &str) -> Option<String> {
    definition(model)
        .runtime_language_hint(language)
        .map(str::to_string)
}

fn gguf_artifact(model: &ModelDefinition) -> &GgufArtifact {
    match &model.runtime {
        ModelRuntime::Gguf(artifact) => artifact,
        ModelRuntime::AppleSpeech => panic!("{} has no GGUF artifact", model.name),
    }
}

/// The pinned artifact's byte length.
pub fn artifact_bytes(model: &ModelDefinition) -> u64 {
    gguf_artifact(model).bytes
}

/// The pinned artifact's SHA-256 digest.
pub fn artifact_sha256(model: &ModelDefinition) -> &str {
    gguf_artifact(model).sha256.as_ref()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_and_default_model_match_hex() {
        assert_eq!(catalog_models().len(), 21);
        let default = definition(TranscriptionModelId::default());
        assert_eq!(default.id.as_str(), "parakeet_unified_en");
        assert_eq!(default.name, "Parakeet Unified English");
        assert!(default.streams);
        assert_eq!(default.languages.as_ref(), ["en"]);
        assert_eq!(artifact_bytes(&default), 731_357_568);
        assert_eq!(
            artifact_sha256(&default),
            "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795"
        );
        assert!(
            "whisper_large_v3_turbo"
                .parse::<TranscriptionModelId>()
                .is_ok()
        );
        assert!("unknown".parse::<TranscriptionModelId>().is_err());
    }

    #[test]
    fn apple_speech_parses_but_is_not_listed_in_the_catalog() {
        let id: TranscriptionModelId = "apple_speech".parse().unwrap();
        assert_eq!(id, TranscriptionModelId::AppleSpeech);
        assert_eq!(id.as_str(), "apple_speech");
        assert!(catalog_models().iter().all(|model| model.id != id));
    }

    #[test]
    fn every_catalog_model_round_trips_its_wire_name() {
        for model in catalog_models() {
            let name = model.id.as_str();
            assert_eq!(name.parse::<TranscriptionModelId>().unwrap(), model.id);
        }
        assert_eq!(MODELS.len(), 22);
    }
}
