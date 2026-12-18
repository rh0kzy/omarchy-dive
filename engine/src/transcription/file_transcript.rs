//! Decoding media files to 16 kHz mono pieces (at most 30 s each) and
//! transcribing them, adapted from Hex `src/transcription/file_transcript.rs`
//! and `pieces.rs` (MIT, Copyright 2026 Christopher Langton).

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::config::{TranscriptionDevice, TranscriptionSelection};
use crate::paths::EnginePaths;
use crate::transcription::local_transcriber::LocalTranscriber;
use crate::transcription::pieces::{Pieces, wav_bytes};
use crate::transcription::transcript::{TimestampLevel, Transcript, TranscriptSegment};

/// The common file extensions the pieces reader decodes.
pub const EXTENSIONS: &[&str] = &[
    "wav", "wave", "mp3", "aac", "m4a", "m4b", "mp4", "m4v", "3gp", "mov", "aiff", "aif", "aifc",
    "caf", "flac", "ogg", "oga", "opus", "webm", "weba", "mkv", "mka",
];

/// Those kinds as copy names them.
pub const FORMATS: &str = "WAV, MP3, AAC, M4A, MP4, MOV, AIFF, CAF, FLAC, OGG, Opus, WebM, or MKV";

/// One piece waits for a cold model behind it and for its own transcription.
#[allow(dead_code)]
const PIECE_DEADLINE: Duration = Duration::from_secs(10 * 60);

/// Why a file could not become a transcript.
#[derive(Debug)]
pub enum FileTranscriptError {
    UnsupportedFormat { path: PathBuf },
    Unreadable { path: PathBuf, reason: String },
    UnsupportedCodec { path: PathBuf, codec: String },
    NoAudioTrack { path: PathBuf },
    NoAudio { path: PathBuf },
    Corrupt { path: PathBuf, at_ms: Option<u64> },
    NoSpeech { path: PathBuf },
    ModelUnavailable(String),
    TranscriptionFailed(String),
    Cancelled,
    WriteFailed(String),
}

impl std::fmt::Display for FileTranscriptError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnsupportedFormat { path } => write!(
                formatter,
                "{} is not a kind of audio file the engine can transcribe; drop a {FORMATS} file",
                path.display()
            ),
            Self::Unreadable { path, reason } => {
                write!(formatter, "{} could not be read: {reason}", path.display())
            }
            Self::UnsupportedCodec { path, codec } => write!(
                formatter,
                "{} holds audio in a codec the engine cannot decode ({codec})",
                path.display()
            ),
            Self::NoAudioTrack { path } => {
                write!(formatter, "{} has no audio track", path.display())
            }
            Self::NoAudio { path } => write!(formatter, "{} has no audio", path.display()),
            Self::Corrupt {
                path,
                at_ms: Some(at_ms),
            } => {
                write!(
                    formatter,
                    "{} is damaged at {}",
                    path.display(),
                    clock(*at_ms)
                )
            }
            Self::Corrupt { path, at_ms: None } => {
                write!(formatter, "{} is truncated or corrupt", path.display())
            }
            Self::NoSpeech { path } => {
                write!(formatter, "No speech was heard in {}", path.display())
            }
            Self::ModelUnavailable(message) | Self::TranscriptionFailed(message) => {
                formatter.write_str(message)
            }
            Self::Cancelled => formatter.write_str("The transcription was cancelled"),
            Self::WriteFailed(message) => {
                write!(formatter, "The transcript could not be saved: {message}")
            }
        }
    }
}

impl std::error::Error for FileTranscriptError {}

/// Decodes `path` and transcribes each piece with the selected model, loading
/// it with the engine's environment paths and automatic device selection.
/// Timestamps are native to the model (never estimated).
pub fn transcribe_file(
    path: &Path,
    selection: TranscriptionSelection,
    timestamps: TimestampLevel,
) -> Result<Transcript, FileTranscriptError> {
    check_extension(path)?;
    // Open and validate the media before resolving paths or loading a model:
    // a corrupt or unsupported file fails with its own error and never pays
    // for a model load.
    let mut pieces = Pieces::open(path).map_err(|error| file_error(path, error))?;
    pieces.validate().map_err(|error| file_error(path, error))?;
    let paths = EnginePaths::from_env().map_err(|error| {
        FileTranscriptError::ModelUnavailable(format!(
            "the voice engine's paths could not be resolved: {error}"
        ))
    })?;
    let mut transcriber = LocalTranscriber::load(
        &paths,
        &selection,
        TranscriptionDevice::Auto,
        &AtomicBool::new(false),
    )
    .map_err(|error| FileTranscriptError::ModelUnavailable(format!("{error:#}")))?;
    transcribe_pieces(path, &mut pieces, timestamps, |samples, level| {
        transcribe_piece(&mut transcriber, samples, level)
    })
}

