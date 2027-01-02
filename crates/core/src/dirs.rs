//! Safe directory relocation & space reclamation for ShibaPix's local index/data directory
//! (`data_dir`) and independent thumbnail/preview cache directory (`cache_dir`).
//!
//! Architecture:
//! - A tiny bootstrap pointer file (`<os_default_app_data>/paths.json`) records custom `data_dir`
//!   and `cache_dir` overrides plus any `pending_cleanup` entries left behind by Windows file locks
//!   during a `data_dir` move.
//! - Cache migration (`migrate_cache_dir`) runs live with zero restart: copy + byte-verify ->
//!   rewrite `faces.crop_path` -> swap `Core.cache_dir` -> persist `paths.json` -> delete old cache.
//! - Data migration (`migrate_data_dir`) uses SQLite `VACUUM INTO` + `PRAGMA quick_check(1)` +
//!   verified recursive copy of ShibaPix-managed directories -> rewrite internal DB paths -> atomic
//!   `paths.json` commit -> immediate cleanup of unlocked heavy subdirs (`models`, `cache`, etc.) ->
//!   app restart releases Windows DB/log locks and startup cleans the remaining old DB/log files.

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use shibapix_media::thumbs::dir_size_bytes;

use crate::{Core, CoreError, Event, Result};

pub const PATHS_FILE: &str = "paths.json";
const DATA_SUBFOLDER: &str = "ShibaPixData";
const CACHE_SUBFOLDER: &str = "ShibaPixCache";

/// Subdirectories inside `data_dir` owned exclusively by ShibaPix.
const DATA_MANAGED_DIRS: &[&str] = &["models", "speech", "bin", "backups", "compressed", "music", "logs"];
/// Top-level files inside `data_dir` owned exclusively by ShibaPix.
const DATA_MANAGED_FILES: &[&str] = &["shibapix.db", "shibapix.db-wal", "shibapix.db-shm", "ai-access.json"];
/// Subdirectories inside `cache_dir` owned exclusively by ShibaPix.
const CACHE_MANAGED_DIRS: &[&str] = &["thumbs", "faces", "audio", "map", "vlog_music", "tmp", "video", "edited", "weather"];
/// Top-level files inside `cache_dir` owned exclusively by ShibaPix.
const CACHE_MANAGED_FILES: &[&str] = &["music.json"];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PathConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_cleanup: Vec<PendingCleanup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingCleanup {
    pub path: String,
    /// `"data"`, `"data_with_cache"`, or `"cache"`.
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskVolume {
    pub root: String,
    pub suggested_dir: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub is_system: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirsInfo {
    pub data_dir: String,
    pub default_data_dir: String,
    pub data_bytes: i64,
    pub cache_dir: String,
    pub default_cache_dir: String,
    pub cache_bytes: i64,
    pub custom_data_dir: bool,
    pub custom_cache_dir: bool,
    pub env_override: bool,
    pub volumes: Vec<DiskVolume>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TargetPreview {
    pub resolved_path: String,
    pub appended_subfolder: bool,
    pub valid: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MigrateResult {
    pub ok: bool,
    pub new_path: String,
    pub copied_files: usize,
    pub copied_bytes: u64,
    pub freed_bytes: u64,
    pub restart_required: bool,
}

fn config_path(bootstrap_dir: &Path) -> PathBuf {
    bootstrap_dir.join(PATHS_FILE)
}

pub fn load_config(bootstrap_dir: &Path) -> PathConfig {
    fs::read(config_path(bootstrap_dir))
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

/// Atomically persist `paths.json` via temp file + sync + rename.
pub fn save_config(bootstrap_dir: &Path, cfg: &PathConfig) -> Result<()> {
    fs::create_dir_all(bootstrap_dir)?;
    let path = config_path(bootstrap_dir);
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(cfg)?;
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(&bytes)?;
        f.sync_all()?;
    }
    if let Err(err) = fs::rename(&tmp, &path) {
        // Windows rename can fail if target exists on some filesystems; copy+remove fallback.
        if path.exists() {
            let _ = fs::remove_file(&path);
            fs::rename(&tmp, &path).map_err(|_| err)?;
        } else {
            let _ = fs::remove_file(&tmp);
            return Err(err.into());
        }
    }
    Ok(())
}

/// Read-only resolution of `data_dir` (for `shibapix mcp` bridge).
pub fn resolve_data_dir_readonly(bootstrap_dir: &Path) -> PathBuf {
    let cfg = load_config(bootstrap_dir);
    cfg.data_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| bootstrap_dir.to_path_buf())
}

/// Startup resolution: executes any pending cleanup left from a prior migration (now that the old
/// process has exited and released Windows SQLite/log handles), then returns `(data_dir, cache_dir)`.
pub fn resolve_startup_dirs(bootstrap_dir: &Path) -> (PathBuf, PathBuf) {
    let mut cfg = load_config(bootstrap_dir);
    let data_dir = cfg
        .data_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| bootstrap_dir.to_path_buf());
    let cache_dir = cfg
        .cache_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| data_dir.join("cache"));

    if !cfg.pending_cleanup.is_empty() {
        let mut remaining = Vec::new();
        for item in std::mem::take(&mut cfg.pending_cleanup) {
            let old = PathBuf::from(&item.path);
            // Safety guard: never clean a path that equals or contains active data/cache dirs!
            if same_or_ancestor(&old, &data_dir) || same_or_ancestor(&old, &cache_dir) {
                continue;
            }
            let cleaned_all = match item.kind.as_str() {
                "data_with_cache" => cleanup_data_dir(&old, true, bootstrap_dir).1,
                "data" => cleanup_data_dir(&old, false, bootstrap_dir).1,
                "cache" => cleanup_cache_dir(&old, bootstrap_dir).1,
                _ => true,
            };
            if !cleaned_all && old.exists() {
                remaining.push(item);
            }
        }
        cfg.pending_cleanup = remaining;
        let _ = save_config(bootstrap_dir, &cfg);
    }

    (data_dir, cache_dir)
}

fn norm_components(p: &Path) -> Vec<String> {
    // Best-effort lexical normalization (works even when the target path doesn't exist yet).
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().map(|c| c.join(p)).unwrap_or_else(|_| p.to_path_buf())
    };
    let mut stack: Vec<String> = Vec::new();
    for comp in abs.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if stack.len() > 1 {
                    stack.pop();
                }
            }
            other => {
                let s = other.as_os_str().to_string_lossy().into_owned();
                stack.push(if cfg!(windows) { s.to_ascii_lowercase() } else { s });
            }
        }
    }
    stack
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    norm_components(a) == norm_components(b)
}

