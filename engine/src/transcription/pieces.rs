//! A saved recording read as pieces: streaming decode, downmix, 16 kHz
//! resampling, and the quiet-point cut the GGUF adapters use for a long clip,
//! so a caller holds about one 30 s piece instead of the whole file. `hex
//! transcribe` and a finished capture's transcription share it.
//!
//! WAV reads through Hound, as the local API reads an upload; every other
//! container (MP4/M4A/MOV, CAF, AIFF, MP3, FLAC, Ogg, WebM/Matroska) through
//! Symphonia, with Opus through `opuscule`.

mod media;

use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufReader, Cursor};
use std::path::Path;

use hound::{Sample, SampleFormat, WavReader, WavSpec, WavWriter};

use crate::dictation::streaming_resampler::StreamingResampler;
use crate::transcription::gguf_session::quiet_cut;
use crate::transcription::service::{AudioError, WavFormat, validate_wav_input, wav_format};

/// 30 s at 16 kHz: the longest piece, the longest clip the local API runs
/// on the running Hex's dictation engine's loaded copy when it holds the
/// model, instead of its service loading a second copy.
pub(crate) const PIECE_SAMPLES: usize = crate::transcription::service::SHARED_MAX_SAMPLES;
/// Frames decoded per WAV read: 85 ms at 48 kHz, so a piece is cut near its
/// end without holding much more than one piece.
const BLOCK_FRAMES: usize = 4_096;

/// Why a recording could not be read into pieces.
#[derive(Debug)]
pub enum PieceError {
    /// The file could not be opened or read at all.
    Io(std::io::Error),
    /// A WAV whose rate or channels this build does not take.
    Audio(AudioError),
    /// Not a container Hex reads.
    NotMedia,
    /// A container with no audio track, such as a silent screen recording.
    NoAudioTrack,
    /// An audio track in a codec Hex can't decode, named.
    UnsupportedCodec(String),
    /// The file holds no audio at all.
    Empty,
    /// A WAV header was accepted but its samples could not all be read: the
    /// file is truncated or corrupt.
    Incomplete,
    /// A WAV could not be read after the up-front read accepted it: it
    /// changed, or could no longer be read, while Hex was transcribing it.
    Changed { at_ms: u64 },
    /// Compressed audio stopped decoding partway through.
    Damaged { at_ms: u64 },
}

/// The 16 kHz samples of one recording, one piece at a time.
pub struct Pieces {
    source: Source,
    /// `None` once the input ended and its tail was flushed.
    resampler: Option<StreamingResampler>,
    buffer: PieceBuffer,
    ready: VecDeque<Vec<f32>>,
    /// The first decoded block, read while opening to prove the audio
    /// decodes; it is resampled first.
    first: Option<Vec<f32>>,
    done: bool,
    /// Source frames read so far, for where a read failed.
    frames: u64,
    rate: u32,
    duration_ms: Option<u64>,
}

enum Source {
    Wav {
        reader: WavReader<BufReader<File>>,
        format: WavFormat,
        channels: usize,
        bits: u16,
    },
    Media(media::Media),
}

impl std::fmt::Debug for Pieces {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Pieces")
            .field("wav", &matches!(self.source, Source::Wav { .. }))
            .field("rate", &self.rate)
            .field("done", &self.done)
            .finish_non_exhaustive()
    }
}

impl Pieces {
    /// Opens `path`, picks its audio, and decodes its first block, so a file
    /// Hex cannot read is refused before any model is loaded, downloaded, or
    /// Hex is asked.
    pub fn open(path: &Path) -> Result<Self, PieceError> {
        let file = File::open(path).map_err(PieceError::Io)?;
        if let Ok(reader) = WavReader::new(BufReader::new(file)) {
            return Self::wav(reader);
        }
        let file = File::open(path).map_err(PieceError::Io)?;
        let mut media = media::Media::open(file, path)?;
        let first = media.read()?;
        let Some(rate) = media.rate().filter(|_| !first.is_empty()) else {
            return Err(PieceError::Empty);
        };
        let duration_ms = media.duration_ms();
        let resampler = StreamingResampler::new(rate)
            .map_err(|_| PieceError::UnsupportedCodec(format!("audio at {rate} Hz")))?;
        Ok(Self {
            frames: first.len() as u64,
            source: Source::Media(media),
            resampler: Some(resampler),
            buffer: PieceBuffer::default(),
            ready: VecDeque::new(),
            first: Some(first),
            done: false,
            rate,
            duration_ms,
        })
    }

