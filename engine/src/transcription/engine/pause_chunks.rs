//! Background offline encoding of completed pause-separated chunks during
//! long dictations.
//!
//! When a capture has no live stream (for example Unified English with Live
//! Text off, or a non-streaming GGUF model), short dictations (<5 s) send
//! nothing until release and take the single-clip offline path untouched. Once
//! the speaker talks past the dictation minimum and pauses cleanly, each
//! sealed chunk runs through the exact same offline whole-clip decoder on the
//! single [`TranscriptionEngine`] thread while capture continues. Release then
//! decodes only the unencoded tail and joins the pieces in order.
//!
//! Labs › Words on screen reads the window as the capture becomes real, long
//! before the first chunk seals, so each chunk is decoded with the terms that
//! read found by then. Release
//! keeps the chunks only when every one heard exactly the capture's final
//! terms; a read that landed after a chunk sealed decodes the whole clip.

use std::ops::Range;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::Sender;
use std::time::Instant;

use transcribe_cpp::CancelToken;

use crate::config::TranscriptionSelection;
use crate::transcription::pause_segmenter::{FRAME_SAMPLES, PauseSegmenter, SpeechFrames};

use super::{Command, HeldModel, Job, Offline, Source, Transcribed, Worker, held};
use crate::transcription::Heard;

/// Most sealed chunks allowed to be queued or running on the engine at once.
/// Keeps the queue strictly bounded on slow devices; any pause that arrives
/// while full stays unsealed so the next pause or release picks it up cleanly.
const MAX_IN_FLIGHT_CHUNKS: usize = 2;
/// Leading room audio kept before the first non-quiet frame of a chunk (100 ms
/// at 16 kHz). Keeps opening phonemes intact while preventing long inter-chunk
/// pauses at the start of a slice from biasing Unified English into
/// unpunctuated output.
const CHUNK_LEAD_IN_SAMPLES: usize = 1_600;
/// Maximum quiet tail sent to the decoder (80 ms at 16 kHz).
const CHUNK_TAIL_SAMPLES: usize = 1_280;

/// One capture's background pause-chunk pre-encoder.
///
/// Short dictations that never cross a pause cut submit zero commands and fall
/// straight through to the untouched single-clip offline path. Dropping before
/// finish (cancel, short tap, near-silent discard, or model/vocabulary
/// mismatch) aborts any in-flight chunk and discards cached results.
pub struct PauseChunks {
    id: u64,
    selection: TranscriptionSelection,
    /// Terms from the caller's screen context, read at finish seams.
    screen_terms: Vec<String>,
    /// The screen terms the submitted chunks were decoded with, and whether
    /// they differed from one chunk to the next.
    heard: Option<Vec<String>>,
    mixed_terms: bool,
    cancel: CancelToken,
    in_flight: Arc<AtomicUsize>,
    requests: Arc<AtomicU64>,
    commands: Sender<Command>,
    segmenter: PauseSegmenter,
    scanned: usize,
    sealed_end: usize,
    submitted: usize,
    finished: bool,
}

impl PauseChunks {
    pub(super) fn new(
        id: u64,
        selection: TranscriptionSelection,
        requests: Arc<AtomicU64>,
        commands: Sender<Command>,
    ) -> Self {
        Self {
            id,
            selection,
            screen_terms: Vec::new(),
            heard: None,
            mixed_terms: false,
            cancel: CancelToken::new(),
            in_flight: Arc::new(AtomicUsize::new(0)),
            requests,
            commands,
            segmenter: PauseSegmenter::for_dictation(),
            scanned: 0,
            sealed_end: 0,
            submitted: 0,
            finished: false,
        }
    }

    /// Sets caller-provided screen terms for this capture's chunks.
    pub(crate) fn with_screen_terms_vec(mut self, screen_terms: Vec<String>) -> Self {
        self.screen_terms = screen_terms;
        self
    }

