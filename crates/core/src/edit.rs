//! Saving edited pictures (non-destructively in cache/SQLite, next to the original, or in its place),
//! plus video still-frame capture and lossless video clip trimming.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use shibapix_media::compress::encode_mozjpeg;
use shibapix_media::edit::{Edit, edit_image};
use shibapix_media::scanner::look_at_file;
use shibapix_media::thumbs::{ThumbSize, forget_thumbs, save_thumbnail_from_image};
use shibapix_media::video;

use crate::file_ops::{self, unique_dest_path};
use crate::{Core, CoreError, Event, Result};

impl Core {
    pub(crate) fn edited_image_cache_path(&self, id: &str) -> PathBuf {
        self.cache_dir().join("edited").join(format!("{id}.jpg"))
    }

    /// Ensure the cached non-destructive edited JPEG exists on disk for an item with `edit_json`.
    pub(crate) fn ensure_edited_image_cached(
        &self,
        item: &shibapix_store::MediaItem,
        edit_json: &str,
        custom_ffmpeg: Option<&str>,
    ) -> Result<PathBuf> {
        let out = self.edited_image_cache_path(&item.id);
        if out.metadata().is_ok_and(|m| m.len() > 0) {
            return Ok(out);
        }
        let edit: Edit = serde_json::from_str(edit_json)?;
        let cache_dir = self.cache_dir();
        let jpeg = {
            let _slot = self.thumb_cache.acquire_decode_slot();
            edit_image(Path::new(&item.abs_path), &item.format, &edit, &cache_dir, custom_ffmpeg)
                .map_err(|e| CoreError::Internal(e.to_string()))?
        };
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let part = PartFile(out.with_extension(format!("{}.part.jpg", uuid::Uuid::new_v4().simple())));
        std::fs::write(&part.0, &jpeg)?;
        std::fs::rename(&part.0, &out)?;
        Ok(out)
    }

    pub fn get_photo_edit(&self, id: &str) -> Result<Option<Edit>> {
        let raw = self.reader.lock().unwrap().get_media_edit(id)?;
        match raw {
            Some(s) => Ok(serde_json::from_str(&s).ok()),
            None => Ok(None),
        }
    }

    /// Non-destructively save parametric adjustments (`edit_json`) without modifying the original file!
    pub fn save_non_destructive_edit(self: &Arc<Self>, id: &str, edit: &Edit) -> Result<()> {
        if edit.is_identity() {
            self.revert_photo_edits(&[id.to_string()])?;
            return Ok(());
        }
        let (item, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(id)?;
            (item, self.custom_ffmpeg_locked(&store))
        };
        if item.media_type != "image" {
            return Err(CoreError::BadRequest("Only images support parametric photo adjustments".into()));
        }
        let cache_dir = self.cache_dir();
        let jpeg = {
            let _slot = self.thumb_cache.acquire_decode_slot();
            edit_image(
                Path::new(&item.abs_path),
                &item.format,
                edit,
                &cache_dir,
                ffmpeg.as_deref(),
            )
            .map_err(|e| CoreError::Internal(e.to_string()))?
        };
        let out = self.edited_image_cache_path(id);
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let part = PartFile(out.with_extension(format!("{}.part.jpg", uuid::Uuid::new_v4().simple())));
        std::fs::write(&part.0, &jpeg)?;
        std::fs::rename(&part.0, &out)?;

        // Refresh Sm & Md thumbnails directly from the edited JPEG in memory
        forget_thumbs(&cache_dir, id);
        self.thumb_cache.forget(id);
        if let Ok(decoded) = image::load_from_memory(&jpeg) {
            let _ = save_thumbnail_from_image(&cache_dir, id, &decoded, ThumbSize::Sm);
            let _ = save_thumbnail_from_image(&cache_dir, id, &decoded, ThumbSize::Md);
        }

        let json_str = serde_json::to_string(edit)?;
        self.store.lock().unwrap().set_media_edit(id, Some(&json_str))?;
        self.emit(Event::LibraryChanged);
        Ok(())
    }