    fn wav(reader: WavReader<BufReader<File>>) -> Result<Self, PieceError> {
        let spec = reader.spec();
        validate_wav_input(&spec).map_err(PieceError::Audio)?;
        let format = wav_format(&spec).map_err(PieceError::Audio)?;
        if reader.duration() == 0 {
            return Err(PieceError::Empty);
        }
        let resampler = StreamingResampler::new(spec.sample_rate)
            .map_err(|_| PieceError::Audio(AudioError::Unsupported))?;
        Ok(Self {
            duration_ms: Some(u64::from(reader.duration()) * 1_000 / u64::from(spec.sample_rate)),
            source: Source::Wav {
                reader,
                format,
                channels: usize::from(spec.channels),
                bits: spec.bits_per_sample,
            },
            resampler: Some(resampler),
            buffer: PieceBuffer::default(),
            ready: VecDeque::new(),
            first: None,
            done: false,
            frames: 0,
            rate: spec.sample_rate,
        })
    }

    /// A WAV's every sample read once without keeping any, then rewound, so
    /// a truncated or corrupt file is refused before any transcription rather
    /// than after minutes of it. Compressed audio is decoded only once, as it
    /// is transcribed: damage found later names where it is.
    pub fn validate(&mut self) -> Result<(), PieceError> {
        if !matches!(self.source, Source::Wav { .. }) {
            return Ok(());
        }
        loop {
            match self.read_wav() {
                Ok(block) if block.is_empty() => break,
                Ok(_) => {}
                Err(_) => return Err(PieceError::Incomplete),
            }
        }
        if let Source::Wav { reader, .. } = &mut self.source {
            reader.seek(0).map_err(|_| PieceError::Incomplete)?;
        }
        Ok(())
    }

    /// The recording's length, when its header says.
    pub fn duration_ms(&self) -> Option<u64> {
        self.duration_ms
    }

    /// How far into the recording reading has got, in milliseconds.
    pub fn position_ms(&self) -> u64 {
        self.frames * 1_000 / u64::from(self.rate.max(1))
    }

    /// The next piece of at most [`PIECE_SAMPLES`] samples, or `None` at the
    /// end of the file.
    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> Result<Option<Vec<f32>>, PieceError> {
        loop {
            if let Some(piece) = self.ready.pop_front() {
                return Ok(Some(piece));
            }
            if self.done {
                return Ok(self.buffer.take_rest());
            }
            self.fill()?;
        }
    }

    /// Decodes one block and queues the pieces it completed. The end of the
    /// file flushes the resampler's tail and then the last piece.
    fn fill(&mut self) -> Result<(), PieceError> {
        let block = match self.first.take() {
            Some(block) => block,
            None => self.read_block()?,
        };
        if block.is_empty() {
            self.done = true;
            let tail = self
                .resampler
                .take()
                .map(StreamingResampler::finish)
                .unwrap_or_default();
            self.ready.extend(self.buffer.push(&tail));
            return Ok(());
        }
        let resampled = match self.resampler.as_mut() {
            Some(resampler) => resampler.push(&block),
            None => block,
        };
        self.ready.extend(self.buffer.push(&resampled));
        Ok(())
    }

    fn read_block(&mut self) -> Result<Vec<f32>, PieceError> {
        let at_ms = self.position_ms();
        let block = match &mut self.source {
            Source::Media(media) => media.read().map_err(|error| match error {
                PieceError::Damaged { .. } => PieceError::Damaged { at_ms },
                error => error,
            })?,
            // `validate` read the whole WAV before this run started, so a
            // failure here means it changed underneath.
            Source::Wav { .. } => self.read_wav().map_err(|_| PieceError::Changed { at_ms })?,
        };
        self.frames += block.len() as u64;
        Ok(block)
    }

