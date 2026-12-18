//! Silero voice activity detection, used to keep audio without speech away
//! from the transcription models, which tend to invent text for it.
//!
//! The detector is optional. While its file is missing it downloads in the
//! background, and every caller falls back to its level-only silence check.

use std::ops::Range;
use std::path::Path;
use std::sync::atomic::AtomicBool;
#[cfg(not(test))]
use std::sync::atomic::Ordering;
use std::sync::{Mutex, MutexGuard};

use color_eyre::eyre::Result;
use transcribe_cpp::{Backend, Model, ModelOptions, VadOptions, VadSegment, VadSession};

use crate::models::SPEECH_DETECTOR_ARTIFACT;
use crate::paths::EnginePaths;
use std::path::PathBuf;

/// Speech shorter than this is ignored. Silero's default of 250 ms drops a
/// short "Ok" or "Ciao"; 160 ms keeps those and still rejects clicks, keys
/// and room noise.
const MIN_SPEECH_MS: i32 = 160;

/// Speech probability that counts as speech. Silero's default of 0.5 misses
/// a whisper at -43 dBFS, which the level gate deliberately keeps; 0.4 hears
/// it and still rejects the silence in a recorded meeting.
pub(crate) const THRESHOLD: f64 = 0.4;

#[cfg_attr(test, allow(dead_code))]
enum State {
    Unloaded,
    Loaded(VadSession),
    Failed,
}

#[cfg_attr(test, allow(dead_code))]
static STATE: Mutex<State> = Mutex::new(State::Unloaded);
#[cfg_attr(test, allow(dead_code))]
static DOWNLOAD_STARTED: AtomicBool = AtomicBool::new(false);
#[cfg_attr(test, allow(dead_code))]
static RUN_FAILURE_LOGGED: AtomicBool = AtomicBool::new(false);

/// Models directory configured at engine startup; tests and callers can set it.
static MODELS_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Points the VAD loader at `paths.models_dir` and forgets any session loaded
/// from another directory. Preparation calls this before the first dictation.
pub fn configure(paths: &EnginePaths) {
    configure_models_dir(paths.models_dir.clone());
}

pub fn configure_models_dir(dir: PathBuf) {
    // Never hold MODELS_DIR while locking STATE: detection holds STATE and
    // reads MODELS_DIR through installed()/path(), so nested locking would
    // invert the order and deadlock.
    let changed = {
        let mut slot = MODELS_DIR.lock().unwrap_or_else(|error| error.into_inner());
        if slot.as_ref() != Some(&dir) {
            *slot = Some(dir);
            true
        } else {
            false
        }
    };
    if changed {
        DOWNLOAD_STARTED.store(false, std::sync::atomic::Ordering::Relaxed);
        let mut state = STATE.lock().unwrap_or_else(|error| error.into_inner());
        *state = State::Unloaded;
    }
}

fn models_dir() -> Option<PathBuf> {
    MODELS_DIR
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone()
        .or_else(|| EnginePaths::from_env().ok().map(|paths| paths.models_dir))
}

/// Path of the pinned Silero artifact under `models_dir`.
pub fn path_in(models_dir: &Path) -> PathBuf {
    models_dir.join(SPEECH_DETECTOR_ARTIFACT.local_name())
}

fn path() -> Option<PathBuf> {
    models_dir().map(|dir| path_in(&dir))
}

/// Whether the pinned Silero file exists at its exact size under `models_dir`.
pub fn installed_in(models_dir: &Path) -> bool {
    std::fs::metadata(path_in(models_dir))
        .is_ok_and(|metadata| metadata.len() == SPEECH_DETECTOR_ARTIFACT.bytes)
}

/// Whether the configured models directory has the Silero file.
pub fn installed() -> bool {
    path().is_some_and(|path| {
        std::fs::metadata(&path)
            .is_ok_and(|metadata| metadata.len() == SPEECH_DETECTOR_ARTIFACT.bytes)
    })
}