    /// Scans newly available 16 kHz audio in final-clip coordinates and
    /// enqueues any newly sealed pause-separated chunk to the engine.
    pub(crate) fn observe(&mut self, recorded: &[f32]) {
        if recorded.len() <= self.scanned {
            return;
        }
        let fresh = &recorded[self.scanned..];
        self.scanned = recorded.len();
        for block in fresh.chunks(FRAME_SAMPLES) {
            let Some(cut) = self.segmenter.push(block) else {
                continue;
            };
            if cut <= self.sealed_end || cut > recorded.len() {
                continue;
            }
            if self.in_flight.load(Ordering::Acquire) >= MAX_IN_FLIGHT_CHUNKS {
                self.segmenter.set_piece_start(self.sealed_end);
                continue;
            }
            let samples = recorded[self.sealed_end..cut].to_vec();
            let screen_terms = self.screen_terms.clone();
            self.in_flight.fetch_add(1, Ordering::AcqRel);
            self.requests.fetch_add(1, Ordering::AcqRel);
            let command = Command::PreEncodeChunk(PreEncodeChunk {
                session: self.id,
                selection: self.selection.clone(),
                cancel: self.cancel.clone(),
                in_flight: self.in_flight.clone(),
                samples,
                screen_terms: screen_terms.clone(),
            });
            if self.commands.send(command).is_ok() {
                self.sealed_end = cut;
                self.submitted += 1;
                match &self.heard {
                    Some(heard) => self.mixed_terms |= *heard != screen_terms,
                    None => self.heard = Some(screen_terms),
                }
            } else {
                self.in_flight.fetch_sub(1, Ordering::AcqRel);
            }
        }
    }

    /// Whether the chunks were encoded against `selection`. A capture whose
    /// selection changed mid-hold drops this handle and decodes whole.
    pub(crate) fn matches_selection(&self, selection: &TranscriptionSelection) -> bool {
        &self.selection == selection
    }

    /// Whether these chunks may stand in for the start of a clip finished
    /// with `selection` and the capture's final `screen_terms`. A model that
    /// reads vocabulary (`uses_terms`) needs every chunk to have heard exactly
    /// those terms; one that ignores them only needs the same model.
    pub(crate) fn reusable_for(
        &self,
        selection: &TranscriptionSelection,
        screen_terms: &[String],
        uses_terms: bool,
    ) -> bool {
        if !self.matches_selection(selection) {
            return false;
        }
        let heard_these = self.submitted == 0
            || (!self.mixed_terms && self.heard.as_deref() == Some(screen_terms));
        if uses_terms && !heard_these {
            // Counts only: a term is never logged.
            tracing::info!(
                chunks = self.submitted,
                screen_terms = screen_terms.len(),
                heard_terms = self.heard.as_ref().map_or(0, Vec::len),
                "pause chunks heard other screen terms; transcribing the full clip"
            );
            return false;
        }
        true
    }

    /// Converts into finish metadata, or `None` when no chunk was submitted so
    /// the finish takes the ordinary single-clip path.
    pub(super) fn into_finish(mut self) -> Option<PauseChunkFinish> {
        self.finished = true;
        (self.submitted > 0).then(|| PauseChunkFinish {
            session: self.id,
            sealed_end: self.sealed_end,
            model: self.selection.model,
            cancel: self.cancel.clone(),
            screen_terms: self.heard.take().unwrap_or_default(),
        })
    }

    #[cfg(test)]
    pub(crate) fn submitted_chunks(&self) -> usize {
        self.submitted
    }

    #[cfg(test)]
    pub(crate) fn sealed_end(&self) -> usize {
        self.sealed_end
    }
}

impl Drop for PauseChunks {
    fn drop(&mut self) {
        if !self.finished {
            self.cancel.cancel();
            if self.submitted > 0 {
                let _ = self
                    .commands
                    .send(Command::CancelChunks { session: self.id });
            }
        }
    }
}

/// One sealed pause-separated chunk queued for offline decoding on the engine.
pub(crate) struct PreEncodeChunk {
    pub(super) session: u64,
    pub(super) selection: TranscriptionSelection,
    pub(super) cancel: CancelToken,
    pub(super) in_flight: Arc<AtomicUsize>,
    pub(super) samples: Vec<f32>,
    /// Labs › Words on screen's terms for this capture when it sealed.
    pub(super) screen_terms: Vec<String>,
}

