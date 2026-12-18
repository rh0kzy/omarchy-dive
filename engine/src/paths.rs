//! Path resolution for the voice engine.
//!
//! Every path derives from the environment with explicit overrides, and
//! `XDG_RUNTIME_DIR` is required: the engine has no `/tmp` fallback because
//! its discovery file carries an authentication token.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use thiserror::Error;

/// Every filesystem location the engine resolves at startup.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EnginePaths {
    pub config: PathBuf,
    pub data_dir: PathBuf,
    pub models_dir: PathBuf,
    pub legacy_hex_models_dir: PathBuf,
    pub history: PathBuf,
    pub runtime_dir: PathBuf,
    pub discovery: PathBuf,
    pub transforms_dir: PathBuf,
}

#[derive(Clone, Debug, Eq, Error, PartialEq)]
pub enum PathsError {
    #[error("XDG_RUNTIME_DIR is not set; run the voice engine inside a user session")]
    MissingRuntimeDir,
    #[error("HOME is not set; cannot resolve {0}")]
    MissingHome(&'static str),
}

impl EnginePaths {
    /// Reads the process environment. Prefer [`Self::resolve`] in tests.
    pub fn from_env() -> Result<Self, PathsError> {
        Self::resolve_with(|key| {
            std::env::var_os(key)
                .filter(|value| !value.is_empty())
                .map(|value| value.to_string_lossy().into_owned())
        })
    }

    /// Resolves paths from an explicit environment map.
    pub fn resolve(env: &HashMap<String, String>) -> Result<Self, PathsError> {
        Self::resolve_with(|key| env.get(key).cloned())
    }

    fn resolve_with(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, PathsError> {
        let get = |key: &str| lookup(key).filter(|value| !value.is_empty());
        let home = || {
            get("HOME")
                .map(PathBuf::from)
                .ok_or(PathsError::MissingHome("the home directory"))
        };
        let config_root = match get("XDG_CONFIG_HOME") {
            Some(path) => PathBuf::from(path),
            None => home()
                .map_err(|_| PathsError::MissingHome("the config directory"))?
                .join(".config"),
        };
        let data_root = match get("XDG_DATA_HOME") {
            Some(path) => PathBuf::from(path),
            None => home()
                .map_err(|_| PathsError::MissingHome("the data directory"))?
                .join(".local")
                .join("share"),
        };
        let runtime_root = get("XDG_RUNTIME_DIR")
            .map(PathBuf::from)
            .ok_or(PathsError::MissingRuntimeDir)?;

        let runtime_dir = runtime_root.join("omarchy-dive");
        let config = get("OMARCHY_DIVE_VOICE_CONFIG")
            .map(PathBuf::from)
            .unwrap_or_else(|| config_root.join("omarchy").join("dive-voice.json"));
        let data_dir = get("OMARCHY_DIVE_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| data_root.join("omarchy-dive"));
        let models_dir = data_dir.join("models");
        // Hex's own model cache under the XDG data root, independent of
        // `OMARCHY_DIVE_DATA_DIR`; read-only reuse happens here before migration.
        let legacy_hex_models_dir = data_root.join("hex").join("models");
        let history = data_dir.join("history.json");
        let discovery = get("OMARCHY_DIVE_VOICE_DISCOVERY")
            .map(PathBuf::from)
            .unwrap_or_else(|| runtime_dir.join("voice.json"));
        let transforms_dir = config_root.join("omarchy").join("dive");

        Ok(Self {
            config,
            data_dir,
            models_dir,
            legacy_hex_models_dir,
            history,
            runtime_dir,
            discovery,
            transforms_dir,
        })
    }

    /// The runtime directory's sibling for the daemon's rewrite callback.
    pub fn rewrite_discovery(&self) -> PathBuf {
        self.runtime_dir.join("rewrite.json")
    }

    /// Whether `path` is inside the runtime directory.
    pub fn is_runtime_path(&self, path: &Path) -> bool {
        path.starts_with(&self.runtime_dir)
    }
}