/// Verifies or downloads the pinned Silero artifact into `models_dir`,
/// returning its path. Uses the same resume/verify/receipt rules as speech
/// models; never replaces a verified copy.
pub fn download_to(models_dir: &Path, canceled: &AtomicBool) -> color_eyre::Result<PathBuf> {
    use crate::models::verify;
    verify::check_canceled(canceled)?;
    verify::create_private_dir_all(models_dir)?;
    let destination = path_in(models_dir);
    if destination.is_file()
        && verify::artifact_receipt_matches(&destination, &SPEECH_DETECTOR_ARTIFACT)
    {
        return Ok(destination);
    }
    if destination.is_file() {
        match verify::verify_artifact(
            &destination,
            &SPEECH_DETECTOR_ARTIFACT,
            "the speech detector",
            canceled,
        ) {
            Ok(()) => {
                verify::write_artifact_receipt(&destination, &SPEECH_DETECTOR_ARTIFACT)?;
                return Ok(destination);
            }
            Err(_) => {
                let _ = std::fs::remove_file(&destination);
            }
        }
    }
    let partial = destination.with_extension("gguf.partial");
    verify::check_canceled(canceled)?;
    crate::models::download::fetch_artifact(&SPEECH_DETECTOR_ARTIFACT, &partial, canceled, |_| {})?;
    verify::check_canceled(canceled)?;
    verify::verify_artifact(
        &partial,
        &SPEECH_DETECTOR_ARTIFACT,
        "the speech detector",
        canceled,
    )?;
    verify::sync_file(&partial)?;
    std::fs::rename(&partial, &destination)?;
    verify::sync_directory(models_dir)?;
    verify::write_artifact_receipt(&destination, &SPEECH_DETECTOR_ARTIFACT)?;
    Ok(destination)
}

/// Downloads the Silero artifact into `models_dir` unless verified.
pub fn download(models_dir: &Path, canceled: &AtomicBool) -> color_eyre::Result<PathBuf> {
    download_to(models_dir, canceled)
}

/// Ensures the Silero artifact is verified and present under `paths.models_dir`.
pub fn prepare(paths: &EnginePaths, canceled: &AtomicBool) -> color_eyre::Result<PathBuf> {
    configure(paths);
    download_to(&paths.models_dir, canceled)
}