/// True if `a == b` or `a` is an ancestor directory of `b`.
fn same_or_ancestor(a: &Path, b: &Path) -> bool {
    let ca = norm_components(a);
    let cb = norm_components(b);
    !ca.is_empty() && cb.len() >= ca.len() && ca.iter().zip(&cb).all(|(x, y)| x == y)
}

fn paths_overlap(a: &Path, b: &Path) -> bool {
    same_or_ancestor(a, b) || same_or_ancestor(b, a)
}

fn is_dir_empty(dir: &Path) -> bool {
    match fs::read_dir(dir) {
        Ok(mut rd) => rd.next().is_none(),
        Err(_) => true,
    }
}

fn looks_like_shibapix_data(dir: &Path) -> bool {
    dir.join("shibapix.db").is_file() || dir.join(PATHS_FILE).is_file()
}

fn looks_like_shibapix_cache(dir: &Path) -> bool {
    dir.join("thumbs").is_dir() || dir.join("faces").is_dir()
}

/// Resolve the user-selected folder: if the user picked a non-empty general directory (e.g. `D:\`),
/// automatically place data inside `<picked>/ShibaPixData` or `<picked>/ShibaPixCache` so unrelated
/// files are never mixed with or affected by ShibaPix cleanup.
pub fn resolve_target_dir(
    requested: &Path,
    is_cache: bool,
    current_dir: &Path,
    default_dir: &Path,
) -> (PathBuf, bool) {
    let trimmed = PathBuf::from(requested.to_string_lossy().trim());
    if same_path(&trimmed, default_dir) || same_path(&trimmed, current_dir) {
        return (trimmed, false);
    }
    if trimmed.is_dir() && !is_dir_empty(&trimmed) {
        let already_ours = if is_cache {
            looks_like_shibapix_cache(&trimmed)
        } else {
            looks_like_shibapix_data(&trimmed)
        };
        if !already_ours {
            let sub = if is_cache { CACHE_SUBFOLDER } else { DATA_SUBFOLDER };
            return (trimmed.join(sub), true);
        }
    }
    (trimmed, false)
}

fn verify_writable(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    let probe = dir.join(format!(".shibapix-write-probe-{}", uuid::Uuid::new_v4().simple()));
    fs::write(&probe, b"ok")?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

/// Copy a file to `dst` via a temporary file and verify exact byte length before renaming into place.
fn copy_file_verified(src: &Path, dst: &Path) -> Result<u64> {
    let expected = fs::metadata(src)?.len();
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = dst.with_extension(format!("shibatmp.{}", uuid::Uuid::new_v4().simple()));
    let copied = fs::copy(src, &tmp);
    match copied {
        Ok(n) if n == expected => {
            if dst.exists() {
                let _ = fs::remove_file(dst);
            }
            if let Err(e) = fs::rename(&tmp, dst) {
                let _ = fs::remove_file(&tmp);
                return Err(e.into());
            }
            let actual = fs::metadata(dst)?.len();
            if actual != expected {
                let _ = fs::remove_file(dst);
                return Err(CoreError::Internal(format!(
                    "Verification failed for {}: expected {} bytes, got {}",
                    dst.display(),
                    expected,
                    actual
                )));
            }
            Ok(actual)
        }
        Ok(n) => {
            let _ = fs::remove_file(&tmp);
            Err(CoreError::Internal(format!(
                "Incomplete copy for {}: expected {} bytes, wrote {}",
                src.display(),
                expected,
                n
            )))
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e.into())
        }
    }
}

