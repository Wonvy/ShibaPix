//! The recycle bin: photos deleted in ShibaPix wait in a folder of their storage, where they can be
//! looked at and restored, until they are purged by hand or after a while.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use shibapix_media::scanner::discover_files;
use shibapix_media::thumbs::forget_thumbs;
use shibapix_store::{MediaItem, StorageKind, TrashItem};

use crate::file_ops::{self, FileOpResult, TRASH_DIR};
use crate::{Core, Event, Result};

const DAYS_KEY: &str = "trash_days";
const DEFAULT_DAYS: i64 = 30;

#[derive(Debug, Serialize)]
pub struct TrashStatus {
    pub items: Vec<TrashItem>,
    /// Purged automatically after this many days; 0 keeps everything.
    pub days: i64,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// `2026-12-31/2024/a.jpg` in the trash folder was `2024/a.jpg` in the storage.
fn original_path(in_trash: &str) -> &str {
    match in_trash.split_once('/') {
        Some((day, rest)) if chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_ok() => rest,
        _ => in_trash,
    }
}

impl Core {
    /// Folders of all storages that are on a disk or share.
    fn storage_roots(&self) -> Result<HashMap<String, PathBuf>> {
        let storages = self.reader.lock().unwrap().list_storages()?;
        Ok(storages
            .into_iter()
            .filter(|s| s.kind != StorageKind::R2)
            .map(|s| (s.id, s.root_path.into()))
            .collect())
    }

    /// `mode`: "trash" (default) | "index_only" | "permanent".
    pub fn delete_media(&self, items: &[MediaItem], mode: &str) -> Result<file_ops::DeleteOutcome> {
        tracing::info!(count = items.len(), mode, "delete_media started");
        let _one_at_a_time = self.trash_lock.lock().unwrap_or_else(|e| e.into_inner());
        let roots = self.storage_roots()?;
        let out = file_ops::delete_files(items, mode, |id| roots.get(id).cloned());
        {
            let store = self.store.lock().unwrap_or_else(|e| e.into_inner());
            store.mark_trashed(&out.trashed, now())?;
            store.mark_media_deleted(&out.gone)?;
        }
        tracing::info!(
            trashed = out.trashed.len(),
            gone = out.gone.len(),
            system_bin = out.system_bin,
            failed = out.failed.len(),
            "delete_media finished"
        );
        self.emit(Event::LibraryChanged);
        Ok(out)
    }

    pub fn trash_status(&self) -> Result<TrashStatus> {
        let days = self.trash_days();
        let mut items = self.reader.lock().unwrap().list_trash()?;
        let ids: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
        // The clip of a photo follows it silently.
        items.retain(|i| i.live_of.as_ref().is_none_or(|photo| !ids.contains(photo)));
        Ok(TrashStatus { items, days })
    }

    fn trash_days(&self) -> i64 {
        let settings = self.reader.lock().unwrap().get_settings().unwrap_or_default();
        settings.get(DAYS_KEY).and_then(|v| v.as_i64()).unwrap_or(DEFAULT_DAYS).max(0)
    }

    /// Look into the trash folders of all storages that can be reached.
    pub fn sync_trash(&self) -> Result<()> {
        let _one_at_a_time = self.trash_lock.lock().unwrap();
        let mut changed = false;
        for (id, root) in self.storage_roots()? {
            // An empty mount point says nothing about the files.
            if !std::fs::read_dir(&root).is_ok_and(|mut entries| entries.next().is_some()) {
                continue;
            }
            let dir = root.join(TRASH_DIR);
            let mut found = Vec::new();
            let complete = match dir.try_exists() {
                Ok(false) => true,
                Ok(true) => {
                    let report = discover_files(&dir, |mut file| {
                        let original = original_path(&file.rel_path).to_string();
                        file.rel_path = format!("{TRASH_DIR}/{}", file.rel_path);
                        found.push((file, original));
                    });
                    report.is_ok_and(|r| r.unreadable.is_empty())
                }
                Err(_) => false,
            };
            changed |= self.store.lock().unwrap().sync_trash(&id, &found, complete, now())?;
        }
        if changed {
            self.emit(Event::LibraryChanged);
        }
        Ok(())
    }

