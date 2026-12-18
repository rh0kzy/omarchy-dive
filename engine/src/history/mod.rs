//! Retained dictation history: an owner-only, bounded, crash-safe JSON store.
//!
//! Adapted from Hex `src/history.rs` (MIT): same `{version: 1, next_id,
//! entries}` shape, all five `HistoryKind` variants, retention choices, hard
//! caps, search, paste-reuse rules, and owner-only atomic writes. Recordings,
//! usage rollups, annotations, captures and playback are intentionally left
//! out for the engine's v1 history.

mod persistence;
mod store;

use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub use crate::config::HistoryRetention;
pub use persistence::read_snapshot;
pub use store::{History, HistoryStore};

const VERSION: u32 = 1;
pub const MAX_ENTRIES: usize = 10_000;
pub const MAX_TEXT_BYTES: usize = 16 * 1024;
const MAX_LABEL_BYTES: usize = 256;
const MAX_FALLBACK_BYTES: usize = 1_024;
pub const MAX_TOTAL_TEXT_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_SEARCH_RESULTS: usize = 200;

/// How a retained history entry may be reused by Paste Last / recent lists.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PasteReuse {
    /// Reusable as Paste Last and Copy Recent Dictations.
    Paste,
    /// A cancelled dictation kept locally: shown but never pasted automatically.
    CancelledRecovery,
    /// Not reusable (retention off, expired, printed/voice action, or blank).
    None,
}

/// Which successful output produced an entry.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryKind {
    #[default]
    Dictation,
    Send,
    VoiceAction,
    /// `voice dictate stop --print`: never pasted, so Paste Last skips it.
    Printed,
    /// Dictate without processing: pasted as heard, with no step run.
    Raw,
}

impl HistoryKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Dictation => "Dictation",
            Self::Send => "Send",
            Self::VoiceAction => "Voice Action",
            Self::Printed => "Printed",
            Self::Raw => "Raw",
        }
    }
}

/// Bounded record of the post-processing that shaped the final text.
pub type HistoryProcessing = crate::compat::ProcessingObservation;

/// One earlier transcript of an entry, kept for Hex/Migration compatibility.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct HistoryVersion {
    pub raw_text: String,
    pub final_text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processing: Option<HistoryProcessing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub timestamp_ms: u64,
}

impl HistoryVersion {
    fn text_bytes(&self) -> usize {
        self.raw_text.len() + self.final_text.len()
    }
}

/// One retained successful result, matching Hex's JSON field names.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct HistoryEntry {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cancelled: bool,
    pub id: u64,
    pub timestamp_ms: u64,
    pub kind: HistoryKind,
    /// Corrected local transcript before mode processing.
    pub raw_text: String,
    /// Text that was actually inserted.
    pub final_text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub application: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processing: Option<HistoryProcessing>,
    #[serde(default)]
    pub audio_ms: u64,
    #[serde(default)]
    pub inference_ms: u64,
    #[serde(default)]
    pub total_ms: u64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub recording_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub versions: Vec<HistoryVersion>,
}

fn is_zero(value: &u64) -> bool {
    *value == 0
}

impl HistoryEntry {
    pub fn has_recording(&self) -> bool {
        self.recording_bytes > 0
    }

    fn text_bytes(&self) -> usize {
        self.raw_text.len()
            + self.final_text.len()
            + self.ocr_prompt.as_ref().map_or(0, String::len)
            + self
                .versions
                .iter()
                .map(HistoryVersion::text_bytes)
                .sum::<usize>()
    }

    /// Whether any searched field contains `needle` (already lowercased).
    fn matches(&self, needle: &str, scratch: &mut String) -> bool {
        let mut matches_field = |field: &str| field_contains(field, needle, scratch);
        (self.raw_text != self.final_text && matches_field(&self.raw_text))
            || matches_field(&self.final_text)
            || self.application.as_deref().is_some_and(&mut matches_field)
            || self.model.as_deref().is_some_and(&mut matches_field)
            || self
                .processing
                .as_ref()
                .is_some_and(|processing| matches_field(&processing.profile))
    }
}

fn field_contains(field: &str, needle: &str, scratch: &mut String) -> bool {
    if field.is_ascii() {
        if field.len() < needle.len() {
            return false;
        }
        scratch.clear();
        scratch.extend(field.chars().map(|c| c.to_ascii_lowercase()));
        scratch.contains(needle)
    } else {
        field.to_lowercase().contains(needle)
    }
}

