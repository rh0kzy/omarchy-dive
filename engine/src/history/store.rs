//! Owner-only bounded history store and its thread-safe handle.

use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use super::persistence::{self, file_state};
use super::{
    HistoryDraft, HistoryEntry, HistoryKind, HistoryProcessing, HistoryRetention, LoadedHistory,
    MAX_ENTRIES, MAX_FALLBACK_BYTES, MAX_LABEL_BYTES, MAX_SEARCH_RESULTS, MAX_TEXT_BYTES,
    MAX_TOTAL_TEXT_BYTES, PasteReuse, VERSION, now_ms, preserve_corrupt, truncated,
};

/// Owner-only bounded history store. Entries are held oldest-first.
pub struct HistoryStore {
    pub(super) path: PathBuf,
    pub(super) entries: Vec<HistoryEntry>,
    pub(super) next_id: u64,
    pub(super) retention: HistoryRetention,
    pub(super) prune_pending: bool,
    pub(super) file_state: Option<(SystemTime, u64)>,
}

impl HistoryStore {
    pub(super) fn empty(path: PathBuf, retention: HistoryRetention) -> Self {
        Self {
            path,
            entries: Vec::new(),
            next_id: 1,
            retention,
            prune_pending: false,
            file_state: None,
        }
    }

    fn load_from_disk(&mut self) {
        self.file_state = file_state(&self.path);
        match fs::read(&self.path) {
            Ok(bytes) => match serde_json::from_slice::<LoadedHistory>(&bytes) {
                Ok(mut loaded) if loaded.version == VERSION => {
                    let max_entry_id = loaded.entries.iter().map(|entry| entry.id).max();
                    self.next_id = loaded
                        .next_id
                        .max(max_entry_id.map_or(1, |id| id.saturating_add(1)));
                    loaded.entries.sort_by_key(|entry| entry.id);
                    self.entries = loaded.entries;
                }
                Ok(_) | Err(_) => preserve_corrupt(&self.path),
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => {}
        }
    }

    /// Opens the store, preserves malformed content beside it, and prunes
    /// expired entries. A missing file is an empty store.
    pub fn open(path: PathBuf, retention: HistoryRetention, now_ms: u64) -> Self {
        let mut store = Self::empty(path, retention);
        store.load_from_disk();
        if store.prune(now_ms) || store.prune_pending {
            let _ = persistence::persist(&mut store);
        }
        store
    }

    fn sync_from_disk(&mut self) {
        let current = file_state(&self.path);
        if current == self.file_state {
            return;
        }
        let loaded = match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice::<LoadedHistory>(&bytes)
                .ok()
                .filter(|loaded| loaded.version == VERSION),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Some(LoadedHistory {
                version: VERSION,
                next_id: self.next_id,
                entries: Vec::new(),
            }),
            Err(_) => None,
        };
        let Some(mut loaded) = loaded else {
            return;
        };
        let max_entry_id = loaded.entries.iter().map(|entry| entry.id).max();
        self.next_id = self
            .next_id
            .max(loaded.next_id)
            .max(max_entry_id.map_or(1, |id| id.saturating_add(1)));
        loaded.entries.sort_by_key(|entry| entry.id);
        self.entries = loaded.entries;
        self.file_state = current;
    }

    /// Rereads the file if another process wrote it since this store last
    /// read or wrote it.
    pub fn sync(&mut self) {
        self.sync_from_disk();
    }

    /// Record one successful result. Returns the stable entry ID, or `None`
    /// while retention is off.
    pub fn record(&mut self, draft: HistoryDraft, now_ms: u64) -> io::Result<Option<u64>> {
        self.record_result(draft, now_ms, false)
    }

    pub(super) fn record_result(
        &mut self,
        draft: HistoryDraft,
        now_ms: u64,
        cancelled: bool,
    ) -> io::Result<Option<u64>> {
        if self.retention.is_off() {
            return Ok(None);
        }
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        self.entries.push(HistoryEntry {
            cancelled,
            id,
            timestamp_ms: now_ms,
            kind: draft.kind,
            raw_text: truncated(&draft.raw_text, MAX_TEXT_BYTES),
            final_text: truncated(&draft.final_text, MAX_TEXT_BYTES),
            ocr_prompt: draft
                .ocr_prompt
                .map(|prompt| truncated(&prompt, MAX_TEXT_BYTES)),
            application: draft
                .application
                .map(|application| truncated(&application, MAX_LABEL_BYTES)),
            processing: draft.processing.map(|processing| HistoryProcessing {
                profile: truncated(&processing.profile, MAX_LABEL_BYTES),
                latency_ms: processing.latency_ms,
                model: processing
                    .model
                    .map(|model| truncated(&model, MAX_LABEL_BYTES)),
                fallback: processing
                    .fallback
                    .map(|fallback| truncated(&fallback, MAX_FALLBACK_BYTES)),
            }),
            audio_ms: draft.audio_ms,
            inference_ms: draft.inference_ms,
            total_ms: draft.total_ms,
            recording_bytes: 0,
            model: draft.model.map(|model| truncated(&model, MAX_LABEL_BYTES)),
            language: None,
            text_ms: None,
            versions: Vec::new(),
        });
        self.prune(now_ms);
        self.persist()?;
        Ok(Some(id))
    }

