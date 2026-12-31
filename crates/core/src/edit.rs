//! Saving edited pictures, next to the original or in its place.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use shibapix_media::edit::{Edit, edit_image};
use shibapix_media::scanner::look_at_file;
use shibapix_media::thumbs::forget_thumbs;
use shibapix_store::StorageKind;

use crate::file_ops::{self, unique_dest_path};
use crate::{Core, CoreError, Event, Result};

impl Core {
    /// Returns the id of the edited picture. In place of the original, that one goes to the recycle bin.
    pub fn save_edit(self: &Arc<Self>, id: &str, edit: &Edit, replace: bool) -> Result<String> {
        let internal = |e: String| CoreError::Internal(e);
        let (item, storage, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(id)?;
            let storage = store.get_storage(&item.storage_id)?;
            (item, storage, self.custom_ffmpeg_locked(&store))
        };
        if storage.kind == StorageKind::R2 || item.media_type != "image" {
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