/// Called after a speech model install/prepare: points the detector at the
/// engine's models directory and starts its background download when missing,
/// so a model install prepares Silero too without delaying activation.
pub fn after_model_install(paths: &EnginePaths) {
    configure(paths);
    if !installed() {
        start_download();
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum SpeechDetection {
    /// The detector is unavailable, so callers keep their fallback behavior.
    Unavailable,
    /// The detector ran and heard no speech inside the clip.
    Silent,
    /// The detector ran and heard speech spanning `start_sample..end_sample`.
    Speech(Range<usize>),
}

/// Runs the detector once on 16 kHz mono `samples`, distinguishing an
/// unavailable detector from silence and returning the detected speech sample
/// span when speech is present.
pub(crate) fn detect_speech(samples: &[f32]) -> SpeechDetection {
    #[cfg(test)]
    {
        if let Some(verdict) = BOUNDS_OVERRIDE.with(|current| current.get()) {
            return match verdict {
                Some((start, end)) => {
                    bounds([(start as i64, end as i64)].into_iter(), samples.len())
                        .map_or(SpeechDetection::Silent, SpeechDetection::Speech)
                }
                None => SpeechDetection::Silent,
            };
        }
        match OVERRIDE.with(|verdict| verdict.get()) {
            Some(false) => SpeechDetection::Silent,
            Some(true) | None => SpeechDetection::Unavailable,
        }
    }
    #[cfg(not(test))]
    {
        let Some(segments) = heard(samples) else {
            return SpeechDetection::Unavailable;
        };
        bounds(
            segments
                .iter()
                .map(|segment| (segment.start_sample, segment.end_sample)),
            samples.len(),
        )
        .map_or(SpeechDetection::Silent, SpeechDetection::Speech)
    }
}

/// Whether 16 kHz mono `samples` contain speech, or `None` when the detector
/// is not available and the caller should keep its current behavior.
pub(crate) fn contains_speech(samples: &[f32]) -> Option<bool> {
    #[cfg(test)]
    {
        let _ = samples;
        OVERRIDE.with(|verdict| verdict.get())
    }
    #[cfg(not(test))]
    {
        let mut state = lock_state();
        let session = loaded_session(&mut state)?;
        match has_speech(session, samples) {
            Ok(heard) => Some(heard),
            Err(error) => {
                log_run_failure(&error);
                None
            }
        }
    }
}

/// A clip whose every sample stays under this peak (about -80 dBFS, three
/// steps of 16-bit audio) is digital silence: a muted or disconnected
/// microphone. Quiet speech sits tens of decibels above it.
const DIGITAL_SILENCE_PEAK: f32 = 1.0e-4;

/// Whether 16 kHz mono `samples` are digital silence, which needs no detector
/// to rule out speech.
fn digital_silence(samples: &[f32]) -> bool {
    samples
        .iter()
        .all(|sample| sample.abs() < DIGITAL_SILENCE_PEAK)
}

/// Whether `samples` surely hold no speech: digital silence, or the detector
/// heard none. Without the detector only digital silence is ruled out.
pub(crate) fn holds_no_speech(samples: &[f32]) -> bool {
    digital_silence(samples) || contains_speech(samples) == Some(false)
}

/// Recovery never starts a download, and fails closed without a detector.
/// First and last speech sample of 16 kHz mono `samples`, or `None` when the
/// detector is not available or hears no speech. The bounds are Silero's own
/// segments, which already carry its `speech_pad_ms`.
pub(crate) fn speech_bounds(samples: &[f32]) -> Option<Range<usize>> {
    #[cfg(test)]
    {
        let _ = samples;
        None
    }
    #[cfg(not(test))]
    {
        let segments = heard(samples)?;
        bounds(
            segments
                .iter()
                .map(|segment| (segment.start_sample, segment.end_sample)),
            samples.len(),
        )
    }
}

/// The span of `segments`, each a first speech sample and the first sample
/// after it, in a clip of `len` samples; clamped to the clip.
fn bounds(segments: impl Iterator<Item = (i64, i64)>, len: usize) -> Option<Range<usize>> {
    let (mut first, mut last) = (i64::MAX, i64::MIN);
    let mut heard = false;
    for (start, end) in segments {
        heard = true;
        first = first.min(start);
        last = last.max(end);
    }
    if !heard {
        return None;
    }
    let start = usize::try_from(first.max(0)).unwrap_or(usize::MAX).min(len);
    let end = usize::try_from(last.max(0)).unwrap_or(usize::MAX).min(len);
    (start < end).then_some(start..end)
}

/// `bounds` widened by `margin` samples on each side and clamped to a clip of
/// `len` samples.
pub(crate) fn edge_bounds(len: usize, bounds: Range<usize>, margin: usize) -> Range<usize> {
    let start = bounds.start.min(len).saturating_sub(margin);
    let end = bounds.end.min(len).saturating_add(margin).min(len);
    start..end.max(start)
}

/// The detector's segments, or `None` when it is unavailable or failed.
#[cfg(not(test))]
fn heard(samples: &[f32]) -> Option<Vec<VadSegment>> {
    let mut state = lock_state();
    let session = loaded_session(&mut state)?;
    match segments(session, samples) {
        Ok(segments) => Some(segments),
        Err(error) => {
            log_run_failure(&error);
            None
        }
    }
}

#[cfg(not(test))]
fn log_run_failure(error: &color_eyre::eyre::Report) {
    if !RUN_FAILURE_LOGGED.swap(true, Ordering::Relaxed) {
        tracing::warn!(%error, "speech detection failed");
    }
}

/// Loads an installed detector in the background so the first dictation does
/// not pay for it. It never downloads: preparation at launch stays offline.
pub(crate) fn prewarm() {
    #[cfg(not(test))]
    if installed() {
        let _ = std::thread::Builder::new()
            .name("omarchy-dive-speech-detector".into())
            .spawn(|| {
                let _ = loaded_session(&mut lock_state());
            });
    }
}

#[cfg_attr(test, allow(dead_code))]
fn lock_state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|error| error.into_inner())
}