/// Recursively copy `src` into `dst` with per-file byte verification.
fn copy_tree_verified(src: &Path, dst: &Path) -> Result<(usize, u64)> {
    if !src.exists() {
        return Ok((0, 0));
    }
    let mut files = 0usize;
    let mut bytes = 0u64;
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let p = entry.path();
        let target = dst.join(entry.file_name());
        let ty = entry.file_type()?;
        if ty.is_dir() {
            let (f, b) = copy_tree_verified(&p, &target)?;
            files += f;
            bytes += b;
        } else if ty.is_file() {
            // Skip ephemeral decode temp files.
            if p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains(".tmp.") || n.ends_with(".shibatmp"))
            {
                continue;
            }
            bytes += copy_file_verified(&p, &target)?;
            files += 1;
        }
    }
    Ok((files, bytes))
}

fn remove_dir_measure(dir: &Path) -> (u64, bool) {
    if !dir.exists() {
        return (0, true);
    }
    let before = dir_size_bytes(dir).max(0) as u64;
    let ok = fs::remove_dir_all(dir).is_ok();
    let after = if dir.exists() { dir_size_bytes(dir).max(0) as u64 } else { 0 };
    (before.saturating_sub(after), ok)
}

fn remove_file_measure(file: &Path) -> (u64, bool) {
    if !file.exists() {
        return (0, true);
    }
    let size = fs::metadata(file).map(|m| m.len()).unwrap_or(0);
    if fs::remove_file(file).is_ok() {
        (size, true)
    } else {
        (0, false)
    }
}

/// Remove only ShibaPix-owned cache contents from `old_cache`, then remove `old_cache` if empty.
/// Returns `(freed_bytes, all_clean)`.
fn cleanup_cache_dir(old_cache: &Path, bootstrap_dir: &Path) -> (u64, bool) {
    let mut freed = 0u64;
    let mut all_ok = true;
    for sub in CACHE_MANAGED_DIRS {
        let (f, ok) = remove_dir_measure(&old_cache.join(sub));
        freed += f;
        all_ok &= ok;
    }
    for file in CACHE_MANAGED_FILES {
        let (f, ok) = remove_file_measure(&old_cache.join(file));
        freed += f;
        all_ok &= ok;
    }
    if !same_path(old_cache, bootstrap_dir) && old_cache.is_dir() && is_dir_empty(old_cache) {
        let _ = fs::remove_dir(old_cache);
    }
    (freed, all_ok)
}

/// Remove only ShibaPix-owned data contents from `old_data` (preserving `paths.json` when
/// `old_data == bootstrap_dir`), then remove `old_data` if empty.
/// Returns `(freed_bytes, all_clean)`.
fn cleanup_data_dir(old_data: &Path, include_cache: bool, bootstrap_dir: &Path) -> (u64, bool) {
    let mut freed = 0u64;
    let mut all_ok = true;
    for sub in DATA_MANAGED_DIRS {
        let (f, ok) = remove_dir_measure(&old_data.join(sub));
        freed += f;
        all_ok &= ok;
    }
    if include_cache {
        let (f, ok) = remove_dir_measure(&old_data.join("cache"));
        freed += f;
        all_ok &= ok;
    }
    for file in DATA_MANAGED_FILES {
        let (f, ok) = remove_file_measure(&old_data.join(file));
        freed += f;
        all_ok &= ok;
    }
    // Also clean any old damaged DB snapshots created by recovery.
    if let Ok(entries) = fs::read_dir(old_data) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("shibapix-damaged-") || name.starts_with("folder-") && name.ends_with(".tmp") {
                let (f, ok) = remove_file_measure(&entry.path());
                freed += f;
                all_ok &= ok;
            }
        }
    }
    if !same_path(old_data, bootstrap_dir) && old_data.is_dir() && is_dir_empty(old_data) {
        let _ = fs::remove_dir(old_data);
    }
    (freed, all_ok)
}

/// Calculate bytes occupied by ShibaPix-managed data files inside `data_dir`
/// (excluding `cache_dir` so cache and data sizes are reported cleanly without double-counting).
pub fn managed_data_bytes(data_dir: &Path, cache_dir: &Path) -> i64 {
    let mut total = 0i64;
    for file in DATA_MANAGED_FILES {
        if let Ok(m) = fs::metadata(data_dir.join(file)) {
            total += m.len() as i64;
        }
    }
    for sub in DATA_MANAGED_DIRS {
        let p = data_dir.join(sub);
        if !same_path(&p, cache_dir) {
            total += dir_size_bytes(&p);
        }
    }
    total
}