    /// Revert one or more non-destructively edited photos back to their untouched originals.
    pub fn revert_photo_edits(self: &Arc<Self>, ids: &[String]) -> Result<usize> {
        let cache_dir = self.cache_dir();
        let mut reverted = 0usize;
        for id in ids {
            let had = self.reader.lock().unwrap().get_media_edit(id)?.is_some();
            self.store.lock().unwrap().set_media_edit(id, None)?;
            let edited_file = self.edited_image_cache_path(id);
            let _ = std::fs::remove_file(&edited_file);
            if had {
                forget_thumbs(&cache_dir, id);
                self.thumb_cache.forget(id);
                // Regenerate fresh Sm thumbnail from untouched original file
                let _ = self.resolve_thumbnail_bytes(id, "sm");
                reverted += 1;
            }
        }
        if reverted > 0 {
            self.emit(Event::LibraryChanged);
        }
        Ok(reverted)
    }

    /// Batch-apply light & color adjustments non-destructively across multiple photos while
    /// preserving each target photo's own crop/rotation/straighten geometry.
    pub fn batch_apply_light_edit(self: &Arc<Self>, ids: &[String], tone: &Edit) -> Result<usize> {
        let mut applied = 0usize;
        for id in ids {
            let Ok(item) = self.reader.lock().unwrap().get_media(id) else { continue };
            if item.media_type != "image" {
                continue;
            }
            let existing = self.get_photo_edit(id)?.unwrap_or_default();
            let merged = Edit {
                flip: existing.flip,
                rotate: existing.rotate,
                straighten: existing.straighten,
                crop: existing.crop,
                brightness: tone.brightness,
                contrast: tone.contrast,
                highlights: tone.highlights,
                shadows: tone.shadows,
                saturation: tone.saturation,
                warmth: tone.warmth,
            };
            if self.save_non_destructive_edit(id, &merged).is_ok() {
                applied += 1;
            }
        }
        Ok(applied)
    }

    /// Capture a high-resolution upright still frame (`at_ms`) from a video and index it right
    /// alongside the source video, copying stars, favorites, albums, tags, and GPS coordinates.
    pub fn capture_video_frame(self: &Arc<Self>, id: &str, at_ms: i64) -> Result<(String, String)> {
        let (item, storage, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(id)?;
            let storage = store.get_storage(&item.storage_id)?;
            (item, storage, self.custom_ffmpeg_locked(&store))
        };
        if item.media_type != "video" {
            return Err(CoreError::BadRequest("Item is not a video".into()));
        }
        let (root, source) = (Path::new(&storage.root_path), Path::new(&item.abs_path));
        let folder = source.parent().ok_or_else(|| CoreError::BadRequest("No folder".into()))?;
        let frame = {
            let _slot = self.thumb_cache.acquire_decode_slot();
            video::frame_at(source, ffmpeg.as_deref(), 4096, at_ms.max(0))
                .map_err(|e| CoreError::Internal(e.to_string()))?
        };
        let jpeg = encode_mozjpeg(&frame.to_rgb8(), 95)
            .map_err(|e| CoreError::Internal(e.to_string()))?;

        let stem = source.file_stem().unwrap_or_default().to_string_lossy();
        let total_sec = (at_ms.max(0) / 1000) as u64;
        let stamp = format!("{:02}m{:02}s", total_sec / 60, total_sec % 60);
        let desired_name = format!("{stem}_frame_{stamp}.jpg");
        let target = unique_dest_path(folder, &desired_name);
        let final_name = target
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();

        let capture_ts = item.taken_at.saturating_add(at_ms.max(0) / 1000);
        let part = PartFile(folder.join(format!(".shibapix-{}.part", uuid::Uuid::new_v4().simple())));
        {
            use std::io::Write;
            let mut file = std::fs::File::create_new(&part.0)?;
            file.write_all(&jpeg)?;
            if capture_ts > 0 {
                let _ = file.set_modified(UNIX_EPOCH + Duration::from_secs(capture_ts as u64));
            }
            file.sync_all()?;
        }
        std::fs::rename(&part.0, &target)?;

        let file = look_at_file(root, &target)
            .ok_or_else(|| CoreError::Internal("Captured frame cannot be indexed".into()))?;
        let new_id = file.id.clone();
        {
            let store = self.store.lock().unwrap();
            store.index_files(&storage.id, &[file], chrono::Utc::now().timestamp())?;
            store.copy_marks(id, &new_id)?;
            if item.gps_lat.is_some() && item.gps_lon.is_some() {
                let single = std::slice::from_ref(&new_id);
                let _ = store.set_media_gps(single, item.gps_lat, item.gps_lon);
                let _ = store.set_media_location(single, item.location_name.as_deref());
            }
            let _ = store.set_media_taken_at(&[(new_id.clone(), capture_ts)]);
        }
        self.read_one(&new_id, ffmpeg.as_deref())?;
        // Ensure `taken_at` stays aligned with the exact video frame moment
        let _ = self.store.lock().unwrap().set_media_taken_at(&[(new_id.clone(), capture_ts)]);
        self.emit(Event::LibraryChanged);
        self.start_thumbnail_warmup();
        Ok((new_id, final_name))
    }

