use std::path::{Path, PathBuf};

use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use shibapix_store::{MediaItem, Store};

use crate::{CoreError, Result};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileOpResult {
    pub succeeded: usize,
    pub failed: Vec<String>,
}

fn unique_dest_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(file_name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = p.extension().and_then(|s| s.to_str());
    for i in 1..10_000 {
        let next = match ext {
            Some(e) => dir.join(format!("{stem}_{i}.{e}")),
            None => dir.join(format!("{stem}_{i}")),
        };
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{stem}_{}", uuid::Uuid::new_v4()))
}

pub fn batch_copy(items: &[MediaItem], target_dir: &Path) -> Result<FileOpResult> {
    std::fs::create_dir_all(target_dir)?;
    let mut succeeded = 0usize;
    let mut failed = Vec::new();
    for item in items {
        let src = Path::new(&item.abs_path);
        let dst = unique_dest_path(target_dir, &item.file_name);
        match std::fs::copy(src, &dst) {
            Ok(_) => succeeded += 1,
            Err(e) => failed.push(format!("{}: {e}", item.file_name)),
        }
    }
    Ok(FileOpResult { succeeded, failed })
}

pub fn batch_move(store: &Store, items: &[MediaItem], target_dir: &Path) -> Result<FileOpResult> {
    std::fs::create_dir_all(target_dir)?;
    let mut succeeded = 0usize;
    let mut failed = Vec::new();

    for item in items {
        let src = Path::new(&item.abs_path);
        let dst = unique_dest_path(target_dir, &item.file_name);
        let moved = match std::fs::rename(src, &dst) {
            Ok(()) => Ok(()),
            Err(_) => {
                // Cross-filesystem fallback: copy then remove source
                std::fs::copy(src, &dst).and_then(|_| std::fs::remove_file(src))
            }
        };
        match moved {
            Ok(()) => {
                let new_name = dst
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| item.file_name.clone());
                let new_abs = dst.to_string_lossy().to_string();
                let new_rel = new_name.clone();
                let _ = store.update_media_path(&item.id, &item.storage_id, &new_rel, &new_abs, &new_name);
                succeeded += 1;
            }
            Err(e) => failed.push(format!("{}: {e}", item.file_name)),
        }
    }
    Ok(FileOpResult { succeeded, failed })
}

pub fn batch_rename(store: &Store, items: &[MediaItem], pattern: &str) -> Result<FileOpResult> {
    let mut succeeded = 0usize;
    let mut failed = Vec::new();

    for (idx, item) in items.iter().enumerate() {
        let src = Path::new(&item.abs_path);
        let Some(parent) = src.parent() else {
            failed.push(format!("{}: missing parent dir", item.file_name));
            continue;
        };
        let orig_stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("media");
        let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("");
        let dt = DateTime::from_timestamp(item.taken_at, 0)
            .map(|u| u.with_timezone(&Local).format("%Y%m%d_%H%M%S").to_string())
            .unwrap_or_else(|| "00000000".into());
        let date_only = dt.split('_').next().unwrap_or("00000000");

        let rendered = pattern
            .replace("{orig}", orig_stem)
            .replace("{datetime}", &dt)
            .replace("{date}", date_only)
            .replace("{index}", &format!("{:03}", idx + 1))
            .replace("{seq}", &format!("{:04}", idx + 1));

        let sanitized: String = rendered
            .chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
                _ => c,
            })
            .collect();
        let new_file_name = if ext.is_empty() {
            sanitized
        } else {
            format!("{sanitized}.{ext}")
        };

        let dst = if parent.join(&new_file_name) == src {
            succeeded += 1;
            continue;
        } else {
            unique_dest_path(parent, &new_file_name)
        };

        match std::fs::rename(src, &dst) {
            Ok(()) => {
                let final_name = dst
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or(new_file_name);
                let new_rel = match Path::new(&item.rel_path).parent() {
                    Some(rel_parent) if !rel_parent.as_os_str().is_empty() => {
                        format!("{}/{final_name}", rel_parent.to_string_lossy().replace('\\', "/"))
                    }
                    _ => final_name.clone(),
                };
                let new_abs = dst.to_string_lossy().to_string();
                let _ = store.update_media_path(&item.id, &item.storage_id, &new_rel, &new_abs, &final_name);
                succeeded += 1;
            }
            Err(e) => failed.push(format!("{}: {e}", item.file_name)),
        }
    }
    Ok(FileOpResult { succeeded, failed })
}

/// Folder inside a storage that takes deleted files where no system recycle bin exists (NAS shares).
/// It starts with a dot, so scans skip it.
pub const NAS_TRASH_DIR: &str = ".shibapix_trash";

