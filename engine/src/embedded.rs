//! Embedded, service-free CLI: `omarchy-dive-voice transcribe-embedded`.

use std::path::PathBuf;
use std::process::ExitCode;

use color_eyre::eyre::{Result, eyre};
use serde::Serialize;

use crate::config::load_config;
use crate::models::TranscriptionModelId;
use crate::paths::EnginePaths;
use crate::transcription::file_transcript::{FileTranscriptError, transcribe_file};
use crate::transcription::transcript::{TimestampLevel, Transcript};

const HELP: &str = "\
Usage: omarchy-dive-voice transcribe-embedded [options] <file>

Options:
  --model <id>                     Speech model id (default: configured selection)
  --language <lang>                Language code or auto (default: configured)
  --timestamps <none|segment|word> Timestamp granularity (default: none)
  --json                           Print JSON instead of plain transcript text
  -h, --help                       Print this help
";

struct Args {
    model: Option<String>,
    language: Option<String>,
    timestamps: TimestampLevel,
    json: bool,
    file: PathBuf,
}

fn parse_args(argv: &[String]) -> Result<Option<Args>> {
    let mut model = None;
    let mut language = None;
    let mut timestamps = TimestampLevel::None;
    let mut json = false;
    let mut file = None;
    let mut index = 0;
    while index < argv.len() {
        let arg = &argv[index];
        match arg.as_str() {
            "-h" | "--help" => return Ok(None),
            "--json" => json = true,
            "--model" | "--language" | "--timestamps" => {
                index += 1;
                let Some(value) = argv.get(index) else {
                    return Err(eyre!("missing value for {arg}"));
                };
                match arg.as_str() {
                    "--model" => model = Some(value.clone()),
                    "--language" => language = Some(value.clone()),
                    "--timestamps" => {
                        timestamps = match value.as_str() {
                            "none" => TimestampLevel::None,
                            "segment" => TimestampLevel::Segment,
                            "word" => TimestampLevel::Word,
                            other => {
                                return Err(eyre!(
                                    "invalid --timestamps value `{other}` (expected none, segment, or word)"
                                ));
                            }
                        };
                    }
                    _ => unreachable!(),
                }
            }
            other if other.starts_with("--") => {
                return Err(eyre!("unknown option `{other}`"));
            }
            other => {
                if file.is_some() {
                    return Err(eyre!("only one audio file may be transcribed"));
                }
                file = Some(PathBuf::from(other));
            }
        }
        index += 1;
    }
    let Some(file) = file else {
        return Err(eyre!("missing audio file"));
    };
    Ok(Some(Args {
        model,
        language,
        timestamps,
        json,
        file,
    }))
}

#[derive(Serialize)]
struct SegmentJson<'a> {
    text: &'a str,
    #[serde(rename = "startMs")]
    start_ms: i64,
    #[serde(rename = "endMs")]
    end_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscriptJson<'a> {
    transcript: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamp_granularity: Option<&'static str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    segments: Vec<SegmentJson<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    words: Vec<SegmentJson<'a>>,
}

fn spans(segments: &[crate::transcription::TranscriptSegment]) -> Vec<SegmentJson<'_>> {
    segments
        .iter()
        .map(|span| SegmentJson {
            text: &span.text,
            start_ms: span.start_ms,
            end_ms: span.end_ms,
        })
        .collect()
}

fn transcript_json(transcript: &Transcript, timestamps: TimestampLevel) -> TranscriptJson<'_> {
    TranscriptJson {
        transcript: &transcript.text,
        timestamp_granularity: timestamps.granularity(),
        segments: if timestamps == TimestampLevel::None {
            Vec::new()
        } else {
            spans(&transcript.segments)
        },
        words: if timestamps == TimestampLevel::Word {
            spans(&transcript.words)
        } else {
            Vec::new()
        },
    }
}

