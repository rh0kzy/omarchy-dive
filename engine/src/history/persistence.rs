//! Atomic owner-only JSON persistence for the bounded history store.

use std::fs;
use std::io::{self, Write};
use std::path::Path;

use serde::Serialize;

use super::store::HistoryStore;
use super::{HistoryEntry, VERSION};

#[derive(Serialize)]
struct SavedHistory<'a> {
    version: u32,
    next_id: u64,
    entries: &'a [HistoryEntry],
}

pub(super) fn persist(store: &mut HistoryStore) -> io::Result<()> {
    let json = serde_json::to_vec(&SavedHistory {
        version: VERSION,
        next_id: store.next_id,
        entries: &store.entries,
    })
    .map_err(io::Error::other)?;
    write_private_atomic(&store.path, &json)?;
    store.prune_pending = false;
    store.file_state = file_state(&store.path);
    Ok(())
}

fn write_private_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // Hex's history tests force a failed save by putting a directory at this
    // exact temporary path, so keep the same `.json.tmp` sibling name.
    let temporary = path.with_extension("json.tmp");
    let written = (|| -> io::Result<()> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        restrict_to_owner(&file)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(error) = written.and_then(|()| fs::rename(&temporary, path)) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    let _ = sync_directory(path.parent().unwrap_or_else(|| Path::new(".")));
    Ok(())
}

#[cfg(unix)]
fn restrict_to_owner(file: &fs::File) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    file.set_permissions(fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
fn restrict_to_owner(_file: &fs::File) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> io::Result<()> {
    fs::File::open(path)?.sync_all()
}

#[cfg(not(unix))]
fn sync_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// A snapshot read without recovery, pruning writes, or workers.
pub fn read_snapshot(path: &Path) -> io::Result<Vec<HistoryEntry>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let loaded: super::LoadedHistory = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
    if loaded.version != VERSION {
        return Err(io::Error::other("unsupported history version"));
    }
    Ok(loaded.entries)
}

pub(super) fn file_state(path: &Path) -> Option<(std::time::SystemTime, u64)> {
    let metadata = fs::metadata(path).ok()?;
    Some((metadata.modified().ok()?, metadata.len()))
}
