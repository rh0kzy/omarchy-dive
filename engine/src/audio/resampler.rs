//! Streaming conversion of interleaved microphone audio to 16 kHz mono.
//!
//! Adapted from Hex `src/audio/input_format.rs` and
//! `src/dictation/streaming_resampler.rs` (MIT, Copyright 2026 Christopher
//! Langton): channels are averaged to mono, then resampled incrementally with
//! the same Rubato resampler and delay handling as dictation captures.

use crate::dictation::PARAKEET_SAMPLE_RATE;
use crate::dictation::streaming_resampler::StreamingResampler;

pub const TARGET_SAMPLE_RATE: u32 = PARAKEET_SAMPLE_RATE;

/// Converts interleaved frames at `source_rate` with `channels` channels to
/// 16 kHz mono, keeping at most one partial frame between calls.
pub struct MonoResampler {
    source_rate: u32,
    channels: usize,
    pending: Vec<f32>,
    resampler: StreamingResampler,
}

impl MonoResampler {
    pub fn new(source_rate: u32, channels: u16) -> Result<Self, String> {
        if channels == 0 {
            return Err("the microphone reported zero channels".into());
        }
        Ok(Self {
            source_rate,
            channels: usize::from(channels),
            pending: Vec::with_capacity(usize::from(channels)),
            resampler: StreamingResampler::new(source_rate)?,
        })
    }

    pub fn source_rate(&self) -> u32 {
        self.source_rate
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    /// Pushes interleaved frames and returns the 16 kHz mono samples ready so
    /// far. A trailing partial frame is carried to the next call.
    pub fn push_interleaved(&mut self, samples: &[f32]) -> Vec<f32> {
        if samples.is_empty() {
            return Vec::new();
        }
        let mut mono = Vec::with_capacity(samples.len().div_ceil(self.channels) + 1);
        let mut rest = samples;
        if !self.pending.is_empty() {
            let needed = self.channels - self.pending.len();
            let take = needed.min(rest.len());
            self.pending.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
            if self.pending.len() == self.channels {
                let average = self.pending.iter().sum::<f32>() / self.channels as f32;
                mono.push(average);
                self.pending.clear();
            } else {
                return Vec::new();
            }
        }
        let mut frames = rest.chunks_exact(self.channels);
        for frame in &mut frames {
            let average = frame.iter().sum::<f32>() / self.channels as f32;
            mono.push(average);
        }
        self.pending.extend_from_slice(frames.remainder());
        if mono.is_empty() {
            return Vec::new();
        }
        self.resampler.push(&mono)
    }

    /// Pushes already-mono samples.
    pub fn push_mono(&mut self, samples: &[f32]) -> Vec<f32> {
        self.resampler.push(samples)
    }

    /// Flushes the resampler's internal delay and returns the remaining
    /// 16 kHz mono samples. A pending partial frame is dropped.
    pub fn finish(self) -> Vec<f32> {
        self.resampler.finish()
    }
}

/// Resamples a complete mono buffer at `source_rate` to 16 kHz.
pub fn resample_mono(samples: &[f32], source_rate: u32) -> Result<Vec<f32>, String> {
    let mut resampler = MonoResampler::new(source_rate, 1)?;
    let mut output = resampler.push_mono(samples);
    output.extend(resampler.finish());
    Ok(output)
}

/// Resamples interleaved samples at `source_rate` to 16 kHz mono.
pub fn resample_interleaved(
    samples: &[f32],
    source_rate: u32,
    channels: u16,
) -> Result<Vec<f32>, String> {
    let mut resampler = MonoResampler::new(source_rate, channels)?;
    let mut output = resampler.push_interleaved(samples);
    output.extend(resampler.finish());
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(sample_rate: u32, frequency: f32, seconds: f32, amplitude: f32) -> Vec<f32> {
        let count = (sample_rate as f32 * seconds) as usize;
        (0..count)
            .map(|index| {
                let phase =
                    2.0 * std::f32::consts::PI * frequency * index as f32 / sample_rate as f32;
                phase.sin() * amplitude
            })
            .collect()
    }

    fn interleave_stereo(left: &[f32], right: &[f32]) -> Vec<f32> {
        left.iter()
            .zip(right)
            .flat_map(|(&left, &right)| [left, right])
            .collect()
    }

    #[test]
    fn same_rate_mono_passes_through_unchanged() {
        let samples = sine(16_000, 440.0, 0.1, 0.25);
        let output = resample_mono(&samples, 16_000).unwrap();
        assert_eq!(output, samples);
    }

    #[test]
    fn stereo_is_averaged_to_mono_before_resampling() {
        let left = vec![0.5_f32; 160];
        let right = vec![-0.5_f32; 160];
        let interleaved = interleave_stereo(&left, &right);
        let output = resample_interleaved(&interleaved, 16_000, 2).unwrap();
        assert_eq!(output.len(), 160);
        assert!(output.iter().all(|sample| sample.abs() < 1e-6));
    }

    #[test]
    fn split_interleaved_chunks_keep_frame_alignment() {
        let mut resampler = MonoResampler::new(16_000, 2).unwrap();
        let first = resampler.push_interleaved(&[0.2, 0.4, 0.6]);
        assert_eq!(
            first.len(),
            1,
            "one complete frame, one sample carried over"
        );
        assert!((first[0] - 0.3).abs() < 1e-6);
        let second = resampler.push_interleaved(&[0.8, 1.0, 0.0]);
        let mut output = first;
        output.extend(second);
        output.extend(resampler.finish());
        assert_eq!(output.len(), 3);
        assert!((output[0] - 0.3).abs() < 1e-6);
        assert!((output[1] - 0.7).abs() < 1e-6);
        assert!((output[2] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn downsampling_preserves_duration_and_tone_shape() {
        let input = sine(48_000, 440.0, 0.25, 0.25);
        let output = resample_mono(&input, 48_000).unwrap();
        assert!(
            (output.len() as i64 - 4_000).abs() <= 2,
            "expected about 4000 samples, got {}",
            output.len()
        );
        let rms =
            (output.iter().map(|sample| sample * sample).sum::<f32>() / output.len() as f32).sqrt();
        // A 440 Hz sine at amplitude 0.25 has RMS ~0.177; resampling keeps it.
        assert!((rms - 0.177).abs() < 0.03, "rms {rms}");
    }

    #[test]
    fn streaming_chunks_match_a_single_buffer() {
        let input = sine(44_100, 880.0, 0.3, 0.2);
        let whole = resample_mono(&input, 44_100).unwrap();
        let mut resampler = MonoResampler::new(44_100, 1).unwrap();
        let mut streamed = Vec::new();
        for chunk in input.chunks(333) {
            streamed.extend(resampler.push_mono(chunk));
        }
        streamed.extend(resampler.finish());
        assert_eq!(streamed.len(), whole.len());
        for (streamed, whole) in streamed.iter().zip(&whole) {
            assert!((streamed - whole).abs() < 1e-5);
        }
    }

    #[test]
    fn zero_channels_and_zero_rate_are_refused() {
        assert!(MonoResampler::new(16_000, 0).is_err());
        assert!(MonoResampler::new(0, 1).is_err());
    }
}
