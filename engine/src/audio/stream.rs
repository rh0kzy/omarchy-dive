//! The 16 kHz mono microphone stream abstraction and its cpal implementation.
//!
//! Adapted from Hex `src/audio/stream.rs` and `src/audio/instant.rs` (MIT,
//! Copyright 2026 Christopher Langton), trimmed to Linux capture: no voice
//! processing, loopback, meetings, or OS-specific input paths.

use std::sync::OnceLock;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{SampleFormat, SizedSample, StreamConfig, SupportedStreamConfig};
use thiserror::Error;

use super::capture::CaptureConfig;
use super::devices::AudioDevice;
use super::resampler::MonoResampler;

/// Engine sample rate for transcription and the auto-stop detector.
pub const SAMPLE_RATE: u32 = 16_000;

/// Why starting a microphone stream failed.
#[derive(Clone, Debug, Eq, Error, PartialEq)]
pub enum AudioError {
    #[error("no microphone is available")]
    NoDevice,
    #[error("microphone is unavailable: {0}")]
    Unavailable(String),
    #[error("could not open the microphone: {0}")]
    Open(String),
    #[error("unsupported microphone format: {0}")]
    UnsupportedFormat(String),
    #[error("could not resample microphone audio: {0}")]
    Resample(String),
}

impl AudioError {
    /// Stable API error code for a failed capture start.
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnsupportedFormat(_) | Self::Resample(_) => "audio-unavailable",
            Self::NoDevice | Self::Unavailable(_) | Self::Open(_) => "microphone-unavailable",
        }
    }
}

/// A monotonic capture timestamp in nanoseconds since an arbitrary epoch.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub struct CaptureInstant(u64);

impl CaptureInstant {
    pub const ZERO: Self = Self(0);
    pub const MAX: Self = Self(u64::MAX);

    pub const fn from_nanos(nanos: u64) -> Self {
        Self(nanos)
    }

    pub const fn as_nanos(self) -> u64 {
        self.0
    }

    /// Monotonic process time, anchored once so it is never zero and never
    /// moves backwards.
    pub fn now() -> Self {
        static ANCHOR: OnceLock<Instant> = OnceLock::new();
        let anchor = ANCHOR.get_or_init(Instant::now);
        let nanos = u64::try_from(anchor.elapsed().as_nanos()).unwrap_or(u64::MAX);
        Self(nanos.saturating_add(1_000_000_000))
    }

    pub fn from_stream(instant: cpal::StreamInstant) -> Self {
        Self(u64::try_from(instant.as_nanos()).unwrap_or(u64::MAX))
    }

    pub fn checked_add(self, duration: Duration) -> Option<Self> {
        let nanos = u64::try_from(duration.as_nanos()).ok()?;
        self.0.checked_add(nanos).map(Self)
    }

    pub fn checked_sub(self, duration: Duration) -> Option<Self> {
        let nanos = u64::try_from(duration.as_nanos()).ok()?;
        self.0.checked_sub(nanos).map(Self)
    }

    pub fn checked_duration_since(self, earlier: Self) -> Option<Duration> {
        self.0.checked_sub(earlier.0).map(Duration::from_nanos)
    }

    pub fn duration_since(self, earlier: Self) -> Duration {
        Duration::from_nanos(self.0.saturating_sub(earlier.0))
    }

    pub fn sub_frames(self, frames: usize, sample_rate: u32) -> Self {
        self.checked_sub(duration_for_frames(frames, sample_rate))
            .unwrap_or(self)
    }
}

/// Duration covered by `frames` at `sample_rate`.
pub fn duration_for_frames(frames: usize, sample_rate: u32) -> Duration {
    if sample_rate == 0 {
        return Duration::ZERO;
    }
    let nanos = frames as u128 * 1_000_000_000 / u128::from(sample_rate);
    Duration::from_nanos(nanos as u64)
}

/// One event from an open 16 kHz mono microphone stream.
#[derive(Clone, Debug, PartialEq)]
pub enum AudioStreamEvent {
    /// A chunk of 16 kHz mono samples and the capture time it runs through.
    Chunk {
        samples: Vec<f32>,
        captured_through: CaptureInstant,
    },
    /// The microphone or its host failed; the caller may reopen its input.
    StreamFailed(String),
    /// The stream ended (microphone unplugged or channel closed).
    Disconnected,
    /// No chunk arrived within the caller's timeout.
    Timeout,
}

impl AudioStreamEvent {
    pub fn samples(&self) -> Option<&[f32]> {
        match self {
            Self::Chunk { samples, .. } => Some(samples),
            _ => None,
        }
    }
}

