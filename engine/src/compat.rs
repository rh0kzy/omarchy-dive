//! Small compatibility types shared by the engine's ported Hex modules.
//!
//! The upstream modules observe processing results through UI-adjacent types;
//! the engine keeps only the fields its pipeline and API need.

use serde::{Deserialize, Serialize};

/// What one processing profile did to a dictation, recorded for history and
/// API responses. A failed optional stage keeps the text and names the
/// fallback reason.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct ProcessingObservation {
    pub profile: String,
    pub latency_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}