/// Move a file to the recycle bin or, on drives without one, to [`NAS_TRASH_DIR`] in its storage.
/// Returns whether the latter was used.
pub fn move_to_trash(path: &Path, storage_root: Option<&Path>) -> std::result::Result<bool, String> {
    let bin_error = match trash::delete(path) {
        Ok(()) => return Ok(false),
        Err(e) => e.to_string(),
    };
    let Some((root, rel)) = storage_root.and_then(|r| Some((r, path.strip_prefix(r).ok()?))) else {
        return Err(bin_error);
    };
    let day = Local::now().format("%Y-%m-%d").to_string();
    let target = root.join(NAS_TRASH_DIR).join(day).join(rel);
    let (Some(dir), Some(name)) = (target.parent(), target.file_name()) else {
        return Err(bin_error);
    };
    std::fs::create_dir_all(dir)
        .and_then(|()| std::fs::rename(path, unique_dest_path(dir, &name.to_string_lossy())))
        .map(|()| true)
        .map_err(|e| format!("{bin_error}; {e}"))
}

/// Outcome of deleting files; the caller removes `removed_ids` from the index.
#[derive(Debug, Default)]
pub struct DeleteOutcome {
    pub removed_ids: Vec<String>,
    pub failed: Vec<String>,
    /// How many went to [`NAS_TRASH_DIR`] instead of the system recycle bin.
    pub nas_trashed: usize,
}

/// Delete media files. `mode`: "trash" (default) | "index_only" | "permanent".
/// `root_of` gives the storage folder of an item. Slow on a NAS, so it must not hold the store lock.
pub fn delete_files(items: &[MediaItem], mode: &str, root_of: impl Fn(&str) -> Option<PathBuf>) -> DeleteOutcome {
    let mut out = DeleteOutcome::default();
    for item in items {
        let src = Path::new(&item.abs_path);
        let root = root_of(&item.storage_id);
        let op = if mode == "index_only" {
            Ok(false)
        } else {
            match src.try_exists() {
                // Missing because the whole drive is offline is not the same as deleted.
                Ok(false) if root.as_deref().is_some_and(|r| !r.is_dir()) => Err("storage is offline".to_string()),
                Ok(false) => Ok(false),
                Ok(true) if mode == "permanent" => std::fs::remove_file(src).map(|()| false).map_err(|e| e.to_string()),
                Ok(true) => move_to_trash(src, root.as_deref()),
                Err(e) => Err(e.to_string()),
            }
        };
        match op {
            Ok(nas) => {
                out.nas_trashed += usize::from(nas);
                out.removed_ids.push(item.id.clone());
            }
            Err(e) => out.failed.push(format!("{}: {e}", item.file_name)),
        }
    }
    out
}

/// After user explicitly confirms cleaning the original file for a completed compression job:
/// moves original safely to system Trash and places compressed file in original's folder.
pub fn confirm_clean_original(store: &Store, media_id: &str, job_id: Option<&str>) -> Result<MediaItem> {
    let item = store.get_media(media_id)?;
    let compressed_path_str = item
        .compressed_path
        .as_deref()
        .ok_or_else(|| CoreError::BadRequest("No compressed output found for this item".into()))?;
    let comp_src = Path::new(compressed_path_str);
    if !comp_src.is_file() {
        return Err(CoreError::BadRequest("Compressed file no longer exists on disk".into()));
    }

    let orig_path = Path::new(&item.abs_path);
    let parent = orig_path
        .parent()
        .ok_or_else(|| CoreError::BadRequest("Invalid original file path".into()))?;
    let stem = orig_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media");
    let comp_ext = comp_src
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("jpg");

    let target_name = format!("{stem}.{comp_ext}");
    let target_path = parent.join(&target_name);
    let tmp_staging = parent.join(format!(".shibapix_swap_{}.{comp_ext}", uuid::Uuid::new_v4()));

    // 1. Copy compressed output alongside original first (crash-safe)
    std::fs::copy(comp_src, &tmp_staging)?;

    // 2. Move original safely to OS Trash / Recycle Bin
    if orig_path.exists() {
        let root = store.get_storage(&item.storage_id).ok().map(|s| PathBuf::from(s.root_path));
        if let Err(e) = move_to_trash(orig_path, root.as_deref()) {
            let _ = std::fs::remove_file(&tmp_staging);
            return Err(CoreError::Internal(format!("Failed to move original to trash: {e}")));
        }
    }

    // 3. Rename staged compressed file into final path
    if let Err(e) = std::fs::rename(&tmp_staging, &target_path) {
        return Err(CoreError::Internal(format!("Failed to finalize compressed file: {e}")));
    }
    let _ = std::fs::remove_file(comp_src);

    let new_size = std::fs::metadata(&target_path)?.len() as i64;
    let new_rel = match Path::new(&item.rel_path).parent() {
        Some(rp) if !rp.as_os_str().is_empty() => {
            format!("{}/{target_name}", rp.to_string_lossy().replace('\\', "/"))
        }
        _ => target_name.clone(),
    };
    let new_abs = target_path.to_string_lossy().to_string();

    store.mark_original_cleaned(media_id, &new_abs, &new_rel, &target_name, new_size)?;
    if let Some(jid) = job_id {
        let _ = store.mark_job_original_cleaned(jid);
    }

    Ok(store.get_media(media_id)?)
}
