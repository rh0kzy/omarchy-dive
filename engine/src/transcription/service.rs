//! WAV input validation and canonical 16 kHz mono decoding shared by uploads
//! and file transcription. Adapted from Hex `src/transcription/service.rs`
//! (MIT, Copyright 2026 Christopher Langton).

use std::io::{Read, Seek};

use hound::{Sample, SampleFormat, WavReader, WavSpec};

const MIN_SAMPLE_RATE: u32 = 8_000;
const MAX_SAMPLE_RATE: u32 = 192_000;
const MAX_CHANNELS: u16 = 8;
const MAX_NORMALIZED_AUDIO_BYTES: usize = 64 * 1024 * 1024;
const MAX_NORMALIZED_SAMPLES: usize = MAX_NORMALIZED_AUDIO_BYTES / size_of::<f32>();

/// The longest piece the `/transcriptions` API runs in one request (30 s).
pub(crate) const SHARED_MAX_SAMPLES: usize = 30 * 16_000;

#[derive(Debug)]
pub struct AudioClip {
    pub(crate) samples: Vec<f32>,
    pub duration_ms: u64,
}

impl AudioClip {
    pub fn samples(&self) -> &[f32] {
        &self.samples
    }

    pub fn decode_wav<R: Read + Seek>(reader: R) -> std::result::Result<Self, AudioError> {
        let mut reader = WavReader::new(reader).map_err(|_| AudioError::Invalid)?;
        let spec = reader.spec();
        validate_wav_input(&spec)?;
        let frames =
            usize::try_from(reader.duration()).map_err(|_| AudioError::ResourceExhausted)?;
        let normalized_samples = frames
            .checked_mul(16_000)
            .and_then(|samples| samples.checked_add(spec.sample_rate as usize - 1))
            .map(|samples| samples / spec.sample_rate as usize)
            .ok_or(AudioError::ResourceExhausted)?;
        if frames == 0
            || frames > MAX_NORMALIZED_SAMPLES
            || normalized_samples > MAX_NORMALIZED_SAMPLES
        {
            return Err(AudioError::ResourceExhausted);
        }
        let channels = usize::from(spec.channels);
        let int_scale = 2_f32.powi(i32::from(spec.bits_per_sample) - 1);
        let mono = match wav_format(&spec)? {
            WavFormat::F32 => {
                decode_mono::<_, f32, _>(&mut reader, channels, frames, |sample| sample)?
            }
            WavFormat::I8 => decode_mono::<_, i8, _>(&mut reader, channels, frames, |sample| {
                f32::from(sample) / 128.0
            })?,
            WavFormat::I16 => decode_mono::<_, i16, _>(&mut reader, channels, frames, |sample| {
                f32::from(sample) / int_scale
            })?,
            WavFormat::I32 => decode_mono::<_, i32, _>(&mut reader, channels, frames, |sample| {
                sample as f32 / int_scale
            })?,
        };
        let duration_ms = mono.len() as u64 * 1_000 / u64::from(spec.sample_rate);
        let samples = crate::dictation::try_resample_for_parakeet(&mono, spec.sample_rate)
            .map_err(|_| AudioError::Unsupported)?;
        if samples.len() > MAX_NORMALIZED_SAMPLES {
            return Err(AudioError::ResourceExhausted);
        }
        Ok(Self {
            samples,
            duration_ms,
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AudioError {
    Invalid,
    Unsupported,
    ResourceExhausted,
}

/// The sample types the canonical WAV decoder reads, chosen by a file's spec.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum WavFormat {
    F32,
    I8,
    I16,
    I32,
}

/// The accepted WAV input: 8 kHz through 192 kHz and one through eight
/// channels. `Unsupported` for anything else, before any samples are
/// allocated.
pub(crate) fn validate_wav_input(spec: &WavSpec) -> Result<(), AudioError> {
    if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&spec.sample_rate)
        || !(1..=MAX_CHANNELS).contains(&spec.channels)
    {
        return Err(AudioError::Unsupported);
    }
    Ok(())
}

/// The sample type `spec` selects: integer PCM or 32-bit float.
pub(crate) fn wav_format(spec: &WavSpec) -> Result<WavFormat, AudioError> {
    Ok(match (spec.sample_format, spec.bits_per_sample) {
        (SampleFormat::Float, 32) => WavFormat::F32,
        (SampleFormat::Int, 1..=8) => WavFormat::I8,
        (SampleFormat::Int, 9..=16) => WavFormat::I16,
        (SampleFormat::Int, 17..=32) => WavFormat::I32,
        _ => return Err(AudioError::Unsupported),
    })
}

fn decode_mono<R, S, F>(
    reader: &mut WavReader<R>,
    channels: usize,
    frames: usize,
    convert: F,
) -> std::result::Result<Vec<f32>, AudioError>
where
    R: Read,
    S: Sample,
    F: Fn(S) -> f32,
{
    let mut mono = Vec::new();
    mono.try_reserve_exact(frames)
        .map_err(|_| AudioError::ResourceExhausted)?;
    let mut samples = reader.samples::<S>();
    for _ in 0..frames {
        let mut sum = 0.0_f64;
        for _ in 0..channels {
            let sample = samples
                .next()
                .ok_or(AudioError::Invalid)?
                .map_err(|_| AudioError::Invalid)?;
            let sample = convert(sample);
            if !sample.is_finite() {
                return Err(AudioError::Invalid);
            }
            sum += f64::from(sample);
        }
        let average = (sum / channels as f64) as f32;
        if !average.is_finite() {
            return Err(AudioError::Invalid);
        }
        mono.push(average);
    }
    Ok(mono)
}