/// [`transcribe_file`] with the model call injected, so callers and tests can
/// use a fake or already-loaded transcriber. The callback receives each
/// 16 kHz mono piece (at most 30 s) and the requested timestamp level.
pub fn transcribe_file_with<F>(
    path: &Path,
    _selection: TranscriptionSelection,
    timestamps: TimestampLevel,
    transcribe_piece: F,
) -> Result<Transcript, FileTranscriptError>
where
    F: FnMut(&[f32], TimestampLevel) -> Result<Transcript, String>,
{
    check_extension(path)?;
    let mut pieces = Pieces::open(path).map_err(|error| file_error(path, error))?;
    pieces.validate().map_err(|error| file_error(path, error))?;
    transcribe_pieces(path, &mut pieces, timestamps, transcribe_piece)
}

/// Transcribes an already opened and validated [`Pieces`] stream.
fn transcribe_pieces<F>(
    path: &Path,
    pieces: &mut Pieces,
    timestamps: TimestampLevel,
    mut transcribe_piece: F,
) -> Result<Transcript, FileTranscriptError>
where
    F: FnMut(&[f32], TimestampLevel) -> Result<Transcript, String>,
{
    let mut out = Transcript::default();
    let mut texts = Vec::new();
    let mut offset_ms = 0_i64;
    while let Some(samples) = pieces.next().map_err(|error| file_error(path, error))? {
        let piece_len_ms = samples.len() as i64 / 16;
        let transcript = transcribe_piece(&samples, timestamps).map_err(|message| {
            if message == "transcription was cancelled" {
                FileTranscriptError::Cancelled
            } else {
                FileTranscriptError::TranscriptionFailed(message)
            }
        })?;
        let text = transcript.text.trim();
        if !text.is_empty() {
            texts.push(text.to_string());
        }
        for segment in transcript.segments {
            out.segments.push(TranscriptSegment {
                start_ms: segment.start_ms + offset_ms,
                end_ms: segment.end_ms + offset_ms,
                text: segment.text,
            });
        }
        for word in transcript.words {
            out.words.push(TranscriptSegment {
                start_ms: word.start_ms + offset_ms,
                end_ms: word.end_ms + offset_ms,
                text: word.text,
            });
        }
        offset_ms += piece_len_ms;
    }
    use crate::transcription::cjk_spacing::join_pieces;
    out.text = join_pieces(texts.iter().map(String::as_str));
    if timestamps == TimestampLevel::None {
        out.segments.clear();
        out.words.clear();
    } else if timestamps == TimestampLevel::Segment {
        out.words.clear();
    }
    if out.text.trim().is_empty() {
        return Err(FileTranscriptError::NoSpeech {
            path: path.to_path_buf(),
        });
    }
    Ok(out)
}

/// A 16 kHz mono 16-bit PCM WAV piece for `/transcriptions`: the same bytes/// A 16 kHz mono 16-bit PCM WAV piece for `/transcriptions`: the same bytes
/// Hex sends in `wav_bytes` for a decoded piece.
pub fn wav_piece_bytes(samples: &[f32]) -> Result<Vec<u8>, String> {
    wav_bytes(samples).map_err(|error| format!("{error:?}"))
}

fn transcribe_piece(
    transcriber: &mut LocalTranscriber,
    samples: &[f32],
    timestamps: TimestampLevel,
) -> Result<Transcript, String> {
    if timestamps == TimestampLevel::None {
        let text = transcriber
            .transcribe_clip(samples.to_vec())
            .map_err(|error| format!("{error:#}"))?;
        return Ok(Transcript {
            text,
            ..Default::default()
        });
    }
    let mut transcript = transcriber
        .transcribe_timed(samples.to_vec())
        .map_err(|error| format!("{error:#}"))?;
    if timestamps == TimestampLevel::Segment {
        transcript.words.clear();
    }
    Ok(transcript)
}