/// The loaded session, loading it on first use. A missing detector starts a
/// background download and stays unloaded, so it loads once the file lands.
#[cfg_attr(test, allow(dead_code))]
fn loaded_session(state: &mut State) -> Option<&mut VadSession> {
    if matches!(state, State::Unloaded) {
        if !installed() {
            start_download();
            return None;
        }
        *state = match path()
            .ok_or_else(|| color_eyre::eyre::eyre!("no models directory"))
            .and_then(|path| load(&path))
        {
            Ok(session) => State::Loaded(session),
            Err(error) => {
                tracing::warn!(%error, "could not load the speech detector");
                State::Failed
            }
        };
    }
    match state {
        State::Loaded(session) => Some(session),
        State::Unloaded | State::Failed => None,
    }
}

/// Starts a background download of the detector unless one is running.
/// Tests only count the request.
pub(crate) fn start_download() {
    #[cfg(test)]
    DOWNLOAD_REQUESTS.with(|requests| requests.set(requests.get() + 1));
    #[cfg(not(test))]
    start_download_once();
}

#[cfg(not(test))]
fn start_download_once() {
    if DOWNLOAD_STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("omarchy-dive-speech-detector-download".into())
        .spawn(|| {
            let Some(dir) = models_dir() else {
                DOWNLOAD_STARTED.store(false, Ordering::Relaxed);
                return;
            };
            if let Err(error) = download_to(&dir, &AtomicBool::new(false)) {
                tracing::warn!(%error, "could not download the speech detector");
                // The next dictation or chunk tries again.
                DOWNLOAD_STARTED.store(false, Ordering::Relaxed);
            }
        });
    if let Err(error) = spawned {
        DOWNLOAD_STARTED.store(false, Ordering::Relaxed);
        tracing::warn!(%error, "could not start the speech detector download thread");
    }
}

/// Loads the detector on the CPU: it loads in tens of milliseconds there,
/// while a first Metal start can take seconds and would hold up dictation.
fn load(path: &Path) -> Result<VadSession> {
    let model = Model::load_with(
        path,
        &ModelOptions {
            backend: Backend::Cpu,
            ..Default::default()
        },
    )?;
    Ok(model.vad_session()?)
}

/// Whether one full run hears speech, for the ignored tests that load the
/// real detector.
#[cfg(test)]
fn detect(session: &mut VadSession, samples: &[f32]) -> Result<bool> {
    Ok(!segments(session, samples)?.is_empty())
}

/// Samples in one Silero frame at 16 kHz (32 ms).
const FRAME_SAMPLES: usize = 512;

/// Frames scored per early block. Blocks under 16 frames run on one CPU
/// thread, which is cheaper for this little audio than waking a pool.
const EARLY_BLOCK_FRAMES: usize = 15;

/// Early blocks scored before giving up: about 1.4 s from the clip's start.
const EARLY_BLOCKS: usize = 3;

/// Shorter clips go straight to the full run; the early check saves little.
const EARLY_MIN_SAMPLES: usize = 2 * 16_000;

/// Consecutive frames at or above `THRESHOLD` that prove the full run finds a
/// segment: a run like this resets any pending silence, so the segment it
/// belongs to lasts at least 6 × 32 = 192 ms, strictly above
/// `MIN_SPEECH_MS`, and padding only widens it.
const CONFIRMING_FRAMES: usize = (MIN_SPEECH_MS as usize * 16) / FRAME_SAMPLES + 1;

/// Whether 16 kHz mono `samples` hold speech, the same answer as a full run.
/// Speech near the start of a clip is confirmed from a short prefix scored as
/// a stream, whose CPU scores equal a run's; anything else, including a feed
/// error, falls back to the full run from the clip's start.
fn has_speech(session: &mut VadSession, samples: &[f32]) -> Result<bool> {
    if confirms_speech_early(session, samples) {
        return Ok(true);
    }
    Ok(!segments(session, samples)?.is_empty())
}