/// Finish-time descriptor verifying that the engine's cached chunks cover
/// `0..sealed_end` of the final clip contiguously.
pub(crate) struct PauseChunkFinish {
    pub(super) session: u64,
    pub(super) sealed_end: usize,
    model: crate::models::TranscriptionModelId,
    pub(super) cancel: CancelToken,
    /// Labs › Words on screen's terms the chunks were decoded with, so a join
    /// keeps a term's capital.
    pub(super) screen_terms: Vec<String>,
}

/// Cached chunk transcripts held on the engine thread for the active capture.
pub(super) struct ChunkCache {
    session: u64,
    covered_samples: usize,
    texts: Vec<String>,
    /// The language the model reported for each of `texts`, if any.
    languages: Vec<Option<String>>,
    /// Where each of `texts` lies in the capture's clip, so a seam can be
    /// decoded again without the rest of the clip.
    spans: Vec<Range<usize>>,
    /// The model selection the chunks were decoded with.
    selection: Option<TranscriptionSelection>,
    failed: bool,
}

/// The cached transcripts that cover a finish's sealed prefix.
pub(super) struct Prefix {
    pub(super) texts: Vec<String>,
    pub(super) languages: Vec<Option<String>>,
    pub(super) spans: Vec<Range<usize>>,
    pub(super) selection: Option<TranscriptionSelection>,
}

impl ChunkCache {
    pub(super) fn matches(&self, session: u64) -> bool {
        self.session == session
    }
}

struct InFlightGuard(Arc<AtomicUsize>);

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Decodes one sealed chunk on the worker thread using `run_chunk`, updating
/// `cache`. Any cancellation, model mismatch, or decode failure marks the
/// session unusable so release falls back to decoding the full clip.
pub(super) fn handle_chunk(
    cache: &mut Option<ChunkCache>,
    chunk: PreEncodeChunk,
    run_chunk: impl FnOnce(&TranscriptionSelection, Vec<f32>, &CancelToken) -> Result<Heard, String>,
) {
    let _guard = InFlightGuard(chunk.in_flight);
    if chunk.cancel.is_cancelled() {
        return;
    }
    let entry = match cache {
        Some(existing) if existing.session == chunk.session => existing,
        slot => slot.insert(ChunkCache {
            session: chunk.session,
            covered_samples: 0,
            texts: Vec::new(),
            languages: Vec::new(),
            spans: Vec::new(),
            selection: Some(chunk.selection.clone()),
            failed: false,
        }),
    };
    if entry.failed {
        return;
    }
    let chunk_len = chunk.samples.len();
    // Only a detector verdict of silence counts as quiet; a detector that is
    // still downloading or unavailable says nothing about this chunk.
    let detected = crate::transcription::speech_detector::contains_speech(&chunk.samples);
    let unheard = detected == Some(false);
    if !worth_decoding(unheard, &chunk.samples) {
        entry.covered_samples += chunk_len;
        return;
    }
    let samples = trim_leading_silence(trim_trailing_silence(chunk.samples));
    let started = Instant::now();
    match run_chunk(&chunk.selection, samples, &chunk.cancel) {
        Ok(heard) if !chunk.cancel.is_cancelled() => {
            let text = drop_silence_phrase(unheard, heard.text);
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                entry.texts.push(trimmed.to_string());
                entry.languages.push(heard.language);
                let start = entry.covered_samples;
                entry.spans.push(start..start + chunk_len);
            } else if detected == Some(true) {
                // The detector confirmed speech in this chunk and the decoder
                // returned none of it. Counting it as covered would let
                // release reuse an empty prefix and drop the clause (#3900);
                // fail the cache so release transcribes the whole clip.
                tracing::warn!(
                    session = chunk.session,
                    chunk_ms = chunk_len / 16,
                    "a pause chunk with speech decoded empty; transcribing the full clip"
                );
                entry.failed = true;
                return;
            }
            entry.covered_samples += chunk_len;
            tracing::debug!(
                session = chunk.session,
                chunk_ms = chunk_len / 16,
                decode_ms = started.elapsed().as_millis(),
                chunks = entry.texts.len(),
                "pre-encoded dictation pause chunk"
            );
        }
        Ok(_) => {
            entry.failed = true;
        }
        Err(reason) => {
            tracing::warn!(
                session = chunk.session,
                %reason,
                "background pause chunk failed; will transcribe full clip on finish"
            );
            entry.failed = true;
        }
    }
}