impl Core {
    pub fn default_data_dir(&self) -> PathBuf {
        self.bootstrap_dir.clone().unwrap_or_else(|| self.data_dir.clone())
    }

    pub fn dirs_info(self: &std::sync::Arc<Self>) -> DirsInfo {
        let default_data = self.default_data_dir();
        let cache = self.cache_dir();
        let default_cache = self.data_dir.join("cache");
        let cache_bytes = self.cache_bytes(true);
        let data_bytes = managed_data_bytes(&self.data_dir, &cache);
        DirsInfo {
            data_dir: self.data_dir.to_string_lossy().into_owned(),
            default_data_dir: default_data.to_string_lossy().into_owned(),
            data_bytes,
            cache_dir: cache.to_string_lossy().into_owned(),
            default_cache_dir: default_cache.to_string_lossy().into_owned(),
            cache_bytes,
            custom_data_dir: !same_path(&self.data_dir, &default_data),
            custom_cache_dir: !same_path(&cache, &default_cache),
            env_override: self.env_data_override,
            volumes: list_local_volumes(),
        }
    }

    pub fn preview_target_dir(&self, kind: &str, requested: &str) -> TargetPreview {
        let is_cache = kind == "cache";
        let trimmed = requested.trim();
        if trimmed.is_empty() {
            return TargetPreview {
                resolved_path: String::new(),
                appended_subfolder: false,
                valid: false,
                error: Some("Path cannot be empty".into()),
            };
        }
        let current = if is_cache { self.cache_dir() } else { self.data_dir.clone() };
        let default_dir = if is_cache { self.data_dir.join("cache") } else { self.default_data_dir() };
        let (resolved, appended) = resolve_target_dir(Path::new(trimmed), is_cache, &current, &default_dir);

        if same_path(&resolved, &current) {
            return TargetPreview {
                resolved_path: resolved.to_string_lossy().into_owned(),
                appended_subfolder: appended,
                valid: false,
                error: Some("Target folder is the same as the current folder".into()),
            };
        }
        if paths_overlap(&resolved, &current) {
            return TargetPreview {
                resolved_path: resolved.to_string_lossy().into_owned(),
                appended_subfolder: appended,
                valid: false,
                error: Some("Target folder cannot be inside or contain the current folder".into()),
            };
        }
        if !is_cache {
            let cur_cache = self.cache_dir();
            let custom_cache = !same_path(&cur_cache, &self.data_dir.join("cache"));
            if custom_cache && paths_overlap(&resolved, &cur_cache) {
                return TargetPreview {
                    resolved_path: resolved.to_string_lossy().into_owned(),
                    appended_subfolder: appended,
                    valid: false,
                    error: Some("Data folder cannot overlap with the custom cache folder".into()),
                };
            }
        } else if same_or_ancestor(&resolved, &self.data_dir) {
            return TargetPreview {
                resolved_path: resolved.to_string_lossy().into_owned(),
                appended_subfolder: appended,
                valid: false,
                error: Some("Cache folder cannot be the same as or contain the data folder".into()),
            };
        }

        TargetPreview {
            resolved_path: resolved.to_string_lossy().into_owned(),
            appended_subfolder: appended,
            valid: true,
            error: None,
        }
    }

