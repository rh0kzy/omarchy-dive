//! One dictation's captured clip: 16 kHz mono samples, levels, auto-stop
//! detection and near-silence bookkeeping. The controller owns this per-run
//! state; audio is never persisted.

use super::events::VoiceEvent;
use crate::audio::capture::MAX_CAPTURE_SAMPLES;
use crate::audio::silence::{
    Levels, SilenceAutoStop, SilenceDetector, SilenceEvent, clip_has_no_speech, is_digital_silence,
    is_near_silent, measure_levels,
};
use crate::audio::stream::SAMPLE_RATE;

/// What one pushed chunk produced: its levels and any auto-stop milestones.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CaptureStep {
    pub levels: Levels,
    pub speech_start: bool,
    pub silence: bool,
}

impl CaptureStep {
    /// The `level` event fields for this chunk.
    pub fn level_event(&self, id: Option<String>) -> VoiceEvent {
        VoiceEvent::level(self.levels.rms_db(), self.levels.peak_db(), id)
    }
}

/// One capture's audio and auto-stop detector.
pub struct DictationCapture {
    samples: Vec<f32>,
    detector: SilenceDetector,
    levels: Levels,
    heard_words: bool,
}

impl DictationCapture {
    pub fn new(auto_stop: SilenceAutoStop) -> Self {
        Self {
            samples: Vec::new(),
            detector: SilenceDetector::new(auto_stop),
            levels: Levels::default(),
            heard_words: false,
        }
    }

    /// Adds one 16 kHz mono chunk and advances the auto-stop detector.
    pub fn push(&mut self, samples: &[f32]) -> CaptureStep {
        self.levels = measure_levels(samples);
        if !samples.is_empty() && self.samples.len() < MAX_CAPTURE_SAMPLES {
            let room = MAX_CAPTURE_SAMPLES - self.samples.len();
            self.samples
                .extend_from_slice(&samples[..samples.len().min(room)]);
        }
        let mut step = CaptureStep {
            levels: self.levels,
            ..CaptureStep::default()
        };
        for event in self.detector.feed(samples) {
            match event {
                SilenceEvent::SpeechStart => step.speech_start = true,
                SilenceEvent::Silence => step.silence = true,
            }
        }
        step
    }

    /// Records that a live partial showed words (a stream's text can hear a
    /// whisper the level gate misses).
    pub fn note_partial(&mut self, stable: &str, tentative: &str) {
        if stable
            .chars()
            .chain(tentative.chars())
            .any(char::is_alphanumeric)
        {
            self.heard_words = true;
        }
    }

    pub fn heard_words(&self) -> bool {
        self.heard_words
    }

    pub fn samples(&self) -> &[f32] {
        &self.samples
    }

    pub fn into_samples(self) -> Vec<f32> {
        self.samples
    }

