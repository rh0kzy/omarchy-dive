//! Decodes a long dictation's pause seams again where a chunk ended in a
//! question mark.
//!
//! Each pause chunk is punctuated without the words after it, so a clause cut
//! at a pause often gains a `?` that splits one sentence ("whether the backup
//! finished? And then send me the log", #3581). Text alone cannot tell such a
//! mark from a real question, so release decodes the audio around that seam
//! again as one clip: the chunk that asks and the piece after it. Every other
//! chunk keeps its cached transcript, so one real question early in a long
//! dictation no longer decodes the whole clip again (#3719). A window whose
//! new text still ends in a question mark while a piece follows stopped
//! mid-question too, so it grows by the next piece and decodes again (#3890).

use std::collections::VecDeque;
use std::ops::Range;

use transcribe_cpp::CancelToken;

use super::Worker;
use super::pause_casing::asks_at_seam;
use super::pause_chunks::{
    PauseChunkFinish, Prefix, detector_heard_nothing, drop_silence_phrase,
    transcribe_dictation_chunk, trim_leading_silence, trim_trailing_silence,
};

/// The runs of pieces to decode again as one clip each, as index ranges over
/// `texts` followed by the decoded tail when `tail_follows`. A run starts at a
/// piece that ends in a question mark and has a piece after it, and ends at
/// the first following piece that does not; the dictation's own last piece may
/// end in a real question and never starts a run.
pub(super) fn seam_windows(texts: &[String], tail_follows: bool) -> Vec<Range<usize>> {
    let pieces = texts.len() + usize::from(tail_follows);
    let asks = |index: usize| {
        index + 1 < pieces && texts.get(index).is_some_and(|text| asks_at_seam(text))
    };
    let mut windows = Vec::new();
    let mut index = 0;
    while index < texts.len() {
        if !asks(index) {
            index += 1;
            continue;
        }
        let mut last = index + 1;
        while asks(last) {
            last += 1;
        }
        windows.push(index..last + 1);
        index = last + 1;
    }
    windows
}

/// Grows `window` by the piece after it, merging the next queued window when
/// the two now touch. The caller only grows a window that has a piece after
/// it, and windows are queued in order without overlapping.
fn grow(window: Range<usize>, queued: &mut VecDeque<Range<usize>>) -> Range<usize> {
    let mut end = window.end + 1;
    if let Some(next) = queued.front()
        && next.start < end
    {
        end = end.max(next.end);
        queued.pop_front();
    }
    window.start..end
}

/// The window to decode instead when `window`'s new `text` still ends in a
/// question mark while one of the `pieces` follows it: its audio stopped
/// mid-question again (#3890). `None` keeps `text`; the dictation's own last
/// piece may end in a real question.
fn regrow(
    window: &Range<usize>,
    text: &str,
    pieces: usize,
    queued: &mut VecDeque<Range<usize>>,
) -> Option<Range<usize>> {
    (window.end < pieces && asks_at_seam(text)).then(|| grow(window.clone(), queued))
}

/// Whether `window` takes in the decoded tail after the `count` sealed
/// chunks, so the tail decode starts at the window's first chunk instead.
fn reaches_tail(window: &Range<usize>, count: usize) -> bool {
    window.end > count
}

/// A seam window's re-decoded text, or why release must transcribe the whole
/// clip instead: an empty result would clear words the window's chunks
/// already held, silently losing that clause.
fn seam_text(unheard: bool, text: String) -> Result<String, &'static str> {
    let text = drop_silence_phrase(unheard, text).trim().to_string();
    if text.is_empty() {
        Err("a pause seam re-decode returned no text")
    } else {
        Ok(text)
    }
}

impl Worker {
    /// Decodes each of `windows` again and returns the prefix transcripts to
    /// join and where the tail to decode now starts. A window that reaches
    /// the tail moves the tail's start back to the window's first chunk, so
    /// the tail decode hears that seam whole. A window that still ends in a
    /// question mark with a piece after it (`tail_follows` counts the tail)
    /// grows through that piece and decodes again.
    pub(super) fn redecode_seams(
        &mut self,
        prefix: Prefix,
        windows: &[Range<usize>],
        tail_follows: bool,
        clip: &[f32],
        finish: &PauseChunkFinish,
        cancel: &CancelToken,
    ) -> Result<(Vec<String>, usize), String> {
        let Prefix {
            mut texts,
            spans,
            selection,
            ..
        } = prefix;
        let mut tail_start = finish.sealed_end;
        let selection = selection.ok_or("the chunks' model selection was not kept")?;
        if spans.len() != texts.len() {
            return Err("the chunks' audio spans were not kept".into());
        }
        let count = texts.len();
        let pieces = count + usize::from(tail_follows);
        let mut queued: VecDeque<Range<usize>> = windows.iter().cloned().collect();
        self.running.enter(cancel);
        while let Some(window) = queued.pop_front() {
            if reaches_tail(&window, count) {
                // Only the last window can reach the tail.
                tail_start = spans[window.start].start;
                texts.truncate(window.start);
                break;
            }
            let span = spans[window.start].start..spans[window.end - 1].end;
            let samples = clip
                .get(span)
                .ok_or("a chunk's audio span exceeded the clip")?
                .to_vec();
            let unheard = detector_heard_nothing(&samples);
            let samples = trim_leading_silence(trim_trailing_silence(samples));
            let skip_pauses = self.skip_pauses;
            let Some(held_model) = self.held_selection_model(&selection) else {
                return Err("the speech model changed during capture".into());
            };
            let heard = crate::transcription::gguf_session::with_job_cancel(cancel, || {
                let _ = &finish.screen_terms;
                transcribe_dictation_chunk(held_model, samples, skip_pauses)
            })?;
            if cancel.is_cancelled() {
                return Err("transcription was abandoned".into());
            }
            let text = seam_text(unheard, heard.text)?;
            if let Some(grown) = regrow(&window, &text, pieces, &mut queued) {
                queued.push_front(grown);
                continue;
            }
            texts[window.start] = text;
            for text in &mut texts[window.start + 1..window.end] {
                text.clear();
            }
        }
        Ok((texts, tail_start))
    }
}
