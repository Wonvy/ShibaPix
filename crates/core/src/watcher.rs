//! Watches enabled local folders for filesystem changes:
//! - External deletions & move-outs are pruned directly from SQLite within ~350 ms (no full-folder
//!   walk, no contention with ongoing scans).
//! - Additions & modifications trigger debounced incremental scans and retry cleanly if a scan is
//!   already running.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::{ModifyKind, RenameMode};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use shibapix_media::thumbs::forget_thumbs;
use shibapix_store::StorageKind;
use tokio::sync::Notify;

use crate::indexer::is_online;
use crate::{Core, Event};

/// Fast quiet window for confirming deletions / move-outs (ignores atomic save-and-rename swaps).
const REMOVE_DEBOUNCE: Duration = Duration::from_millis(350);
/// Quiet window before launching an incremental scan so bulk copies coalesce into one scan.
const SCAN_DEBOUNCE: Duration = Duration::from_millis(2000);
const POLL_TICK: Duration = Duration::from_millis(200);

pub(crate) struct LocalWatcher {
    _watcher: RecommendedWatcher,
}

#[derive(Clone)]
struct PendingRemoval {
    storage_id: String,
    root: PathBuf,
    rel_path: String,
    abs_path: PathBuf,
    at: Instant,
}

#[derive(Default)]
pub(crate) struct WatcherState {
    handle: Option<LocalWatcher>,
    dirty: Arc<Mutex<HashMap<String, Instant>>>,
    removed: Arc<Mutex<HashMap<(String, String), PendingRemoval>>>,
    wake: Arc<Notify>,
    loop_started: bool,
}

fn should_ignore_path(path: &Path) -> bool {
    for comp in path.components() {
        let name = comp.as_os_str().to_string_lossy();
        let lower = name.to_ascii_lowercase();
        if lower.starts_with(".shibapix")
            || lower == ".ds_store"
            || lower == "thumbs.db"
            || lower == "desktop.ini"
            || lower == ".git"
            || lower.ends_with(".tmp")
            || lower.ends_with(".part")
            || lower.ends_with(".crdownload")
            || lower.ends_with("-journal")
            || lower.ends_with("-wal")
            || lower.ends_with("-shm")
        {
            return true;
        }
    }
    false
}

fn normalize_for_match(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let trimmed = s.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed
            .trim_start_matches("//?/UNC/")
            .trim_start_matches("//?/")
            .to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

/// Match `path` to the deepest watched storage root, returning `(storage_id, rel_path, root)`.
fn match_storage_rel(
    roots: &[(String, PathBuf)],
    path: &Path,
) -> Option<(String, String, PathBuf)> {
    let raw_norm = path.to_string_lossy().replace('\\', "/");
    let raw_trimmed = raw_norm.trim_end_matches('/');
    #[cfg(windows)]
    let raw_clean = raw_trimmed
        .trim_start_matches("//?/UNC/")
        .trim_start_matches("//?/");
    #[cfg(not(windows))]
    let raw_clean = raw_trimmed;

    let target = normalize_for_match(path);
    let mut best: Option<(&str, usize, &PathBuf)> = None;
    for (sid, root) in roots {
        let r = normalize_for_match(root);
        let hits = target == r
            || target
                .strip_prefix(&r)
                .is_some_and(|rest| rest.starts_with('/'));
        if hits && best.is_none_or(|(_, len, _)| r.len() > len) {
            best = Some((sid.as_str(), r.len(), root));
        }
    }
    let (sid, root_len, root) = best?;
    let rel = raw_clean
        .get(root_len..)
        .unwrap_or("")
        .trim_start_matches('/')
        .to_string();
    Some((sid.to_string(), rel, root.clone()))
}

fn is_removal_event(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Remove(_)
            | EventKind::Modify(ModifyKind::Name(
                RenameMode::From | RenameMode::Any | RenameMode::Both
            ))
    )
}

impl Core {
    pub(crate) fn watch_local_enabled(&self) -> bool {
        let settings = self.reader.lock().unwrap().get_settings().unwrap_or_default();
        settings
            .get("watch_local_folders")
            .and_then(|v| v.as_bool())
            != Some(false)
    }

