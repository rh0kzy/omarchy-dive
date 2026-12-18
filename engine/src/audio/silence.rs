//! Levels, near-silence checks, and the adaptive speech/silence detector that
//! drives `speech-start` / `silence` events.
//!
//! The detector ports Dive's `SilenceDetector` (`src/voice.ts`, Minecraft
//! "stop dictation" auto-stop):
//! leading silence trains an adaptive noise floor, two loud 50 ms frames start
//! speech, and `silence_ms` of quiet after speech trips `silence` once. The
//! RMS is measured around each frame's mean, so a microphone's DC offset never
//! reads as speech (Hex `audio/input_level.rs`). Near-silence discards follow
//! Hex's `DictationClip` level gate (fixed -50 dBFS or a sustained run above
//! the clip's own noise floor).
//!
//! All thresholds and levels exposed by the auto-stop detector use signed
//! 16-bit PCM RMS units, the units Dive's `voice` config sends
//! (`speechRmsThreshold: 700`, `silenceRmsThreshold: 450`). Input samples are
//! 16 kHz mono `f32` in `-1.0..=1.0` and are scaled by `32768.0` internally.

use serde::{Deserialize, Serialize};

/// 16 kHz mono, the engine's capture rate.
pub const SAMPLE_RATE: u32 = 16_000;

/// Thresholds used by Dive's `voice` config defaults.
pub const DEFAULT_SILENCE_MS: u64 = 1_400;
pub const DEFAULT_SPEECH_RMS_THRESHOLD: f32 = 700.0;
pub const DEFAULT_SILENCE_RMS_THRESHOLD: f32 = 450.0;

/// Frames the detector measures: 50 ms at 16 kHz (Dive's `frameMs`).
const FRAME_MS: u64 = 50;
const FRAME_SAMPLES: usize = (SAMPLE_RATE as usize * FRAME_MS as usize) / 1_000;

/// A sample peak under this is digital silence (about -80 dBFS, three steps of
/// 16-bit audio): a muted or disconnected microphone.
pub const DIGITAL_SILENCE_PEAK: f32 = 1.0e-4;

/// Clip level gate constants ported from Hex `src/dictation.rs`.
const SILENCE_THRESHOLD_DBFS: f32 = -50.0;
const SILENCE_RELATIVE_MARGIN_DB: f32 = 12.0;
const SILENCE_RELATIVE_FLOOR_DBFS: f32 = -66.0;
const SILENCE_SUSTAINED_MS: u64 = 180;
const SILENCE_WINDOW_SAMPLES: usize = 480;
const SILENCE_LEVEL_FLOOR_DBFS: f32 = -120.0;

/// Measured level of one chunk of 16 kHz mono audio, normalized `0..=1`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Levels {
    /// DC-removed RMS level.
    pub rms: f32,
    /// DC-removed absolute peak.
    pub peak: f32,
}

impl Levels {
    pub fn rms_db(&self) -> f32 {
        to_dbfs(self.rms)
    }

    pub fn peak_db(&self) -> f32 {
        to_dbfs(self.peak)
    }
}

/// Converts a normalized linear level to dBFS, floored at -120 dBFS.
pub fn to_dbfs(linear: f32) -> f32 {
    if !linear.is_finite() || linear <= 0.0 {
        return -120.0;
    }
    (20.0 * linear.log10()).max(-120.0)
}

/// The DC-removed RMS and peak of `samples`, in normalized `0..=1` units.
/// A constant offset therefore reports no level.
pub fn measure_levels(samples: &[f32]) -> Levels {
    if samples.is_empty() {
        return Levels::default();
    }
    let count = samples.len() as f64;
    let mean = samples.iter().map(|&sample| f64::from(sample)).sum::<f64>() / count;
    let mut sum_squares = 0.0_f64;
    let mut peak = 0.0_f32;
    for &sample in samples {
        let centered = f64::from(sample) - mean;
        sum_squares += centered * centered;
        peak = peak.max(centered.abs() as f32);
    }
    let rms = (sum_squares / count).sqrt() as f32;
    Levels {
        rms: rms.clamp(0.0, 1.5),
        peak: peak.clamp(0.0, 1.5),
    }
}

