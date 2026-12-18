//! Microphone listing and selection for the Linux cpal/ALSA host.
//!
//! Adapted from Hex `src/audio/devices.rs` and `src/audio/open.rs` (MIT,
//! Copyright 2026 Christopher Langton), reduced to the single host and input
//! selection the engine needs: a saved microphone when listed, otherwise the
//! system default, passing over a Bluetooth default when configured to.

use cpal::traits::{DeviceTrait, HostTrait};

use super::capture::CaptureConfig;

/// One input the engine can offer or open.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AudioDevice {
    pub name: String,
    pub is_default: bool,
    pub is_bluetooth: bool,
}

/// Whether a device name looks like a Bluetooth headset. Linux ALSA exposes
/// PipeWire/Pulse sources by name without a transport query, so the same
/// conservative name check keeps a default headset out of call-audio mode.
pub fn is_bluetooth_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.contains("bluetooth")
        || lower.contains("bluez")
        || lower.contains("airpods")
        || lower.starts_with("bt-")
        || lower.starts_with("blue ")
}

/// The listed inputs in stable case-insensitive order, with the system
/// default marked. A host failure or no input devices yields an empty list.
pub fn list_input_devices() -> Vec<AudioDevice> {
    let (devices, _) = enumerate_input_devices();
    let mut devices: Vec<AudioDevice> = devices.into_iter().map(|(_, info)| info).collect();
    devices.sort_by_key(|device| (device.name.to_lowercase(), device.name.clone()));
    devices.dedup_by(|left, right| left.name == right.name);
    devices
}

/// The system default input's name, when one exists and can be named.
pub fn default_input_name() -> Option<String> {
    let host = cpal::default_host();
    let device = host.default_input_device()?;
    Some(device_name(&device))
}

pub(crate) fn device_name(device: &cpal::Device) -> String {
    match device.description() {
        Ok(description) => {
            let name = description.name().trim();
            if name.is_empty() {
                "Microphone".into()
            } else {
                name.to_owned()
            }
        }
        Err(_) => "Microphone".into(),
    }
}

/// Enumerates host input devices with their metadata, plus the default input
/// index when the default is in the list.
pub(crate) fn enumerate_input_devices() -> (Vec<(cpal::Device, AudioDevice)>, Option<usize>) {
    let host = cpal::default_host();
    let default = host.default_input_device();
    let default_id = default.as_ref().and_then(|device| device.id().ok());
    let mut listed = Vec::new();
    let Ok(devices) = host.input_devices() else {
        return (listed, None);
    };
    for device in devices {
        if !device.supports_input() {
            continue;
        }
        let name = device_name(&device);
        let is_default = default.as_ref().is_some_and(|default| {
            default == &device
                || matches!(
                    (default.id(), device.id()),
                    (Ok(left), Ok(right)) if left == right
                )
        }) || default_id
            .as_ref()
            .is_some_and(|id| device.id().ok().as_ref() == Some(id));
        let is_bluetooth = is_bluetooth_name(&name)
            || device.description().is_ok_and(|description| {
                matches!(description.interface_type(), cpal::InterfaceType::Bluetooth)
            });
        listed.push((
            device,
            AudioDevice {
                name,
                is_default,
                is_bluetooth,
            },
        ));
    }
    listed.sort_by_key(|(_, device)| (device.name.to_lowercase(), device.name.clone()));
    let default_index = listed.iter().position(|(_, device)| device.is_default);
    if listed.is_empty() {
        return (listed, None);
    }
    // If the host default was not part of the input listing (ALSA's "default"
    // pseudo-device can be hidden), prefer the first listed device only when
    // there is no named default; the caller passes the configured microphone.
    (listed, default_index)
}