    /// One block of mono WAV samples, before resampling.
    fn read_wav(&mut self) -> Result<Vec<f32>, PieceError> {
        let Source::Wav {
            reader,
            format,
            channels,
            bits,
        } = &mut self.source
        else {
            return Ok(Vec::new());
        };
        read_frames(reader, *channels, BLOCK_FRAMES, *format, *bits)
    }
}

/// 16 kHz samples waiting to be cut, never more than one piece plus the block
/// that completed it.
#[derive(Default)]
pub(super) struct PieceBuffer {
    samples: Vec<f32>,
}

impl PieceBuffer {
    /// Appends `samples` and returns every piece they completed, each cut
    /// through the quietest 100 ms near its 30 s end as
    /// [`crate::transcription::gguf_session::chunk_ranges`] cuts a long clip.
    pub(super) fn push(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        self.samples.extend_from_slice(samples);
        let mut pieces = Vec::new();
        while self.samples.len() > PIECE_SAMPLES {
            let rest = self
                .samples
                .split_off(quiet_cut(&self.samples, PIECE_SAMPLES));
            pieces.push(std::mem::replace(&mut self.samples, rest));
        }
        pieces
    }

    /// The samples after the last piece, as the final piece, unless there are
    /// none.
    pub(super) fn take_rest(&mut self) -> Option<Vec<f32>> {
        (!self.samples.is_empty()).then(|| std::mem::take(&mut self.samples))
    }
}

/// `samples` as a 16 kHz mono 32-bit float WAV: what the local API takes for
/// one piece, with no sample converted or dropped.
pub fn wav_bytes(samples: &[f32]) -> Result<Vec<u8>, PieceError> {
    let mut bytes = Cursor::new(Vec::new());
    {
        let spec = WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 32,
            sample_format: SampleFormat::Float,
        };
        let mut writer = WavWriter::new(&mut bytes, spec).map_err(broken)?;
        for sample in samples {
            writer.write_sample(*sample).map_err(broken)?;
        }
        writer.finalize().map_err(broken)?;
    }
    Ok(bytes.into_inner())
}

fn broken(_: hound::Error) -> PieceError {
    PieceError::Audio(AudioError::Invalid)
}

/// Up to `frames` mono samples, averaging `channels` and converting them as
/// the file's format says, exactly as [`crate::transcription::service::AudioClip`]
/// converts a whole file. The last read may be short; a broken one is
/// `Invalid`.
fn read_frames(
    reader: &mut WavReader<BufReader<File>>,
    channels: usize,
    frames: usize,
    format: WavFormat,
    bits: u16,
) -> Result<Vec<f32>, PieceError> {
    let scale = 2_f32.powi(i32::from(bits) - 1);
    match format {
        WavFormat::F32 => read_mono(reader, channels, frames, |sample: f32| sample),
        WavFormat::I8 => read_mono(reader, channels, frames, |sample: i8| {
            f32::from(sample) / 128.0
        }),
        WavFormat::I16 => read_mono(reader, channels, frames, move |sample: i16| {
            f32::from(sample) / scale
        }),
        WavFormat::I32 => read_mono(reader, channels, frames, move |sample: i32| {
            sample as f32 / scale
        }),
    }
}

