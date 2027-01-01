//! Watches enabled local folders for filesystem changes and triggers debounced incremental scans
//! so newly added or deleted photos appear automatically without manual rescans.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use shibapix_store::StorageKind;
use tokio::sync::Notify;

use crate::Core;

/// Quiet window before launching an incremental scan so bulk copies coalesce into one scan.
const DEBOUNCE: Duration = Duration::from_millis(2500);
const POLL_TICK: Duration = Duration::from_millis(600);

pub(crate) struct LocalWatcher {
    _watcher: RecommendedWatcher,
}

#[derive(Default)]
pub(crate) struct WatcherState {
    handle: Option<LocalWatcher>,
    dirty: Arc<Mutex<HashMap<String, Instant>>>,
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
        trimmed.trim_start_matches("//?/").to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

fn match_storage_id(roots: &[(String, PathBuf)], path: &Path) -> Option<String> {
    let target = normalize_for_match(path);
    let mut best: Option<(&str, usize)> = None;
    for (sid, root) in roots {
        let r = normalize_for_match(root);
        let hits = target == r
            || target
                .strip_prefix(&r)
                .is_some_and(|rest| rest.starts_with('/'));
        if hits && best.is_none_or(|(_, len)| r.len() > len) {
            best = Some((sid.as_str(), r.len()));
        }
    }
    best.map(|(id, _)| id.to_string())
}

impl Core {
    fn watch_local_enabled(&self) -> bool {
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

        let (dirty, wake, start_loop) = {
            let mut state = self.watcher.lock().unwrap();
            // Drop previous watcher before creating a fresh one so removed roots stop immediately.
            state.handle = None;
            if local_roots.is_empty() {
                state.dirty.lock().unwrap().clear();
                return;
            }
            let start = !state.loop_started;
            state.loop_started = true;
            (Arc::clone(&state.dirty), Arc::clone(&state.wake), start)
        };

        if start_loop {
            let core = Arc::clone(self);
            let d = Arc::clone(&dirty);
            let w = Arc::clone(&wake);
            tokio::spawn(async move {
                loop {
                    let due: Vec<String> = {
                        let mut map = d.lock().unwrap();
                        let ready: Vec<String> = map
                            .iter()
                            .filter(|(_, ts)| ts.elapsed() >= DEBOUNCE)
                            .map(|(k, _)| k.clone())
                            .collect();
                        for k in &ready {
                            map.remove(k);
                        }
                        ready
                    };
                    if !due.is_empty() {
                        for sid in due {
                            if !core.watch_local_enabled() {
                                continue;
                            }
                            tracing::info!(storage_id = %sid, "Local folder change detected; running incremental scan");
                            if let Err(e) = core.scan_storage(&sid).await {
                                tracing::warn!(storage_id = %sid, "Auto-scan after file change failed: {e}");
                            }
                        }
                        continue;
                    }
                    let has_pending = !d.lock().unwrap().is_empty();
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
        let wake_cb = Arc::clone(&wake);

        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(event) = res else { return };
            if matches!(event.kind, EventKind::Access(_) | EventKind::Other) {
                return;
            }
            let roots = roots_cb.lock().unwrap();
            let mut touched = false;
            let now = Instant::now();
            for p in &event.paths {
                if should_ignore_path(p) {
                    continue;
                }
                if let Some(sid) = match_storage_id(&roots, p) {
                    dirty_cb.lock().unwrap().insert(sid, now);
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
    fn matches_nested_storage_roots() {
        let roots = vec![
            ("root".to_string(), PathBuf::from("/data/photos")),
            ("sub".to_string(), PathBuf::from("/data/photos/trip")),
        ];
        assert_eq!(
            match_storage_id(&roots, Path::new("/data/photos/trip/a.jpg")).as_deref(),
            Some("sub")
        );
        assert_eq!(
            match_storage_id(&roots, Path::new("/data/photos/other/b.jpg")).as_deref(),
            Some("root")
        );
        assert_eq!(
            match_storage_id(&roots, Path::new("/data/photos2/c.jpg")),
            None
        );
    }
}