    /// Delete one entry. A failed save keeps it for a retry.
    pub fn delete(&mut self, id: u64) -> io::Result<bool> {
        let Some(index) = self.entries.iter().position(|entry| entry.id == id) else {
            return Ok(false);
        };
        let removed = self.entries.remove(index);
        if let Err(error) = self.persist() {
            self.entries.insert(index, removed);
            return Err(error);
        }
        Ok(true)
    }

    /// Delete every entry in `ids` with one save.
    pub fn delete_many(&mut self, ids: &[u64]) -> io::Result<usize> {
        let drop_ids: std::collections::HashSet<u64> = ids.iter().copied().collect();
        if !self
            .entries
            .iter()
            .any(|entry| drop_ids.contains(&entry.id))
        {
            return Ok(0);
        }
        let mut removed = Vec::new();
        let mut kept = Vec::with_capacity(self.entries.len());
        let previous = std::mem::take(&mut self.entries);
        for (index, entry) in previous.into_iter().enumerate() {
            if drop_ids.contains(&entry.id) {
                removed.push((index, entry));
            } else {
                kept.push(entry);
            }
        }
        self.entries = kept;
        let count = removed.len();
        if let Err(error) = self.persist() {
            for (index, entry) in removed {
                let at = index.min(self.entries.len());
                self.entries.insert(at, entry);
            }
            return Err(error);
        }
        Ok(count)
    }

    /// Delete every entry, returning how many were removed. A failed save
    /// keeps them for a retry.
    pub fn clear(&mut self) -> io::Result<usize> {
        let removed = self.entries.len();
        if !self.entries.is_empty() || self.prune_pending {
            let entries = std::mem::take(&mut self.entries);
            if let Err(error) = self.persist() {
                self.entries = entries;
                return Err(error);
            }
        }
        Ok(removed)
    }

    /// Change retention and immediately prune to the new window. Turning
    /// history off stops recording but keeps existing entries until cleared.
    pub fn set_retention(&mut self, retention: HistoryRetention, now_ms: u64) -> io::Result<()> {
        if self.retention == retention {
            return Ok(());
        }
        self.retention = retention;
        if self.prune(now_ms) {
            self.persist()?;
        }
        Ok(())
    }

