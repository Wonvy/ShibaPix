use std::path::{Path, PathBuf};

use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use shibapix_store::{MediaItem, Store, Trashed};

use crate::{CoreError, Result};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileOpResult {
    pub succeeded: usize,
    pub failed: Vec<String>,
}

pub(crate) fn unique_dest_path(dir: &Path, file_name: &str) -> PathBuf {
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
    let storages = store.list_storages().unwrap_or_default();
    let target_canon = std::fs::canonicalize(target_dir).unwrap_or_else(|_| target_dir.to_path_buf());
    let mut succeeded = 0usize;
    let mut failed = Vec::new();

    for item in items {
        let src = Path::new(&item.abs_path);
        if let Some(src_parent) = src.parent() {
            let src_canon = std::fs::canonicalize(src_parent).unwrap_or_else(|_| src_parent.to_path_buf());
            if src_canon == target_canon {
                succeeded += 1;
                continue;
            }
        }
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

                // Match the deepest storage root containing `dst` so subfolder moves keep exact `rel_path`.
                let matched_storage = storages
                    .iter()
                    .filter_map(|st| {
                        let rel = strip_prefix_os(&dst, Path::new(&st.root_path))?;
                        Some((st.id.as_str(), st.root_path.len(), rel))
                    })
                    .max_by_key(|(_, root_len, _)| *root_len);

                if let Some((new_sid, _, rel_buf)) = matched_storage {
                    let new_rel = rel_buf.to_string_lossy().replace('\\', "/");
                    let _ = store.update_media_path(&item.id, new_sid, &new_rel, &new_abs, &new_name);
                } else {
                    // Moved outside all referenced storage folders: mark removed from library index.
                    let _ = store.mark_media_missing(&item.id);
                }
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

/// After a photo was renamed: its clip gets the same name, or a scan would take them apart.
pub fn rename_clip(store: &Store, photo: &MediaItem, clip: &MediaItem) -> Result<()> {
    let (Some(stem), from) = (Path::new(&photo.abs_path).file_stem(), Path::new(&clip.abs_path)) else { return Ok(()) };
    let ext = from.extension().unwrap_or_default().to_string_lossy();
    let name = format!("{}.{ext}", stem.to_string_lossy());
    let to = from.with_file_name(&name);
    if to == from || to.try_exists()? {
        return Ok(());
    }
    std::fs::rename(from, &to)?;
    let rel = match clip.rel_path.rsplit_once('/') {
        Some((dir, _)) => format!("{dir}/{name}"),
        None => name.clone(),
    };
    store.update_media_path(&clip.id, &clip.storage_id, &rel, &to.to_string_lossy(), &name)?;
    Ok(())
}

/// Folder inside a storage that takes deleted files. It starts with a dot, so scans skip it.
pub const TRASH_DIR: &str = ".shibapix_trash";

/// Strip `root` from `path`, comparing components case-insensitively on Windows so drive letter
/// casing (`d:\` vs `D:\`) or slash differences never force a fallback to the OS shell recycle bin.
fn strip_prefix_os(path: &Path, root: &Path) -> Option<PathBuf> {
    if let Ok(rel) = path.strip_prefix(root) {
        return Some(rel.to_path_buf());
    }
    #[cfg(windows)]
    {
        let norm = |p: &Path| {
            let s = p.to_string_lossy().replace('/', "\\");
            s.strip_prefix(r"\\?\").unwrap_or(&s).trim_end_matches('\\').to_string()
        };
        let p_str = norm(path);
        let r_str = norm(root);
        let p_low = p_str.to_ascii_lowercase();
        let r_low = r_str.to_ascii_lowercase();
        if p_low.starts_with(&r_low) {
            let rest = &p_str[r_str.len()..];
            if let Some(rel) = rest.strip_prefix('\\') {
                if !rel.is_empty() {
                    return Some(PathBuf::from(rel));
                }
            }
        }
    }
    None
}

/// Move a file to the OS recycle bin on a dedicated OS thread with `catch_unwind`.
/// On Windows, `trash::delete` uses Shell COM (STA), which can conflict with Tokio blocking threads
/// initialized as MTA by Media Foundation.
fn system_trash_safe(path: &Path) -> std::result::Result<(), String> {
    let owned = path.to_path_buf();
    let handle = std::thread::Builder::new()
        .name("shibapix-trash".into())
        .spawn(move || {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                trash::delete(&owned).map_err(|e| e.to_string())
            }))
            .unwrap_or_else(|_| Err("system recycle bin panicked".into()))
        })
        .map_err(|e| format!("failed to spawn trash thread: {e}"))?;
    handle
        .join()
        .unwrap_or_else(|_| Err("system recycle bin thread aborted".into()))
}