    /// Trim a video clip `[start_ms, end_ms]` losslessly (or via fast fallback) either as a new
    /// sibling clip (`replace = false`) or replacing the original (`replace = true`, moving original to trash).
    pub fn trim_video_clip(
        self: &Arc<Self>,
        id: &str,
        start_ms: i64,
        end_ms: i64,
        replace: bool,
    ) -> Result<String> {
        let internal = |e: String| CoreError::Internal(e);
        let (item, storage, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(id)?;
            let storage = store.get_storage(&item.storage_id)?;
            (item, storage, self.custom_ffmpeg_locked(&store))
        };
        if item.media_type != "video" {
            return Err(CoreError::BadRequest("Only videos can be trimmed".into()));
        }
        let (root, source) = (Path::new(&storage.root_path), Path::new(&item.abs_path));
        let folder = source.parent().ok_or_else(|| CoreError::BadRequest("No folder".into()))?;
        let stem = source.file_stem().unwrap_or_default().to_string_lossy();
        let orig_ext = source
            .extension()
            .and_then(|e| e.to_str())
            .filter(|e| matches!(e.to_ascii_lowercase().as_str(), "mp4" | "mov" | "mkv" | "m4v"))
            .unwrap_or("mp4");

        let part = PartFile(folder.join(format!(
            ".shibapix-trim-{}.{orig_ext}",
            uuid::Uuid::new_v4().simple()
        )));
        video::trim_video(source, &part.0, start_ms, end_ms, ffmpeg.as_deref())
            .map_err(|e| match e {
                shibapix_media::MediaError::FfmpegMissing(msg) => {
                    CoreError::Internal(format!("FFMPEG_MISSING: {msg}"))
                }
                other => CoreError::Internal(other.to_string()),
            })?;

        if item.taken_at > 0 {
            if let Ok(f) = std::fs::File::options().write(true).open(&part.0) {
                let _ = f.set_modified(UNIX_EPOCH + Duration::from_secs(item.taken_at as u64 + 1));
            }
        }

        let _one_at_a_time = self.trash_lock.lock().unwrap();
        let target: PathBuf = if replace {
            let binned = file_ops::move_to_trash(source, Some(root)).map_err(internal)?;
            let same_ext = source
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case(orig_ext));
            let dst = if same_ext {
                source.to_path_buf()
            } else {
                unique_dest_path(folder, &format!("{stem}.{orig_ext}"))
            };
            if let Err(e) = std::fs::rename(&part.0, &dst) {
                if let Some((_, binned_path)) = binned {
                    let _ = std::fs::rename(binned_path, source);
                }
                return Err(e.into());
            }
            dst
        } else {
            let dst = unique_dest_path(folder, &format!("{stem}_clip.{orig_ext}"));
            std::fs::rename(&part.0, &dst)?;
            dst
        };