/// A successful result awaiting a history identity.
#[derive(Clone, Debug, Default)]
pub struct HistoryDraft {
    pub kind: HistoryKind,
    pub raw_text: String,
    pub final_text: String,
    pub ocr_prompt: Option<String>,
    pub application: Option<String>,
    pub processing: Option<HistoryProcessing>,
    pub audio_ms: u64,
    pub inference_ms: u64,
    pub total_ms: u64,
    pub model: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct LoadedHistory {
    pub(super) version: u32,
    pub(super) next_id: u64,
    pub(super) entries: Vec<HistoryEntry>,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Truncates `text` to at most `max_bytes`, respecting UTF-8 boundaries.
pub fn truncated(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn preserve_corrupt(path: &std::path::Path) {
    let backup = path.with_extension("json.corrupt");
    let _ = fs::rename(path, &backup);
}

// History tests (TDD first).

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::store::HistoryStore;
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "omarchy-dive-history-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> PathBuf {
            self.0.join("history.json")
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn draft(text: &str) -> HistoryDraft {
        HistoryDraft {
            kind: HistoryKind::Dictation,
            raw_text: format!("raw {text}"),
            final_text: text.to_string(),
            ocr_prompt: None,
            application: Some("Zed".into()),
            processing: Some(HistoryProcessing {
                profile: "Messages".into(),
                latency_ms: 120,
                model: Some("anthropic/claude-haiku-4-5".into()),
                fallback: None,
            }),
            audio_ms: 900,
            inference_ms: 80,
            total_ms: 1_100,
            model: None,
        }
    }

    #[test]
    fn records_survive_reopen_with_monotonic_ids_and_hex_json_shape() {
        let dir = TempDir::new();
        let path = dir.path();
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Week, 1_000);
        let first = store.record(draft("first"), 1_000).unwrap().unwrap();
        let second = store.record(draft("second"), 2_000).unwrap().unwrap();
        assert!(second > first);
        store.delete(second).unwrap();

        let mut reopened = HistoryStore::open(path.clone(), HistoryRetention::Week, 2_500);
        assert_eq!(reopened.len(), 1);
        let third = reopened.record(draft("third"), 3_000).unwrap().unwrap();
        assert!(third > second, "deleted IDs are never reused");
        let texts: Vec<_> = reopened
            .entries()
            .map(|entry| entry.final_text.as_str())
            .collect();
        assert_eq!(texts, ["third", "first"]);

        let raw: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["version"], 1);
        assert!(raw["next_id"].as_u64().unwrap() > third);
        let entry = &raw["entries"][0];
        assert_eq!(entry["kind"], "dictation");
        assert!(entry["timestamp_ms"].as_u64().is_some());
        assert!(entry["raw_text"].is_string());
        assert!(entry["final_text"].is_string());
        assert!(entry.get("processing").is_some());
    }

    #[test]
    fn retention_prunes_expired_entries_on_open_and_write() {
        let dir = TempDir::new();
        let path = dir.path();
        let day_ms = 24 * 60 * 60 * 1_000;
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Day, 0);
        store.record(draft("old"), 1_000).unwrap();
        store.record(draft("fresh"), day_ms).unwrap();

        // Exactly at the cutoff remains; past it expires.
        assert_eq!(store.search("", day_ms + 1_000).len(), 2);
        store.record(draft("newest"), day_ms + 1_001).unwrap();
        let texts: Vec<_> = store
            .entries()
            .map(|entry| entry.final_text.as_str())
            .collect();
        assert_eq!(texts, ["newest", "fresh"]);