/// Picks the device index for `config`: an exact (case-insensitive) named
/// microphone when listed; otherwise the system default unless it is a
/// Bluetooth device that should be avoided; otherwise the first real input.
/// Returns `None` only when no input device exists.
pub fn resolve_input_index(devices: &[AudioDevice], config: &CaptureConfig) -> Option<usize> {
    if let Some(wanted) = config.microphone.as_deref() {
        let wanted = wanted.trim();
        if !wanted.is_empty() {
            if let Some(index) = devices
                .iter()
                .position(|device| device.name == wanted)
                .or_else(|| {
                    devices
                        .iter()
                        .position(|device| device.name.eq_ignore_ascii_case(wanted))
                })
            {
                return Some(index);
            }
            tracing::warn!(
                microphone = wanted,
                "the saved microphone is not connected; falling back to the system default"
            );
        }
    }
    let default_index = devices.iter().position(|device| device.is_default);
    if config.avoid_bluetooth_microphone {
        if let Some(index) = default_index.filter(|&index| !devices[index].is_bluetooth) {
            return Some(index);
        }
        if let Some(index) = devices.iter().position(|device| !device.is_bluetooth) {
            if devices
                .get(default_index.unwrap_or(usize::MAX))
                .is_some_and(|device| device.is_bluetooth)
            {
                tracing::info!(
                    default = devices[default_index.unwrap()].name.as_str(),
                    using = devices[index].name.as_str(),
                    "passing over a Bluetooth default input"
                );
            }
            return Some(index);
        }
    }
    default_index.or_else(|| (!devices.is_empty()).then_some(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(name: &str, is_default: bool, is_bluetooth: bool) -> AudioDevice {
        AudioDevice {
            name: name.into(),
            is_default,
            is_bluetooth,
        }
    }

    fn config(microphone: Option<&str>, avoid_bluetooth: bool) -> CaptureConfig {
        CaptureConfig {
            microphone: microphone.map(str::to_owned),
            avoid_bluetooth_microphone: avoid_bluetooth,
        }
    }

    #[test]
    fn saved_microphone_wins_when_listed_case_insensitively() {
        let devices = [
            device("Built-in Audio", true, false),
            device("USB Mic", false, false),
        ];
        assert_eq!(
            resolve_input_index(&devices, &config(Some("usb mic"), true)),
            Some(1)
        );
        assert_eq!(
            resolve_input_index(&devices, &config(Some("Built-in Audio"), true)),
            Some(0)
        );
    }

    #[test]
    fn unlisted_microphone_falls_back_to_the_default() {
        let devices = [
            device("USB Mic", false, false),
            device("Built-in Audio", true, false),
        ];
        assert_eq!(
            resolve_input_index(&devices, &config(Some("Missing Mic"), true)),
            Some(1)
        );
        assert_eq!(resolve_input_index(&[], &config(None, true)), None);
    }

    #[test]
    fn bluetooth_default_is_passed_over_when_avoiding_bluetooth() {
        let devices = [
            device("Bluetooth Headset", true, true),
            device("Built-in Audio", false, false),
        ];
        assert_eq!(resolve_input_index(&devices, &config(None, true)), Some(1));
        assert_eq!(resolve_input_index(&devices, &config(None, false)), Some(0));
        // A saved Bluetooth microphone is never passed over.
        assert_eq!(
            resolve_input_index(&devices, &config(Some("Bluetooth Headset"), true)),
            Some(0)
        );
    }

    #[test]
    fn a_bluetooth_only_host_still_opens_the_default() {
        let devices = [device("Bluetooth Headset", true, true)];
        assert_eq!(resolve_input_index(&devices, &config(None, true)), Some(0));
    }

    #[test]
    fn no_default_uses_first_non_bluetooth_when_avoiding() {
        let devices = [
            device("Bluetooth Headset", false, true),
            device("USB Mic", false, false),
        ];
        assert_eq!(resolve_input_index(&devices, &config(None, true)), Some(1));
        assert_eq!(resolve_input_index(&devices, &config(None, false)), Some(0));
    }

    #[test]
    fn bluetooth_name_heuristic_is_conservative() {
        assert!(is_bluetooth_name("Bluetooth Headset"));
        assert!(is_bluetooth_name("bluez_input"));
        assert!(is_bluetooth_name("AirPods Pro"));
        assert!(is_bluetooth_name("bt-headset"));
        assert!(!is_bluetooth_name("Built-in Audio Analog Stereo"));
        assert!(!is_bluetooth_name("USB PnP Sound Device"));
    }
}