/// Move a file to [`TRASH_DIR`] of its storage and return where it is now, as path inside the storage
/// and full path. Files outside of the storage go to the system recycle bin instead (`None`).
pub fn move_to_trash(path: &Path, storage_root: Option<&Path>) -> std::result::Result<Option<(String, PathBuf)>, String> {
    let inside = storage_root.and_then(|root| Some((root, strip_prefix_os(path, root)?)));
    let moved = match inside {
        Some((root, rel)) => {
            let target = Path::new(TRASH_DIR).join(Local::now().format("%Y-%m-%d").to_string()).join(rel);
            into_folder(path, root, &target, |_| false).map_err(|e| e.to_string())
        }
        None => Err("the file is outside of its storage".to_string()),
    };
    // The system refuses, rather than deletes, where it has no recycle bin.
    moved
        .map(Some)
        .or_else(|error| system_trash_safe(path).map(|()| None).map_err(|e| format!("{error}; {e}")))
}

/// Move a file to `root/rel`, or a free name next to it. Never replaces a file.
fn into_folder(from: &Path, root: &Path, rel: &Path, in_use: impl Fn(&str) -> bool) -> std::io::Result<(String, PathBuf)> {
    let invalid = || std::io::Error::other("invalid path");
    if rel.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
        return Err(invalid());
    }
    let rel_dir = rel.parent().ok_or_else(invalid)?;
    let name = rel.file_name().ok_or_else(invalid)?.to_string_lossy().into_owned();
    let dir = root.join(rel_dir);
    std::fs::create_dir_all(&dir)?;
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name.as_str(), String::new()),
    };
    for n in 0..100_000 {
        let candidate = if n == 0 { name.clone() } else { format!("{stem}_{n}{ext}") };
        let rel = rel_dir.join(&candidate).to_string_lossy().replace('\\', "/");
        let target = dir.join(&candidate);
        if target.try_exists()? || in_use(&rel) {
            continue;
        }
        std::fs::rename(from, &target)?;
        return Ok((rel, target));
    }
    Err(std::io::Error::other("no free file name"))
}

/// Move a file from the recycle bin back to its place in the storage.
pub fn restore_file(
    from: &Path,
    root: &Path,
    original: &str,
    in_use: impl Fn(&str) -> bool,
) -> std::io::Result<(String, PathBuf)> {
    if !from.try_exists()? {
        return Err(std::io::Error::other("the file is no longer in the recycle bin, or the storage is offline"));
    }
    into_folder(from, root, Path::new(original), in_use)
}

/// Clears folders that `path` leaves empty, up to and including `top`.
pub fn remove_empty_dirs(path: &Path, top: &Path) {
    for dir in path.ancestors().skip(1).take_while(|d| d.starts_with(top)) {
        if std::fs::remove_dir(dir).is_err() {
            break;
        }
    }
}

/// Outcome of deleting files, for the index to follow.
#[derive(Debug, Default)]
pub struct DeleteOutcome {
    /// In the recycle bin of their storage, can be restored.
    pub trashed: Vec<Trashed>,
    /// No longer in the library at all.
    pub gone: Vec<String>,
    pub failed: Vec<String>,
    /// How many of `gone` are in the system recycle bin.
    pub system_bin: usize,
}