    fn ensure_idle_for_migration(&self, wait_ai: bool) -> Result<()> {
        // Ask any background startup resume-indexing work to yield cleanly while still refusing
        // to migrate during an active user-initiated folder scan.
        let scan_deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let mut scanning = self.scanning.lock().unwrap();
            if scanning.values().any(|mode| *mode == crate::indexer::Indexing::Scan) {
                return Err(CoreError::BadRequest(
                    "A folder scan is currently running. Please wait for it to finish before migrating.".into(),
                ));
            }
            if scanning.is_empty() {
                break;
            }
            for mode in scanning.values_mut() {
                if *mode == crate::indexer::Indexing::Resume {
                    *mode = crate::indexer::Indexing::ResumeMakingWay;
                }
            }
            drop(scanning);
            if Instant::now() >= scan_deadline {
                return Err(CoreError::BadRequest(
                    "A folder scan is currently running. Please wait for it to finish before migrating.".into(),
                ));
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        if !self.running_jobs.lock().unwrap().is_empty() {
            return Err(CoreError::BadRequest(
                "Background compression or export tasks are running. Please wait or pause them before migrating.".into(),
            ));
        }
        if wait_ai {
            self.face_scan_stop.store(true, Ordering::SeqCst);
            self.pet_scan_stop.store(true, Ordering::SeqCst);
            self.semantic_scan_stop.store(true, Ordering::SeqCst);
            self.stop_speech_work(None);
            let deadline = Instant::now() + Duration::from_secs(5);
            while (self.face_scanning.load(Ordering::SeqCst)
                || self.pet_scanning.load(Ordering::SeqCst)
                || self.semantic_scanning.load(Ordering::SeqCst)
                || self.is_speech_busy()
                || self.warming.load(Ordering::SeqCst))
                && Instant::now() < deadline
            {
                std::thread::sleep(Duration::from_millis(80));
            }
            if self.face_scanning.load(Ordering::SeqCst)
                || self.pet_scanning.load(Ordering::SeqCst)
                || self.semantic_scanning.load(Ordering::SeqCst)
            {
                return Err(CoreError::BadRequest(
                    "AI recognition is still stopping. Please try again in a few seconds.".into(),
                ));
            }
        }
        Ok(())
    }

    /// Live-migrate `cache_dir` (thumbnails, face/pet crops, map tiles, converted audio) to a new
    /// folder, verify every copied file, update `faces.crop_path`, switch active cache live, and
    /// immediately delete the old cache so no space is wasted.
    pub fn migrate_cache_dir(
        self: &std::sync::Arc<Self>,
        requested_path: Option<&str>,
        reset_to_default: bool,
    ) -> Result<MigrateResult> {
        let _guard = self.migrate_lock.lock().unwrap();
        let old_cache = self.cache_dir();
        let default_cache = self.data_dir.join("cache");
        let target_raw = if reset_to_default {
            default_cache.to_string_lossy().into_owned()
        } else {
            requested_path.unwrap_or("").trim().to_string()
        };
        let preview = self.preview_target_dir("cache", &target_raw);
        if !preview.valid {
            return Err(CoreError::BadRequest(
                preview.error.unwrap_or_else(|| "Invalid target directory".into()),
            ));
        }
        let new_cache = PathBuf::from(&preview.resolved_path);
        verify_writable(&new_cache)?;
        self.ensure_idle_for_migration(false)?;

        // Copy only ShibaPix-managed cache contents with per-file byte verification.
        let mut copied_files = 0usize;
        let mut copied_bytes = 0u64;
        let copy_result = (|| -> Result<()> {
            for sub in CACHE_MANAGED_DIRS {
                let src_sub = old_cache.join(sub);
                if src_sub.is_dir() {
                    let (f, b) = copy_tree_verified(&src_sub, &new_cache.join(sub))?;
                    copied_files += f;
                    copied_bytes += b;
                }
            }
            for file in CACHE_MANAGED_FILES {
                let src_file = old_cache.join(file);
                if src_file.is_file() {
                    copied_bytes += copy_file_verified(&src_file, &new_cache.join(file))?;
                    copied_files += 1;
                }
            }
            Ok(())
        })();
        if let Err(e) = copy_result {
            // Roll back partial files in destination; old_cache remains completely untouched!
            let _ = cleanup_cache_dir(&new_cache, &self.default_data_dir());
            return Err(e);
        }

        // Rewrite face crop paths in SQLite to point at new_cache.
        self.store.lock().unwrap().rewrite_cache_paths(&old_cache, &new_cache)?;

        // Persist bootstrap pointer before swapping and deleting old cache.
        let bootstrap = self.default_data_dir();
        let mut cfg = load_config(&bootstrap);
        cfg.cache_dir = if same_path(&new_cache, &default_cache) {
            None
        } else {
            Some(new_cache.to_string_lossy().into_owned())
        };
        save_config(&bootstrap, &cfg)?;

        // Swap live cache_dir atomically.
        *self.cache_dir.write().unwrap() = new_cache.clone();

        // Immediately reclaim space from old_cache.
        let (freed_bytes, all_clean) = cleanup_cache_dir(&old_cache, &bootstrap);
        if !all_clean && old_cache.exists() {
            cfg.pending_cleanup.push(PendingCleanup {
                path: old_cache.to_string_lossy().into_owned(),
                kind: "cache".into(),
            });
            let _ = save_config(&bootstrap, &cfg);
        }

        self.cache_bytes(true);
        self.emit(Event::LibraryChanged);
        Ok(MigrateResult {
            ok: true,
            new_path: new_cache.to_string_lossy().into_owned(),
            copied_files,
            copied_bytes,
            freed_bytes,
            restart_required: false,
        })
    }

    /// Safely migrate `data_dir` (SQLite index, AI models, backups, compressed previews, music,
    /// logs, plus default `cache/` if cache hasn't been customized separately) to a new folder:
    /// 1. `VACUUM INTO` + rewrite internal paths + `PRAGMA quick_check(1)`
    /// 2. Verified recursive copy of all managed subdirectories
    /// 3. Atomic `paths.json` switch + `pending_cleanup`
    /// 4. Immediate deletion of unlocked large dirs (reclaiming space immediately) + remaining
    ///    locked DB/log files cleaned automatically upon restart.
    pub fn migrate_data_dir(
        self: &std::sync::Arc<Self>,
        requested_path: Option<&str>,
        reset_to_default: bool,
    ) -> Result<MigrateResult> {
        let _guard = self.migrate_lock.lock().unwrap();
        if self.env_data_override {
            return Err(CoreError::BadRequest(
                "Data directory is overridden by SHIBAPIX_DATA_DIR environment variable.".into(),
            ));
        }
        let bootstrap = self.default_data_dir();
        let old_data = self.data_dir.clone();
        let old_cache = self.cache_dir();
        let cache_moves_with_data = same_path(&old_cache, &old_data.join("cache"));

        let target_raw = if reset_to_default {
            bootstrap.to_string_lossy().into_owned()
        } else {
            requested_path.unwrap_or("").trim().to_string()
        };
        let preview = self.preview_target_dir("data", &target_raw);
        if !preview.valid {
            return Err(CoreError::BadRequest(
                preview.error.unwrap_or_else(|| "Invalid target directory".into()),
            ));
        }
        let new_data = PathBuf::from(&preview.resolved_path);
        let new_cache = new_data.join("cache");
        verify_writable(&new_data)?;
        self.ensure_idle_for_migration(true)?;

        // Stop local API access file so nothing writes to old_data during snapshot.
        *self.local_api.lock().unwrap() = None;
        // Release ONNX sessions so model files are not held open on Windows.
        *self.face_session.lock().unwrap() = None;
        *self.pet_session.lock().unwrap() = None;
        *self.semantic_vision.lock().unwrap() = None;
        *self.semantic_text.lock().unwrap() = None;

        let mut copied_files = 0usize;
        let mut copied_bytes = 0u64;

        let migrate_copy = (|| -> Result<()> {
            // 1. Consolidated, integrity-checked SQLite snapshot with internal paths rewritten.
            let old_db = old_data.join("shibapix.db");
            let new_db = new_data.join("shibapix.db");
            shibapix_store::snapshot_for_migration(
                &old_db,
                &new_db,
                &old_data,
                &new_data,
                cache_moves_with_data.then_some((old_cache.as_path(), new_cache.as_path())),
            )?;
            copied_files += 1;
            copied_bytes += fs::metadata(&new_db).map(|m| m.len()).unwrap_or(0);

            // 2. Copy all managed subdirectories with per-file byte verification.
            for sub in DATA_MANAGED_DIRS {
                let src_sub = old_data.join(sub);
                if src_sub.is_dir() {
                    let (f, b) = copy_tree_verified(&src_sub, &new_data.join(sub))?;
                    copied_files += f;
                    copied_bytes += b;
                }
            }
            if cache_moves_with_data && old_cache.is_dir() {
                let (f, b) = copy_tree_verified(&old_cache, &new_cache)?;
                copied_files += f;
                copied_bytes += b;
            }
            Ok(())
        })();

        if let Err(e) = migrate_copy {
            // Clean up partial target; old_data and paths.json remain 100% untouched.
            let _ = cleanup_data_dir(&new_data, cache_moves_with_data, &bootstrap);
            return Err(e);
        }

        // 3. Atomically switch paths.json + queue cleanup for any locked files after restart.
        let mut cfg = load_config(&bootstrap);
        cfg.data_dir = if same_path(&new_data, &bootstrap) {
            None
        } else {
            Some(new_data.to_string_lossy().into_owned())
        };
        if cache_moves_with_data {
            cfg.cache_dir = None;
        }
        cfg.pending_cleanup.retain(|p| !same_path(Path::new(&p.path), &old_data));
        cfg.pending_cleanup.push(PendingCleanup {
            path: old_data.to_string_lossy().into_owned(),
            kind: if cache_moves_with_data { "data_with_cache" } else { "data" }.into(),
        });
        save_config(&bootstrap, &cfg)?;

        // 4. Immediately reclaim space from unlocked heavy directories (models, cache, backups, compressed, music).
        let mut freed_bytes = 0u64;
        for sub in ["models", "speech", "bin", "backups", "compressed", "music"] {
            let (f, _) = remove_dir_measure(&old_data.join(sub));
            freed_bytes += f;
        }
        if cache_moves_with_data {
            let (f, _) = remove_dir_measure(&old_cache);
            freed_bytes += f;
        }

        Ok(MigrateResult {
            ok: true,
            new_path: new_data.to_string_lossy().into_owned(),
            copied_files,
            copied_bytes,
            freed_bytes,
            restart_required: true,
        })
    }
}

/// Enumerate fixed local drives with free/total capacity so first-run setup can recommend
/// spacious non-system drives (e.g. `D:\ShibaPixData`) and keep Drive C clean.
pub fn list_local_volumes() -> Vec<DiskVolume> {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetLogicalDrives() -> u32;
            fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
            fn GetDiskFreeSpaceExW(
                lp_directory_name: *const u16,
                lp_free_bytes_available_to_caller: *mut u64,
                lp_total_number_of_bytes: *mut u64,
                lp_total_number_of_free_bytes: *mut u64,
            ) -> i32;
        }
        const DRIVE_FIXED: u32 = 3;
        let sys_letter = std::env::var("SystemDrive")
            .ok()
            .and_then(|s| s.chars().next())
            .map(|c| c.to_ascii_uppercase())
            .unwrap_or('C');