fn confirms_speech_early(session: &mut VadSession, samples: &[f32]) -> bool {
    // Non-finite audio keeps the full run's error, wherever it sits.
    if samples.len() < EARLY_MIN_SAMPLES || !samples.iter().all(|sample| sample.is_finite()) {
        return false;
    }
    session.stream_reset();
    let mut streak = SpeechStreak::default();
    let mut confirmed = false;
    for block in samples
        .as_chunks::<{ EARLY_BLOCK_FRAMES * FRAME_SAMPLES }>()
        .0
        .iter()
        .take(EARLY_BLOCKS)
    {
        let Ok(result) = session.stream_feed(block) else {
            break;
        };
        if streak.extend(&result.probs) {
            confirmed = true;
            break;
        }
    }
    session.stream_reset();
    confirmed
}

/// Consecutive speech frames seen so far across a stream's probabilities.
#[derive(Default)]
struct SpeechStreak(usize);

impl SpeechStreak {
    /// Adds the next frames' probabilities; true once enough consecutive
    /// frames reach the threshold.
    fn extend(&mut self, probs: &[f32]) -> bool {
        for &prob in probs {
            if f64::from(prob) >= THRESHOLD {
                self.0 += 1;
                if self.0 >= CONFIRMING_FRAMES {
                    return true;
                }
            } else {
                self.0 = 0;
            }
        }
        false
    }
}

fn segments(session: &mut VadSession, samples: &[f32]) -> Result<Vec<VadSegment>> {
    let options = VadOptions {
        threshold: THRESHOLD,
        min_speech_ms: MIN_SPEECH_MS,
        ..VadOptions::default()
    };
    Ok(session.run(samples, &options)?.segments)
}