fn centered_rms(samples: &[f32]) -> f32 {
    measure_levels(samples).rms
}

/// Digital silence: every sample below [`DIGITAL_SILENCE_PEAK`]. An empty
/// slice counts as digital silence (nothing was captured).
pub fn is_digital_silence(samples: &[f32]) -> bool {
    samples
        .iter()
        .all(|sample| sample.abs() < DIGITAL_SILENCE_PEAK)
}

/// Hex's near-silent clip gate: the loudest 30 ms window reaching -50 dBFS
/// passes outright; otherwise the clip needs a contiguous 180 ms run above
/// the clip's own noise floor (12 dB margin, floored at -66 dBFS).
pub fn is_near_silent(samples: &[f32]) -> bool {
    if samples.is_empty() {
        return true;
    }
    !LevelGate::measure(samples).passes()
}

/// Whether a complete clip contains nothing worth transcribing: empty,
/// digital silence, or near-silent by the level gate.
pub fn clip_has_no_speech(samples: &[f32]) -> bool {
    samples.is_empty() || is_digital_silence(samples) || is_near_silent(samples)
}

fn window_levels_dbfs(samples: &[f32]) -> impl Iterator<Item = f32> + '_ {
    samples.chunks(SILENCE_WINDOW_SAMPLES).map(|window| {
        let rms = centered_rms(window);
        to_dbfs(rms).max(SILENCE_LEVEL_FLOOR_DBFS)
    })
}

fn noise_floor_dbfs(levels: &[f32]) -> Option<f32> {
    let mut audible: Vec<f32> = levels
        .iter()
        .copied()
        .filter(|&level| level > SILENCE_LEVEL_FLOOR_DBFS)
        .collect();
    if audible.is_empty() {
        return None;
    }
    audible.sort_by(f32::total_cmp);
    Some(audible[(audible.len() - 1) / 10])
}

fn window_ms() -> u64 {
    SILENCE_WINDOW_SAMPLES as u64 * 1_000 / u64::from(SAMPLE_RATE)
}

fn longest_run_windows(levels: &[f32], threshold: f32) -> usize {
    let (mut run, mut longest, mut bridged) = (0usize, 0usize, false);
    for &level in levels {
        if level >= threshold {
            run += 1;
            longest = longest.max(run);
            bridged = false;
        } else if run == 0 {
            bridged = false;
        } else if bridged {
            run = 0;
            bridged = false;
        } else {
            bridged = true;
        }
    }
    longest
}

#[derive(Clone, Copy)]
struct LevelGate {
    loudest_dbfs: f32,
    sustained_run_windows: usize,
}

impl LevelGate {
    fn measure(samples: &[f32]) -> Self {
        let levels: Vec<f32> = window_levels_dbfs(samples).collect();
        let loudest_dbfs = levels
            .iter()
            .copied()
            .fold(SILENCE_LEVEL_FLOOR_DBFS, f32::max);
        let sustained_run_windows = noise_floor_dbfs(&levels).map_or(0, |floor| {
            let threshold = (floor + SILENCE_RELATIVE_MARGIN_DB).max(SILENCE_RELATIVE_FLOOR_DBFS);
            longest_run_windows(&levels, threshold)
        });
        Self {
            loudest_dbfs,
            sustained_run_windows,
        }
    }

    fn passes(&self) -> bool {
        self.loudest_dbfs >= SILENCE_THRESHOLD_DBFS
            || self.sustained_run_windows >= (SILENCE_SUSTAINED_MS.div_ceil(window_ms())) as usize
    }
}

