//! The local GGUF transcriber: one `transcribe.cpp` model, a `transcribe-cpp`
//! session owner, device selection with CPU fallback and GPU health memory.
//! Adapted from Hex `src/transcription/local_transcriber.rs` (MIT, Copyright
//! 2026 Christopher Langton).

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use color_eyre::eyre::{Result, WrapErr, eyre};
use transcribe_cpp::{Backend, Model, ModelOptions, RunOptions, TimestampKind};

use crate::config::{TranscriptionDevice, TranscriptionSelection};
use crate::models::{ModelDefinition, TranscriptionModelId};
use crate::paths::EnginePaths;
use crate::transcription::gguf_session::{OfflineGgufSession, output_truncated};
use crate::transcription::gpu_health;
use crate::transcription::{
    SpeechBackend, pad_gguf_samples, requires_closing_mark, trailing_silence_samples,
};

/// A word or segment's start and end (ms from the clip's start) and text.
pub type TimedSpan = (i64, i64, String);

pub struct LocalTranscriber {
    session: OfflineGgufSession,
    selection: TranscriptionSelection,
    paths: EnginePaths,
    options: RunOptions,
    device_label: String,
    /// Where it runs, for status and settings.
    backend: SpeechBackend,
    max_audio_samples: Option<usize>,
    /// The finest timestamps the model gives.
    finest_timestamps: TimestampKind,
    /// The GPU it runs on; `None` on the CPU.
    gpu: Option<transcribe_cpp::Device>,
    /// The device setting it loaded for.
    preference: TranscriptionDevice,
    /// A warm run of [`PREWARM_SAMPLES`] once loaded, in milliseconds.
    warm_ms: u128,
    /// The GPU out-of-memory fallback it took mid-run.
    out_of_memory: Option<gpu_health::Failure>,
}

/// 1.5 s of silence: what loading runs to warm a model and time it.
const PREWARM_SAMPLES: usize = 24_000;
/// An integrated GPU slower than this on a warm 1.5 s run may lose to the CPU.
const SLOW_WARM_MS: u128 = 300;
/// 8 s of silence: what Auto times the GPU and CPU on before it picks the CPU.
const COMPARE_SAMPLES: usize = 8 * 16_000;

/// Registers transcribe.cpp's backends once per process and returns the
/// backend models load on. A CPU-only request registers the CPU alone.
pub fn init_backends(device: TranscriptionDevice) -> Result<Backend> {
    static BACKEND: OnceLock<Backend> = OnceLock::new();
    if let Some(backend) = BACKEND.get() {
        return Ok(*backend);
    }
    transcribe_cpp::init_logging();
    if device == TranscriptionDevice::Cpu {
        transcribe_cpp::init_backends_with(
            None::<&Path>,
            transcribe_cpp::BackendMask::for_backend(Backend::Cpu),
        )
        .wrap_err("could not initialize the CPU transcription backend")?;
        return Ok(*BACKEND.get_or_init(|| Backend::Cpu));
    }
    transcribe_cpp::init_backends_default()
        .wrap_err("could not initialize transcription backends")?;
    // Enumerating the devices makes sure every backend started now.
    drop(transcribe_cpp::devices());
    Ok(*BACKEND.get_or_init(|| Backend::Auto))
}

pub fn devices() -> Result<Vec<String>> {
    init_backends(TranscriptionDevice::Auto)?;
    Ok(transcribe_cpp::devices()
        .into_iter()
        .map(|device| {
            format!(
                "{}\t{}\t{} MB\t{}",
                device
                    .index
                    .map_or_else(|| "-".into(), |index| index.to_string()),
                device.kind,
                device.memory_total / (1024 * 1024),
                if device.description.is_empty() {
                    device.name
                } else {
                    device.description
                }
            )
        })
        .collect())
}