        let mask = unsafe { GetLogicalDrives() };
        let mut out = Vec::new();
        for bit in 0..26u32 {
            if (mask & (1u32 << bit)) == 0 {
                continue;
            }
            let letter = (b'A' + bit as u8) as char;
            let root = format!("{letter}:\\");
            let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
            let dtype = unsafe { GetDriveTypeW(wide.as_ptr()) };
            if dtype != DRIVE_FIXED {
                continue;
            }
            let mut free_avail = 0u64;
            let mut total = 0u64;
            let mut total_free = 0u64;
            let ok = unsafe {
                GetDiskFreeSpaceExW(
                    wide.as_ptr(),
                    &mut free_avail,
                    &mut total,
                    &mut total_free,
                )
            };
            if ok == 0 || total == 0 {
                continue;
            }
            out.push(DiskVolume {
                suggested_dir: format!("{root}{DATA_SUBFOLDER}"),
                root,
                free_bytes: free_avail,
                total_bytes: total,
                is_system: letter == sys_letter,
            });
        }
        // Sort non-system drives first by largest free space, followed by the system drive.
        out.sort_by(|a, b| a.is_system.cmp(&b.is_system).then(b.free_bytes.cmp(&a.free_bytes)));
        out
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use shibapix_store::{NewFace, NewStorage, StorageKind};