    /// Start or refresh filesystem watchers for all enabled local storage roots.
    pub fn refresh_watchers(self: &Arc<Self>) {
        let enabled = self.watch_local_enabled();
        let storages = match self.reader.lock().unwrap().list_storages() {
            Ok(list) => list,
            Err(e) => {
                tracing::warn!("Could not list storages for file watcher: {e}");
                return;
            }
        };

        let local_roots: Vec<(String, PathBuf)> = if enabled {
            storages
                .into_iter()
                .filter(|s| s.enabled && s.kind == StorageKind::Local)
                .map(|s| {
                    let p = PathBuf::from(&s.root_path);
                    let resolved = std::fs::canonicalize(&p).unwrap_or(p);
                    (s.id, resolved)
                })
                .filter(|(_, p)| p.is_dir())
                .collect()
        } else {
            Vec::new()
        };

        let (dirty, removed, wake, start_loop) = {
            let mut state = self.watcher.lock().unwrap();
            // Drop previous watcher before creating a fresh one so removed roots stop immediately.
            state.handle = None;
            if local_roots.is_empty() {
                state.dirty.lock().unwrap().clear();
                state.removed.lock().unwrap().clear();
                return;
            }
            let start = !state.loop_started;
            state.loop_started = true;
            (
                Arc::clone(&state.dirty),
                Arc::clone(&state.removed),
                Arc::clone(&state.wake),
                start,
            )
        };

        if start_loop {
            let core = Arc::clone(self);
            let d = Arc::clone(&dirty);
            let rm = Arc::clone(&removed);
            let w = Arc::clone(&wake);
            tokio::spawn(async move {
                loop {
                    // 1. Fast path: directly prune externally deleted files/folders (~350ms).
                    let due_removals: Vec<PendingRemoval> = {
                        let mut map = rm.lock().unwrap();
                        let ready_keys: Vec<(String, String)> = map
                            .iter()
                            .filter(|(_, item)| item.at.elapsed() >= REMOVE_DEBOUNCE)
                            .map(|(k, _)| k.clone())
                            .collect();
                        ready_keys
                            .into_iter()
                            .filter_map(|k| map.remove(&k))
                            .collect()
                    };
                    if !due_removals.is_empty() && core.watch_local_enabled() {
                        let core_rm = Arc::clone(&core);
                        let pruned_any = tokio::task::spawn_blocking(move || {
                            let cache_dir = core_rm.cache_dir();
                            let mut touched_storages = std::collections::HashSet::new();
                            let mut total_pruned = 0usize;
                            for item in due_removals {
                                // Only prune if the file truly disappeared AND its storage root is online.
                                if item.rel_path.is_empty()
                                    || !matches!(item.abs_path.try_exists(), Ok(false))
                                    || !is_online(&item.root)
                                {
                                    continue;
                                }
                                if let Ok(ids) = core_rm
                                    .store
                                    .lock()
                                    .unwrap()
                                    .prune_path_in_storage(&item.storage_id, &item.rel_path)
                                {
                                    if !ids.is_empty() {
                                        for id in &ids {
                                            forget_thumbs(&cache_dir, id);
                                            core_rm.thumb_cache.forget(id);
                                        }
                                        total_pruned += ids.len();
                                        touched_storages.insert(item.storage_id);
                                    }
                                }
                            }
                            for sid in touched_storages {
                                let _ = core_rm.store.lock().unwrap().pair_live_photos(&sid);
                            }
                            total_pruned > 0
                        })
                        .await
                        .unwrap_or(false);
                        if pruned_any {
                            core.emit(Event::LibraryChanged);
                        }
                    }

                    // 2. Standard path: incremental scan for newly added / modified files.
                    let due_scans: Vec<String> = {
                        let mut map = d.lock().unwrap();
                        let ready: Vec<String> = map
                            .iter()
                            .filter(|(_, ts)| ts.elapsed() >= SCAN_DEBOUNCE)
                            .map(|(k, _)| k.clone())
                            .collect();
                        for k in &ready {
                            map.remove(k);
                        }
                        ready
                    };
                    if !due_scans.is_empty() {
                        for sid in due_scans {
                            if !core.watch_local_enabled() {
                                continue;
                            }
                            // Never drop a change event if a scan is already running for this storage:
                            // wait briefly for the active scan to finish, then re-check cleanly.
                            if core.scanning.lock().unwrap().contains_key(&sid) {
                                d.lock().unwrap().insert(sid, Instant::now());
                                continue;
                            }
                            tracing::info!(storage_id = %sid, "Local folder change detected; running incremental scan");
                            if let Err(e) = core.scan_storage(&sid).await {
                                tracing::warn!(storage_id = %sid, "Auto-scan after file change failed: {e}");
                            }
                        }
                        continue;
                    }

                    let has_pending = !d.lock().unwrap().is_empty() || !rm.lock().unwrap().is_empty();
                    if has_pending {
                        tokio::time::sleep(POLL_TICK).await;
                    } else {
                        w.notified().await;
                    }
                }
            });
        }

        let roots_arc = Arc::new(Mutex::new(local_roots.clone()));
        let roots_cb = Arc::clone(&roots_arc);
        let dirty_cb = Arc::clone(&dirty);
        let removed_cb = Arc::clone(&removed);
        let wake_cb = Arc::clone(&wake);

        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(event) = res else { return };
            if matches!(event.kind, EventKind::Access(_) | EventKind::Other) {
                return;
            }
            let removal = is_removal_event(&event.kind);
            let roots = roots_cb.lock().unwrap();
            let mut touched = false;
            let now = Instant::now();
            for p in &event.paths {
                if should_ignore_path(p) {
                    continue;
                }
                if let Some((sid, rel, root)) = match_storage_rel(&roots, p) {
                    if removal && !rel.is_empty() {
                        let key = (sid.clone(), rel.to_ascii_lowercase());
                        removed_cb.lock().unwrap().insert(
                            key,
                            PendingRemoval {
                                storage_id: sid.clone(),
                                root,
                                rel_path: rel,
                                abs_path: p.clone(),
                                at: now,
                            },
                        );
                        // For pure Remove events, targeted removal handles it cleanly without a
                        // full directory walk; for Rename/Any events, also schedule an incremental
                        // scan so the destination filename is indexed too.
                        if !matches!(event.kind, EventKind::Remove(_)) {
                            dirty_cb.lock().unwrap().insert(sid, now);
                        }
                    } else {
                        dirty_cb.lock().unwrap().insert(sid, now);
                    }
                    touched = true;
                }
            }
            if touched {
                wake_cb.notify_one();
            }
        });

        let mut watcher = match watcher {
            Ok(w) => w,
            Err(e) => {
                tracing::warn!("Could not create filesystem watcher: {e}");
                return;
            }
        };

        let mut watched_count = 0usize;
        for (_, root) in &local_roots {
            if let Err(e) = watcher.watch(root, RecursiveMode::Recursive) {
                tracing::warn!(root = %root.display(), "Failed to watch local folder: {e}");
            } else {
                watched_count += 1;
            }
        }
        tracing::info!(count = watched_count, "Local folder auto-watcher active");

        let mut state = self.watcher.lock().unwrap();
        state.handle = Some(LocalWatcher { _watcher: watcher });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_internal_and_temp_paths() {
        assert!(should_ignore_path(Path::new("/photos/.shibapix/data.db")));
        assert!(should_ignore_path(Path::new("/photos/.shibapix-trash/a.jpg")));
        assert!(should_ignore_path(Path::new("/photos/IMG_001.jpg.part")));
        assert!(should_ignore_path(Path::new("/photos/.DS_Store")));
        assert!(!should_ignore_path(Path::new("/photos/2026/IMG_001.jpg")));
    }

    #[test]
    fn matches_nested_storage_roots_and_extracts_rel_path() {
        let roots = vec![
            ("root".to_string(), PathBuf::from("/data/photos")),
            ("sub".to_string(), PathBuf::from("/data/photos/trip")),
        ];
        assert_eq!(
            match_storage_rel(&roots, Path::new("/data/photos/trip/a.jpg")).map(|(s, r, _)| (s, r)),
            Some(("sub".into(), "a.jpg".into()))
        );
        assert_eq!(
            match_storage_rel(&roots, Path::new("/data/photos/other/b.jpg")).map(|(s, r, _)| (s, r)),
            Some(("root".into(), "other/b.jpg".into()))
        );
        assert_eq!(
            match_storage_rel(&roots, Path::new("/data/photos2/c.jpg")),
            None
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn watcher_prunes_externally_deleted_file_automatically() {
        let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let p1 = photos.path().join("keep.jpg");
        let p2 = photos.path().join("remove_me.jpg");
        std::fs::write(&p1, b"fake1").unwrap();
        std::fs::write(&p2, b"fake2").unwrap();

        let core = Core::open(data.path().into()).unwrap();
        let storage = core
            .store
            .lock()
            .unwrap()
            .add_storage(shibapix_store::NewStorage {
                name: "local".into(),
                kind: StorageKind::Local,
                root_path: photos.path().to_string_lossy().into_owned(),
                config: serde_json::json!({}),
            })
            .unwrap();
        core.scan_storage(&storage.id).await.unwrap();
        core.refresh_watchers();
        assert_eq!(core.reader.lock().unwrap().list_media(&Default::default()).unwrap().len(), 2);

        // Give OS watcher a brief moment to settle, then delete a file externally (like Explorer).
        tokio::time::sleep(Duration::from_millis(150)).await;
        std::fs::remove_file(&p2).unwrap();

        let mut synced = false;
        for _ in 0..40 {
            let items = core.reader.lock().unwrap().list_media(&Default::default()).unwrap();
            if items.len() == 1 && items[0].file_name == "keep.jpg" {
                synced = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(synced, "externally deleted file should disappear automatically via watcher");
    }
}