fn read_mono<S: Sample>(
    reader: &mut WavReader<BufReader<File>>,
    channels: usize,
    frames: usize,
    convert: impl Fn(S) -> f32,
) -> Result<Vec<f32>, PieceError> {
    let mut mono = Vec::with_capacity(frames);
    let mut samples = reader.samples::<S>();
    for _ in 0..frames {
        // A whole frame or nothing: hound rejects a data chunk that is not a
        // multiple of the channels, so a missing sample is a broken file.
        let Some(first) = samples.next() else {
            return Ok(mono);
        };
        let first = convert(first.map_err(broken)?);
        if !first.is_finite() {
            return Err(PieceError::Audio(AudioError::Invalid));
        }
        let mut sum = f64::from(first);
        for _ in 1..channels {
            let Some(sample) = samples.next() else {
                return Err(PieceError::Audio(AudioError::Invalid));
            };
            let sample = convert(sample.map_err(broken)?);
            if !sample.is_finite() {
                return Err(PieceError::Audio(AudioError::Invalid));
            }
            sum += f64::from(sample);
        }
        let average = (sum / channels as f64) as f32;
        if !average.is_finite() {
            return Err(PieceError::Audio(AudioError::Invalid));
        }
        mono.push(average);
    }
    Ok(mono)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paced(sample_rate: u32, seconds: usize) -> Vec<f32> {
        (0..sample_rate as usize * seconds)
            .map(|sample| {
                if sample / sample_rate as usize % 5 == 4 {
                    0.0
                } else {
                    0.25
                }
            })
            .collect()
    }

    fn temp_path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "omarchy-dive-pieces-{}-{}",
            std::process::id(),
            name
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("audio.wav")
    }

    fn write_wav(path: &Path, spec: hound::WavSpec, samples: &[f32]) {
        let mut writer = hound::WavWriter::create(path, spec).unwrap();
        for sample in samples {
            match spec.sample_format {
                hound::SampleFormat::Float => writer.write_sample(*sample).unwrap(),
                hound::SampleFormat::Int if spec.bits_per_sample <= 8 => {
                    writer.write_sample((sample * 127.0) as i8).unwrap();
                }
                hound::SampleFormat::Int if spec.bits_per_sample <= 16 => {
                    writer.write_sample((sample * 32_767.0) as i16).unwrap();
                }
                hound::SampleFormat::Int if spec.bits_per_sample <= 24 => {
                    writer.write_sample((sample * 8_388_607.0) as i32).unwrap();
                }
                hound::SampleFormat::Int => {
                    writer
                        .write_sample((sample * 2_147_483_647.0) as i32)
                        .unwrap();
                }
            }
        }
        writer.finalize().unwrap();
    }

    #[test]
    fn pieces_cover_every_sample_exactly_once_in_order() {
        let samples = paced(16_000, 95);
        let mut buffer = PieceBuffer::default();
        let mut pieces = Vec::new();
        for block in samples.chunks(777) {
            pieces.extend(buffer.push(block));
        }
        pieces.extend(buffer.take_rest());
        assert!(pieces.len() > 1);
        assert!(pieces.iter().all(|piece| !piece.is_empty()));
        assert!(pieces.iter().all(|piece| piece.len() <= PIECE_SAMPLES));
        assert_eq!(pieces.concat(), samples);
    }

    #[test]
    fn a_piece_of_exactly_thirty_seconds_is_not_cut() {
        let samples = vec![0.25_f32; PIECE_SAMPLES];
        let mut buffer = PieceBuffer::default();
        assert!(buffer.push(&samples).is_empty());
        assert_eq!(buffer.take_rest().unwrap().len(), PIECE_SAMPLES);
    }

    #[test]
    fn a_48k_resampled_file_streams_to_sixteen_k_mono_in_matching_pieces() {
        use crate::transcription::service::AudioClip;
        let path = temp_path("48k");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 48_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        write_wav(&path, spec, &paced(48_000, 4));
        let mut pieces = Pieces::open(&path).unwrap();
        let mut streamed = Vec::new();
        while let Some(piece) = pieces.next().unwrap() {
            assert!(piece.len() <= PIECE_SAMPLES);
            streamed.extend(piece);
        }
        let whole = AudioClip::decode_wav(BufReader::new(File::open(&path).unwrap())).unwrap();
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
        assert_eq!(streamed.len(), 4 * 16_000);
        assert_eq!(whole.duration_ms, 4_000);
        assert!(
            streamed
                .iter()
                .zip(&whole.samples)
                .all(|(a, b)| (a - b).abs() <= 1e-5)
        );
    }

    #[test]
    fn a_not_media_and_a_truncated_wav_are_refused() {
        let path = temp_path("not-media");
        std::fs::write(&path, b"this is not a wav").unwrap();
        let error = Pieces::open(&path).unwrap_err();
        assert!(matches!(error, PieceError::NotMedia), "{error:?}");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());

        let path = temp_path("truncated");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        write_wav(&path, spec, &paced(16_000, 3));
        let bytes = std::fs::read(&path).unwrap();
        std::fs::write(&path, &bytes[..bytes.len() / 2]).unwrap();
        let mut pieces = Pieces::open(&path).unwrap();
        let error = pieces.validate().unwrap_err();
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
        assert!(matches!(error, PieceError::Incomplete), "{error:?}");
    }
}