/// Delete media files. `mode`: "trash" (default) | "index_only" | "permanent".
/// `root_of` gives the storage folder of an item. Slow on a NAS, so it must not hold the store lock.
pub fn delete_files(items: &[MediaItem], mode: &str, root_of: impl Fn(&str) -> Option<PathBuf>) -> DeleteOutcome {
    let mut out = DeleteOutcome::default();
    for item in items {
        let src = Path::new(&item.abs_path);
        let root = root_of(&item.storage_id);
        let mut to_bin = || -> std::result::Result<(), String> {
            match move_to_trash(src, root.as_deref())? {
                Some((rel_path, abs)) => {
                    let abs_path = abs.to_string_lossy().into_owned();
                    out.trashed.push(Trashed { id: item.id.clone(), rel_path, abs_path });
                }
                None => {
                    out.system_bin += 1;
                    out.gone.push(item.id.clone());
                }
            }
            Ok(())
        };
        let result = if mode == "index_only" {
            out.gone.push(item.id.clone());
            Ok(())
        } else {
            match src.try_exists() {
                // Missing because the whole drive is offline is not the same as deleted.
                Ok(false) if root.as_deref().is_some_and(|r| !r.is_dir()) => Err("storage is offline".to_string()),
                Ok(true) if mode != "permanent" => to_bin(),
                Ok(exists) => {
                    let removed = if exists { std::fs::remove_file(src) } else { Ok(()) };
                    removed.map(|()| out.gone.push(item.id.clone())).map_err(|e| e.to_string())
                }
                Err(e) => Err(e.to_string()),
            }
        };
        if let Err(e) = result {
            tracing::warn!(path = %item.abs_path, mode, error = %e, "delete_files failed for item");
            out.failed.push(format!("{}: {e}", item.file_name));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_prefix_handles_standard_paths() {
        assert_eq!(
            strip_prefix_os(Path::new("/photos/2026/a.jpg"), Path::new("/photos")),
            Some(PathBuf::from("2026/a.jpg"))
        );
        #[cfg(windows)]
        assert_eq!(
            strip_prefix_os(Path::new(r"d:\Photos\2026\a.jpg"), Path::new(r"D:\photos\")),
            Some(PathBuf::from(r"2026\a.jpg"))
        );
    }
}

/// After user explicitly confirms cleaning the original file for a completed compression job:
/// moves original safely to the recycle bin and places compressed file in original's folder.
pub fn confirm_clean_original(store: &Store, media_id: &str, job_id: Option<&str>) -> Result<MediaItem> {
    let item = store.get_media(media_id)?;
    let compressed_path_str = item
        .compressed_path
        .as_deref()
        .filter(|p| !p.is_empty())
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

    let desired_name = format!("{stem}.{comp_ext}");
    let same_target = orig_path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case(&desired_name));
    let target_path = if same_target {
        orig_path.to_path_buf()
    } else {
        // Avoid silently overwriting an unrelated file when extension changes (e.g. HEIC -> JPG).
        unique_dest_path(parent, &desired_name)
    };
    let final_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&desired_name)
        .to_string();
    let tmp_staging = parent.join(format!(".shibapix_swap_{}.{comp_ext}", uuid::Uuid::new_v4()));

    // 1. Copy compressed output alongside original first (crash-safe) and preserve capture mtime
    std::fs::copy(comp_src, &tmp_staging)?;
    if item.taken_at > 0 {
        if let Ok(f) = std::fs::File::options().write(true).open(&tmp_staging) {
            let _ = f.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(item.taken_at as u64));
        }
    }

    // 2. Move original safely to the recycle bin
    let mut binned_restore: Option<PathBuf> = None;
    if orig_path.exists() {
        let root = store.get_storage(&item.storage_id).ok().map(|s| PathBuf::from(s.root_path));
        match move_to_trash(orig_path, root.as_deref()) {
            Ok(Some((_, trashed_abs))) => binned_restore = Some(trashed_abs),
            Ok(None) => {}
            Err(e) => {
                let _ = std::fs::remove_file(&tmp_staging);
                return Err(CoreError::Internal(format!("Failed to move original to trash: {e}")));
            }
        }
    }

    // 3. Rename staged compressed file into final path (rolling back original from trash if rename fails)
    if let Err(e) = std::fs::rename(&tmp_staging, &target_path) {
        let _ = std::fs::remove_file(&tmp_staging);
        if let Some(trashed) = binned_restore {
            let _ = std::fs::rename(trashed, orig_path);
        }
        return Err(CoreError::Internal(format!("Failed to finalize compressed file: {e}")));
    }
    let _ = std::fs::remove_file(comp_src);

    let meta = std::fs::metadata(&target_path)?;
    let new_size = meta.len() as i64;
    let new_modified_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(item.modified_at);
    let (_, new_format, new_mime) = shibapix_media::scanner::classify_extension(comp_ext)
        .unwrap_or((item.media_type.as_str(), item.format.as_str(), item.mime_type.as_str()));
    let new_rel = match Path::new(&item.rel_path).parent() {
        Some(rp) if !rp.as_os_str().is_empty() => {
            format!("{}/{final_name}", rp.to_string_lossy().replace('\\', "/"))
        }
        _ => final_name.clone(),
    };
    let new_abs = target_path.to_string_lossy().to_string();

    store.mark_original_cleaned(
        media_id,
        &new_abs,
        &new_rel,
        &final_name,
        new_size,
        new_modified_at,
        new_format,
        new_mime,
    )?;
    if let Some(jid) = job_id {
        let _ = store.mark_job_original_cleaned(jid);
    }

    Ok(store.get_media(media_id)?)
}
