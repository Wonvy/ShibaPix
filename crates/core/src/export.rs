//! Copies of photos and videos in a folder for another program, for example a video editor.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::json;
use shibapix_media::compress::encode_mozjpeg;
use shibapix_media::thumbs::decode_image_any;
use shibapix_storage::files::{Placed, Progress, copy_into, write_into};
use shibapix_store::{Job, MediaItem};

use crate::queue::{Finished, JobControl, Outcome};
use crate::{Core, CoreError, Event, Result};

const JPEG_QUALITY: u8 = 95;
/// More than that nobody reads.
pub(crate) const MAX_PROBLEMS: usize = 20;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Photos {
    #[default]
    Original,
    /// HEIC and RAW become JPEG, which every editor opens.
    Jpeg,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Export {
    pub ids: Vec<String>,
    pub dir: String,
    #[serde(default)]
    pub photos: Photos,
    /// Names start with 001, 002 … so that a program that sorts by name keeps the order.
    #[serde(default)]
    pub numbered: bool,
    /// Also the clips of live photos.
    #[serde(default)]
    pub clips: bool,
}

impl Core {
    pub fn start_export(&self, export: Export) -> Result<Job> {
        if export.ids.is_empty() {
            return Err(CoreError::BadRequest("nothing to export".into()));
        }
        if !Path::new(&export.dir).is_absolute() {
            return Err(CoreError::BadRequest(format!("Not a full path: {}", export.dir)));
        }
        let job = {
            let store = self.store.lock().unwrap();
            let bytes: i64 = export.ids.iter().filter_map(|id| store.get_media(id).ok()).map(|m| m.size_bytes).sum();
            store.create_job("export", None, None, None, &serde_json::to_value(&export)?, bytes)?
        };
        self.wake_queue();
        self.emit(Event::JobUpdated { job_id: job.id.clone() });
        Ok(job)
    }

    /// The items in the order given, each followed by its clip.
    fn export_items(&self, export: &Export) -> Result<Vec<MediaItem>> {
        let store = self.reader.lock().unwrap();
        let mut clips: HashMap<String, MediaItem> =
            if export.clips { store.live_clips(&export.ids)?.into_iter().collect() } else { HashMap::new() };
        let mut items = Vec::with_capacity(export.ids.len());
        for id in &export.ids {
            items.extend(store.get_media(id).ok());
            items.extend(clips.remove(id));
        }
        Ok(items)
    }

    fn export_one(&self, item: &MediaItem, dir: &Path, part: &str, prefix: &str, jpeg: bool, go: Progress) -> Result<Option<Placed>> {
        let failed = |e: &dyn std::fmt::Display| CoreError::Internal(e.to_string());
        let name = format!("{prefix}{}", item.file_name);
        let modified = u64::try_from(item.taken_at).ok().map(|s| SystemTime::UNIX_EPOCH + Duration::from_secs(s));
        let path = Path::new(&item.abs_path);
        if item.media_type == "image" {
            if let Ok(Some(ej)) = self.reader.lock().unwrap().get_media_edit(&item.id) {
                let ffmpeg = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
                if let Ok(edited_path) = self.ensure_edited_image_cached(item, &ej, ffmpeg.as_deref()) {
                    let stem = name.rsplit_once('.').map_or(name.as_str(), |(stem, _)| stem);
                    return Ok(copy_into(&edited_path, dir, part, &format!("{stem}.jpg"), go)?);
                }
            }
        }
        if jpeg && item.media_type == "image" && matches!(item.format.as_str(), "heic" | "raw") {
            let ffmpeg = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
            let picture = {
                let _slot = self.thumb_cache.acquire_decode_slot();
                decode_image_any(path, &item.format, &self.cache_dir(), ffmpeg.as_deref()).map_err(|e| failed(&e))?
            };
            let raw_jpeg = encode_mozjpeg(&picture.into_rgb8(), JPEG_QUALITY).map_err(|e| failed(&e))?;
            let bytes = shibapix_media::edit::preserve_jpeg_metadata(raw_jpeg, path, &item.format);
            let stem = name.rsplit_once('.').map_or(name.as_str(), |(stem, _)| stem);
            return Ok(write_into(&mut &bytes[..], modified, dir, part, &format!("{stem}.jpg"), &|_| go(0))?);
        }
        Ok(copy_into(path, dir, part, &name, go)?)
    }

    fn export_all(&self, export: &Export, job: &Job, control: &JobControl) -> Result<Option<Finished>> {
        let dir = PathBuf::from(&export.dir);
        std::fs::create_dir_all(&dir)?;
        let items = self.export_items(export)?;
        let whole = items.iter().map(|m| m.size_bytes.max(1)).sum::<i64>().max(1) as f32;
        let digits = items.len().to_string().len().max(3);
        let part = format!(".shibapix-{}.part", job.id);
        let (mut files, mut bytes, mut before) = (0usize, 0, 0u64);
        let there: HashSet<&str> = items.iter().map(|m| m.id.as_str()).collect();
        let missing = export.ids.iter().filter(|id| !there.contains(id.as_str())).count();
        let mut problems = Vec::new();
        for (i, item) in items.iter().enumerate() {
            let (start, within) = (before, AtomicU64::new(0));
            let go = |n: u64| {
                let done = start + within.fetch_add(n, Ordering::Relaxed) + n;
                control.report(self, &job.id, done as f32 / whole)
            };
            let prefix = if export.numbered { format!("{:0digits$}_", i + 1) } else { String::new() };
            match self.export_one(item, &dir, &part, &prefix, export.photos == Photos::Jpeg, &go) {
                Ok(Some(placed)) => {
                    files += 1;
                    bytes += placed.path().metadata().map_or(0, |m| m.len() as i64);
                }
                Ok(None) => return Ok(None),
                Err(e) => problems.push(format!("{}: {e}", item.file_name)),
            }
            before += item.size_bytes.max(1) as u64;
        }
        if files == 0 {
            return Err(CoreError::Internal(problems.into_iter().next().unwrap_or("these are no longer in the library".into())));
        }
        let failed = problems.len();
        problems.truncate(MAX_PROBLEMS);
        Ok(Some(Finished {
            bytes,
            path: Some(export.dir.clone()),
            problem: (failed > 0).then(|| problems.join("\n")),
            result: Some(json!({ "files": files, "failed": failed, "not_found": missing, "problems": problems })),
        }))
    }
}

pub(crate) async fn run(core: &Arc<Core>, job: &Job, control: &Arc<JobControl>) -> Outcome {
    let mut params = job.params.clone();
    if let Some(p) = params.as_object_mut() {
        p.remove("result"); // of an earlier attempt
    }
    let export: Export = serde_json::from_value(params).map_err(|e| e.to_string())?;
    let (core, control, job) = (Arc::clone(core), Arc::clone(control), job.clone());
    tokio::task::spawn_blocking(move || core.export_all(&export, &job, &control))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
