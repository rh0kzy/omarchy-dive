//! Opening the configured Linux microphone through cpal (ALSA, including
//! PipeWire's ALSA compatibility) and implementing [`AudioInput`].
//!
//! Adapted from Hex `src/audio/open.rs` (MIT, Copyright 2026 Christopher
//! Langton), without macOS/Windows input paths, Apple voice processing,
//! AirPods stereo switching, or meeting/loopback routing.

use cpal::traits::HostTrait;

use crate::config::AudioSettings;

use super::capture::CaptureConfig;
use super::devices::{
    AudioDevice, enumerate_input_devices, list_input_devices, resolve_input_index,
};
use super::stream::{AudioError, AudioInput, AudioStream, SAMPLE_RATE, stream_from_device};

/// A capture input that opens the configured cpal/ALSA device on each start.
#[derive(Clone, Debug)]
pub struct CpalAudioInput {
    config: CaptureConfig,
}

impl CpalAudioInput {
    pub fn new(config: CaptureConfig) -> Self {
        Self { config }
    }

    pub fn from_settings(settings: &AudioSettings) -> Self {
        Self::new(CaptureConfig::from_settings(settings))
    }

    pub fn config(&self) -> &CaptureConfig {
        &self.config
    }

    /// Opens the resolved input device. A saved microphone that is no longer
    /// listed falls back to the system default; when the saved microphone is
    /// listed but refuses to open, the default stands in once.
    pub fn open(&self) -> Result<Box<dyn AudioStream>, AudioError> {
        self.open_with(&self.config)
    }

    /// Opens using `config` rather than the settings stored at construction.
    pub fn open_with(&self, config: &CaptureConfig) -> Result<Box<dyn AudioStream>, AudioError> {
        let (devices, _) = enumerate_input_devices();
        if devices.is_empty() {
            if let Some(default) = cpal::default_host().default_input_device() {
                return stream_from_device(&default);
            }
            return Err(AudioError::NoDevice);
        }
        let infos: Vec<AudioDevice> = devices.iter().map(|(_, info)| info.clone()).collect();
        let chosen = resolve_input_index(&infos, config).ok_or(AudioError::NoDevice)?;
        match stream_from_device(&devices[chosen].0) {
            Ok(stream) => Ok(stream),
            Err(error) => {
                let fallback = config
                    .microphone
                    .as_deref()
                    .is_some()
                    .then(|| infos.iter().position(|device| device.is_default))
                    .flatten()
                    .filter(|&index| index != chosen);
                if let Some(index) = fallback {
                    tracing::warn!(
                        microphone = %infos[chosen].name,
                        error = %error,
                        fallback = %infos[index].name,
                        "could not open the saved microphone; falling back to the system default"
                    );
                    if let Ok(stream) = stream_from_device(&devices[index].0) {
                        return Ok(stream);
                    }
                }
                Err(error)
            }
        }
    }
}

impl AudioInput for CpalAudioInput {
    fn start(&self) -> Result<Box<dyn AudioStream>, AudioError> {
        self.open()
    }

    fn start_with_config(
        &self,
        config: &CaptureConfig,
    ) -> Result<Box<dyn AudioStream>, AudioError> {
        self.open_with(config)
    }

    fn devices(&self) -> Vec<AudioDevice> {
        list_input_devices()
    }
}

/// Whether this build captures through cpal, and at what rate it delivers to
/// the engine.
pub fn capture_sample_rate() -> u32 {
    SAMPLE_RATE
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpal_input_keeps_its_capture_config() {
        let config = CaptureConfig::new(Some("USB Mic".into()), false);
        let input = CpalAudioInput::new(config.clone());
        assert_eq!(input.config(), &config);
        let settings = AudioSettings {
            microphone: Some("Built-in".into()),
            avoid_bluetooth_microphone: true,
            ..AudioSettings::default()
        };
        assert_eq!(
            CpalAudioInput::from_settings(&settings)
                .config()
                .microphone
                .as_deref(),
            Some("Built-in")
        );
        assert_eq!(capture_sample_rate(), 16_000);
    }
}