        let reopened = HistoryStore::open(path, HistoryRetention::Day, 2 * day_ms + 500);
        let texts: Vec<_> = reopened
            .entries()
            .map(|entry| entry.final_text.as_str())
            .collect();
        assert_eq!(texts, ["newest"]);
    }

    #[test]
    fn search_hides_expired_entries_before_the_next_prune_and_is_case_insensitive() {
        let dir = TempDir::new();
        let path = dir.path();
        let day_ms = HistoryRetention::Day.max_age_ms().unwrap();
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Day, 0);
        store.record(draft("Hello World"), 1_000).unwrap();
        store.record(draft("other text"), 2_000).unwrap();

        assert_eq!(store.search("hello world", 2_000).len(), 1);
        assert_eq!(store.search("zed", 2_000).len(), 2);
        assert_eq!(store.search("messages", 2_000).len(), 2);
        assert_eq!(store.search("absent", 2_000).len(), 0);
        assert_eq!(store.search("RAW hello", 2_000).len(), 1);
        assert_eq!(store.search("  ", 2_000).len(), 2, "blank lists everything");
        assert!(store.search("hello", day_ms + 1_001).is_empty());
        assert_eq!(store.search("", day_ms + 1_001).len(), 1);
    }

    #[test]
    fn hard_caps_bound_entries_and_text_regardless_of_retention() {
        let dir = TempDir::new();
        let path = dir.path();
        let mut store = HistoryStore::open(path, HistoryRetention::Forever, 0);
        store.record(draft("entry"), 0).unwrap();
        store.entries = (0..MAX_ENTRIES + 5)
            .map(|id| HistoryEntry {
                id: id as u64,
                ..store.entries[0].clone()
            })
            .collect();
        store.prune(0);
        assert_eq!(store.len(), MAX_ENTRIES);
        assert_eq!(store.entries[0].id, 5, "the oldest entries are evicted");
        store.next_id = (MAX_ENTRIES + 5) as u64;

        let oversized = "x".repeat(MAX_TEXT_BYTES + 100);
        let id = store.record(draft(&oversized), 9_999_999).unwrap().unwrap();
        assert_eq!(store.entry(id).unwrap().final_text.len(), MAX_TEXT_BYTES);
    }

    #[test]
    fn total_text_bytes_evict_oldest_entries() {
        let dir = TempDir::new();
        let path = dir.path();
        let mut store = HistoryStore::open(path, HistoryRetention::Forever, 0);
        store.record(draft("small"), 0).unwrap();
        let big = "y".repeat(MAX_TEXT_BYTES - 10);
        let per_entry = 2 * big.len() + 8;
        let fits = MAX_TOTAL_TEXT_BYTES / per_entry;
        store.record(draft(&big), 1).unwrap();
        store.entries = (0..fits + 3)
            .map(|id| HistoryEntry {
                id: id as u64,
                ..store.entries[1].clone()
            })
            .collect();
        store.prune(0);
        let total: usize = store
            .entries()
            .map(|entry| entry.raw_text.len() + entry.final_text.len())
            .sum();
        assert!(total <= MAX_TOTAL_TEXT_BYTES);
        assert!(store.len() < fits + 3);
        assert!(store.entries[0].id > 0, "byte pressure evicts oldest first");
    }

    #[test]
    fn truncation_respects_character_boundaries() {
        let text = "é".repeat(MAX_TEXT_BYTES);
        let truncated = truncated(&text, MAX_TEXT_BYTES);
        assert!(truncated.len() <= MAX_TEXT_BYTES);
        assert!(text.starts_with(&truncated));
    }

    #[test]
    fn off_records_nothing_but_preserves_existing_entries() {
        let dir = TempDir::new();
        let path = dir.path();
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Week, 1_000);
        store.record(draft("kept"), 1_000).unwrap();
        store.set_retention(HistoryRetention::Off, 1_500).unwrap();
        assert_eq!(store.record(draft("dropped"), 2_000).unwrap(), None);
        let later = HistoryRetention::Month.max_age_ms().unwrap() + 2_000;
        store.flush().unwrap();
        assert_eq!(store.len(), 1);
        assert_eq!(store.search("kept", later).len(), 1);
    }

    #[test]
    fn choosing_week_retention_from_month_keeps_entries_newer_than_a_week() {
        let day_ms = 24 * 60 * 60 * 1_000;
        let now = 30 * day_ms;
        let dir = TempDir::new();
        let mut store = HistoryStore::open(dir.path(), HistoryRetention::Month, 0);
        store
            .record(draft("twenty days old"), now - 20 * day_ms)
            .unwrap();
        store
            .record(draft("two days old"), now - 2 * day_ms)
            .unwrap();
        store.set_retention(HistoryRetention::Week, now).unwrap();
        let texts: Vec<_> = store
            .entries()
            .map(|entry| entry.final_text.as_str())
            .collect();
        assert_eq!(texts, ["two days old"]);
    }

    #[test]
    fn recent_and_final_text_follow_hex_paste_reuse_rules() {
        let dir = TempDir::new();
        let now = now_ms();
        let mut store = HistoryStore::open(dir.path(), HistoryRetention::Day, now);
        let dict_id = store.record(draft("dictated"), now).unwrap().unwrap();
        let raw_id = store
            .record(
                HistoryDraft {
                    kind: HistoryKind::Raw,
                    ..draft("raw")
                },
                now + 1,
            )
            .unwrap()
            .unwrap();
        let send_id = store
            .record(
                HistoryDraft {
                    kind: HistoryKind::Send,
                    ..draft("sent")
                },
                now + 2,
            )
            .unwrap()
            .unwrap();
        let voice_action_id = store
            .record(
                HistoryDraft {
                    kind: HistoryKind::VoiceAction,
                    ..draft("action")
                },
                now + 3,
            )
            .unwrap()
            .unwrap();
        let printed_id = store
            .record(
                HistoryDraft {
                    kind: HistoryKind::Printed,
                    ..draft("printed")
                },
                now + 4,
            )
            .unwrap()
            .unwrap();
        let cancelled_id = store
            .record_result(draft("cancelled words"), now + 5, true)
            .unwrap()
            .unwrap();
        store.record(draft("   "), now + 6).unwrap();

        let check = now + 7;
        assert_eq!(
            store.paste_reuse(store.entry(dict_id).unwrap(), check),
            PasteReuse::Paste
        );
        assert_eq!(
            store.paste_reuse(store.entry(raw_id).unwrap(), check),
            PasteReuse::Paste
        );
        assert_eq!(
            store.paste_reuse(store.entry(send_id).unwrap(), check),
            PasteReuse::Paste
        );
        assert_eq!(
            store.paste_reuse(store.entry(voice_action_id).unwrap(), check),
            PasteReuse::None
        );
        assert_eq!(
            store.paste_reuse(store.entry(printed_id).unwrap(), check),
            PasteReuse::None
        );
        assert_eq!(
            store.paste_reuse(store.entry(cancelled_id).unwrap(), check),
            PasteReuse::CancelledRecovery
        );
        let recent_ids: Vec<_> = store.recent(10, check).into_iter().map(|e| e.id).collect();
        assert_eq!(recent_ids, [send_id, raw_id, dict_id]);
        assert_eq!(store.latest(check).map(|e| e.id), Some(send_id));
        assert_eq!(
            store.final_text(dict_id, check).as_deref(),
            Some("dictated")
        );
        assert_eq!(store.final_text(raw_id, check).as_deref(), Some("raw"));
        assert_eq!(store.final_text(printed_id, check), None);
        assert_eq!(store.final_text(voice_action_id, check), None);
        assert_eq!(store.final_text(cancelled_id, check), None);
    }

    #[test]
    fn recent_excludes_expired_entries_and_off_lists_nothing() {
        let dir = TempDir::new();
        let day_ms = HistoryRetention::Day.max_age_ms().unwrap();
        let mut store = HistoryStore::open(dir.path(), HistoryRetention::Day, 0);
        store.record(draft("expired"), 1_000).unwrap();
        for (index, text) in ["one", "two", "  ", "three"].into_iter().enumerate() {
            store.record(draft(text), day_ms + index as u64).unwrap();
        }
        store
            .record(
                HistoryDraft {
                    kind: HistoryKind::Printed,
                    ..draft("printed")
                },
                day_ms + 10,
            )
            .unwrap();
        store.record(draft("four"), day_ms + 20).unwrap();
        let texts = |store: &HistoryStore, count| {
            store
                .recent(count, day_ms + 1_001)
                .into_iter()
                .map(|entry| entry.final_text.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(texts(&store, 5), ["four", "three", "two", "one"]);
        assert_eq!(texts(&store, 2), ["four", "three"]);
        store
            .set_retention(HistoryRetention::Off, day_ms + 1_001)
            .unwrap();
        assert!(texts(&store, 5).is_empty(), "Off lists nothing");
        assert!(store.latest(day_ms + 1_001).is_none());
    }

    #[test]
    fn clear_removes_everything_durably_and_reloads_empty() {
        let dir = TempDir::new();
        let path = dir.path();
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Week, 0);
        store.record(draft("one"), 1_000).unwrap();
        store.record(draft("two"), 2_000).unwrap();
        store.clear().unwrap();
        assert_eq!(store.len(), 0);
        let reopened = HistoryStore::open(path, HistoryRetention::Week, 3_000);
        assert_eq!(reopened.len(), 0);
        assert!(read_snapshot(&dir.path()).unwrap().is_empty());
    }

    #[test]
    fn failed_clear_and_delete_keep_entries_for_a_retry() {
        let dir = TempDir::new();
        let path = dir.path();
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Week, 0);
        let first = store.record(draft("one"), 1_000).unwrap().unwrap();
        store.record(draft("two"), 2_000).unwrap();
        let temporary = path.with_extension("json.tmp");
        fs::create_dir(&temporary).unwrap();

        assert!(store.delete(first).is_err());
        assert!(store.delete_many(&[first]).is_err());
        assert!(store.clear().is_err());
        assert_eq!(store.len(), 2, "a failed save keeps the entries");
        assert_eq!(
            store
                .entries()
                .map(|entry| entry.final_text.as_str())
                .collect::<Vec<_>>(),
            ["two", "one"]
        );
        fs::remove_dir(temporary).unwrap();
        store.flush().unwrap();
        assert!(store.delete(first).unwrap());
        store.clear().unwrap();
        let reopened = HistoryStore::open(path, HistoryRetention::Week, 3_000);
        assert_eq!(reopened.len(), 0);
    }

    #[test]
    fn malformed_files_are_preserved_and_recovered_from() {
        let dir = TempDir::new();
        let path = dir.path();
        fs::write(&path, b"{ not json").unwrap();
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Week, 0);
        assert_eq!(store.len(), 0);
        assert!(path.with_extension("json.corrupt").exists());
        store.record(draft("fresh"), 1_000).unwrap();
        let reopened = HistoryStore::open(path, HistoryRetention::Week, 2_000);
        assert_eq!(reopened.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn history_files_are_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new();
        let path = dir.path();
        let mut store = HistoryStore::open(path.clone(), HistoryRetention::Week, 0);
        store.record(draft("private"), 1_000).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn history_handle_records_searches_recent_latest_clear_and_flush() {
        let dir = TempDir::new();
        let path = dir.path();
        let store = HistoryStore::open(path.clone(), HistoryRetention::Week, 0);
        let history = History::with_clock(store, || 5_000);
        let id = history.record(draft("Hello World")).unwrap().unwrap();
        assert_eq!(history.search("hello").len(), 1);
        assert_eq!(history.recent(5).len(), 1);
        assert_eq!(history.latest().map(|entry| entry.id), Some(id));
        assert_eq!(history.final_text(id).as_deref(), Some("Hello World"));
        history.flush();
        history.clear().unwrap();
        assert!(history.search("").is_empty());
        assert!(history.latest().is_none());
        let reopened = History::open(path, HistoryRetention::Week);
        assert!(reopened.search("").is_empty());
    }

    #[test]
    fn all_five_hex_kinds_round_trip_through_json() {
        for (kind, wire) in [
            (HistoryKind::Dictation, "dictation"),
            (HistoryKind::Send, "send"),
            (HistoryKind::VoiceAction, "voice_action"),
            (HistoryKind::Printed, "printed"),
            (HistoryKind::Raw, "raw"),
        ] {
            let json = serde_json::to_string(&kind).unwrap();
            assert_eq!(json, format!("\"{wire}\""));
            let decoded: HistoryKind = serde_json::from_str(&json).unwrap();
            assert_eq!(decoded, kind);
        }
    }

    #[test]
    fn from_paths_uses_engine_history_path() {
        let mut env = std::collections::HashMap::new();
        env.insert("HOME".to_string(), "/home/u".to_string());
        env.insert("XDG_RUNTIME_DIR".to_string(), "/run/user/1000".to_string());
        let mut paths = crate::paths::EnginePaths::resolve(&env).unwrap();
        assert_eq!(
            paths.history,
            Path::new("/home/u/.local/share/omarchy-dive/history.json")
        );
        let dir = TempDir::new();
        paths.history = dir.path();
        let history = History::from_paths(&paths, HistoryRetention::Week);
        history.record(draft("from paths")).unwrap();
        assert_eq!(history.latest().unwrap().final_text, "from paths");
    }
}