/// Claims the cached prefix texts when they cover `0..finish.sealed_end`
/// contiguously and without error.
pub(super) fn take_usable(
    cache: &mut Option<ChunkCache>,
    finish: &PauseChunkFinish,
    clip_len: usize,
) -> Result<Prefix, &'static str> {
    let cached = cache.take();
    if finish.sealed_end > clip_len {
        return Err("sealed chunks exceeded the clip's end");
    }
    let Some(entry) = cached.filter(|entry| entry.session == finish.session) else {
        return Err("pre-encoded pause chunks were not available");
    };
    if entry.failed {
        return Err("a pre-encoded pause chunk failed");
    }
    if entry.covered_samples != finish.sealed_end {
        return Err("pre-encoded pause chunks did not cover the sealed prefix");
    }
    Ok(Prefix {
        texts: entry.texts,
        languages: entry.languages,
        spans: entry.spans,
        selection: entry.selection,
    })
}

/// Whether a pause chunk or the tail after the last one goes to the decoder.
/// The speech detector alone misses short, soft last words ("they can't
/// be", "way too token heavy") on a few hundred milliseconds of audio, and a
/// skipped tail drops them from the dictation. Audio with a voiced run at
/// speech level ([`VOICED_RUN_FRAMES`]) is decoded; only a piece that is
/// quiet by both measures is skipped. A key click in a quiet room lasts a
/// frame or two, and decoding it alone lets Whisper invent text (#4097).
/// `unheard` is [`detector_heard_nothing`] for the same samples.
fn worth_decoding(unheard: bool, samples: &[f32]) -> bool {
    !unheard || speech_level(samples)
}

/// Whether the speech detector ran and heard no speech in `samples`, so the
/// piece reached the decoder only by its level ([`worth_decoding`]).
pub(super) fn detector_heard_nothing(samples: &[f32]) -> bool {
    !crate::transcription::gguf_session::chunk_may_hold_speech(samples)
}

/// Drops the decode of a piece the detector heard nothing in when it is only
/// a stock phrase Whisper invents for silence ("Thank you.", "Okay.", #3573),
/// so a breath after the last word no longer appends one.
pub(super) fn drop_silence_phrase(unheard: bool, text: String) -> String {
    if unheard && crate::transcription::subtitle_credits::is_silence_phrase(&text) {
        String::new()
    } else {
        text
    }
}

/// Consecutive 20 ms speech-level frames (100 ms) a piece the detector heard
/// nothing in needs before it is decoded: shorter than a spoken syllable,
/// longer than a key click.
const VOICED_RUN_FRAMES: usize = 5;

/// Whether a run of [`VOICED_RUN_FRAMES`] frames rises to speech over the
/// piece's own noise floor.
fn speech_level(samples: &[f32]) -> bool {
    let mut frames = SpeechFrames::default();
    let mut run = 0;
    samples.as_chunks::<FRAME_SAMPLES>().0.iter().any(|frame| {
        run = if frames.classify(frame).speech {
            run + 1
        } else {
            0
        };
        run >= VOICED_RUN_FRAMES
    })
}

/// Trims excess leading silence before the first non-quiet frame down to
/// [`CHUNK_LEAD_IN_SAMPLES`]. Leaves an all-quiet slice untouched so quiet
/// microphones (#841) are never stripped.
pub(crate) fn trim_leading_silence(mut samples: Vec<f32>) -> Vec<f32> {
    let mut frames = SpeechFrames::default();
    let mut first_active = None;
    for (index, frame) in samples.as_chunks::<FRAME_SAMPLES>().0.iter().enumerate() {
        if !frames.classify(frame).quiet {
            first_active = Some(index * FRAME_SAMPLES);
            break;
        }
    }
    if let Some(active) = first_active {
        let trim = active.saturating_sub(CHUNK_LEAD_IN_SAMPLES);
        if trim > 0 {
            samples.drain(..trim);
        }
    }
    samples
}