        let file = look_at_file(root, &target)
            .ok_or_else(|| internal("Trimmed video cannot be read".into()))?;
        let new_id = if replace {
            forget_thumbs(&self.cache_dir(), &item.id);
            self.thumb_cache.forget(&item.id);
            self.store.lock().unwrap().replace_file(id, &file, true)?;
            id.to_string()
        } else {
            let store = self.store.lock().unwrap();
            let nid = file.id.clone();
            store.index_files(&storage.id, &[file], chrono::Utc::now().timestamp())?;
            store.copy_marks(id, &nid)?;
            if item.gps_lat.is_some() && item.gps_lon.is_some() {
                let single = std::slice::from_ref(&nid);
                let _ = store.set_media_gps(single, item.gps_lat, item.gps_lon);
                let _ = store.set_media_location(single, item.location_name.as_deref());
            }
            nid
        };
        self.read_one(&new_id, ffmpeg.as_deref())?;
        drop(_one_at_a_time);
        if replace {
            self.sync_trash()?;
        }
        self.emit(Event::LibraryChanged);
        self.start_thumbnail_warmup();
        Ok(new_id)
    }

    /// Returns the id of the edited picture. In place of the original, that one goes to the recycle bin.
    pub fn save_edit(self: &Arc<Self>, id: &str, edit: &Edit, replace: bool) -> Result<String> {
        let internal = |e: String| CoreError::Internal(e);
        let (item, storage, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(id)?;
            let storage = store.get_storage(&item.storage_id)?;
            (item, storage, self.custom_ffmpeg_locked(&store))
        };
        if item.media_type != "image" {
            return Err(CoreError::BadRequest("Only pictures on a disk or NAS can be edited".into()));
        }
        let (root, source) = (Path::new(&storage.root_path), Path::new(&item.abs_path));
        let folder = source.parent().ok_or_else(|| CoreError::BadRequest("No folder".into()))?;
        if !source.starts_with(root) {
            return Err(CoreError::BadRequest("The picture is outside of its storage".into()));
        }
        let jpeg = {
            let _slot = self.thumb_cache.acquire_decode_slot();
            edit_image(source, &item.format, edit, &self.cache_dir(), ffmpeg.as_deref()).map_err(|e| internal(e.to_string()))?
        };

        // Written and synced before anything happens to the original.
        let part = PartFile(folder.join(format!(".shibapix-{}.part", uuid::Uuid::new_v4().simple())));
        {
            use std::io::Write;
            let mut file = std::fs::File::create_new(&part.0)?;
            file.write_all(&jpeg)?;
            // Where the date inside cannot be carried over, the date of the file takes its place.
            let time = UNIX_EPOCH + Duration::from_secs(item.taken_at.max(0) as u64 + 1);
            let _ = file.set_modified(time);
            file.sync_all()?;
        }
        let stem = source.file_stem().unwrap_or_default().to_string_lossy();
        let _one_at_a_time = self.trash_lock.lock().unwrap();
        let target: PathBuf = if replace {
            let binned = file_ops::move_to_trash(source, Some(root)).map_err(internal)?;
            let same_type = item.format == "jpeg";
            let target = if same_type { source.to_path_buf() } else { unique_dest_path(folder, &format!("{stem}.jpg")) };
            if let Err(e) = std::fs::rename(&part.0, &target) {
                // Put the original back rather than leave a gap.
                if let Some((_, binned)) = binned {
                    let _ = std::fs::rename(binned, source);
                }
                return Err(e.into());
            }
            target
        } else {
            let target = unique_dest_path(folder, &format!("{stem}_edited.jpg"));
            std::fs::rename(&part.0, &target)?;
            target
        };
        let file = look_at_file(root, &target).ok_or_else(|| internal("The edited picture cannot be read".into()))?;
        let new_id = if replace {
            forget_thumbs(&self.cache_dir(), &item.id);
            self.thumb_cache.forget(&item.id);
            self.store.lock().unwrap().replace_file(id, &file, edit.changes_geometry())?;
            id.to_string()
        } else {
            let store = self.store.lock().unwrap();
            let new_id = file.id.clone();
            store.index_files(&storage.id, &[file], chrono::Utc::now().timestamp())?;
            store.copy_marks(id, &new_id)?;
            new_id
        };
        self.read_one(&new_id, ffmpeg.as_deref())?;
        drop(_one_at_a_time);
        if replace {
            self.sync_trash()?;
        }
        self.emit(Event::LibraryChanged);
        self.start_thumbnail_warmup();
        Ok(new_id)
    }

    fn read_one(&self, id: &str, ffmpeg: Option<&str>) -> Result<()> {
        let Some(file) = self.reader.lock().unwrap().pending_file(id)? else { return Ok(()) };
        let update = shibapix_media::scanner::read_metadata(&file, ffmpeg)?;
        self.store.lock().unwrap().apply_metadata(&[update])?;
        Ok(())
    }
}

struct PartFile(PathBuf);

impl Drop for PartFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
