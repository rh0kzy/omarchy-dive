//! `POST /transcriptions`: bounded WAV upload, local transcription with the
//! selected model (or the explicitly named one), native timestamps and
//! optional Global-mode output processing. Adapted in shape from Hex
//! `src/local_api/transcriptions.rs` and `timestamps.rs` (MIT, Copyright 2026
//! Christopher Langton).

use std::io::Cursor;
use std::net::TcpStream;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use crate::config::{TranscriptionDevice, TranscriptionSelection};
use crate::dictation::context::ContextSnapshot;
use crate::models::TranscriptionModelId;
use crate::paths::EnginePaths;
use crate::transcription::local_transcriber::LocalTranscriber;
use crate::transcription::service::{AudioClip, AudioError};
use crate::transcription::transcript::{TimestampLevel, Transcript, TranscriptSegment};

use super::HttpContext;
use super::http::{BodyReadError, HttpRequest, HttpResponse, read_body_bounded};
use super::processing;

#[derive(Debug)]
pub enum TranscribeError {
    ModelLoadFailed(String),
    UnsupportedTimestamps,
    Failed(String),
}

/// Model readiness seam for tests; production verifies the artifact/receipt.
pub type ModelReadyFn = Arc<dyn Fn(&EnginePaths, TranscriptionModelId) -> bool + Send + Sync>;

pub fn default_model_ready(paths: &EnginePaths, model: TranscriptionModelId) -> bool {
    if let TranscriptionModelId::Custom(id) = model {
        return crate::models::custom_status(paths, id) == crate::models::CustomStatus::Ready;
    }
    let definition = crate::models::definition(model);
    crate::models::resolve_model_file(paths, &definition).is_some()
}

/// The engine's model-transcription backend seam. Tests substitute a fake.
pub type TranscribeFn = Arc<
    dyn Fn(
            &EnginePaths,
            &TranscriptionSelection,
            TranscriptionDevice,
            &[f32],
            TimestampLevel,
            &AtomicBool,
        ) -> Result<Transcript, TranscribeError>
        + Send
        + Sync,
>;

/// Default backend: loads the requested model (or reuses the shared engine in
/// a future warm path) and transcribes the decoded 16 kHz mono clip.
pub fn default_transcribe(
    paths: &EnginePaths,
    selection: &TranscriptionSelection,
    device: TranscriptionDevice,
    samples: &[f32],
    timestamps: TimestampLevel,
    canceled: &AtomicBool,
) -> Result<Transcript, TranscribeError> {
    let mut transcriber = LocalTranscriber::load(paths, selection, device, canceled)
        .map_err(|error| TranscribeError::ModelLoadFailed(format!("{error:#}")))?;
    if !transcriber.timestamps().supported_by(timestamps) {
        return Err(TranscribeError::UnsupportedTimestamps);
    }
    if timestamps == TimestampLevel::None {
        let text = transcriber
            .transcribe_clip(samples.to_vec())
            .map_err(|error| TranscribeError::Failed(format!("{error:#}")))?;
        Ok(Transcript {
            text,
            ..Default::default()
        })
    } else {
        let mut transcript = transcriber
            .transcribe_timed(samples.to_vec())
            .map_err(|error| TranscribeError::Failed(format!("{error:#}")))?;
        if timestamps == TimestampLevel::Segment {
            transcript.words.clear();
        }
        Ok(transcript)
    }
}

pub(super) fn default_backend() -> TranscribeFn {
    Arc::new(default_transcribe)
}

pub(super) fn parse_timestamps(path: &str) -> Result<TimestampLevel, &'static str> {
    let query = path
        .split_once('?')
        .map(|(_, query)| query)
        .unwrap_or_default();
    let mut requested = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if name != "timestamps" {
            continue;
        }
        if requested.is_some() {
            return Err("invalid-request");
        }
        requested = Some(match value.as_ref() {
            "none" => TimestampLevel::None,
            "segment" => TimestampLevel::Segment,
            "word" => TimestampLevel::Word,
            _ => return Err("invalid-request"),
        });
    }
    Ok(requested.unwrap_or(TimestampLevel::None))
}