/// Caps only confirmed quiet tail frames; original sample coverage is counted
/// before this trim, so the next chunk still starts at the pause midpoint.
pub(super) fn trim_trailing_silence(mut samples: Vec<f32>) -> Vec<f32> {
    let frames = samples.as_chunks::<FRAME_SAMPLES>().0;
    // A fixed whole-chunk floor cannot climb into continuous speech.
    let floor = frames
        .iter()
        .map(|frame| SpeechFrames::level_db(frame))
        .fold(f32::INFINITY, f32::min);
    if let Some(index) = frames
        .iter()
        .rposition(|frame| !SpeechFrames::quiet_at(SpeechFrames::level_db(frame), floor))
    {
        let end = (index + 1) * FRAME_SAMPLES;
        samples.truncate(samples.len().min(end + CHUNK_TAIL_SAMPLES));
    }
    samples
}

/// Joins non-empty chunk transcripts and the tail transcript without inserting
/// ASCII spaces between adjacent spaceless CJK characters. A piece that follows
/// one ending without sentence punctuation loses a bogus leading capital, since
/// each chunk was decoded as its own clip: "they No longer" reads "they no
/// longer", while names, acronyms, camelCase, "I", and active terms stay.
pub(super) fn join_transcripts(prefix: Vec<String>, tail: &str, terms: &[String]) -> String {
    let mut pieces: Vec<String> = Vec::with_capacity(prefix.len() + 1);
    for piece in prefix.into_iter().chain(std::iter::once(tail.to_string())) {
        let piece = piece.trim();
        if piece.is_empty() {
            continue;
        }
        let piece = match pieces.last_mut() {
            Some(previous) => super::pause_casing::join(previous, piece, terms),
            None => piece.to_string(),
        };
        pieces.push(piece);
    }
    crate::transcription::cjk_spacing::join_pieces(pieces.iter().map(String::as_str))
}

pub(super) fn transcribe_dictation_chunk(
    model: &mut HeldModel,
    samples: Vec<f32>,
    skip_pauses: bool,
    screen_terms: &[String],
) -> Result<Heard, String> {
    let model_id = model.model_id();
    model.with_screen_terms(screen_terms, |model| {
        let samples = super::padded_whole_clip(samples, skip_pauses, Some(model_id));
        model
            .transcribe_with_language(&samples)
            .map_err(|error| format!("{error:#}"))
    })
}

impl Worker {
    pub(super) fn pre_encode_chunk(&mut self, chunk: PreEncodeChunk) {
        let running = &self.running;
        let slot = &mut self.slot;
        let held_state = &self.held;
        let paths = self.load_paths.as_ref();
        let device = self.device;
        let skip_pauses = self.skip_pauses;
        let screen_terms = chunk.screen_terms.clone();
        let cache = &mut self.chunk_cache;
        handle_chunk(cache, chunk, |selection, samples, cancel| {
            running.enter(cancel);
            let Some(model) = super::reload_if_parked(slot, held_state, paths, device) else {
                return Err("the speech model could not be reloaded".into());
            };
            let Some(held_model) = held(model, selection) else {
                return Err("the speech model changed during capture".into());
            };
            crate::transcription::gguf_session::with_job_cancel(cancel, || {
                transcribe_dictation_chunk(held_model, samples, skip_pauses, &screen_terms)
            })
        });
    }