pub fn transcribe_wav_with_selection(
    paths: &EnginePaths,
    path: &Path,
    selection: &TranscriptionSelection,
    device: TranscriptionDevice,
) -> Result<String> {
    let samples = read_wav_for_parakeet(path)?;
    LocalTranscriber::load(paths, selection, device, &AtomicBool::new(false))?.transcribe(&samples)
}

pub fn read_wav_for_parakeet(path: &Path) -> Result<Vec<f32>> {
    let file =
        std::fs::File::open(path).wrap_err_with(|| format!("could not open {}", path.display()))?;
    read_wav(std::io::BufReader::new(file))
}

fn read_wav(reader: impl std::io::Read + std::io::Seek) -> Result<Vec<f32>> {
    let mut reader = hound::WavReader::new(reader)?;
    let spec = reader.spec();
    let channels = usize::from(spec.channels);
    if channels == 0 {
        return Err(eyre!("the WAV file has no channels"));
    }
    let samples = match spec.sample_format {
        hound::SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<std::result::Result<Vec<_>, _>>()?,
        hound::SampleFormat::Int => {
            let bits = spec.bits_per_sample;
            if !(1..=32).contains(&bits) {
                return Err(eyre!("unsupported WAV bit depth: {bits}"));
            }
            let scale = 2_f64.powi(i32::from(bits) - 1);
            reader
                .samples::<i32>()
                .map(|sample| sample.map(|sample| (f64::from(sample) / scale) as f32))
                .collect::<std::result::Result<Vec<_>, _>>()?
        }
    };
    let mono = samples
        .chunks(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect::<Vec<_>>();
    let mut samples = crate::dictation::try_resample_for_parakeet(&mono, spec.sample_rate)
        .map_err(|error| eyre!("unsupported WAV sample rate {}: {error}", spec.sample_rate))?;
    crate::dictation::pad_for_parakeet(&mut samples);
    Ok(samples)
}

impl LocalTranscriber {
    /// Loads and prewarms `selection` on `device` using the model files under
    /// `paths`. A GPU load or prewarm that fails retries on the CPU; a driver
    /// failure is remembered through [`gpu_health`].
    pub fn load(
        paths: &EnginePaths,
        selection: &TranscriptionSelection,
        device: TranscriptionDevice,
        canceled: &AtomicBool,
    ) -> Result<Self> {
        let loaded = Self::load_where(paths, selection, device, canceled)?;
        gpu_health::set_auto_on_cpu(
            loaded.preference == TranscriptionDevice::Auto && loaded.gpu.is_none(),
        );
        Ok(loaded)
    }

    fn load_where(
        paths: &EnginePaths,
        selection: &TranscriptionSelection,
        preference: TranscriptionDevice,
        canceled: &AtomicBool,
    ) -> Result<Self> {
        check_canceled(canceled)?;
        let backend = init_backends(preference)?;
        if backend == Backend::Cpu || preference == TranscriptionDevice::Cpu {
            return Self::load_on(paths, selection, Backend::Cpu, None, preference, canceled);
        }
        let gpus = gpu_health::gpus();
        let (backend, target) = if preference == TranscriptionDevice::Gpu
            || !gpus.iter().any(gpu_health::failed)
        {
            (Backend::Auto, None)
        } else {
            let healthy = gpus
                .iter()
                .find(|gpu| !gpu_health::failed(gpu) && gpu_health::backend(gpu).is_some());
            match healthy.and_then(|gpu| Some((gpu_health::backend(gpu)?, gpu.clone()))) {
                Some((backend, gpu)) => (backend, Some(gpu)),
                None => {
                    tracing::info!(
                        "this GPU failed or ran slower than the CPU before, under its current driver; transcribing on the CPU"
                    );
                    return Self::load_on(
                        paths,
                        selection,
                        Backend::Cpu,
                        None,
                        preference,
                        canceled,
                    );
                }
            }
        };
        let expected = target.clone().or_else(|| gpus.into_iter().next());
        match Self::load_on(paths, selection, backend, target, preference, canceled) {
            Ok(loaded) => {
                if preference == TranscriptionDevice::Gpu
                    && let Some(gpu) = &loaded.gpu
                {
                    gpu_health::forget(gpu);
                }
                if preference == TranscriptionDevice::Auto && loaded.slow_igpu() {
                    check_canceled(canceled)?;
                    return Ok(loaded.or_faster_cpu(canceled));
                }
                Ok(loaded)
            }
            Err(error) => {
                check_canceled(canceled)?;
                tracing::warn!(
                    error = format!("{error:#}"),
                    "could not load the transcription model on the GPU; loading it on the CPU"
                );
                let loaded =
                    Self::load_on(paths, selection, Backend::Cpu, None, preference, canceled)?;
                if let Some(gpu) = &expected {
                    if gpu_health::out_of_memory(&error) {
                        tracing::info!(
                            "the GPU ran out of memory; not remembering it as failed, Auto tries it again next load"
                        );
                    } else {
                        gpu_health::record(gpu, &format!("{error:#}"));
                    }
                }
                Ok(loaded)
            }
        }
    }

    fn load_on(
        paths: &EnginePaths,
        selection: &TranscriptionSelection,
        backend: Backend,
        target: Option<transcribe_cpp::Device>,
        preference: TranscriptionDevice,
        canceled: &AtomicBool,
    ) -> Result<Self> {
        check_canceled(canceled)?;
        let definition = crate::transcription::validate_selection(paths, selection)?;
        let path = resolve_model_path(paths, &definition, selection, canceled)?;
        check_canceled(canceled)?;
        let model = Model::load_with(
            &path,
            &ModelOptions {
                backend,
                device: target,
                ..Default::default()
            },
        )
        .wrap_err_with(|| format!("could not load transcription model from {}", path.display()))?;
        check_canceled(canceled)?;
        let device = model.device()?;
        let variant = model.variant();
        let architecture = model.arch();
        let capabilities = model.capabilities()?;
        let language = crate::transcription::gguf_session::validate_gguf_artifact(
            &path,
            &definition,
            &architecture,
            &variant,
            selection,
            capabilities.supports_language_detect,
        )?;
        let options = RunOptions {
            timestamps: if capabilities.max_timestamp_kind == TimestampKind::None {
                TimestampKind::None
            } else {
                TimestampKind::Segment
            },
            language,
            ..Default::default()
        };
        let device_label = format!("{} ({})", device.description, device.kind);
        let backend_info = SpeechBackend {
            kind: device.kind.clone(),
            device: device.description.clone(),
            crash_fallback: gpu_health::crash_fallback(),
        };
        tracing::info!(
            backend = device.kind,
            device = device.description,
            key = gpu_health::device_key(&device),
            driver = gpu_health::driver(),
            variant,
            "loaded local transcription model"
        );
        let session = OfflineGgufSession::new(model)?;
        let mut transcriber = Self {
            session,
            selection: selection.clone(),
            paths: paths.clone(),
            options,
            device_label,
            backend: backend_info,
            max_audio_samples: crate::transcription::max_audio_chunk_samples(
                &architecture,
                capabilities.max_audio_ms,
            ),
            finest_timestamps: match capabilities.max_timestamp_kind {
                TimestampKind::Word | TimestampKind::Token => TimestampKind::Word,
                kind => kind,
            },
            gpu: matches!(
                device.device_type,
                transcribe_cpp::DeviceType::Gpu | transcribe_cpp::DeviceType::Igpu
            )
            .then(|| device.clone()),
            preference,
            warm_ms: 0,
            out_of_memory: None,
        };
        check_canceled(canceled)?;
        let started = Instant::now();
        transcriber.warm_on_silence()?;
        tracing::info!(
            prewarm_ms = started.elapsed().as_millis(),
            "prewarmed local transcription model"
        );
        check_canceled(canceled)?;
        transcriber
            .session
            .probe_stream(&transcriber.options, &path);
        check_canceled(canceled)?;
        let started = Instant::now();
        transcriber.warm_on_silence()?;
        transcriber.warm_ms = started.elapsed().as_millis();
        Ok(transcriber)
    }

    fn warm_on_silence(&mut self) -> Result<()> {
        self.warm_on_silence_for(PREWARM_SAMPLES)
    }

    fn warm_on_silence_for(&mut self, samples: usize) -> Result<()> {
        let run = |this: &mut Self| {
            this.session
                .warm(&vec![0.0; samples], &this.options)
                .map(drop)
                .wrap_err("transcription failed")
        };
        let result = match run(self) {
            Err(error) if self.gpu_failed(&error) => self.recover_on_cpu(&error),
            result => result,
        };
        match result {
            Err(error) if output_truncated(&error) => {
                tracing::info!(
                    error = format!("{error:#}"),
                    "the warm-up run on silence hit the output limit; the model is warm"
                );
                Ok(())
            }
            result => result,
        }
    }

    pub(crate) fn stream_options(&self) -> Option<&transcribe_cpp::StreamOptions> {
        self.session.stream_options()
    }

    /// The stream options available on this device, when the model family
    /// can stream. `transcribe-cpp`'s `Stream` borrows its `Session`, so
    /// callers feed a live stream through [`Self::with_stream`] rather than
    /// holding a returned stream handle.
    pub fn stream(&self) -> Option<&transcribe_cpp::StreamOptions> {
        self.stream_options()
    }

    /// Whether this model's family can stream on some device.
    pub(crate) fn supports_streaming(&self) -> bool {
        self.session.supports_streaming()
    }

    /// Re-probes the live stream when the tuning changed.
    pub(crate) fn refresh_stream(&mut self) {
        self.session.refresh_stream(&self.options);
    }

    pub(crate) fn stream_trailing_silence(&self) -> usize {
        trailing_silence_samples(Some(self.model_id()))
    }

    pub(crate) fn stream_requires_closing_mark(&self) -> bool {
        requires_closing_mark(Some(self.model_id()))
    }

    pub(crate) fn streams_buffered_parakeet(&mut self) -> bool {
        self.session.streams_buffered_parakeet()
    }

    /// The model this transcriber was loaded for.
    pub fn model_id(&self) -> TranscriptionModelId {
        self.selection.model
    }

    /// The selection this model was loaded for.
    pub fn selection(&self) -> &TranscriptionSelection {
        &self.selection
    }

    pub fn matches_selection(&self, selection: &TranscriptionSelection) -> bool {
        &self.selection == selection
    }

    pub(crate) fn gguf_selection(&self) -> Option<&TranscriptionSelection> {
        Some(&self.selection)
    }

    pub fn paths(&self) -> &EnginePaths {
        &self.paths
    }

    pub fn device_preference(&self) -> TranscriptionDevice {
        self.preference
    }

    pub(crate) fn with_stream<R>(
        &mut self,
        stream_options: &transcribe_cpp::StreamOptions,
        cancel: &transcribe_cpp::CancelToken,
        drive: impl FnOnce(&mut transcribe_cpp::Stream<'_>) -> R,
    ) -> transcribe_cpp::Result<R> {
        self.session
            .with_stream(&self.options, stream_options, cancel, drive)
    }

    /// Runs `work` with `screen_terms` as this session's capture terms,
    /// restoring the previous terms afterwards. Vocabulary biases/prompts
    /// built during `work` include the screen terms.
    pub(crate) fn with_screen_terms<R>(
        &mut self,
        screen_terms: &[String],
        work: impl FnOnce(&mut Self) -> R,
    ) -> R {
        let previous = self.session.replace_screen_terms(screen_terms.to_vec());
        let result = work(self);
        self.session.replace_screen_terms(previous);
        result
    }

    pub(crate) fn out_of_memory(&self) -> Option<&gpu_health::Failure> {
        self.out_of_memory.as_ref()
    }

    /// Brings an idle model's weights back before audio arrives.
    pub fn prewarm(&mut self) -> Result<()> {
        let discrete_gpu = self
            .gpu
            .as_ref()
            .is_some_and(|gpu| matches!(gpu.device_type, transcribe_cpp::DeviceType::Gpu));
        if self.session.ran_recently(discrete_gpu) {
            return Ok(());
        }
        let started = Instant::now();
        self.warm_on_silence()
            .wrap_err("could not prewarm transcription model")?;
        tracing::info!(
            prewarm_ms = started.elapsed().as_millis(),
            "prewarmed idle local transcription model"
        );
        Ok(())
    }

    /// Transcribes a complete 16 kHz clip, padded as a dictation's clip is:
    /// the minimum duration, then Unified English's trailing silence.
    pub fn transcribe_clip(&mut self, mut samples: Vec<f32>) -> Result<String> {
        pad_gguf_samples(&mut samples, Some(self.model_id()));
        self.transcribe(&samples)
    }

    /// [`Self::transcribe_clip`] with the model's own segment and word times.
    pub fn transcribe_timed(
        &mut self,
        mut samples: Vec<f32>,
    ) -> Result<crate::transcription::Transcript> {
        pad_gguf_samples(&mut samples, Some(self.model_id()));
        let options = RunOptions {
            timestamps: self.finest_timestamps,
            ..self.options.clone()
        };
        match self
            .session
            .transcribe_chunked_timed(&samples, &options, self.max_audio_samples)
        {
            Err(error) if self.gpu_failed(&error) => {
                self.recover_on_cpu(&error)?;
                self.session
                    .transcribe_chunked_timed(&samples, &options, self.max_audio_samples)
            }
            result => result,
        }
    }

    /// The finest native timings this model gives.
    pub fn timestamps(&self) -> crate::transcription::TimestampLevel {
        crate::transcription::gguf_session::timestamp_level(self.finest_timestamps)
    }

    pub fn device_label(&self) -> &str {
        &self.device_label
    }

    pub(crate) fn backend(&self) -> &SpeechBackend {
        &self.backend
    }

    pub fn transcribe_words(&mut self, samples: &[f32]) -> Result<(String, Vec<TimedSpan>)> {
        let transcript = self.timed(samples)?;
        let spans = if transcript.words.is_empty() {
            transcript.segments
        } else {
            transcript.words
        };
        let words = spans
            .into_iter()
            .map(|word| (word.start_ms, word.end_ms, word.text))
            .collect();
        Ok((transcript.text, words))
    }

    fn timed(&mut self, samples: &[f32]) -> Result<crate::transcription::Transcript> {
        match self.timed_here(samples) {
            Err(error) if self.gpu_failed(&error) => {
                self.recover_on_cpu(&error)?;
                self.timed_here(samples)
            }
            result => result,
        }
    }

    fn slow_igpu(&self) -> bool {
        self.warm_ms > SLOW_WARM_MS
            && self
                .gpu
                .as_ref()
                .is_some_and(|gpu| gpu.device_type == transcribe_cpp::DeviceType::Igpu)
    }

    fn or_faster_cpu(self, canceled: &AtomicBool) -> Self {
        let mut cpu = match Self::load_on(
            &self.paths,
            &self.selection,
            Backend::Cpu,
            None,
            self.preference,
            canceled,
        ) {
            Ok(cpu) => cpu,
            Err(error) => {
                tracing::warn!(
                    error = format!("{error:#}"),
                    "could not time the model on the CPU; keeping the GPU"
                );
                return self;
            }
        };
        let mut gpu = self;
        if check_canceled(canceled).is_err() {
            return gpu;
        }
        let gpu_ms = match gpu.time_silence(COMPARE_SAMPLES) {
            Ok(ms) => ms,
            Err(error) => {
                tracing::warn!(
                    error = format!("{error:#}"),
                    "could not time a longer run on the GPU; keeping it"
                );
                return gpu;
            }
        };
        if gpu.gpu.is_none() {
            return gpu;
        }
        if check_canceled(canceled).is_err() {
            return gpu;
        }
        let cpu_ms = match cpu.time_silence(COMPARE_SAMPLES) {
            Ok(ms) => ms,
            Err(error) => {
                tracing::warn!(
                    error = format!("{error:#}"),
                    "could not time a longer run on the CPU; keeping the GPU"
                );
                return gpu;
            }
        };
        if cpu_ms >= gpu_ms {
            return gpu;
        }
        if let Some(device) = &gpu.gpu {
            gpu_health::record_slow(
                device,
                &format!("a warm 8 s run took {gpu_ms} ms on the GPU and {cpu_ms} ms on the CPU"),
            );
        }
        cpu
    }

    fn time_silence(&mut self, samples: usize) -> Result<u128> {
        let samples = self
            .max_audio_samples
            .map_or(samples, |max| samples.min(max));
        let started = Instant::now();
        self.warm_on_silence_for(samples)?;
        Ok(started.elapsed().as_millis())
    }

    fn gpu_failed(&self, error: &color_eyre::eyre::Report) -> bool {
        self.gpu.is_some() && gpu_health::device_error(error)
    }

    fn recover_on_cpu(&mut self, error: &color_eyre::eyre::Report) -> Result<()> {
        tracing::warn!(
            error = format!("{error:#}"),
            "the GPU failed while transcribing; reloading the model on the CPU"
        );
        let gpu = self.gpu.take();
        let screen_terms = self.session.screen_terms().to_vec();
        let mut cpu = Self::load_on(
            &self.paths,
            &self.selection,
            Backend::Cpu,
            None,
            self.preference,
            &AtomicBool::new(false),
        )?;
        // The fresh CPU session starts with no capture terms; carry the
        // active stream/chunk screen terms across the recovery.
        let _ = cpu.session.replace_screen_terms(screen_terms);
        if let Some(gpu) = &gpu {
            if gpu_health::out_of_memory(error) {
                cpu.out_of_memory = Some(gpu_health::out_of_memory_failure(
                    gpu,
                    &format!("{error:#}"),
                ));
            } else {
                gpu_health::record(gpu, &format!("{error:#}"));
            }
        }
        gpu_health::set_auto_on_cpu(self.preference == TranscriptionDevice::Auto);
        *self = cpu;
        Ok(())
    }

    fn timed_here(&mut self, samples: &[f32]) -> Result<crate::transcription::Transcript> {
        use crate::transcription::TranscriptSegment;
        use crate::transcription::gguf_session::{chunk_ranges, sample_offset_ms};
        const CHUNK: usize = 30 * 16_000;
        let chunk = self.max_audio_samples.map_or(CHUNK, |max| max.min(CHUNK));
        let options = RunOptions {
            timestamps: self.finest_timestamps,
            ..self.options.clone()
        };
        let span = |offset: i64, t0: i64, t1: i64, text: String| {
            let text = text.trim().to_owned();
            (!text.is_empty()).then(|| TranscriptSegment {
                start_ms: t0.max(0) + offset,
                end_ms: t1.max(t0) + offset,
                text,
            })
        };
        let mut timed = crate::transcription::Transcript::default();
        let mut texts = Vec::new();
        for range in chunk_ranges(samples, chunk) {
            let offset = sample_offset_ms(range.start);
            let piece = &samples[range];
            if crate::transcription::speech_detector::holds_no_speech(piece) {
                continue;
            }
            let transcript = self
                .session
                .run(piece, &options)
                .wrap_err("transcription failed")?;
            let text = transcript.text.trim();
            if !text.is_empty() {
                texts.push(text.to_owned());
            }
            timed.segments.extend(
                transcript
                    .segments
                    .into_iter()
                    .filter_map(|s| span(offset, s.t0_ms, s.t1_ms, s.text)),
            );
            timed.words.extend(
                transcript
                    .words
                    .into_iter()
                    .filter_map(|w| span(offset, w.t0_ms, w.t1_ms, w.text)),
            );
        }
        timed.text = texts.join(" ");
        Ok(timed)
    }

    pub fn transcribe(&mut self, samples: &[f32]) -> Result<String> {
        self.transcribe_with_language(samples)
            .map(|heard| heard.text)
    }

    pub fn transcribe_with_language(
        &mut self,
        samples: &[f32],
    ) -> Result<crate::transcription::Heard> {
        let run = |this: &mut Self| {
            this.session
                .transcribe_chunked(samples, &this.options, this.max_audio_samples)
        };
        match run(self) {
            Err(error) if self.gpu_failed(&error) => {
                self.recover_on_cpu(&error)?;
                run(self)
            }
            result => result,
        }
    }
}

fn resolve_model_path(
    paths: &EnginePaths,
    definition: &ModelDefinition,
    selection: &TranscriptionSelection,
    canceled: &AtomicBool,
) -> Result<PathBuf> {
    check_canceled(canceled)?;
    if let TranscriptionModelId::Custom(id) = selection.model {
        return crate::models::verify_custom(paths, id, canceled).map_err(Into::into);
    }
    crate::models::resolve_model_file(paths, definition).ok_or_else(|| {
        eyre!(
            "{} is not installed; run `omarchy-dive voice model install {}`",
            definition.name,
            definition.id.as_str()
        )
    })
}

fn check_canceled(canceled: &AtomicBool) -> Result<()> {
    if canceled.load(Ordering::Acquire) {
        return Err(eyre!("model load was canceled"));
    }
    Ok(())
}

#[cfg(test)]
mod read_wav_tests {
    use super::read_wav;

    fn wav(bits: u16, half_scale: i32) -> Vec<u8> {
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 16_000,
            bits_per_sample: bits,
            sample_format: hound::SampleFormat::Int,
        };
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(&mut bytes, spec).unwrap();
        for _ in 0..16_000 {
            writer.write_sample(half_scale + half_scale / 2).unwrap();
            writer.write_sample(half_scale / 2).unwrap();
        }
        writer.finalize().unwrap();
        bytes.into_inner()
    }

    #[test]
    fn a_zero_sample_rate_wav_returns_an_error_instead_of_panicking() {
        let mut bytes = Vec::new();
        bytes.extend(b"RIFF");
        bytes.extend(38_u32.to_le_bytes());
        bytes.extend(b"WAVE");
        bytes.extend(b"fmt ");
        bytes.extend(16_u32.to_le_bytes());
        bytes.extend(1_u16.to_le_bytes()); // PCM
        bytes.extend(1_u16.to_le_bytes()); // mono
        bytes.extend(0_u32.to_le_bytes()); // malformed sample rate
        bytes.extend(2_u32.to_le_bytes()); // byte rate
        bytes.extend(2_u16.to_le_bytes()); // block align
        bytes.extend(16_u16.to_le_bytes()); // bits
        bytes.extend(b"data");
        bytes.extend(4_u32.to_le_bytes());
        bytes.extend([0_u8; 4]);
        let result = read_wav(std::io::Cursor::new(bytes));
        assert!(result.is_err(), "zero sample rate must be refused");
    }

    #[test]
    fn every_integer_depth_reads_at_its_own_full_scale() {
        for bits in [8, 16, 24, 32] {
            let half_scale = 1_i32 << (bits - 2);
            let samples = read_wav(std::io::Cursor::new(wav(bits, half_scale))).unwrap();
            let peak = samples.iter().fold(0_f32, |peak, s| peak.max(s.abs()));
            assert!((peak - 0.5).abs() < 0.01, "{bits}-bit peak {peak}");
        }
    }
}