    /// All entries, newest first.
    pub fn entries(&self) -> impl Iterator<Item = &HistoryEntry> {
        self.entries.iter().rev()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn entry(&self, id: u64) -> Option<&HistoryEntry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    /// Case-insensitive substring search over text, application, model and
    /// processing profile. Newest first and bounded.
    pub fn search(&self, query: &str, now_ms: u64) -> Vec<&HistoryEntry> {
        let needle = query.trim().to_lowercase();
        let cutoff = self.retention.cutoff(now_ms);
        let mut scratch = String::new();
        self.entries()
            .filter(|entry| cutoff.is_none_or(|cutoff| entry.timestamp_ms >= cutoff))
            .filter(|entry| needle.is_empty() || entry.matches(&needle, &mut scratch))
            .take(MAX_SEARCH_RESULTS)
            .collect()
    }

    /// Single source of truth for whether `entry` is reusable for Paste Last
    /// or recent lists.
    pub fn paste_reuse(&self, entry: &HistoryEntry, now_ms: u64) -> PasteReuse {
        if self.retention.is_off()
            || !self
                .retention
                .cutoff(now_ms)
                .is_none_or(|cutoff| entry.timestamp_ms >= cutoff)
            || !matches!(
                entry.kind,
                HistoryKind::Dictation | HistoryKind::Raw | HistoryKind::Send
            )
            || entry.final_text.trim().is_empty()
        {
            return PasteReuse::None;
        }
        if entry.cancelled {
            PasteReuse::CancelledRecovery
        } else {
            PasteReuse::Paste
        }
    }

    /// The newest `count` entries within retention a paste could reuse.
    pub fn recent(&self, count: usize, now_ms: u64) -> Vec<&HistoryEntry> {
        self.entries()
            .filter(|entry| self.paste_reuse(entry, now_ms) == PasteReuse::Paste)
            .take(count)
            .collect()
    }

    /// The newest reusable entry within retention.
    pub fn latest(&self, now_ms: u64) -> Option<&HistoryEntry> {
        self.recent(1, now_ms).into_iter().next()
    }

    /// The text entry `id` inserted, if still reusable under retention.
    pub fn final_text(&self, id: u64, now_ms: u64) -> Option<String> {
        self.entries()
            .find(|entry| entry.id == id && self.paste_reuse(entry, now_ms) == PasteReuse::Paste)
            .map(|entry| entry.final_text.clone())
    }

    pub(super) fn prune(&mut self, now_ms: u64) -> bool {
        let mut changed = false;
        if let Some(cutoff) = self.retention.cutoff(now_ms)
            && self.entries.iter().any(|entry| entry.timestamp_ms < cutoff)
        {
            self.entries.retain(|entry| entry.timestamp_ms >= cutoff);
            changed = true;
        }
        if self.entries.len() > MAX_ENTRIES {
            let excess = self.entries.len() - MAX_ENTRIES;
            self.entries.drain(..excess);
            changed = true;
        }
        let mut total: usize = self.entries.iter().map(HistoryEntry::text_bytes).sum();
        let mut remove = 0;
        while total > MAX_TOTAL_TEXT_BYTES && remove + 1 < self.entries.len() {
            total -= self.entries[remove].text_bytes();
            remove += 1;
        }
        if remove > 0 {
            self.entries.drain(..remove);
            changed = true;
        }
        self.prune_pending |= changed;
        changed
    }

    pub(super) fn persist(&mut self) -> io::Result<()> {
        persistence::persist(self)
    }

    /// Retries a pending prune write. Synchronous stores already wrote on
    /// mutation, so this mainly makes failed expiry/deletes retryable.
    pub fn flush(&mut self) -> io::Result<()> {
        if self.prune_pending {
            self.persist()?;
        }
        Ok(())
    }
}

/// Thread-safe shared handle over one history store. Path-based constructor
/// variants let callers use `EnginePaths` in production and temp files in
/// tests without global settings.
#[derive(Clone)]
pub struct History {
    store: Arc<Mutex<HistoryStore>>,
    clock: Arc<dyn Fn() -> u64 + Send + Sync>,
}

impl History {
    pub fn new(store: HistoryStore) -> Self {
        Self::with_clock(store, now_ms)
    }

    pub fn open(path: impl Into<PathBuf>, retention: HistoryRetention) -> Self {
        let path = path.into();
        let store = HistoryStore::open(path, retention, now_ms());
        Self::new(store)
    }

    pub fn from_paths(paths: &crate::paths::EnginePaths, retention: HistoryRetention) -> Self {
        Self::open(paths.history.clone(), retention)
    }

    pub fn with_clock(
        store: HistoryStore,
        clock: impl Fn() -> u64 + Send + Sync + 'static,
    ) -> Self {
        Self {
            store: Arc::new(Mutex::new(store)),
            clock: Arc::new(clock),
        }
    }

    fn now(&self) -> u64 {
        (self.clock)()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HistoryStore> {
        self.store.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub fn record(&self, draft: HistoryDraft) -> io::Result<Option<u64>> {
        let now = self.now();
        let mut store = self.lock();
        store.sync();
        store.record(draft, now)
    }

    pub fn delete(&self, id: u64) -> io::Result<bool> {
        let mut store = self.lock();
        store.sync();
        store.delete(id)
    }

    pub fn delete_many(&self, ids: &[u64]) -> io::Result<usize> {
        let mut store = self.lock();
        store.sync();
        store.delete_many(ids)
    }

    pub fn clear(&self) -> io::Result<usize> {
        let mut store = self.lock();
        store.sync();
        store.clear()
    }

    pub fn set_retention(&self, retention: HistoryRetention) -> io::Result<()> {
        let now = self.now();
        let mut store = self.lock();
        store.sync();
        store.set_retention(retention, now)
    }

    pub fn search(&self, query: &str) -> Vec<HistoryEntry> {
        let now = self.now();
        let mut store = self.lock();
        store.sync();
        store.search(query, now).into_iter().cloned().collect()
    }

    pub fn recent(&self, count: usize) -> Vec<HistoryEntry> {
        let now = self.now();
        let mut store = self.lock();
        store.sync();
        store.recent(count, now).into_iter().cloned().collect()
    }

    pub fn latest(&self) -> Option<HistoryEntry> {
        let now = self.now();
        let mut store = self.lock();
        store.sync();
        store.latest(now).cloned()
    }

    pub fn final_text(&self, id: u64) -> Option<String> {
        let now = self.now();
        let mut store = self.lock();
        store.sync();
        store.final_text(id, now)
    }

    /// Drains pending writes before process exit.
    pub fn flush(&self) {
        let mut store = self.lock();
        let _ = store.flush();
    }
}

impl Drop for History {
    fn drop(&mut self) {
        if Arc::strong_count(&self.store) == 1 {
            let mut store = self.lock();
            let _ = store.flush();
        }
    }
}