/// Whether this build's drop target offers `path`'s extension.
pub fn extension_accepted(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.to_ascii_lowercase())
        .is_some_and(|extension| EXTENSIONS.contains(&extension.as_str()))
}

/// Refuses a file whose kind this build doesn't offer, before a model loads.
pub fn check_extension(path: &Path) -> Result<(), FileTranscriptError> {
    if extension_accepted(path) {
        Ok(())
    } else {
        Err(FileTranscriptError::UnsupportedFormat {
            path: path.to_path_buf(),
        })
    }
}

fn file_error(path: &Path, error: crate::transcription::pieces::PieceError) -> FileTranscriptError {
    use crate::transcription::pieces::PieceError;
    match error {
        PieceError::Empty => FileTranscriptError::NoAudio {
            path: path.to_path_buf(),
        },
        PieceError::Incomplete => FileTranscriptError::Corrupt {
            path: path.to_path_buf(),
            at_ms: None,
        },
        PieceError::Changed { at_ms } | PieceError::Damaged { at_ms } => {
            FileTranscriptError::Corrupt {
                path: path.to_path_buf(),
                at_ms: Some(at_ms),
            }
        }
        PieceError::UnsupportedCodec(codec) => FileTranscriptError::UnsupportedCodec {
            path: path.to_path_buf(),
            codec,
        },
        PieceError::NoAudioTrack => FileTranscriptError::NoAudioTrack {
            path: path.to_path_buf(),
        },
        PieceError::Io(error) => FileTranscriptError::Unreadable {
            path: path.to_path_buf(),
            reason: error.to_string(),
        },
        PieceError::NotMedia => FileTranscriptError::Unreadable {
            path: path.to_path_buf(),
            reason: "it is not an audio or video file the engine can read".into(),
        },
        PieceError::Audio(error) => FileTranscriptError::Unreadable {
            path: path.to_path_buf(),
            reason: audio_reason(&error).into(),
        },
    }
}

fn clock(ms: u64) -> String {
    let seconds = ms / 1_000;
    if seconds >= 3_600 {
        format!(
            "{}:{:02}:{:02}",
            seconds / 3_600,
            seconds / 60 % 60,
            seconds % 60
        )
    } else {
        format!("{}:{:02}", seconds / 60, seconds % 60)
    }
}

