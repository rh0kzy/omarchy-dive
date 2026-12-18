//! The engine's model as the GGUF transcriber that streams and background
//! work run on, without loading or switching it.

use color_eyre::eyre::Result;

use crate::config::TranscriptionSelection;
use crate::transcription::local_transcriber::LocalTranscriber;

use super::Model;

/// A model the engine can hold: the one local GGUF model.
pub(crate) type HeldModel = LocalTranscriber;

/// The engine's model when it is the GGUF `selection`, never loading or
/// switching one.
pub(crate) fn held<'a>(
    model: &'a mut Model,
    selection: &TranscriptionSelection,
) -> Option<&'a mut HeldModel> {
    model.matches_selection(selection).then_some(model)
}

/// Transcribes a complete 16 kHz clip with a held model, padded as a
/// dictation's clip is.
pub(crate) fn transcribe_clip(model: &mut HeldModel, samples: Vec<f32>) -> Result<String> {
    model.transcribe_clip(samples)
}

/// Transcribes a complete 16 kHz clip with a held model and its own native
/// timings, never estimated ones.
pub(crate) fn transcribe_clip_timed(
    model: &mut HeldModel,
    samples: Vec<f32>,
) -> Result<crate::transcription::transcript::Transcript, String> {
    model
        .transcribe_timed(samples)
        .map_err(|error| format!("{error:#}"))
}

/// The finest native timings a held model gives.
pub(crate) fn timestamp_level(
    model: &HeldModel,
) -> crate::transcription::transcript::TimestampLevel {
    model.timestamps()
}