fn parse_query(path: &str) -> Result<(Option<String>, String), &'static str> {
    let query = path
        .split_once('?')
        .map(|(_, query)| query)
        .unwrap_or_default();
    let mut model: Option<String> = None;
    let mut language: Option<String> = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match name.as_ref() {
            "model" if model.is_none() => model = Some(value.into_owned()),
            "language" if language.is_none() => language = Some(value.into_owned()),
            "model" | "language" => return Err("invalid-request"),
            _ => {}
        }
    }
    Ok((model, language.unwrap_or_else(|| "en".into())))
}

fn selection_for(
    paths: &EnginePaths,
    config: &crate::config::EngineConfig,
    model_query: Option<String>,
    language: String,
) -> Result<TranscriptionSelection, &'static str> {
    if !crate::models::is_known_language(&language) {
        return Err("unsupported-model");
    }
    let model = match model_query {
        Some(value) => value
            .parse::<TranscriptionModelId>()
            .map_err(|_| "unknown-model")?,
        None => config.transcription.model,
    };
    let selection = TranscriptionSelection { model, language };
    crate::transcription::validate_selection(paths, &selection).map_err(|_| "unsupported-model")?;
    Ok(selection)
}

/// Clamps and attaches native timestamps exactly like Hex's API response.
pub(super) fn attach_timestamps(
    body: &mut serde_json::Value,
    requested: TimestampLevel,
    transcript: &Transcript,
    duration_ms: u64,
) {
    let Some(granularity) = requested.granularity() else {
        return;
    };
    body["timestampGranularity"] = serde_json::Value::String(granularity.to_owned());
    body["segments"] = serde_json::Value::Array(spans(&transcript.segments, duration_ms));
    if requested == TimestampLevel::Word {
        body["words"] = serde_json::Value::Array(spans(&transcript.words, duration_ms));
    }
}

fn spans(spans: &[TranscriptSegment], duration_ms: u64) -> Vec<serde_json::Value> {
    spans
        .iter()
        .map(|span| {
            let (start_ms, end_ms) = clamped(span, duration_ms);
            serde_json::json!({
                "text": span.text,
                "startMs": start_ms,
                "endMs": end_ms,
            })
        })
        .collect()
}

fn clamped(span: &TranscriptSegment, duration_ms: u64) -> (i64, i64) {
    let duration = i64::try_from(duration_ms).unwrap_or(i64::MAX);
    let start = span.start_ms.clamp(0, duration.max(0));
    let end = span.end_ms.clamp(start, duration.max(start));
    (start, end)
}

