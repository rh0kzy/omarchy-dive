//! Capture configuration and the small wrapper that binds an [`AudioInput`]
//! to the engine's capture settings.
//!
//! Adapted from Hex `src/audio/open.rs` and `src/audio/recording_environment.rs`
//! (MIT, Copyright 2026 Christopher Langton): the engine captures one
//! microphone at a time, starts fresh for each dictation and does not ship
//! meetings, loopback, AirPods stereo, ducking, or linger behavior.

use std::sync::Arc;
use std::time::Duration;

use crate::config::AudioSettings;

use super::devices::AudioDevice;
use super::open::CpalAudioInput;
use super::stream::{AudioError, AudioInput, AudioStream};

/// How long after a client stop the capture keeps draining already-delivered
/// trailing audio (the release tail). Mirrors Hex's base `POST_RELEASE_TAIL`
/// of 200 ms trimmed for a fresh-stream Linux capture; the loop stops early
/// when no audio is immediately available.
pub const RELEASE_TAIL: Duration = Duration::from_millis(120);

/// Hard ceiling on one continuous dictation capture (30 minutes at 16 kHz
/// f32, about 115 MB), so a forgotten capture cannot grow without bound.
pub const MAX_CAPTURE_SAMPLES: usize = 16_000 * 60 * 30;

/// Which microphone a capture should open.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CaptureConfig {
    pub microphone: Option<String>,
    pub avoid_bluetooth_microphone: bool,
}

impl Default for CaptureConfig {
    fn default() -> Self {
        Self {
            microphone: None,
            avoid_bluetooth_microphone: true,
        }
    }
}

impl CaptureConfig {
    pub fn new(microphone: Option<String>, avoid_bluetooth_microphone: bool) -> Self {
        Self {
            microphone,
            avoid_bluetooth_microphone,
        }
    }

    /// Reads the listener options from `dive-voice.json`.
    pub fn from_settings(settings: &AudioSettings) -> Self {
        Self {
            microphone: settings
                .microphone
                .as_deref()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_owned),
            avoid_bluetooth_microphone: settings.avoid_bluetooth_microphone,
        }
    }
}

/// Binds an [`AudioInput`] to one [`CaptureConfig`].
#[derive(Clone)]
pub struct AudioCapture {
    input: Arc<dyn AudioInput>,
    config: CaptureConfig,
}

impl AudioCapture {
    pub fn new(input: Arc<dyn AudioInput>, config: CaptureConfig) -> Self {
        Self { input, config }
    }

    /// Creates the real cpal/ALSA capture for the saved listener options.
    pub fn from_settings(settings: &AudioSettings) -> Self {
        let config = CaptureConfig::from_settings(settings);
        Self {
            input: Arc::new(CpalAudioInput::new(config.clone())),
            config,
        }
    }

    pub fn config(&self) -> &CaptureConfig {
        &self.config
    }

    pub fn devices(&self) -> Vec<AudioDevice> {
        self.input.devices()
    }

    /// Opens a fresh 16 kHz mono stream, resolving the configured microphone.
    pub fn start(&self) -> Result<Box<dyn AudioStream>, AudioError> {
        self.input.start()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_config_reads_audio_settings_and_ignores_blank_names() {
        let settings = AudioSettings {
            microphone: Some("  USB Mic  ".into()),
            avoid_bluetooth_microphone: false,
            release_microphone_while_idle: true,
        };
        let config = CaptureConfig::from_settings(&settings);
        assert_eq!(config.microphone.as_deref(), Some("USB Mic"));
        assert!(!config.avoid_bluetooth_microphone);

        let blank = AudioSettings {
            microphone: Some("   ".into()),
            ..AudioSettings::default()
        };
        assert_eq!(CaptureConfig::from_settings(&blank).microphone, None);
        assert!(CaptureConfig::default().avoid_bluetooth_microphone);
    }
}