#[cfg(test)]
thread_local! {
    static OVERRIDE: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
    static BOUNDS_OVERRIDE: std::cell::Cell<Option<Option<(usize, usize)>>> =
        const { std::cell::Cell::new(None) };
    static DOWNLOAD_REQUESTS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// How many detector downloads this thread requested.
#[cfg(test)]
pub(crate) fn download_requests_for_test() -> usize {
    DOWNLOAD_REQUESTS.with(std::cell::Cell::get)
}

/// Makes `contains_speech` answer `verdict` on this thread until the guard
/// drops. Tests never load the real detector.
#[cfg(test)]
pub(crate) fn override_for_test(verdict: Option<bool>) -> OverrideGuard {
    OverrideGuard(OVERRIDE.with(|current| current.replace(verdict)))
}

#[cfg(test)]
pub(crate) struct OverrideGuard(Option<bool>);

#[cfg(test)]
impl Drop for OverrideGuard {
    fn drop(&mut self) {
        OVERRIDE.with(|current| current.set(self.0));
    }
}

/// Makes `detect_speech` return `bounds` (`Some(range)` for speech or `None`
/// for silence) on this thread until the guard drops.
#[cfg(test)]
pub(crate) fn override_bounds_for_test(bounds: Option<Range<usize>>) -> BoundsOverrideGuard {
    let encoded = Some(bounds.map(|range| (range.start, range.end)));
    BoundsOverrideGuard(BOUNDS_OVERRIDE.with(|current| current.replace(encoded)))
}

#[cfg(test)]
pub(crate) struct BoundsOverrideGuard(Option<Option<(usize, usize)>>);

#[cfg(test)]
impl Drop for BoundsOverrideGuard {
    fn drop(&mut self) {
        BOUNDS_OVERRIDE.with(|current| current.set(self.0));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    static CONFIG_TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn the_pinned_artifact_path_and_installed_check() {
        let _test_lock = CONFIG_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let dir =
            std::env::temp_dir().join(format!("omarchy-dive-vad-path-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(
            path_in(&dir).file_name().unwrap().to_str(),
            Some("silero-vad-v6.2-F32.gguf")
        );
        assert!(!installed_in(&dir));
        let file = std::fs::File::create(path_in(&dir)).unwrap();
        file.set_len(SPEECH_DETECTOR_ARTIFACT.bytes).unwrap();
        assert!(installed_in(&dir));
        configure_models_dir(dir.clone());
        assert!(installed());
        let _ = std::fs::remove_dir_all(&dir);
        configure_models_dir(std::env::temp_dir());
    }

    #[test]
    fn configuring_models_dir_while_detection_holds_state_does_not_deadlock() {
        let _test_lock = CONFIG_TEST_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let dir =
            std::env::temp_dir().join(format!("omarchy-dive-vad-lock-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        DOWNLOAD_STARTED.store(true, std::sync::atomic::Ordering::Relaxed);

        let held = lock_state();
        let (done_tx, done_rx) = mpsc::channel();
        let configure_dir = dir.clone();
        let configure = std::thread::spawn(move || {
            configure_models_dir(configure_dir);
            let _ = done_tx.send(());
        });
        // Let configure take MODELS_DIR and then wait on the held STATE.
        std::thread::sleep(Duration::from_millis(50));
        let (check_tx, check_rx) = mpsc::channel();
        let check = std::thread::spawn(move || {
            let _ = installed();
            let _ = models_dir();
            let _ = check_tx.send(());
        });
        check_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("configure_models_dir and detection deadlocked");
        drop(held);
        done_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("configure_models_dir did not finish");
        configure.join().unwrap();
        check.join().unwrap();
        assert!(
            !DOWNLOAD_STARTED.load(std::sync::atomic::Ordering::Relaxed),
            "changing the directory resets the download-start latch"
        );
        assert!(matches!(*lock_state(), State::Unloaded));
        let _ = std::fs::remove_dir_all(&dir);
        configure_models_dir(std::env::temp_dir());
    }

    #[test]
    fn override_decides_and_restores() {
        {
            let _guard = override_for_test(Some(false));
            assert_eq!(contains_speech(&[0.0; 16_000]), Some(false));
        }
        assert_eq!(contains_speech(&[0.0; 16_000]), None);
    }

    #[test]
    fn digital_silence_holds_no_speech_without_the_detector() {
        let _unavailable = override_for_test(None);
        assert!(holds_no_speech(&[0.0; 16_000]), "a muted microphone");
        let mut one_step = [0.0; 16_000];
        one_step[8_000] = 1.0 / 32_767.0;
        assert!(holds_no_speech(&one_step), "one step of 16-bit noise");
        // A whisper around -60 dBFS is quiet audio, never digital silence.
        assert!(!holds_no_speech(&[0.001; 16_000]));
        let _speech = override_for_test(Some(true));
        assert!(holds_no_speech(&[0.0; 16_000]), "the level decides first");
        let _silent = override_for_test(Some(false));
        assert!(holds_no_speech(&[0.25; 16_000]), "the detector heard none");
    }

    #[test]
    fn detected_segments_bound_the_speech_inside_the_clip() {
        assert_eq!(
            bounds([(1_000, 4_000), (9_000, 12_000)].into_iter(), 16_000),
            Some(1_000..12_000)
        );
        assert_eq!(
            bounds([(12_000, 16_000)].into_iter(), 16_000),
            Some(12_000..16_000)
        );
        assert_eq!(
            bounds([(12_000, 20_000)].into_iter(), 16_000),
            Some(12_000..16_000),
            "a segment past the clip is clamped to it"
        );
        assert_eq!(bounds([].into_iter(), 16_000), None);
        assert_eq!(
            bounds([(16_000, 18_000)].into_iter(), 16_000),
            None,
            "speech past the clip leaves nothing to keep"
        );
    }

    #[test]
    fn a_margin_around_the_speech_clamps_to_the_clip() {
        // 1 s of speech inside 3 s, with the 500 ms margin a Whisper run uses.
        assert_eq!(edge_bounds(48_000, 16_000..32_000, 8_000), 8_000..40_000);
        assert_eq!(
            edge_bounds(48_000, 2_000..4_000, 8_000),
            0..12_000,
            "the leading margin stops at the clip's start"
        );
        assert_eq!(
            edge_bounds(48_000, 44_000..47_000, 8_000),
            36_000..48_000,
            "the trailing margin stops at the clip's end"
        );
        assert_eq!(
            edge_bounds(48_000, 40_000..80_000, 8_000),
            32_000..48_000,
            "bounds past the end still clamp"
        );
    }

    #[test]
    fn speech_is_confirmed_only_by_a_long_enough_streak() {
        assert_eq!(
            CONFIRMING_FRAMES, 6,
            "192 ms, the first length above 160 ms"
        );

        let mut streak = SpeechStreak::default();
        assert!(!streak.extend(&[0.9; 5]), "160 ms is not above the minimum");
        assert!(
            streak.extend(&[0.4]),
            "the threshold itself counts as speech"
        );

        let mut broken = SpeechStreak::default();
        assert!(!broken.extend(&[0.9, 0.9, 0.9, 0.39, 0.9, 0.9, 0.9, 0.9, 0.9]));
        assert!(broken.extend(&[0.9]), "a streak carries across blocks");
    }

    #[test]
    fn a_corrupt_detector_file_is_not_loaded() {
        let path = std::env::temp_dir().join(format!(
            "omarchy-dive-corrupt-speech-detector-{}.gguf",
            std::process::id()
        ));
        std::fs::write(&path, b"not a gguf file").unwrap();
        let loaded = load(&path);
        std::fs::remove_file(&path).unwrap();
        assert!(loaded.is_err());
    }

    #[test]
    #[ignore = "requires HEX_VAD_MODEL (Silero VAD GGUF)"]
    fn real_detector_rejects_silence_and_noise() {
        let mut session = load(Path::new(&std::env::var("HEX_VAD_MODEL").unwrap())).unwrap();
        assert!(!detect(&mut session, &[0.0; 32_000]).unwrap());
        // -60 dBFS white noise from a fixed linear congruential generator.
        let mut seed = 0x2545_f491_u32;
        let noise: Vec<f32> = (0..32_000)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed as f32 / u32::MAX as f32 * 2.0 - 1.0) * 0.001 * 3f32.sqrt()
            })
            .collect();
        assert!(!detect(&mut session, &noise).unwrap());
    }

    fn clip(variable: &str) -> Vec<f32> {
        let mut reader = hound::WavReader::open(std::env::var(variable).unwrap()).unwrap();
        assert_eq!(reader.spec().sample_rate, 16_000);
        reader.samples::<f32>().map(Result::unwrap).collect()
    }

    #[test]
    #[ignore = "requires HEX_VAD_MODEL and HEX_VAD_SPEECH_WAV (16 kHz mono float speech)"]
    fn real_detector_hears_speech() {
        let mut session = load(Path::new(&std::env::var("HEX_VAD_MODEL").unwrap())).unwrap();
        assert!(detect(&mut session, &clip("HEX_VAD_SPEECH_WAV")).unwrap());
    }

    #[test]
    #[ignore = "requires HEX_VAD_MODEL, HEX_VAD_SPEECH_WAV and HEX_VAD_WHISPER_WAV"]
    fn real_detector_early_check_agrees_with_a_full_run() {
        let mut session = load(Path::new(&std::env::var("HEX_VAD_MODEL").unwrap())).unwrap();
        let mut clips = vec![
            vec![0.0; 5 * 16_000],
            clip("HEX_VAD_SPEECH_WAV"),
            clip("HEX_VAD_WHISPER_WAV"),
        ];
        for index in 1..clips.len() {
            let mut late = vec![0.0; 2 * 16_000];
            late.extend_from_slice(&clips[index]);
            clips.push(late);
        }
        for samples in &clips {
            // Twice each, so a stream left behind would show on the next clip.
            for _ in 0..2 {
                assert_eq!(
                    has_speech(&mut session, samples).unwrap(),
                    detect(&mut session, samples).unwrap()
                );
            }
        }
    }

    #[test]
    #[ignore = "requires HEX_VAD_MODEL and HEX_VAD_WHISPER_WAV (16 kHz mono float whisper at about -43 dBFS)"]
    fn real_detector_hears_quiet_whispers() {
        let mut session = load(Path::new(&std::env::var("HEX_VAD_MODEL").unwrap())).unwrap();
        assert!(detect(&mut session, &clip("HEX_VAD_WHISPER_WAV")).unwrap());
    }
}