/// An open microphone stream delivering 16 kHz mono chunks.
pub trait AudioStream: Send {
    fn recv_timeout(&mut self, timeout: Duration) -> AudioStreamEvent;

    fn sample_rate(&self) -> u32 {
        SAMPLE_RATE
    }

    /// Blocking receive with a short polling timeout, for simple harnesses.
    fn recv(&mut self) -> AudioStreamEvent {
        self.recv_timeout(Duration::from_millis(200))
    }
}

/// The microphone source a [`DictationController`](crate::dictation::controller::DictationController)
/// captures from. Production is [`CpalAudioInput`](super::CpalAudioInput);
/// tests provide a fake.
pub trait AudioInput: Send + Sync {
    /// Opens and starts a 16 kHz mono capture stream.
    fn start(&self) -> Result<Box<dyn AudioStream>, AudioError>;

    /// Opens a stream for an explicit capture configuration, overriding the
    /// one the input was constructed with. The controller resolves this from
    /// the latest config snapshot on every start so `set_config` takes effect.
    fn start_with_config(
        &self,
        _config: &CaptureConfig,
    ) -> Result<Box<dyn AudioStream>, AudioError> {
        self.start()
    }

    /// Lists available input devices.
    fn devices(&self) -> Vec<AudioDevice>;
}

impl<T: AudioInput + ?Sized> AudioInput for std::sync::Arc<T> {
    fn start(&self) -> Result<Box<dyn AudioStream>, AudioError> {
        (**self).start()
    }

    fn start_with_config(
        &self,
        config: &CaptureConfig,
    ) -> Result<Box<dyn AudioStream>, AudioError> {
        (**self).start_with_config(config)
    }

    fn devices(&self) -> Vec<AudioDevice> {
        (**self).devices()
    }
}

impl<T: AudioInput + ?Sized> AudioInput for Box<T> {
    fn start(&self) -> Result<Box<dyn AudioStream>, AudioError> {
        (**self).start()
    }

    fn start_with_config(
        &self,
        config: &CaptureConfig,
    ) -> Result<Box<dyn AudioStream>, AudioError> {
        (**self).start_with_config(config)
    }

    fn devices(&self) -> Vec<AudioDevice> {
        (**self).devices()
    }
}

/// A live cpal microphone stream, already resampled to 16 kHz mono.
pub struct CpalAudioStream {
    // Declared first so dropping the stream stops callbacks before the
    // receivers go away.
    _stream: cpal::Stream,
    chunks: Receiver<(Vec<f32>, CaptureInstant)>,
    errors: Receiver<String>,
    sample_rate: u32,
}

impl AudioStream for CpalAudioStream {
    fn recv_timeout(&mut self, timeout: Duration) -> AudioStreamEvent {
        match self.errors.try_recv() {
            Ok(error) => return AudioStreamEvent::StreamFailed(error),
            Err(mpsc::TryRecvError::Disconnected) => return AudioStreamEvent::Disconnected,
            Err(mpsc::TryRecvError::Empty) => {}
        }
        match self.chunks.recv_timeout(timeout) {
            Ok((samples, captured_through)) => AudioStreamEvent::Chunk {
                samples,
                captured_through,
            },
            Err(RecvTimeoutError::Timeout) => AudioStreamEvent::Timeout,
            Err(RecvTimeoutError::Disconnected) => AudioStreamEvent::Disconnected,
        }
    }

    fn sample_rate(&self) -> u32 {
        self.sample_rate
    }
}

/// Opens `device` in its default input format, falling back to the first
/// supported input format when the driver cannot report a default.
pub(crate) fn stream_from_device(
    device: &cpal::Device,
) -> Result<Box<dyn AudioStream>, AudioError> {
    let supported = match device.default_input_config() {
        Ok(config) => config,
        Err(default_error) => match device.supported_input_configs() {
            Ok(mut configs) => match configs.next() {
                Some(range) => range
                    .try_with_standard_sample_rate()
                    .unwrap_or_else(|| range.with_max_sample_rate()),
                None => {
                    return Err(AudioError::Open(format!(
                        "could not read the input device configuration: {default_error}"
                    )));
                }
            },
            Err(_) => {
                return Err(AudioError::Open(format!(
                    "could not read the input device configuration: {default_error}"
                )));
            }
        },
    };
    let stream = build_stream(device, &supported)?;
    Ok(Box::new(stream))
}