    #[tokio::test(flavor = "multi_thread")]
    async fn migrates_cache_live_and_frees_old_space() {
        let root = tempfile::tempdir().unwrap();
        let bootstrap = root.path().join("default_app");
        let new_cache_parent = root.path().join("drive_e");
        fs::create_dir_all(&new_cache_parent).unwrap();
        // Put an unrelated user file in drive_e to verify automatic ShibaPixCache subfolder protection.
        fs::write(new_cache_parent.join("keep.txt"), b"user-file").unwrap();

        let (data_dir, cache_dir) = resolve_startup_dirs(&bootstrap);
        let core = Core::open_with_dirs(Some(bootstrap.clone()), data_dir.clone(), cache_dir.clone(), false).unwrap();

        // Populate a fake thumbnail & face crop in old cache + reference it in SQLite.
        let thumb_file = cache_dir.join("thumbs").join("sm").join("m1.jpg");
        fs::create_dir_all(thumb_file.parent().unwrap()).unwrap();
        fs::write(&thumb_file, vec![0xAB; 4096]).unwrap();

        let crop_file = cache_dir.join("faces").join("f1.jpg");
        fs::create_dir_all(crop_file.parent().unwrap()).unwrap();
        fs::write(&crop_file, vec![0xCD; 2048]).unwrap();

        let photos = root.path().join("photos");
        fs::create_dir_all(&photos).unwrap();
        let st = core
            .store
            .lock()
            .unwrap()
            .add_storage(NewStorage {
                name: "p".into(),
                kind: StorageKind::Local,
                root_path: photos.to_string_lossy().into_owned(),
                config: serde_json::json!({}),
            })
            .unwrap();
        core.store
            .lock()
            .unwrap()
            .index_files(
                &st.id,
                &[shibapix_store::FoundFile {
                    id: "m1".into(),
                    rel_path: "a.jpg".into(),
                    abs_path: photos.join("a.jpg").to_string_lossy().into_owned(),
                    file_name: "a.jpg".into(),
                    media_type: "image",
                    format: "jpeg",
                    mime_type: "image/jpeg",
                    size_bytes: 10,
                    modified_at: 1,
                }],
                1,
            )
            .unwrap();
        core.store
            .lock()
            .unwrap()
            .save_faces(
                "m1",
                &[NewFace {
                    id: "f1".into(),
                    bbox: [0.1, 0.1, 0.2, 0.2],
                    confidence: 0.9,
                    embedding: vec![1.0, 0.0],
                    crop_path: Some(crop_file.to_string_lossy().into_owned()),
                    at_ms: None,
                }],
            )
            .unwrap();

        let res = core.migrate_cache_dir(Some(&new_cache_parent.to_string_lossy()), false).unwrap();
        assert!(res.ok && !res.restart_required);
        assert_eq!(res.copied_files, 2);
        assert!(res.freed_bytes >= 6144);
        assert!(Path::new(&res.new_path).ends_with(CACHE_SUBFOLDER));
        assert!(Path::new(&res.new_path).join("thumbs").join("sm").join("m1.jpg").is_file());
        assert!(!thumb_file.exists(), "old cache file must be removed to free space");
        assert!(new_cache_parent.join("keep.txt").is_file(), "unrelated file untouched");

        let updated_crop = core.reader.lock().unwrap().get_face_crop_path("f1").unwrap().unwrap();
        assert!(Path::new(&updated_crop).starts_with(&res.new_path));
        assert!(Path::new(&updated_crop).is_file());
    }