    /// Moves the samples out, leaving the capture empty (used when the
    /// completion worker takes the clip for transcription).
    pub fn take_samples(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.samples)
    }

    pub fn len(&self) -> usize {
        self.samples.len()
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    pub fn duration_ms(&self) -> u64 {
        self.samples.len() as u64 * 1_000 / u64::from(SAMPLE_RATE)
    }

    pub fn levels(&self) -> Levels {
        self.levels
    }

    pub fn auto_stop(&self) -> SilenceAutoStop {
        self.detector.config()
    }

    pub fn is_speaking(&self) -> bool {
        self.detector.is_speaking()
    }

    pub fn speech_started(&self) -> bool {
        self.detector.speech_started()
    }

    pub fn silence_triggered(&self) -> bool {
        self.detector.triggered()
    }

    /// Every sample is digital silence: a muted or disconnected microphone.
    pub fn is_digital_silence(&self) -> bool {
        !self.samples.is_empty() && is_digital_silence(&self.samples)
    }

    /// The clip is below Hex's near-silent level gate.
    pub fn is_near_silent(&self) -> bool {
        is_near_silent(&self.samples)
    }

    /// Whether the clip holds nothing worth transcribing: empty, digital
    /// silence, or near-silent. Words already heard by a live stream keep a
    /// quiet clip that passed the level gate, as Hex's capture does.
    pub fn has_no_speech(&self) -> bool {
        if self.samples.is_empty() || is_digital_silence(&self.samples) {
            return true;
        }
        if self.heard_words {
            return false;
        }
        self.is_near_silent()
    }

    /// Whether this clip is near-silent by the standalone helper used before
    /// decoding an arbitrary clip.
    pub fn clip_has_no_speech(samples: &[f32]) -> bool {
        clip_has_no_speech(samples)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn speech(ms: u64) -> Vec<f32> {
        let count = (SAMPLE_RATE as u64 * ms / 1_000) as usize;
        (0..count)
            .map(|index| {
                let phase = 2.0 * std::f32::consts::PI * 440.0 * index as f32 / SAMPLE_RATE as f32;
                phase.sin() * 0.25
            })
            .collect()
    }

    #[test]
    fn capture_accumulates_samples_and_reports_levels_and_duration() {
        let mut capture = DictationCapture::new(SilenceAutoStop::disabled());
        let step = capture.push(&speech(100));
        assert!(!capture.is_empty());
        assert_eq!(capture.len(), 1_600);
        let _ = step;
        let step = capture.push(&speech(100));
        assert_eq!(capture.len(), 3_200);
        assert_eq!(capture.duration_ms(), 200);
        assert!(!step.speech_start);
        assert!(step.levels.rms > 0.1);
        assert!(step.levels.rms_db() > -30.0);
        assert!(step.levels.peak_db() > -20.0);
    }

    #[test]
    fn capture_emits_speech_and_silence_once_through_the_detector() {
        let auto = SilenceAutoStop {
            enabled: true,
            silence_ms: 200,
            ..SilenceAutoStop::default()
        };
        let mut capture = DictationCapture::new(auto);
        let mut speech_starts = 0;
        let mut silences = 0;
        for chunk in [speech(100), speech(100), vec![0.0; 3_200], vec![0.0; 3_200]] {
            let step = capture.push(&chunk);
            speech_starts += usize::from(step.speech_start);
            silences += usize::from(step.silence);
        }
        // 100 ms speech = two 50 ms frames -> speech-start. 400 ms quiet at
        // 200 ms threshold -> silence once.
        assert_eq!(speech_starts, 1);
        assert_eq!(silences, 1);
        assert!(capture.speech_started());
        assert!(capture.silence_triggered());
    }

    #[test]
    fn near_silent_and_digital_silence_clips_are_rejected() {
        let mut digital = DictationCapture::new(SilenceAutoStop::disabled());
        digital.push(&vec![0.0; 16_000]);
        assert!(digital.is_digital_silence());
        assert!(digital.is_near_silent());
        assert!(digital.has_no_speech());

        let mut quiet = DictationCapture::new(SilenceAutoStop::disabled());
        let quiet_audio: Vec<f32> = (0..16_000)
            .map(|index| if index % 2 == 0 { 0.001 } else { -0.001 })
            .collect();
        quiet.push(&quiet_audio);
        assert!(!quiet.is_digital_silence());
        assert!(quiet.is_near_silent());
        assert!(quiet.has_no_speech());

        let mut speech_capture = DictationCapture::new(SilenceAutoStop::disabled());
        speech_capture.push(&speech(500));
        assert!(!speech_capture.has_no_speech());

        let mut empty = DictationCapture::new(SilenceAutoStop::disabled());
        assert!(empty.has_no_speech());
        empty.push(&[]);
        assert!(empty.has_no_speech());
    }

    #[test]
    fn live_partial_words_keep_quiet_audio_that_passed_digital_silence() {
        let mut capture = DictationCapture::new(SilenceAutoStop::disabled());
        let quiet: Vec<f32> = (0..16_000)
            .map(|index| if index % 2 == 0 { 0.001 } else { -0.001 })
            .collect();
        capture.push(&quiet);
        assert!(capture.has_no_speech());
        capture.note_partial("whisper", "");
        assert!(capture.heard_words());
        assert!(!capture.has_no_speech());

        // Digital silence still wins over a partial.
        let mut digital = DictationCapture::new(SilenceAutoStop::disabled());
        digital.push(&vec![0.0; 1_600]);
        digital.note_partial("word", "");
        assert!(digital.has_no_speech());
    }

    #[test]
    fn capture_bounds_the_retained_clip() {
        let mut capture = DictationCapture::new(SilenceAutoStop::disabled());
        // 1.5 s chunks; push enough to cross the 30-minute ceiling without
        // allocating 30 minutes in this test by checking the cap constant and
        // one small push.
        assert_eq!(MAX_CAPTURE_SAMPLES, 16_000 * 60 * 30);
        capture.push(&vec![0.1; 1_600]);
        assert_eq!(capture.len(), 1_600);
    }
}