/// Auto-stop parameters sent with a dictation start (Dive `voice` config).
///
/// The controller emits `speech-start` and `silence` from this detector but
/// never stops or transcribes on `silence` itself; the client owns calling
/// stop. Thresholds are signed 16-bit RMS units.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SilenceAutoStop {
    pub enabled: bool,
    pub silence_ms: u64,
    pub speech_rms_threshold: f32,
    pub silence_rms_threshold: f32,
}

impl Default for SilenceAutoStop {
    fn default() -> Self {
        Self {
            enabled: false,
            silence_ms: DEFAULT_SILENCE_MS,
            speech_rms_threshold: DEFAULT_SPEECH_RMS_THRESHOLD,
            silence_rms_threshold: DEFAULT_SILENCE_RMS_THRESHOLD,
        }
    }
}

impl SilenceAutoStop {
    /// Enabled with Dive's default thresholds and silence duration.
    pub fn dive_defaults() -> Self {
        Self {
            enabled: true,
            ..Self::default()
        }
    }

    pub fn disabled() -> Self {
        Self::default()
    }

    pub fn new(
        enabled: bool,
        silence_ms: u64,
        speech_rms_threshold: f32,
        silence_rms_threshold: f32,
    ) -> Self {
        Self {
            enabled,
            silence_ms,
            speech_rms_threshold,
            silence_rms_threshold,
        }
    }

    /// A fresh stateful detector for these parameters.
    pub fn detector(&self) -> SilenceDetector {
        SilenceDetector::new(*self)
    }
}

/// One event emitted by [`SilenceDetector`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SilenceEvent {
    /// Two consecutive loud frames after leading silence.
    SpeechStart,
    /// `silence_ms` of quiet frames after speech, emitted once.
    Silence,
}

/// Stateful detector for one capture. Feed it 16 kHz mono chunks in order.
#[derive(Clone, Debug)]
pub struct SilenceDetector {
    config: SilenceAutoStop,
    pending: Vec<f32>,
    levels: Levels,
    noise_floor: f32,
    above_speech_frames: usize,
    speaking: bool,
    silence_frames: u64,
    triggered: bool,
    speech_started: bool,
}

impl SilenceDetector {
    pub fn new(config: SilenceAutoStop) -> Self {
        Self {
            config,
            pending: Vec::with_capacity(FRAME_SAMPLES * 2),
            levels: Levels::default(),
            noise_floor: 300.0,
            above_speech_frames: 0,
            speaking: false,
            silence_frames: 0,
            triggered: false,
            speech_started: false,
        }
    }

    pub fn config(&self) -> SilenceAutoStop {
        self.config
    }

    /// Replaces the parameters and forgets all detector state.
    pub fn reset(&mut self, config: SilenceAutoStop) {
        *self = Self::new(config);
    }

    pub fn levels(&self) -> Levels {
        self.levels
    }

    /// The adaptive noise floor in signed 16-bit RMS units.
    pub fn noise_floor(&self) -> f32 {
        self.noise_floor
    }

    pub fn is_speaking(&self) -> bool {
        self.speaking
    }

    pub fn speech_started(&self) -> bool {
        self.speech_started
    }

    pub fn triggered(&self) -> bool {
        self.triggered
    }

    /// Feeds 16 kHz mono chunks and returns the events that became due.
    pub fn feed(&mut self, samples: &[f32]) -> Vec<SilenceEvent> {
        self.levels = measure_levels(samples);
        if !self.config.enabled || self.triggered || samples.is_empty() {
            return Vec::new();
        }
        self.pending.extend_from_slice(samples);
        let mut events = Vec::new();
        let frame_count = self.pending.len() / FRAME_SAMPLES;
        if frame_count == 0 {
            return events;
        }
        let frames = std::mem::take(&mut self.pending);
        let split = frame_count * FRAME_SAMPLES;
        let remaining = frames[split..].to_vec();
        for frame in frames[..split].as_chunks::<FRAME_SAMPLES>().0 {
            self.process_frame(frame, &mut events);
            if self.triggered {
                break;
            }
        }
        self.pending = remaining;
        events
    }