    #[test]
    fn migrates_data_dir_safely_and_cleans_old_on_restart() {
        let root = tempfile::tempdir().unwrap();
        let bootstrap = root.path().join("default_app");
        let target = root.path().join("new_data");
        fs::create_dir_all(&target).unwrap();

        // Phase 1: run inside an isolated Tokio runtime so dropping it closes all SQLite handles
        // just like an OS process restart on Windows.
        {
            let rt = tokio::runtime::Runtime::new().unwrap();
            rt.block_on(async {
                let (data_dir, cache_dir) = resolve_startup_dirs(&bootstrap);
                let core =
                    Core::open_with_dirs(Some(bootstrap.clone()), data_dir.clone(), cache_dir.clone(), false).unwrap();

                let model_file = data_dir.join("models").join("faces").join("det.onnx");
                fs::create_dir_all(model_file.parent().unwrap()).unwrap();
                fs::write(&model_file, vec![1u8; 8192]).unwrap();

                let comp_file = data_dir.join("compressed").join("m1.jpg");
                fs::create_dir_all(comp_file.parent().unwrap()).unwrap();
                fs::write(&comp_file, vec![2u8; 4096]).unwrap();

                let thumb_file = cache_dir.join("thumbs").join("sm").join("m1.jpg");
                fs::create_dir_all(thumb_file.parent().unwrap()).unwrap();
                fs::write(&thumb_file, vec![3u8; 2048]).unwrap();

                let photos = root.path().join("photos");
                fs::create_dir_all(&photos).unwrap();
                let st = core
                    .store
                    .lock()
                    .unwrap()
                    .add_storage(NewStorage {
                        name: "MyPhotos".into(),
                        kind: StorageKind::Local,
                        root_path: photos.to_string_lossy().into_owned(),
                        config: serde_json::json!({}),
                    })
                    .unwrap();
                core.store
                    .lock()
                    .unwrap()
                    .index_files(
                        &st.id,
                        &[shibapix_store::FoundFile {
                            id: "m1".into(),
                            rel_path: "a.jpg".into(),
                            abs_path: photos.join("a.jpg").to_string_lossy().into_owned(),
                            file_name: "a.jpg".into(),
                            media_type: "image",
                            format: "jpeg",
                            mime_type: "image/jpeg",
                            size_bytes: 100,
                            modified_at: 1,
                        }],
                        1,
                    )
                    .unwrap();
                core.store
                    .lock()
                    .unwrap()
                    .mark_media_compressed("m1", &comp_file.to_string_lossy(), 4096)
                    .unwrap();

                let res = core.migrate_data_dir(Some(&target.to_string_lossy()), false).unwrap();
                assert!(res.ok && res.restart_required);
                assert!(same_path(Path::new(&res.new_path), &target));
                assert!(res.freed_bytes >= 8192 + 4096 + 2048);
                assert!(!model_file.exists(), "heavy models dir freed immediately");
                assert!(!thumb_file.exists(), "default cache freed immediately");
                assert!(target.join("models").join("faces").join("det.onnx").is_file());
                assert!(target.join("compressed").join("m1.jpg").is_file());
                assert!(target.join("cache").join("thumbs").join("sm").join("m1.jpg").is_file());
            });
            drop(rt);
        }

        // Phase 2: next startup resolves to new target AND finishes cleaning old shibapix.db while keeping paths.json.
        let rt2 = tokio::runtime::Runtime::new().unwrap();
        rt2.block_on(async {
            let (next_data, next_cache) = resolve_startup_dirs(&bootstrap);
            assert!(same_path(&next_data, &target));
            assert!(same_path(&next_cache, &target.join("cache")));
            assert!(!bootstrap.join("shibapix.db").exists(), "old DB cleaned on restart");
            assert!(bootstrap.join(PATHS_FILE).is_file(), "bootstrap paths.json preserved");

            let reopened = Core::open_with_dirs(Some(bootstrap), next_data, next_cache, false).unwrap();
            let m1 = reopened.reader.lock().unwrap().get_media("m1").unwrap();
            assert_eq!(
                m1.compressed_path.as_deref(),
                Some(target.join("compressed").join("m1.jpg").to_string_lossy().as_ref())
            );
        });
    }

    #[test]
    fn list_local_volumes_returns_valid_non_system_first_order() {
        let vols = list_local_volumes();
        #[cfg(target_os = "windows")]
        {
            assert!(!vols.is_empty(), "Windows host should report at least one fixed drive");
            assert!(vols.iter().all(|v| v.total_bytes > 0 && v.suggested_dir.ends_with(DATA_SUBFOLDER)));
            // All non-system drives must appear before any system drive.
            let mut seen_system = false;
            for v in &vols {
                if v.is_system {
                    seen_system = true;
                } else {
                    assert!(!seen_system, "non-system drives must sort before system drive");
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        let _ = vols;
    }
}
