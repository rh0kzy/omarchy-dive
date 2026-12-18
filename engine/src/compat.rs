//! Small compatibility types shared by the engine's ported Hex modules.
//!
//! The upstream modules observe processing results through UI-adjacent types;
//! the engine keeps only the fields its pipeline and API need.

use std::sync::atomic::AtomicBool;

use serde::{Deserialize, Serialize};

use crate::dictation::context::ContextSnapshot;
use crate::dictation::processor::Source;

/// What one processing profile did to a dictation, recorded for history and
/// API responses. A failed optional stage keeps the text and names the
/// fallback reason.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct ProcessingObservation {
    pub profile: String,
    pub latency_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}

/// Runs a mode's selected user transformations in order. Task 5 ships only
/// this no-op default; Task 7 replaces it with the QuickJS host client
/// without changing where the processor calls it.
pub trait TransformClient: Send + Sync {
    fn transform(
        &self,
        ids: &[String],
        text: &str,
        context: &ContextSnapshot,
        cancelled: &AtomicBool,
        source: Source,
    ) -> Result<String, String>;
}

/// Default transformation stage: keeps the text unchanged.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoopTransformClient;

impl TransformClient for NoopTransformClient {
    fn transform(
        &self,
        _ids: &[String],
        text: &str,
        _context: &ContextSnapshot,
        _cancelled: &AtomicBool,
        _source: Source,
    ) -> Result<String, String> {
        Ok(text.to_owned())
    }
}