fn audio_reason(error: &crate::transcription::service::AudioError) -> &'static str {
    use crate::transcription::service::AudioError;
    match error {
        AudioError::Unsupported => "its sample rate or channels are ones the engine cannot decode",
        AudioError::Invalid => "its WAV audio is malformed",
        AudioError::ResourceExhausted => "it is too large to decode",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transcription::service::AudioClip;
    use std::path::PathBuf;

    fn temp_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "omarchy-dive-transcribe-test-{}-{}",
            std::process::id(),
            name
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(format!("{name}.wav"))
    }

    fn write_wav(path: &Path, samples: usize) {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(path, spec).unwrap();
        for sample in 0..samples {
            writer.write_sample(((sample % 200) as i16) * 100).unwrap();
        }
        writer.finalize().unwrap();
    }

    #[test]
    fn a_quarter_second_wav_is_decoded_and_transcribed_by_the_fake_engine() {
        let path = temp_path("quarter");
        write_wav(&path, 4_000);
        let mut calls = Vec::new();
        let transcript = transcribe_file_with(
            &path,
            TranscriptionSelection::default(),
            TimestampLevel::None,
            |samples, timestamps| {
                calls.push((samples.len(), timestamps));
                Ok(Transcript {
                    text: "hello world".into(),
                    ..Default::default()
                })
            },
        )
        .unwrap();
        assert_eq!(transcript.text, "hello world");
        assert_eq!(calls, [(4_000, TimestampLevel::None)]);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn long_files_are_split_into_thirty_second_pieces_and_timestamps_are_mapped() {
        let path = temp_path("long");
        write_wav(&path, crate::transcription::pieces::PIECE_SAMPLES + 1_000);
        let mut lengths = Vec::new();
        let transcript = transcribe_file_with(
            &path,
            TranscriptionSelection::default(),
            TimestampLevel::Segment,
            |samples, _timestamps| {
                lengths.push(samples.len());
                Ok(Transcript {
                    text: format!("piece {}", lengths.len()),
                    segments: vec![TranscriptSegment {
                        start_ms: 0,
                        end_ms: 100,
                        text: "x".into(),
                    }],
                    words: vec![TranscriptSegment {
                        start_ms: 0,
                        end_ms: 50,
                        text: "x".into(),
                    }],
                })
            },
        )
        .unwrap();
        assert!(lengths.len() >= 2, "pieces: {lengths:?}");
        assert!(
            lengths
                .iter()
                .all(|&len| len <= crate::transcription::pieces::PIECE_SAMPLES)
        );
        assert_eq!(transcript.segments.len(), lengths.len());
        assert_eq!(transcript.segments[1].start_ms, (lengths[0] / 16) as i64);
        assert!(
            transcript.words.is_empty(),
            "segment timing drops word timings"
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn corrupt_and_unsupported_files_fail_before_a_model_load() {
        let dir = temp_path("validate-first");
        write_wav(&dir, 16_000);
        let bytes = std::fs::read(&dir).unwrap();
        std::fs::write(&dir, &bytes[..bytes.len() / 2]).unwrap();
        let error = transcribe_file(
            &dir,
            TranscriptionSelection::default(),
            TimestampLevel::None,
        )
        .unwrap_err();
        assert!(
            matches!(error, FileTranscriptError::Corrupt { .. }),
            "{error}"
        );

        let unsupported = dir.with_extension("txt");
        std::fs::write(&unsupported, b"not audio").unwrap();
        let error = transcribe_file(
            &unsupported,
            TranscriptionSelection::default(),
            TimestampLevel::None,
        )
        .unwrap_err();
        assert!(
            matches!(error, FileTranscriptError::UnsupportedFormat { .. }),
            "{error}"
        );
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn unsupported_and_corrupt_files_are_refused() {
        let dir = temp_path("errors");
        std::fs::write(dir.with_extension("txt"), b"not audio").unwrap();
        let unsupported = transcribe_file_with(
            &dir.with_extension("txt"),
            TranscriptionSelection::default(),
            TimestampLevel::None,
            |_, _| panic!("unsupported extension must not decode"),
        )
        .unwrap_err();
        assert!(matches!(
            unsupported,
            FileTranscriptError::UnsupportedFormat { .. }
        ));
        assert!(unsupported.to_string().contains("not a kind of audio file"));

        write_wav(&dir, 16_000);
        let bytes = std::fs::read(&dir).unwrap();
        std::fs::write(&dir, &bytes[..bytes.len() / 2]).unwrap();
        let corrupt = transcribe_file_with(
            &dir,
            TranscriptionSelection::default(),
            TimestampLevel::None,
            |_, _| panic!("corrupt file must not decode"),
        )
        .unwrap_err();
        assert!(
            matches!(corrupt, FileTranscriptError::Corrupt { .. }),
            "{corrupt}"
        );
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn a_file_without_speech_or_audio_reports_its_reason() {
        let path = temp_path("empty");
        write_wav(&path, 0);
        let error = transcribe_file_with(
            &path,
            TranscriptionSelection::default(),
            TimestampLevel::None,
            |_, _| unreachable!(),
        )
        .unwrap_err();
        assert!(
            matches!(error, FileTranscriptError::NoAudio { .. }),
            "{error}"
        );

        let path = temp_path("silence");
        write_wav(&path, 4_000);
        let error = transcribe_file_with(
            &path,
            TranscriptionSelection::default(),
            TimestampLevel::None,
            |_, _| Ok(Transcript::default()),
        )
        .unwrap_err();
        assert!(
            matches!(error, FileTranscriptError::NoSpeech { .. }),
            "{error}"
        );
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn extension_list_matches_hex_and_wav_piece_round_trips() {
        for extension in EXTENSIONS {
            assert!(extension_accepted(Path::new(&format!("talk.{extension}"))));
        }
        assert!(!extension_accepted(Path::new("talk.wma")));
        assert!(FORMATS.contains("WAV"));
        let samples = vec![0.25_f32; 1_600];
        let bytes = wav_piece_bytes(&samples).unwrap();
        let clip = AudioClip::decode_wav(std::io::Cursor::new(bytes)).unwrap();
        assert_eq!(clip.duration_ms, 100);
        assert_eq!(clip.samples, samples);
    }
}