fn build_stream(
    device: &cpal::Device,
    supported: &SupportedStreamConfig,
) -> Result<CpalAudioStream, AudioError> {
    let sample_format = supported.sample_format();
    let config = supported.config();
    let channels = config.channels;
    let sample_rate = config.sample_rate;
    let (chunks_tx, chunks) = mpsc::channel();
    let (errors_tx, errors) = mpsc::channel();
    let stream = match sample_format {
        SampleFormat::F32 => build_typed::<f32, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| sample,
        ),
        SampleFormat::F64 => build_typed::<f64, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| sample as f32,
        ),
        SampleFormat::I16 => build_typed::<i16, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| f32::from(sample) / 32_768.0,
        ),
        SampleFormat::U16 => build_typed::<u16, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| (f32::from(sample) - 32_768.0) / 32_768.0,
        ),
        SampleFormat::I8 => build_typed::<i8, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| f32::from(sample) / 128.0,
        ),
        SampleFormat::U8 => build_typed::<u8, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| (f32::from(sample) - 128.0) / 128.0,
        ),
        SampleFormat::I32 => build_typed::<i32, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| sample as f32 / 2_147_483_648.0,
        ),
        SampleFormat::U32 => build_typed::<u32, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| (sample as f64 - 2_147_483_648.0) as f32 / 2_147_483_648.0,
        ),
        SampleFormat::I64 => build_typed::<i64, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| sample as f32 / 9_223_372_036_854_775_808.0,
        ),
        SampleFormat::U64 => build_typed::<u64, _>(
            device,
            &config,
            sample_rate,
            channels,
            &chunks_tx,
            &errors_tx,
            |sample| {
                ((sample as f64 - 9_223_372_036_854_775_808.0) / 9_223_372_036_854_775_808.0) as f32
            },
        ),
        other => Err(AudioError::UnsupportedFormat(format!("{other:?}"))),
    }?;
    Ok(CpalAudioStream {
        _stream: stream,
        chunks,
        errors,
        sample_rate: SAMPLE_RATE,
    })
}

fn build_typed<T, F>(
    device: &cpal::Device,
    config: &StreamConfig,
    source_rate: u32,
    channels: u16,
    chunks_tx: &Sender<(Vec<f32>, CaptureInstant)>,
    errors_tx: &Sender<String>,
    convert: F,
) -> Result<cpal::Stream, AudioError>
where
    T: SizedSample + Send + 'static,
    F: Fn(T) -> f32 + Send + 'static,
{
    let mut resampler = MonoResampler::new(source_rate, channels).map_err(AudioError::Resample)?;
    let chunks_tx = chunks_tx.clone();
    let errors_tx = errors_tx.clone();
    let mut converted: Vec<f32> = Vec::new();
    let started = CaptureInstant::now();
    let mut delivered = 0usize;
    let stream = device
        .build_input_stream::<T, _, _>(
            *config,
            move |data: &[T], _info| {
                converted.clear();
                converted.extend(data.iter().map(|&sample| convert(sample)));
                let mono = resampler.push_interleaved(&converted);
                if mono.is_empty() {
                    return;
                }
                delivered = delivered.saturating_add(mono.len());
                let captured_through = started
                    .checked_add(duration_for_frames(delivered, SAMPLE_RATE))
                    .unwrap_or(started);
                let _ = chunks_tx.send((mono, captured_through));
            },
            move |error| {
                let _ = errors_tx.send(error.to_string());
            },
            None,
        )
        .map_err(|error| AudioError::Open(error.to_string()))?;
    stream
        .play()
        .map_err(|error| AudioError::Open(error.to_string()))?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_instant_arithmetic_is_monotonic_and_nonzero() {
        let first = CaptureInstant::now();
        let second = CaptureInstant::now();
        assert!(first > CaptureInstant::ZERO);
        assert!(second >= first);
        let added = first.checked_add(Duration::from_millis(20)).unwrap();
        assert_eq!(added.duration_since(first), Duration::from_millis(20));
        assert_eq!(added.checked_sub(Duration::from_millis(20)), Some(first));
        assert!(first.checked_sub(Duration::from_secs(100)).is_none());
    }

    #[test]
    fn duration_for_frames_matches_sample_rate() {
        assert_eq!(duration_for_frames(16_000, 16_000), Duration::from_secs(1));
        assert_eq!(duration_for_frames(800, 16_000), Duration::from_millis(50));
        assert_eq!(duration_for_frames(480, 48_000), Duration::from_millis(10));
        assert_eq!(duration_for_frames(100, 0), Duration::ZERO);
    }

    #[test]
    fn audio_errors_map_to_stable_api_codes() {
        assert_eq!(AudioError::NoDevice.code(), "microphone-unavailable");
        assert_eq!(
            AudioError::UnsupportedFormat("I24".into()).code(),
            "audio-unavailable"
        );
        assert_eq!(AudioError::Resample("x".into()).code(), "audio-unavailable");
    }
}
