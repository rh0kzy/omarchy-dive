pub mod artifacts;
pub mod catalog;
pub mod custom;
pub mod definitions;
pub mod download;
pub mod install;
pub mod languages;
pub mod verify;

use thiserror::Error;

pub use artifacts::SPEECH_DETECTOR_ARTIFACT;
pub use catalog::{
    TranscriptionModelId, UnknownModelId, artifact_bytes, artifact_sha256, catalog_models,
    definition, language_hint,
};
pub use custom::{
    CustomModelId, CustomReceipt, CustomStatus, Imported, check as check_custom_model,
    custom_definition, custom_models, import_custom, import_custom_cancellable, is_known_language,
    is_registered, remove_custom, remove_model, rename_custom, repair_custom,
    status as custom_status, verify_custom,
};
pub use definitions::{
    AUTO_LANGUAGE, AutoLanguages, GgufArtifact, MODELS, ModelDefinition, ModelRef, ModelRuntime,
    VocabularyUse,
};
pub use download::{download_url, hf_endpoint, hf_endpoint_host};
pub use install::{
    download_and_install, installed, legacy_hex_models_dir, model_path, remove_installed,
    resolve_model_file, verify_installed,
};
pub use languages::{LANGUAGES, language_name, menu_order};
pub use verify::{VerificationReceipt, receipt_path};

/// A failure verifying, downloading, importing or removing a speech model.
#[derive(Debug, Error)]
pub enum ModelError {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Message(String),
}

impl ModelError {
    pub fn msg(message: impl Into<String>) -> Self {
        Self::Message(message.into())
    }
}

pub type Result<T> = std::result::Result<T, ModelError>;
