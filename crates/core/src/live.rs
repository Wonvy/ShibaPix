//! Serving the clips of Live Photos.

use std::path::{Path, PathBuf};

use shibapix_media::live::{embedded_clip, make_playable, says_motion_photo};
use shibapix_store::{LIVE_CLIP, LIVE_EMBEDDED, MediaItem};

use crate::{Core, CoreError, Event, Result};

/// The mark of an embedded clip is at the start of the file.
const HEAD: u64 = 256 * 1024;

impl Core {
    /// Items and, after them, the clips that belong to them.
    pub(crate) fn fetch_with_clips(&self, ids: &[String]) -> Result<(Vec<MediaItem>, usize)> {
        let store = self.reader.lock().unwrap();
        let mut items: Vec<MediaItem> = ids.iter().filter_map(|id| store.get_media(id).ok()).collect();
        let clips = store.live_clips(ids)?;
        let count = clips.len();
        items.extend(clips.into_iter().map(|(_, clip)| clip));
        Ok((items, count))
    }

    /// Whether a photo has a clip. Files read by older versions are checked here for one inside them.
    pub fn check_live(&self, id: &str) -> Result<bool> {
        let (live, item) = {
            let store = self.reader.lock().unwrap();
            (store.live_kind(id)?, store.get_media(id)?)
        };
        if live != 0 || item.format != "jpeg" || item.camera_make.is_none() {
            return Ok(live != 0);
        }
        use std::io::Read;
        let mut head = Vec::new();
        std::fs::File::open(&item.abs_path)?.take(HEAD).read_to_end(&mut head)?;
        let found = says_motion_photo(&head);
        if found {
            self.store.lock().unwrap().set_live_embedded(id)?;
            self.emit(Event::LibraryChanged);
        }
        Ok(found)
    }

    /// The clip of a photo as a file. `converted` asks for one that plays everywhere.
    pub fn resolve_live_clip(&self, id: &str, converted: bool) -> Result<PathBuf> {
        let none = || CoreError::BadRequest("This photo has no clip".into());
        let (live, item, clip, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let clip = store.live_clips(&[id.to_string()])?.pop().map(|(_, clip)| clip);
            (store.live_kind(id)?, store.get_media(id)?, clip, self.custom_ffmpeg_locked(&store))
        };
        let dir = self.cache_dir().join("live");
        std::fs::create_dir_all(&dir)?;
        // A changed file gets a new name in the cache.
        let source_time = clip.as_ref().map_or(item.modified_at, |c| c.modified_at);
        let cached = |kind: &str| dir.join(format!("{}-{source_time}{kind}.mp4", item.id));
        let file = match (live, clip) {
            (LIVE_CLIP, Some(clip)) => PathBuf::from(clip.abs_path),
            (LIVE_EMBEDDED, _) => {
                let out = cached("");
                if !out.is_file() {
                    let picture = std::fs::read(&item.abs_path)?;
                    write_whole(&out, embedded_clip(&picture).ok_or_else(none)?)?;
                }
                out
            }
            _ => return Err(none()),
        };
        if !converted {
            return Ok(file);
        }
        let out = cached("-h264");
        if !out.is_file() {
            let _slot = self.thumb_cache.acquire_decode_slot();
            if !out.is_file() {
                make_playable(&file, &out, ffmpeg.as_deref()).map_err(|e| CoreError::Internal(e.to_string()))?;
            }
        }
        Ok(out)
    }
}

fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let part = path.with_extension(format!("{}.part", uuid::Uuid::new_v4().simple()));
    std::fs::write(&part, bytes)?;
    std::fs::rename(&part, path)
}