    pub(super) fn run_chunked_finish(
        &mut self,
        finish: PauseChunkFinish,
        clip: Vec<f32>,
        offline: Offline,
        job: Job,
    ) {
        if job.cancel.is_cancelled() {
            self.chunk_cache = None;
            job.finish(Err("transcription was abandoned".into()));
            return;
        }
        let started = Instant::now();
        self.start(&job);
        // Active terms keep their own capital at a chunk start ("Alice",
        // "Monday"); the saved list and the capture's screen terms both apply.
        let mut terms = finish.screen_terms.clone();
        terms.extend(crate::dictation::vocabulary::terms());
        let prefix = match take_usable(&mut self.chunk_cache, &finish, clip.len()) {
            Ok(texts) => texts,
            Err(reason) => {
                tracing::info!(
                    session = finish.session,
                    %reason,
                    "pre-encoded pause chunks unusable; transcribing the full clip"
                );
                self.offline(
                    clip,
                    offline,
                    Source::Offline,
                    started,
                    job,
                    &finish.screen_terms,
                );
                return;
            }
        };
        let chunks = prefix.texts.len();
        // Each cached piece's own report; a seam decoded again hears the
        // same audio, so it adds nothing to them.
        let chunk_languages = prefix.languages.clone();
        let language = |tail: Option<Option<&str>>| {
            crate::transcription::transcript::agreed_language(
                chunk_languages.iter().map(Option::as_deref).chain(tail),
            )
        };
        let sealed_tail = &clip[finish.sealed_end..];
        let tail_skipped = sealed_tail.is_empty()
            || !worth_decoding(detector_heard_nothing(sealed_tail), sealed_tail);
        let windows = super::pause_seams::seam_windows(&prefix.texts, !tail_skipped);
        let (prefix, tail_start) = if windows.is_empty() {
            (prefix.texts, finish.sealed_end)
        } else {
            // Counts only: the transcript is never logged.
            tracing::info!(
                session = finish.session,
                chunks,
                windows = windows.len(),
                "a pause chunk ended in a question mark; decoding the pieces around it again"
            );
            match self.redecode_seams(prefix, &windows, !tail_skipped, &clip, &finish, &job.cancel)
            {
                Ok(redecoded) => redecoded,
                Err(_) if job.cancel.is_cancelled() => {
                    self.publish_slot();
                    job.finish(Err("transcription was abandoned".into()));
                    return;
                }
                Err(reason) => {
                    tracing::info!(
                        session = finish.session,
                        %reason,
                        "could not decode a question mark's seam again; transcribing the full clip"
                    );
                    self.offline(
                        clip,
                        offline,
                        Source::Offline,
                        started,
                        job,
                        &finish.screen_terms,
                    );
                    return;
                }
            }
        };
        let tail = clip[tail_start..].to_vec();
        let tail_ms = tail.len() / 16;
        let unheard = !tail.is_empty() && detector_heard_nothing(&tail);
        if tail_skipped {
            let text = join_transcripts(prefix, "", &terms);
            let finish_ms = started.elapsed().as_millis() as u64;
            tracing::info!(
                chunks,
                tail_ms,
                tail_skipped = true,
                finish_ms,
                "finished chunked dictation"
            );
            job.finish(Ok(Transcribed {
                model: Some(finish.model),
                text,
                language: language(None),
                ocr_prompt: None,
                source: Source::Chunked,
                finish_ms,
            }));
            return;
        }
        self.running.enter(&job.cancel);
        let Some(model) = self.model() else {
            let reason = match self.slot.reload_error() {
                Some(error) => format!("the speech model could not be reloaded: {error}"),
                None => "the speech model could not be reloaded".into(),
            };
            job.finish(Err(reason));
            return;
        };
        let tail = trim_leading_silence(tail);
        let screen_terms = finish.screen_terms.clone();
        let result = crate::transcription::gguf_session::with_job_cancel(&job.cancel, || {
            model.with_screen_terms(&screen_terms, |model| offline(model, tail))
        })
        .map(|tail| {
            let tail_text = drop_silence_phrase(unheard, tail.text);
            // A tail that came out empty heard nothing to report on.
            let language =
                language((!tail_text.trim().is_empty()).then_some(tail.language.as_deref()));
            let text = join_transcripts(prefix, &tail_text, &terms);
            let finish_ms = started.elapsed().as_millis() as u64;
            tracing::info!(
                chunks,
                tail_ms,
                tail_skipped = false,
                finish_ms,
                "finished chunked dictation"
            );
            Transcribed {
                model: super::model_id(model),
                text,
                language,
                ocr_prompt: tail.ocr_prompt,
                source: Source::Chunked,
                finish_ms,
            }
        });
        self.publish_slot();
        job.finish(result);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use crate::config::TranscriptionSelection;
    use crate::models::TranscriptionModelId;
    use crate::transcription::pause_segmenter::tests::utterance;

    use super::*;

    fn selection() -> TranscriptionSelection {
        TranscriptionSelection {
            model: TranscriptionModelId::ParakeetUnifiedEnglish,
            language: "en".into(),
        }
    }

    #[test]
    fn join_transcripts_preserves_english_spaces_and_omits_bogus_cjk_spaces() {
        assert_eq!(
            join_transcripts(vec!["First sentence.".into()], "Second sentence.", &[]),
            "First sentence. Second sentence."
        );
        assert_eq!(
            join_transcripts(
                vec!["帮我把这个功能".into(), "测试一下".into()],
                "再合并",
                &[]
            ),
            "帮我把这个功能测试一下再合并"
        );
        assert_eq!(
            join_transcripts(vec!["帮我把这个".into()], "PR merge 一下", &[]),
            "帮我把这个 PR merge 一下"
        );
    }

    #[test]
    fn join_transcripts_lowercases_an_ordinary_word_started_mid_sentence() {
        assert_eq!(
            join_transcripts(
                vec!["along the lines that they".into()],
                "No longer allow it.",
                &[]
            ),
            "along the lines that they no longer allow it."
        );
        assert_eq!(
            join_transcripts(vec!["finish the work.".into()], "No longer needed.", &[]),
            "finish the work. No longer needed."
        );
        assert_eq!(
            join_transcripts(vec!["talk to".into()], "I think so.", &[]),
            "talk to I think so."
        );
        assert_eq!(
            join_transcripts(vec!["swap the".into()], "API keys.", &[]),
            "swap the API keys."
        );
        let terms = vec!["Alice".to_string()];
        assert_eq!(
            join_transcripts(vec!["ask".into()], "Alice about it.", &terms),
            "ask Alice about it."
        );
    }

    #[test]
    fn deferred_cut_retries_at_the_next_pause_without_a_new_minimum_piece() {
        let (tx, rx) = mpsc::channel();
        let mut chunks = PauseChunks::new(77, selection(), Arc::new(AtomicU64::new(0)), tx);
        let mut audio = utterance(&[(13_000, 800), (13_000, 800), (13_000, 800)], -70.0);
        chunks.observe(&audio);
        assert_eq!(chunks.submitted_chunks(), 2);
        let sealed = chunks.sealed_end();
        let Command::PreEncodeChunk(first) = rx.try_recv().unwrap() else {
            panic!("chunk")
        };
        handle_chunk(&mut None, first, |_, _, _| Ok("first".into()));
        audio.extend(utterance(&[(2_000, 800)], -70.0));
        chunks.observe(&audio);
        assert_eq!(chunks.submitted_chunks(), 3);
        assert!(chunks.sealed_end() > sealed);
        assert!(chunks.sealed_end() < audio.len());
    }

    #[test]
    fn dropping_unsubmitted_or_cancelled_chunks_aborts_and_notifies_engine() {
        let (tx, rx) = mpsc::channel();
        let requests = Arc::new(AtomicU64::new(0));
        let mut chunks = PauseChunks::new(9, selection(), requests, tx);
        let audio = utterance(&[(13_000, 800), (2_000, 0)], -70.0);
        chunks.observe(&audio);
        assert_eq!(chunks.submitted_chunks(), 1);
        let Command::PreEncodeChunk(chunk) = rx.try_recv().unwrap() else {
            panic!("expected PreEncodeChunk");
        };
        assert!(!chunk.cancel.is_cancelled());
        drop(chunks);
        assert!(chunk.cancel.is_cancelled());
        assert!(matches!(
            rx.try_recv(),
            Ok(Command::CancelChunks { session: 9 })
        ));
        let mut cache = None;
        let mut ran = false;
        handle_chunk(&mut cache, chunk, |_, _, _| {
            ran = true;
            Ok("should not run".into())
        });
        assert!(!ran);
        assert!(cache.is_none());
    }

    #[test]
    #[allow(clippy::single_range_in_vec_init)]
    fn failed_or_over_end_chunks_refuse_and_trigger_full_clip_fallback() {
        let (tx, rx) = mpsc::channel();
        let mut chunks = PauseChunks::new(5, selection(), Arc::new(AtomicU64::new(0)), tx);
        let audio = utterance(&[(13_000, 800), (2_000, 0)], -70.0);
        chunks.observe(&audio);
        let Command::PreEncodeChunk(chunk) = rx.try_recv().unwrap() else {
            panic!("expected chunk");
        };
        let mut cache = None;
        handle_chunk(&mut cache, chunk, |_, _, _| Err("model changed".into()));
        let finish = chunks.into_finish().unwrap();
        assert!(take_usable(&mut cache, &finish, audio.len()).is_err());
        let mut cache = Some(ChunkCache {
            session: 5,
            covered_samples: finish.sealed_end,
            texts: vec!["Hello.".into()],
            languages: vec![None],
            spans: vec![0..1],
            selection: None,
            failed: false,
        });
        assert!(take_usable(&mut cache, &finish, finish.sealed_end - 1).is_err());
    }

    fn finish_for(session: u64, sealed_end: usize) -> PauseChunkFinish {
        PauseChunkFinish {
            session,
            sealed_end,
            model: selection().model,
            cancel: CancelToken::new(),
            screen_terms: Vec::new(),
        }
    }

    fn speech_chunk(session: u64, audio: Vec<f32>) -> PreEncodeChunk {
        PreEncodeChunk {
            session,
            selection: selection(),
            cancel: CancelToken::new(),
            in_flight: Arc::new(AtomicUsize::new(0)),
            samples: audio,
            screen_terms: Vec::new(),
        }
    }

    #[test]
    fn an_empty_decode_of_a_chunk_that_holds_speech_falls_back_to_the_whole_clip() {
        let _heard = crate::transcription::speech_detector::override_for_test(Some(true));
        let audio = utterance(&[(4_000, 800)], -70.0);
        let len = audio.len();
        let mut cache = None;
        handle_chunk(&mut cache, speech_chunk(31, audio), |_, _, _| {
            Ok(String::new().into())
        });
        assert!(cache.as_ref().expect("cache entry").failed);
        handle_chunk(
            &mut cache,
            speech_chunk(31, utterance(&[(2_000, 0)], -70.0)),
            |_, _, _| Ok("Later.".into()),
        );
        assert!(cache.as_ref().expect("cache entry").failed);
        assert!(take_usable(&mut cache, &finish_for(31, len), len).is_err());
    }

    #[test]
    fn an_empty_decode_of_a_quiet_piece_still_covers_it() {
        let _silent = crate::transcription::speech_detector::override_for_test(Some(false));
        let audio = vec![0.0_f32; 16_000];
        let len = audio.len();
        let mut cache = None;
        handle_chunk(&mut cache, speech_chunk(32, audio), |_, _, _| {
            panic!("a quiet piece must not decode")
        });
        let entry = cache.as_ref().expect("cache entry");
        assert!(!entry.failed);
        assert_eq!(entry.covered_samples, len);
        assert!(take_usable(&mut cache, &finish_for(32, len), len).is_ok());
    }

    #[test]
    fn trim_leading_silence_keeps_lead_in_and_handles_all_quiet() {
        let mut samples = vec![0.0; 8_000];
        samples.extend(utterance(&[(1_000, 0)], -70.0));
        let original = samples.len();
        let trimmed = trim_leading_silence(samples);
        assert_eq!(trimmed.len(), original - (8_000 - CHUNK_LEAD_IN_SAMPLES));
        let quiet = vec![0.0; 4_000];
        assert_eq!(trim_leading_silence(quiet).len(), 4_000);
    }
}
