//! Local Linux microphone capture, levels, auto-stop silence detection and
//! near-silence checks, adapted from Hex's `src/audio/` (MIT, Copyright 2026
//! Christopher Langton) and Dive's RMS `SilenceDetector`.
//!
//! The engine captures one 16 kHz mono stream at a time through cpal/ALSA
//! (PipeWire's ALSA compatibility layer included). Meetings, loopback,
//! AirPods stereo, output ducking, macOS/Windows hosts and `parec` are
//! intentionally absent.

pub mod capture;
pub mod devices;
pub mod open;
pub mod resampler;
pub mod silence;
pub mod stream;

pub use capture::{AudioCapture, CaptureConfig, MAX_CAPTURE_SAMPLES, RELEASE_TAIL};
pub use devices::{AudioDevice, default_input_name, is_bluetooth_name, list_input_devices};
pub use open::CpalAudioInput;
pub use resampler::{MonoResampler, TARGET_SAMPLE_RATE, resample_interleaved, resample_mono};
pub use silence::{
    DIGITAL_SILENCE_PEAK, Levels, SilenceAutoStop, SilenceAutoStopDetector, SilenceDetector,
    SilenceEvent, clip_has_no_speech, is_digital_silence, is_near_silent, measure_levels, to_dbfs,
};
pub use stream::{
    AudioError, AudioInput, AudioStream, AudioStreamEvent, CaptureInstant, SAMPLE_RATE,
    duration_for_frames,
};