fn run(args: Args) -> std::result::Result<(), (ExitCode, String)> {
    let paths = EnginePaths::from_env().map_err(|error| {
        (
            ExitCode::from(1),
            format!("could not resolve voice engine paths: {error}"),
        )
    })?;
    let config = load_config(&paths.config).map_err(|error| {
        (
            ExitCode::from(1),
            format!("could not load voice config: {error}"),
        )
    })?;
    let model = match args.model.as_deref() {
        Some(value) => value
            .parse::<TranscriptionModelId>()
            .map_err(|_| (ExitCode::from(1), format!("unknown speech model `{value}`")))?,
        None => config.transcription.model,
    };
    let language = args
        .language
        .unwrap_or_else(|| config.transcription.language.clone());
    let selection = crate::config::TranscriptionSelection { model, language };
    crate::transcription::validate_selection(&paths, &selection).map_err(|error| {
        (
            ExitCode::from(1),
            format!("unsupported model selection: {error}"),
        )
    })?;
    let transcript = transcribe_file(&args.file, selection, args.timestamps).map_err(|error| {
        let code = if matches!(error, FileTranscriptError::NoSpeech { .. }) {
            4
        } else {
            1
        };
        (ExitCode::from(code), error.to_string())
    })?;
    if args.json {
        let json = transcript_json(&transcript, args.timestamps);
        match serde_json::to_string_pretty(&json) {
            Ok(text) => println!("{text}"),
            Err(error) => {
                return Err((
                    ExitCode::from(1),
                    format!("could not encode transcript JSON: {error}"),
                ));
            }
        }
    } else {
        println!("{}", transcript.text);
    }
    Ok(())
}

/// Entry point for the `transcribe-embedded` subcommand.
pub fn run_cli(argv: &[String]) -> ExitCode {
    let args = match parse_args(argv) {
        Ok(Some(args)) => args,
        Ok(None) => {
            print!("{HELP}");
            return ExitCode::SUCCESS;
        }
        Err(error) => {
            eprintln!("omarchy-dive-voice transcribe-embedded: {error}");
            eprint!("{HELP}");
            return ExitCode::from(1);
        }
    };
    match run(args) {
        Ok(()) => ExitCode::SUCCESS,
        Err((code, message)) => {
            eprintln!("omarchy-dive-voice transcribe-embedded: {message}");
            code
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transcription::TranscriptSegment;

    fn transcript() -> Transcript {
        Transcript {
            text: "hello world".into(),
            segments: vec![TranscriptSegment {
                start_ms: 0,
                end_ms: 500,
                text: "hello world".into(),
            }],
            words: vec![
                TranscriptSegment {
                    start_ms: 0,
                    end_ms: 200,
                    text: "hello".into(),
                },
                TranscriptSegment {
                    start_ms: 250,
                    end_ms: 500,
                    text: "world".into(),
                },
            ],
        }
    }

    #[test]
    fn embedded_json_uses_camel_case_timestamp_granularity() {
        let transcript = transcript();
        let none =
            serde_json::to_value(transcript_json(&transcript, TimestampLevel::None)).unwrap();
        assert_eq!(none["transcript"], "hello world");
        assert!(none.get("timestampGranularity").is_none());
        assert!(none.get("timestamp_granularity").is_none());
        assert!(none.get("segments").is_none());
        assert!(none.get("words").is_none());

        let segment =
            serde_json::to_value(transcript_json(&transcript, TimestampLevel::Segment)).unwrap();
        assert_eq!(segment["timestampGranularity"], "segment");
        assert_eq!(segment["segments"][0]["startMs"], 0);
        assert_eq!(segment["segments"][0]["endMs"], 500);
        assert!(segment.get("timestamp_granularity").is_none());
        assert!(segment.get("words").is_none());

        let word =
            serde_json::to_value(transcript_json(&transcript, TimestampLevel::Word)).unwrap();
        assert_eq!(word["timestampGranularity"], "word");
        assert_eq!(word["words"][1]["text"], "world");
        assert_eq!(word["words"][1]["startMs"], 250);
        assert_eq!(word["words"][1]["endMs"], 500);
        assert!(word.get("timestamp_granularity").is_none());
    }
}