pub(super) fn serve(
    stream: &mut TcpStream,
    request: &HttpRequest,
    context: &HttpContext,
) -> Option<HttpResponse> {
    let process_wanted = match processing::wanted(&request.path) {
        Ok(wanted) => wanted,
        Err(code) => return Some(HttpResponse::code(400, code)),
    };
    let guard = if process_wanted {
        match processing::gate(&context.processing) {
            Ok(guard) => Some(guard),
            Err(response) => return Some(response),
        }
    } else {
        None
    };
    let timestamps = match parse_timestamps(&request.path) {
        Ok(timestamps) => timestamps,
        Err(code) => return Some(HttpResponse::code(400, code)),
    };
    if !request.has_content_type("audio/wav") {
        return Some(HttpResponse::code(415, "unsupported-audio"));
    }
    let Some(content_length) = request.content_length else {
        return Some(HttpResponse::code(411, "length-required"));
    };
    if content_length > super::MAX_AUDIO_BYTES {
        return Some(HttpResponse::code(413, "resource-exhausted"));
    }
    let (model_query, language_query) = match parse_query(&request.path) {
        Ok(query) => query,
        Err(code) => return Some(HttpResponse::code(400, code)),
    };
    let config = context.config();
    let selection = match selection_for(&context.paths, &config, model_query, language_query) {
        Ok(selection) => selection,
        Err(code) => return Some(HttpResponse::code(400, code)),
    };
    if !(context.model_ready)(&context.paths, selection.model) {
        return Some(HttpResponse::code(409, "model-not-ready"));
    }
    let mut body = request.body_prefix.clone();
    if let Err(error) = read_body_bounded(
        stream,
        content_length,
        &mut body,
        &context.shutdown,
        super::MAX_AUDIO_BYTES,
        super::UPLOAD_DEADLINE,
    ) {
        return match error {
            BodyReadError::ResourceExhausted => Some(HttpResponse::code(413, "resource-exhausted")),
            BodyReadError::Invalid | BodyReadError::Io(_) => {
                Some(HttpResponse::code(400, "invalid-audio"))
            }
            BodyReadError::Deadline => Some(HttpResponse::code(408, "upload-timeout")),
            BodyReadError::Shutdown => None,
        };
    }
    let clip = match AudioClip::decode_wav(Cursor::new(body)) {
        Ok(clip) => clip,
        Err(AudioError::ResourceExhausted) => {
            return Some(HttpResponse::code(413, "resource-exhausted"));
        }
        Err(AudioError::Unsupported) => return Some(HttpResponse::code(415, "unsupported-audio")),
        Err(AudioError::Invalid) => return Some(HttpResponse::code(400, "invalid-audio")),
    };
    let duration_ms = clip.duration_ms;
    let language = selection.language.clone();
    let transcript = match (context.transcribe)(
        &context.paths,
        &selection,
        config.transcription_device,
        clip.samples(),
        timestamps,
        &context.shutdown,
    ) {
        Ok(transcript) => transcript,
        Err(TranscribeError::UnsupportedTimestamps) => {
            return Some(HttpResponse::code(422, "unsupported-timestamps"));
        }
        Err(TranscribeError::ModelLoadFailed(error)) => {
            tracing::error!(%error, "transcription model could not load");
            return Some(HttpResponse::code(500, "model-load-failed"));
        }
        Err(TranscribeError::Failed(error)) => {
            tracing::error!(%error, "local transcription failed");
            return Some(HttpResponse::code(500, "transcription-failed"));
        }
    };
    let mut response = serde_json::json!({
        "transcript": &transcript.text,
        "durationMs": duration_ms,
    });
    attach_timestamps(&mut response, timestamps, &transcript, duration_ms);
    processing::attach(
        &mut response,
        guard.as_ref(),
        &transcript.text,
        &language,
        &ContextSnapshot::default(),
        &config,
        &context.shutdown,
    );
    Some(HttpResponse::json(200, &response))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn span(start_ms: i64, end_ms: i64, text: &str) -> TranscriptSegment {
        TranscriptSegment {
            start_ms,
            end_ms,
            text: text.into(),
        }
    }

    #[test]
    fn timestamps_attach_only_when_requested_and_clamp_to_duration() {
        let transcript = Transcript {
            text: "hello".into(),
            segments: vec![span(0, 2_000, "hello")],
            words: vec![span(400, 2_000, "hello")],
        };
        let mut body = serde_json::json!({ "transcript": "hello", "durationMs": 480 });
        attach_timestamps(&mut body, TimestampLevel::None, &transcript, 480);
        assert!(body.get("segments").is_none());
        attach_timestamps(&mut body, TimestampLevel::Word, &transcript, 480);
        assert_eq!(body["timestampGranularity"], "word");
        assert_eq!(body["segments"][0]["endMs"], 480);
        assert_eq!(body["words"][0]["endMs"], 480);
        let mut segment = serde_json::json!({ "transcript": "hello", "durationMs": 480 });
        attach_timestamps(&mut segment, TimestampLevel::Segment, &transcript, 480);
        assert_eq!(segment["timestampGranularity"], "segment");
        assert!(segment.get("words").is_none());
    }

    #[test]
    fn timestamp_query_parses_levels_and_rejects_bad_or_repeated() {
        assert_eq!(
            parse_timestamps("/transcriptions"),
            Ok(TimestampLevel::None)
        );
        assert_eq!(
            parse_timestamps("/transcriptions?timestamps=segment"),
            Ok(TimestampLevel::Segment)
        );
        assert_eq!(
            parse_timestamps("/transcriptions?timestamps=word"),
            Ok(TimestampLevel::Word)
        );
        for query in [
            "timestamps=",
            "timestamps=loud",
            "timestamps=word&timestamps=word",
        ] {
            assert_eq!(
                parse_timestamps(&format!("/transcriptions?{query}")),
                Err("invalid-request")
            );
        }
    }
}