    fn process_frame(&mut self, frame: &[f32], events: &mut Vec<SilenceEvent>) {
        let rms = centered_rms(frame) * 32_768.0;
        if !self.speaking {
            let start_threshold = self.config.speech_rms_threshold.max(self.noise_floor * 2.4);
            if rms >= start_threshold {
                self.above_speech_frames += 1;
                if self.above_speech_frames >= 2 {
                    self.speaking = true;
                    self.speech_started = true;
                    self.above_speech_frames = 0;
                    self.silence_frames = 0;
                    events.push(SilenceEvent::SpeechStart);
                }
            } else {
                self.above_speech_frames = 0;
                self.noise_floor = self.noise_floor * 0.92 + rms * 0.08;
            }
            return;
        }
        let stop_threshold = self
            .config
            .silence_rms_threshold
            .max(self.noise_floor * 1.5);
        if rms < stop_threshold {
            self.silence_frames += 1;
            let quiet_ms = self.silence_frames * FRAME_MS;
            if quiet_ms >= self.config.silence_ms {
                self.triggered = true;
                events.push(SilenceEvent::Silence);
            }
        } else {
            self.silence_frames = 0;
        }
    }
}

/// Alias spelling out that the detector belongs to an auto-stop request.
pub type SilenceAutoStopDetector = SilenceDetector;

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(sample_rate: u32, ms: u64, amplitude: f32) -> Vec<f32> {
        let count = (sample_rate as u64 * ms / 1_000) as usize;
        (0..count)
            .map(|index| {
                let phase = 2.0 * std::f32::consts::PI * 440.0 * index as f32 / sample_rate as f32;
                phase.sin() * amplitude
            })
            .collect()
    }

    fn speech(ms: u64) -> Vec<f32> {
        tone(SAMPLE_RATE, ms, 0.25)
    }

    fn quiet(ms: u64) -> Vec<f32> {
        vec![0.0; (SAMPLE_RATE as u64 * ms / 1_000) as usize]
    }

    fn noisy(ms: u64, amplitude: f32) -> Vec<f32> {
        // Deterministic uniform-ish noise around zero plus a DC offset.
        let count = (SAMPLE_RATE as u64 * ms / 1_000) as usize;
        let mut seed = 0x2545_f491_u32;
        (0..count)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let unit = (seed as f32 / u32::MAX as f32) * 2.0 - 1.0;
                unit * amplitude
            })
            .collect()
    }

    fn detect(config: SilenceAutoStop, chunks: &[Vec<f32>]) -> Vec<SilenceEvent> {
        let mut detector = SilenceDetector::new(config);
        let mut events = Vec::new();
        for chunk in chunks {
            events.extend(detector.feed(chunk));
        }
        events
    }

    #[test]
    fn leading_silence_never_emits_speech_or_silence() {
        let config = SilenceAutoStop::dive_defaults();
        let quiet_part = quiet(2_000);
        let events = detect(config, std::slice::from_ref(&quiet_part));
        assert!(events.is_empty());
        let mut detector = config.detector();
        assert!(detector.feed(&quiet_part).is_empty());
        assert!(!detector.is_speaking());
        assert!(!detector.speech_started());
        assert!(!detector.triggered());
    }

    #[test]
    fn speech_starts_only_after_two_loud_frames() {
        let config = SilenceAutoStop::dive_defaults();
        let mut detector = config.detector();
        let one_frame = speech(50);
        assert!(
            detector.feed(&one_frame).is_empty(),
            "one frame isn't enough"
        );
        // The second frame completes the two-frame requirement.
        assert_eq!(detector.feed(&one_frame), vec![SilenceEvent::SpeechStart]);
        assert!(detector.is_speaking());
        assert!(detector.speech_started());
        // Further speech never re-emits speech-start.
        assert!(detector.feed(&speech(500)).is_empty());
        assert!(detector.is_speaking());
    }

    #[test]
    fn a_single_loud_frame_between_quiet_frames_never_starts_speech() {
        let config = SilenceAutoStop::dive_defaults();
        let events = detect(
            config,
            &[quiet(50), speech(50), quiet(50), speech(50), quiet(50)],
        );
        assert!(events.is_empty());
    }

    #[test]
    fn silence_trips_once_after_configured_quiet_only_after_speech() {
        let config = SilenceAutoStop {
            enabled: true,
            silence_ms: 400,
            ..SilenceAutoStop::default()
        };
        let mut detector = config.detector();
        assert_eq!(detector.feed(&speech(100)), vec![SilenceEvent::SpeechStart]);
        // Quiet before speech was ignored; now 350 ms is below 400 ms.
        assert!(detector.feed(&quiet(350)).is_empty());
        assert!(!detector.triggered());
        // 50 more ms reaches 400 ms and fires exactly once.
        assert_eq!(detector.feed(&quiet(50)), vec![SilenceEvent::Silence]);
        assert!(detector.triggered());
        // Further quiet never fires again.
        assert!(detector.feed(&quiet(2_000)).is_empty());
    }

    #[test]
    fn speech_between_quiet_frames_resets_the_silence_count() {
        let config = SilenceAutoStop {
            enabled: true,
            silence_ms: 300,
            ..SilenceAutoStop::default()
        };
        let mut detector = config.detector();
        assert_eq!(detector.feed(&speech(100)), vec![SilenceEvent::SpeechStart]);
        assert!(detector.feed(&quiet(200)).is_empty());
        assert!(detector.feed(&speech(50)).is_empty());
        assert!(detector.feed(&quiet(200)).is_empty());
        assert_eq!(detector.feed(&quiet(100)), vec![SilenceEvent::Silence]);
    }

    #[test]
    fn disabled_auto_stop_emits_nothing_but_still_exposes_levels() {
        let config = SilenceAutoStop {
            enabled: false,
            ..SilenceAutoStop::dive_defaults()
        };
        let events = detect(config, &[speech(200), quiet(2_000), speech(200)]);
        assert!(events.is_empty());
        let mut detector = config.detector();
        let tone: Vec<f32> = (0..800)
            .map(|index| if index % 2 == 0 { 0.25 } else { -0.25 })
            .collect();
        detector.feed(&tone);
        assert!(detector.levels().rms > 0.0);
        assert!(!detector.speech_started());
        assert!(!detector.triggered());
    }

    #[test]
    fn dc_offset_and_noisy_floor_never_start_speech() {
        let config = SilenceAutoStop::dive_defaults();
        // A constant DC offset plus low-level room noise (RMS below thresholds).
        let mut noisy_floor = vec![0.2; 16_000];
        let noise = noisy(1_000, 0.02);
        for (sample, noise) in noisy_floor.iter_mut().zip(noise) {
            *sample += noise;
        }
        let noisy_floor = [noisy_floor.clone(), noisy_floor];
        assert!(
            detect(config, &noisy_floor).is_empty(),
            "a DC offset and steady noise floor are not speech"
        );

        // Real speech over the same floor still triggers, and the floor is
        // the clip's own noise level before speech.
        let mut detector = config.detector();
        for chunk in &noisy_floor {
            assert!(detector.feed(chunk).is_empty());
        }
        let noise_floor = detector.noise_floor();
        assert!(noise_floor > 300.0, "floor adapted toward the room noise");
        let with_dc = |mut samples: Vec<f32>| {
            for sample in &mut samples {
                *sample += 0.2;
            }
            samples
        };
        assert_eq!(
            detector.feed(&with_dc(speech(100))),
            vec![SilenceEvent::SpeechStart]
        );
        assert!(detector.feed(&with_dc(quiet(1_350))).is_empty());
        assert_eq!(
            detector.feed(&with_dc(quiet(50))),
            vec![SilenceEvent::Silence]
        );
    }

    #[test]
    fn levels_report_dc_free_rms_and_peak_in_dbfs() {
        let levels = measure_levels(&[0.2, 0.2, 0.2, 0.2]);
        assert!(levels.rms < 1e-6);
        assert!(levels.peak < 1e-6);
        assert_eq!(levels.rms_db(), -120.0);

        let levels = measure_levels(&[0.25, -0.25, 0.25, -0.25]);
        assert!((levels.rms - 0.25).abs() < 1e-6);
        assert!((levels.peak - 0.25).abs() < 1e-6);
        assert!((levels.peak_db() - (-12.0412)).abs() < 0.01);

        let mut detector = SilenceAutoStop::dive_defaults().detector();
        detector.feed(&[0.2; 800]);
        assert!(detector.levels().rms < 1e-6);
        assert_eq!(detector.levels().rms_db(), -120.0);
    }

    #[test]
    fn silence_threshold_adapts_to_noise_floor_and_tolerates_quiet_noise() {
        let config = SilenceAutoStop {
            enabled: true,
            silence_ms: 100,
            ..SilenceAutoStop::default()
        };
        let mut detector = config.detector();
        assert_eq!(detector.feed(&speech(100)), vec![SilenceEvent::SpeechStart]);
        // Low-level noise (-40 dBFS-ish) stays under the stop threshold.
        assert_eq!(
            detector.feed(&noisy(100, 0.02)),
            vec![SilenceEvent::Silence]
        );
    }

    fn alternating(amplitude: f32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|index| {
                if index % 2 == 0 {
                    amplitude
                } else {
                    -amplitude
                }
            })
            .collect()
    }

    #[test]
    fn digital_and_near_silence_detection_follow_hex_gate() {
        assert!(is_digital_silence(&[0.0; 16_000]));
        assert!(is_digital_silence(&[1.0 / 32_768.0; 16_000]));
        assert!(!is_digital_silence(&alternating(0.001, 16_000)));

        assert!(clip_has_no_speech(&[]));
        assert!(clip_has_no_speech(&[0.0; 16_000]));
        // -60 dBFS tone: quiet audio, below the -50 dBFS fixed cutoff and with
        // no relative rise above its own floor.
        assert!(clip_has_no_speech(&alternating(0.001, 16_000)));
        // A constant DC offset is not speech either.
        assert!(clip_has_no_speech(&[0.2; 16_000]));
        // A -20 dBFS tone passes outright.
        assert!(!clip_has_no_speech(&alternating(0.1, 16_000)));
        // Whisper-level (-43 dBFS) also passes the fixed cutoff.
        assert!(!clip_has_no_speech(&alternating(0.007, 16_000)));
    }

    #[test]
    fn sustained_quiet_speech_above_its_own_noise_floor_passes_the_gate() {
        // Room noise around -70 dBFS then 300 ms at -55 dBFS: below the fixed
        // -50 dBFS cutoff, but > 12 dB over the floor for >= 180 ms.
        let mut clip = alternating(0.0003, 16_000);
        clip.extend(alternating(0.0018, 4_800));
        clip.extend(alternating(0.0003, 8_000));
        assert!(!is_near_silent(&clip));
    }

    #[test]
    fn silence_auto_stop_json_uses_dive_camel_case_names() {
        let parsed: SilenceAutoStop = serde_json::from_str(
            r#"{"enabled":true,"silenceMs":900,"speechRmsThreshold":640,"silenceRmsThreshold":410}"#,
        )
        .unwrap();
        assert!(parsed.enabled);
        assert_eq!(parsed.silence_ms, 900);
        assert_eq!(parsed.speech_rms_threshold, 640.0);
        assert_eq!(parsed.silence_rms_threshold, 410.0);
        let json = serde_json::to_value(parsed).unwrap();
        assert_eq!(json["silenceMs"], 900);
        assert_eq!(json["speechRmsThreshold"], 640.0);
        assert_eq!(json["silenceRmsThreshold"], 410.0);
    }
}
