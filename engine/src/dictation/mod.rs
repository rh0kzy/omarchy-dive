//! Dictation output text modules ported from Hex.

pub mod capture;
pub mod caret_prompt;
pub mod cleanup;
pub mod context;
pub mod controller;
pub mod english_casing;
pub mod events;
pub mod filler_words;
pub mod italian_cleanup;
pub mod modes;
pub mod numbers;
pub mod processor;
pub mod short_terms;
pub mod sound_alike;
pub mod spoken_formatting;
pub mod spoken_symbols;
pub mod stop_phrase;
pub mod streaming_resampler;
pub mod style;
pub mod tech_words;
pub mod text_replacements;
pub mod vocabulary;
pub mod voice_prompt;

/// Parakeet and every local transcription model run at 16 kHz mono.
pub const PARAKEET_SAMPLE_RATE: u32 = 16_000;
/// Minimum clip duration GGUF models accept, padded with silence.
const MINIMUM_PARAKEET_DURATION: std::time::Duration = std::time::Duration::from_millis(1500);

fn samples_for(duration: std::time::Duration, sample_rate: u32) -> usize {
    (duration.as_millis() as usize * sample_rate as usize) / 1_000
}

pub fn pad_for_parakeet(samples: &mut Vec<f32>) {
    samples.resize(
        samples
            .len()
            .max(samples_for(MINIMUM_PARAKEET_DURATION, PARAKEET_SAMPLE_RATE)),
        0.0,
    );
}

pub fn resample_for_parakeet(samples: &[f32], source_rate: u32) -> Vec<f32> {
    try_resample_for_parakeet(samples, source_rate).unwrap_or_default()
}

pub fn try_resample_for_parakeet(samples: &[f32], source_rate: u32) -> Result<Vec<f32>, String> {
    let mut resampler = streaming_resampler::StreamingResampler::new(source_rate)?;
    let mut output = resampler.push(samples);
    output.extend(resampler.finish());
    Ok(output)
}