    fn trash_items(&self, ids: Option<&[String]>) -> Result<Vec<TrashItem>> {
        let mut items = self.reader.lock().unwrap().list_trash()?;
        if let Some(ids) = ids {
            let wanted: HashSet<&String> = ids.iter().collect();
            items.retain(|i| wanted.contains(&i.id) || i.live_of.as_ref().is_some_and(|photo| wanted.contains(photo)));
        }
        Ok(items)
    }

    /// Move photos back to where they were, next to a file that has taken their name since.
    pub fn restore_trash(self: &Arc<Self>, ids: &[String]) -> Result<FileOpResult> {
        let _one_at_a_time = self.trash_lock.lock().unwrap();
        let roots = self.storage_roots()?;
        let mut out = FileOpResult { succeeded: 0, failed: Vec::new() };
        for item in self.trash_items(Some(ids))? {
            let Some(root) = roots.get(&item.storage_id) else { continue };
            let in_use = |rel: &str| self.reader.lock().unwrap().is_path_in_use(&item.storage_id, rel).unwrap_or(true);
            match file_ops::restore_file(Path::new(&item.abs_path), root, &item.original_path, in_use) {
                Ok((rel, path)) => {
                    let name = path.file_name().map_or(item.file_name.clone(), |n| n.to_string_lossy().into_owned());
                    self.store.lock().unwrap().mark_restored(&item.id, &rel, &path.to_string_lossy(), &name)?;
                    file_ops::remove_empty_dirs(Path::new(&item.abs_path), &root.join(TRASH_DIR));
                    out.succeeded += usize::from(item.live_of.is_none());
                }
                Err(e) => out.failed.push(format!("{}: {e}", item.file_name)),
            }
        }
        self.emit(Event::LibraryChanged);
        // Files taken over from the trash folder may never have been read.
        self.resume_indexing();
        Ok(out)
    }

    /// Delete for good. `None` empties the bin.
    pub fn purge_trash(&self, ids: Option<&[String]>) -> Result<FileOpResult> {
        let _one_at_a_time = self.trash_lock.lock().unwrap();
        let items = self.trash_items(ids)?;
        self.purge_items(&items)
    }

    /// Delete for good what has been in the bin for longer than the user wants to keep it.
    pub fn purge_expired_trash(&self) -> Result<usize> {
        let days = self.trash_days();
        if days == 0 {
            return Ok(0);
        }
        let _one_at_a_time = self.trash_lock.lock().unwrap();
        let mut items = self.trash_items(None)?;
        items.retain(|i| i.trashed_at > 0 && i.trashed_at < now() - days * 86_400);
        if items.is_empty() {
            return Ok(0);
        }
        Ok(self.purge_items(&items)?.succeeded)
    }

    fn purge_items(&self, items: &[TrashItem]) -> Result<FileOpResult> {
        let roots = self.storage_roots()?;
        let (mut gone, mut clips) = (Vec::new(), 0);
        let mut failed = Vec::new();
        for item in items {
            let Some(root) = roots.get(&item.storage_id) else { continue };
            let bin = root.join(TRASH_DIR);
            let path = Path::new(&item.abs_path);
            let result = if !path.starts_with(&bin) || path.components().any(|c| c.as_os_str() == "..") {
                Err("not in the recycle bin".to_string())
            } else {
                match std::fs::remove_file(path) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound && bin.is_dir() => Ok(()),
                    other => other.map_err(|e| e.to_string()),
                }
            };
            match result {
                Ok(()) => {
                    file_ops::remove_empty_dirs(path, &bin);
                    forget_thumbs(&self.cache_dir(), &item.id);
                    self.thumb_cache.forget(&item.id);
                    clips += usize::from(item.live_of.is_some());
                    gone.push(item.id.clone());
                }
                Err(e) => failed.push(format!("{}: {e}", item.file_name)),
            }
        }
        self.store.lock().unwrap().mark_media_deleted(&gone)?;
        self.emit(Event::LibraryChanged);
        Ok(FileOpResult { succeeded: gone.len() - clips, failed })
    }
}

#[cfg(test)]
mod tests {
    use super::original_path;

    #[test]
    fn finds_the_original_path() {
        assert_eq!(original_path("2026-12-31/2024/a.jpg"), "2024/a.jpg");
        assert_eq!(original_path("2024/a.jpg"), "2024/a.jpg");
        assert_eq!(original_path("a.jpg"), "a.jpg");
    }
}
