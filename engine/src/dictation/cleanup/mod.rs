//! On-device schema-3 cleanup tagger (ONNX through `tract`), adapted from
//! Hex `src/dictation/cleanup/` (MIT). Schema 2 is retained for explicit
//! evaluation only; live cleanup selects the decoder from `runtime.json`.

pub mod archive;
pub mod guard;
pub mod model;
mod stage;
mod tagger;
mod v2;

pub use guard::ProtectedTerms;
pub use stage::{
    Dictation, Skip, applies_to, applies_to_heard, prepare, reconcile, skipped_on_detect_language,
    stage, wanted, will_punctuate,
};
#[cfg(test)]
#[allow(unused_imports)]
pub(crate) use v2::stand_in as stand_in_v2;

/// Loads the cleanup model in the background (optimizing the ONNX graph the
/// first time), so the next dictation finds it warm.
pub fn warm() {
    v2::warm();
}

/// Frees the loaded model.
pub fn release() {
    v2::release();
}

/// Whether the cleanup tagger model is already warm and loaded in memory.
pub fn is_loaded() -> bool {
    v2::is_loaded()
}

/// Whether `folder` holds the current, validated schema-3 bundle.
pub fn is_installed(folder: &std::path::Path) -> bool {
    v2::is_installed(folder)
}

/// Starts installing Cleanup Tagger v3.1 in the background when it is missing
/// from the engine's models folder.
pub fn start_install() {
    model::start_install();
}

/// Sets how long a loaded cleanup model may sit unused before it is freed
/// (labs › Free memory when idle), clamped like Hex to 1..=1440 minutes.
pub fn set_unload_idle(enabled: bool, minutes: u32) {
    v2::set_unload_idle(enabled, minutes);
}
