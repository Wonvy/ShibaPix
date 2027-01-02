//! Library indexing in three resumable stages, so a multi-terabyte NAS never blocks the app:
//!
//! 1. **List**: walk the folders and store path, size and date. Photos appear right away.
//! 2. **Metadata**: read the first part of each new file for dimensions, date and camera.
//! 3. **Thumbnails**: in the background, newest first, yielding to whatever is on screen.
//!
//! Every stage commits in small batches. After a restart or a dropped connection it continues with
//! what is left, and later scans only look at new and changed files.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use rayon::prelude::*;
use shibapix_media::scanner::{classify_extension, discover_files, read_metadata};
use shibapix_media::thumbs::{
    ThumbSize, ensure_thumbnail_with_facts, forget_thumbs, read_color_facts,
    read_thumb_facts_with_tall_fallback, thumb_path,
};
use shibapix_storage::R2Client;
use shibapix_store::{
    FoundFile, MediaItem, MetaUpdate, StorageKind, StorageLocation, ThumbUpdate,
};
use uuid::Uuid;

use crate::{Core, CoreError, Event, Result, ScanPhase};

const LIST_BATCH: usize = 1_000;
const META_BATCH: i64 = 256;
const THUMB_BATCH: i64 = 48;
/// Small reads over a network mostly wait, so more of them than there are cores pays off.
const META_THREADS: usize = 8;
/// Whole-file reads: leave bandwidth and cores for browsing.
const THUMB_THREADS: usize = 2;

/// Spaces out "library changed" events during a long scan: early ones quickly, later ones rarely.
struct RefreshPacer {
    last: Instant,
    gap: Duration,
}

impl RefreshPacer {
    fn new() -> Self {
        Self { last: Instant::now(), gap: Duration::from_millis(700) }
    }

    fn due(&mut self) -> bool {
        if self.last.elapsed() < self.gap {
            return false;
        }
        self.last = Instant::now();
        self.gap = (self.gap * 2).min(Duration::from_secs(30));
        true
    }
}

/// Who is at work on the index of a storage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Indexing {
    Scan,
    /// Only finishes what an earlier session left undone, and does not look for new files.
    Resume,
    /// As before, but a scan is waiting for it to stop.
    ResumeMakingWay,
}

/// The right to work on the index of one storage, until dropped.
struct Turn<'a> {
    core: &'a Core,
    storage_id: &'a str,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.core.scanning.lock().unwrap().remove(self.storage_id);
        self.core.scan_ended.notify_waiters();
    }
}

pub(crate) fn is_online(root: &Path) -> bool {
    std::fs::read_dir(root).is_ok()
}

fn pool(threads: usize) -> Result<rayon::ThreadPool> {
    rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .start_handler(|_| crate::thumb_cache::lower_current_thread_priority())
        .build()
        .map_err(|e| CoreError::Internal(e.to_string()))
}

impl Core {
    /// `None` if another scan is running already. Work that was only resumed is asked to make way: it
    /// does not look for new files, so it cannot stand in for a scan.
    async fn scan_turn<'a>(&'a self, storage_id: &'a str) -> Option<Turn<'a>> {
        loop {
            let mut ended = std::pin::pin!(self.scan_ended.notified());
            ended.as_mut().enable(); // from here on no end is missed
            {
                let mut scanning = self.scanning.lock().unwrap();
                match scanning.get_mut(storage_id) {
                    Some(Indexing::Scan) => return None,
                    Some(resumed) => *resumed = Indexing::ResumeMakingWay,
                    None => {
                        scanning.insert(storage_id.to_string(), Indexing::Scan);
                        return Some(Turn { core: self, storage_id });
                    }
                }
            }
            ended.await;
        }
    }

    /// `None` if somebody is at work on this storage already.
    fn resume_turn<'a>(&'a self, storage_id: &'a str) -> Option<Turn<'a>> {
        let mut scanning = self.scanning.lock().unwrap();
        if scanning.contains_key(storage_id) {
            return None;
        }
        scanning.insert(storage_id.to_string(), Indexing::Resume);
        Some(Turn { core: self, storage_id })
    }

    fn must_make_way(&self, storage_id: &str) -> bool {
        self.scanning.lock().unwrap().get(storage_id) == Some(&Indexing::ResumeMakingWay)
    }

    /// Bring the index of one storage up to date. Returns the number of new or changed files.
    pub async fn scan_storage(self: &Arc<Self>, storage_id: &str) -> Result<usize> {
        let Some(turn) = self.scan_turn(storage_id).await else {
            return Ok(0); // already running
        };
        let result = self.scan_storage_inner(storage_id).await;
        drop(turn);
        self.emit(Event::ScanProgress {
            storage_id: storage_id.to_string(),
            scanned: 0,
            total: 0,
            phase: ScanPhase::List,
            done: true,
        });
        if let Err(e) = &result {
            self.emit(Event::ScanFailed { storage_id: storage_id.to_string(), error: e.to_string() });
        }
        self.emit(Event::LibraryChanged);
        self.start_thumbnail_warmup();
        if result.is_ok() {
            self.recognise_new();
        }
        result
    }

    async fn scan_storage_inner(self: &Arc<Self>, storage_id: &str) -> Result<usize> {
        let storage = self.store.lock().unwrap().get_storage(storage_id)?;
        if storage.kind == StorageKind::R2 {
            return self.scan_r2_storage(&storage).await;
        }
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            let changed = core.list_files(&storage)?;
            core.read_pending_metadata(&storage)?;
            core.store.lock().unwrap().pair_live_photos(&storage.id)?;
            core.store.lock().unwrap().update_storage_scanned(&storage.id)?;
            if let Err(e) = core.sync_folder(&storage.id, false) {
                tracing::warn!("Could not save to {}: {e}", storage.root_path);
            }
            Ok(changed)
        })
        .await
        .map_err(|e| CoreError::Internal(e.to_string()))?
    }

    /// Stage 1. Files with the same size and date as before are skipped without touching them.
    fn list_files(&self, storage: &StorageLocation) -> Result<usize> {
        let root = PathBuf::from(&storage.root_path);
        let known = self.bg_reader.lock().unwrap().storage_file_index(&storage.id)?;
        let now = chrono::Utc::now().timestamp();
        let cache_dir = self.cache_dir();
        let mut pacer = RefreshPacer::new();
        let mut seen: HashSet<String> = HashSet::with_capacity(known.len());
        let mut batch: Vec<FoundFile> = Vec::with_capacity(LIST_BATCH);
        let mut changed = 0usize;
        let mut failure = None;

        let mut flush = |batch: &mut Vec<FoundFile>| -> Result<()> {
            if !batch.is_empty() {
                self.store.lock().unwrap().index_files(&storage.id, batch, now)?;
                changed += batch.len();
                batch.clear();
            }
            Ok(())
        };
        let report = discover_files(&root, |file| {
            if failure.is_some() || !seen.insert(file.rel_path.clone()) {
                return;
            }
            if seen.len() % LIST_BATCH == 0 {
                self.emit(Event::ScanProgress {
                    storage_id: storage.id.clone(),
                    scanned: seen.len(),
                    total: 0,
                    phase: ScanPhase::List,
                    done: false,
                });
                if pacer.due() {
                    self.emit(Event::LibraryChanged);
                }
            }
            if let Some((id, size, mtime, _)) = known.get(&file.rel_path) {
                if *size == file.size_bytes && *mtime == file.modified_at {
                    return;
                }
                forget_thumbs(&cache_dir, id);
                self.thumb_cache.forget(id);
            }
            batch.push(file);
            if batch.len() >= LIST_BATCH {
                failure = flush(&mut batch).err();
            }
        })
        .map_err(|e| CoreError::Internal(format!("{} is not reachable: {e}", storage.root_path)))?;
        if let Some(e) = failure {
            return Err(e);
        }
        flush(&mut batch)?;

        // Only forget files when their folder was really read. An unreachable folder, or a share that
        // is mounted but suddenly empty, must not wipe favourites and albums.
        let suddenly_empty = seen.is_empty() && !known.is_empty();
        if report.unreadable.iter().any(String::is_empty) || suddenly_empty || !is_online(&root) {
            tracing::warn!(storage = %storage.name, "Storage incomplete, keeping entries of missing files");
            return Ok(changed);
        }
        if !report.unreadable.is_empty() {
            for rel in known.keys() {
                if report.unreadable.iter().any(|dir| rel.strip_prefix(dir).is_some_and(|r| r.is_empty() || r.starts_with('/'))) {
                    seen.insert(rel.clone());
                }
            }
        }
        self.store.lock().unwrap().prune_missing_in_storage(&storage.id, &seen)?;
        Ok(changed)
    }

    /// Stage 2. Resumed work stops early if a scan is waiting, which then reads the rest.
    fn read_pending_metadata(&self, storage: &StorageLocation) -> Result<()> {
        let total = self.bg_reader.lock().unwrap().count_pending_files(&storage.id)? as usize;
        if total == 0 {
            return Ok(());
        }
        self.emit(Event::LibraryChanged);
        let ffmpeg = self.custom_ffmpeg_locked(&self.bg_reader.lock().unwrap());
        let root = PathBuf::from(&storage.root_path);
        let pool = pool(META_THREADS)?;
        let mut pacer = RefreshPacer::new();
        let (mut after, mut done) = (0i64, 0usize);
        while !self.must_make_way(&storage.id) {
            let files = self.store.lock().unwrap().list_pending_files(&storage.id, after, META_BATCH)?;
            let Some(last) = files.last() else { break };
            after = last.rowid;
            let results: Vec<_> =
                pool.install(|| files.par_iter().map(|f| read_metadata(f, ffmpeg.as_deref())).collect());
            if results.iter().any(|r| r.is_err()) && !is_online(&root) {
                // Leave this batch pending; the next scan continues here.
                return Err(CoreError::Internal(format!("{} went offline during the scan", storage.root_path)));
            }
            let updates: Vec<MetaUpdate> = files
                .iter()
                .zip(results)
                .map(|(f, r)| {
                    let mut u = r.unwrap_or_else(|_| MetaUpdate {
                        id: f.id.clone(),
                        taken_at: f.modified_at,
                        category: f.category.clone(),
                        ..Default::default()
                    });
                    if u.location_name.is_none() {
                        u.location_name = u
                            .gps_lat
                            .zip(u.gps_lon)
                            .and_then(|(lat, lon)| crate::geo::reverse_geocode(lat, lon));
                    }
                    u
                })
                .collect();
            self.store.lock().unwrap().apply_metadata(&updates)?;
            done += files.len();
            self.emit(Event::ScanProgress {
                storage_id: storage.id.clone(),
                scanned: done.min(total),
                total,
                phase: ScanPhase::Metadata,
                done: false,
            });
            if pacer.due() {
                self.emit(Event::LibraryChanged);
            }
        }
        Ok(())
    }

    /// Stage 3, at most one at a time for the whole library.
    pub fn start_thumbnail_warmup(self: &Arc<Self>) {
        self.warm_requested.store(true, Ordering::SeqCst);
        if self.warming.swap(true, Ordering::SeqCst) {
            return;
        }
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            crate::thumb_cache::lower_current_thread_priority();
            while core.warm_requested.swap(false, Ordering::SeqCst) {
                if let Err(e) = core.warm_thumbnails() {
                    tracing::warn!("Thumbnail warm-up stopped: {e}");
                }
            }
            core.warming.store(false, Ordering::SeqCst);
        });
    }

    /// Generate every missing small thumbnail. Blocking.
    pub fn warm_thumbnails(&self) -> Result<usize> {
        let (storages, total, ffmpeg) = {
            let store = self.bg_reader.lock().unwrap();
            (store.list_storages()?, store.count_unthumbed()? as usize, self.custom_ffmpeg_locked(&store))
        };
        let pool = pool(THUMB_THREADS)?;
        let cache_dir = self.cache_dir();
        let (mut processed, mut made) = (0usize, 0usize);
        for storage in storages.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            let root = Path::new(&storage.root_path);
            loop {
                let work = self.store.lock().unwrap().list_thumb_work(&storage.id, THUMB_BATCH)?;
                if work.is_empty() || !is_online(root) {
                    break;
                }
                let results: Vec<ThumbUpdate> = pool.install(|| {
                    work.par_iter()
                        .map(|f| {
                            self.thumb_cache.yield_to_viewer();
                            let (ok, facts) = ensure_thumbnail_with_facts(
                                &cache_dir,
                                &f.id,
                                Path::new(&f.abs_path),
                                &f.media_type,
                                &f.format,
                                f.width,
                                f.height,
                                ffmpeg.as_deref(),
                            );
                            ThumbUpdate {
                                id: f.id.clone(),
                                ok,
                                dhash: facts.dhash,
                                chat_confidence: facts.chat_confidence.as_u8(),
                                text_score: (f.media_type == "image" && ok).then_some(facts.text_score),
                                color_palette: ok.then_some(facts.color_palette).flatten(),
                                color_buckets: ok.then_some(facts.color_buckets).flatten(),
                            }
                        })
                        .collect()
                });
                if results.iter().any(|r| !r.ok) && !is_online(root) {
                    break; // not the files' fault: do not count it as a failed attempt
                }
                self.store.lock().unwrap().apply_thumbs(&results)?;
                processed += results.len();
                made += results.iter().filter(|r| r.ok).count();
                self.emit(Event::ThumbWarmProgress { processed: processed.min(total), total, done: false });
            }
        }
        self.emit(Event::ThumbWarmProgress { processed, total, done: true });
        Ok(made)
    }

    /// After start-up: finish what an earlier session left undone, without rescanning folders.
    pub fn resume_indexing(self: &Arc<Self>) {
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            if let Err(e) = core.resume_indexing_blocking() {
                tracing::warn!("Could not resume indexing: {e}");
            }
            core.start_thumbnail_warmup();
            core.recognise_new();
        });
    }

    fn resume_indexing_blocking(&self) -> Result<()> {
        let needs_upgrade = self.store.lock().unwrap().needs_category_upgrade();
        if needs_upgrade {
            self.reclassify_screenshots()?;
        } else if self.store.lock().unwrap().backfill_categories()? > 0 {
            self.recognise_chat_screenshots()?;
            self.emit(Event::LibraryChanged);
        }
        if self.backfill_colors()? > 0 {
            self.emit(Event::LibraryChanged);
        }
        let storages = self.reader.lock().unwrap().list_storages()?;
        for storage in storages.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            if !is_online(Path::new(&storage.root_path)) {
                continue;
            }
            let Some(turn) = self.resume_turn(&storage.id) else { continue };
            let result = self.read_pending_metadata(storage).and_then(|()| {
                if self.store.lock().unwrap().pair_live_photos(&storage.id)? {
                    self.emit(Event::LibraryChanged);
                }
                Ok(())
            });
            // Before a waiting scan starts to tell about its own progress.
            self.emit(Event::ScanProgress {
                storage_id: storage.id.clone(),
                scanned: 0,
                total: 0,
                phase: ScanPhase::Metadata,
                done: true,
            });
            drop(turn);
            result?;
        }
        Ok(())
    }

    /// Populate color palettes and perceptual color buckets for existing cached thumbnails
    /// (photos, videos, screenshots, and WeChat screenshots) without re-reading originals.
    fn backfill_colors(&self) -> Result<usize> {
        let cache_dir = self.cache_dir();
        let worker_pool = pool(THUMB_THREADS)?;
        let mut total_updated = 0usize;
        loop {
            let ids = self.bg_reader.lock().unwrap().list_color_backfill_ids(200)?;
            if ids.is_empty() {
                break;
            }
            let updates: Vec<(String, String, i32)> = worker_pool.install(|| {
                ids.par_iter()
                    .map(|id| {
                        self.thumb_cache.yield_to_viewer();
                        let thumb = thumb_path(&cache_dir, id, ThumbSize::Sm);
                        match read_color_facts(&thumb) {
                            Some(c) => (id.clone(), c.palette, c.buckets),
                            // Mark missing/unreadable cache entries with 0 so we don't spin forever.
                            None => (id.clone(), String::new(), 0),
                        }
                    })
                    .collect()
            });
            let meaningful = updates.iter().filter(|(_, p, b)| !p.is_empty() && *b != 0).count();
            self.store.lock().unwrap().apply_colors(&updates)?;
            total_updated += meaningful;
            if ids.len() < 200 {
                break;
            }
        }
        Ok(total_updated)
    }

    /// Re-run source classification and visual chat-screenshot detection across the library.
    /// Returns how many items were visually promoted to `chat_screenshot`.
    pub fn reclassify_screenshots(&self) -> Result<usize> {
        self.store.lock().unwrap().reclassify_sources()?;
        let promoted = self.recognise_chat_screenshots()?;
        self.store.lock().unwrap().mark_category_version()?;
        self.emit(Event::LibraryChanged);
        Ok(promoted)
    }

    /// Look at cached thumbnails of candidate non-camera screenshots/vertical images; only reads
    /// originals for ultra-tall scrolling screenshots whose small thumbnail became too narrow.
    fn recognise_chat_screenshots(&self) -> Result<usize> {
        let (candidates, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            (store.list_chat_candidates()?, self.custom_ffmpeg_locked(&store))
        };
        if candidates.is_empty() {
            return Ok(0);
        }
        let cache_dir = self.cache_dir();
        let worker_pool = pool(THUMB_THREADS)?;
        let mut promoted = 0usize;
        for chunk in candidates.chunks(200) {
            let updates: Vec<ThumbUpdate> = worker_pool.install(|| {
                chunk
                    .par_iter()
                    .filter_map(|m| {
                        let thumb = thumb_path(&cache_dir, &m.id, ThumbSize::Sm);
                        if !thumb.is_file() {
                            return None;
                        }
                        let src = Path::new(&m.abs_path);
                        let src_opt = if m.width > 0 && i64::from(m.height) * 100 >= i64::from(m.width) * 260 {
                            Some(src)
                        } else {
                            None
                        };
                        Some(thumb_update_with_fallback(
                            &cache_dir,
                            &m.id,
                            "image",
                            Some(&thumb),
                            src_opt,
                            &m.format,
                            ffmpeg.as_deref(),
                        ))
                    })
                    .collect()
            });
            promoted += self.store.lock().unwrap().apply_thumbs(&updates)?;
        }
        Ok(promoted)
    }

    pub(crate) async fn scan_r2_storage(
        self: &Arc<Self>,
        storage: &shibapix_store::StorageLocation,
    ) -> Result<usize> {
        let client = R2Client::from_json(&storage.config)
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        let objects = client
            .list_objects(None)
            .await
            .map_err(|e| CoreError::Internal(e.to_string()))?;

        let total = objects.len();
        let mut seen = HashSet::new();
        let mut count = 0usize;
        let now = chrono::Utc::now().timestamp();

        {
            let store = self.store.lock().unwrap();
            for obj in objects {
                let ext = Path::new(&obj.key)
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                let Some((media_type, format, mime_type)) = classify_extension(ext) else {
                    continue;
                };
                let file_name = Path::new(&obj.key)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| obj.key.clone());
                let ts = chrono::DateTime::parse_from_rfc3339(&obj.last_modified)
                    .map(|d| d.timestamp())
                    .unwrap_or(now);
                let item = MediaItem {
                    id: Uuid::new_v4().to_string(),
                    storage_id: storage.id.clone(),
                    rel_path: obj.key.clone(),
                    abs_path: format!("r2://{}/{}", storage.root_path, obj.key),
                    file_name,
                    media_type: media_type.into(),
                    format: format.into(),
                    mime_type: mime_type.into(),
                    size_bytes: obj.size,
                    width: 0,
                    height: 0,
                    duration_ms: None,
                    taken_at: ts,
                    modified_at: ts,
                    created_at: now,
                    camera_make: None,
                    camera_model: None,
                    lens_model: None,
                    iso: None,
                    aperture: None,
                    shutter_speed: None,
                    focal_length: None,
                    gps_lat: None,
                    gps_lon: None,
                    location_name: None,
                    video_codec: None,
                    audio_codec: None,
                    bitrate: None,
                    sha256: None,
                    dhash: None,
                    is_favorite: false,
                    rating: 0,
                    thumb_ready: false,
                    faces_scanned: false,
                    compressed_path: None,
                    compressed_size: None,
                    original_cleaned: false,
                    color_palette: None,
                    color_buckets: None,
                };
                seen.insert(item.rel_path.clone());
                let _ = store.upsert_media(&item);
                count += 1;
            }
            let _ = store.prune_missing_in_storage(&storage.id, &seen);
            let _ = store.pair_live_photos(&storage.id);
            let _ = store.update_storage_scanned(&storage.id);
        }

        self.emit(Event::ScanProgress {
            storage_id: storage.id.clone(),
            scanned: count,
            total,
            phase: ScanPhase::List,
            done: true,
        });
        self.emit(Event::LibraryChanged);
        Ok(count)
    }
}

pub(crate) fn thumb_update_with_fallback(
    cache_dir: &Path,
    id: &str,
    media_type: &str,
    thumb: Option<&Path>,
    src_path: Option<&Path>,
    format: &str,
    custom_ffmpeg: Option<&str>,
) -> ThumbUpdate {
    let is_image = media_type == "image";
    let facts = thumb
        .filter(|_| is_image)
        .map(|p| read_thumb_facts_with_tall_fallback(cache_dir, id, p, src_path, format, custom_ffmpeg))
        .unwrap_or_default();
    ThumbUpdate {
        id: id.to_string(),
        ok: thumb.is_some(),
        dhash: facts.dhash,
        chat_confidence: facts.chat_confidence.as_u8(),
        text_score: (is_image && thumb.is_some()).then_some(facts.text_score),
        color_palette: thumb.is_some().then_some(facts.color_palette).flatten(),
        color_buckets: thumb.is_some().then_some(facts.color_buckets).flatten(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use shibapix_store::NewStorage;

    fn library(data: &Path, root: &Path) -> (Arc<Core>, StorageLocation) {
        let core = Core::open(data.into()).unwrap();
        let root_path = root.to_string_lossy().into_owned();
        let input = NewStorage { name: "p".into(), kind: StorageKind::Local, root_path, config: serde_json::json!({}) };
        let storage = core.store.lock().unwrap().add_storage(input).unwrap();
        (core, storage)
    }

    /// The work that every start resumes may get hold of the new storage first.
    async fn resumed<'a>(core: &'a Core, id: &'a str) -> Turn<'a> {
        loop {
            match core.resume_turn(id) {
                Some(turn) => return turn,
                None => tokio::task::yield_now().await,
            }
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_scan_is_not_lost_to_resumed_work() {
        let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(photos.path().join("a.jpg"), "x").unwrap();
        let (core, storage) = library(data.path(), photos.path());
        let turn = resumed(&core, &storage.id).await;

        let scan = tokio::spawn({
            let (core, id) = (Arc::clone(&core), storage.id.clone());
            async move { core.scan_storage(&id).await.unwrap() }
        });
        while !core.must_make_way(&storage.id) {
            assert!(!scan.is_finished(), "gave up without looking at the folder");
            tokio::task::yield_now().await;
        }
        drop(turn);
        assert_eq!(scan.await.unwrap(), 1);
        assert_eq!(core.reader.lock().unwrap().list_media(&Default::default()).unwrap().len(), 1);
        assert!(core.scanning.lock().unwrap().is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn resumed_work_stops_for_a_scan_that_reads_the_rest() {
        let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(photos.path().join("a.jpg"), "x").unwrap();
        let (core, storage) = library(data.path(), photos.path());
        let turn = resumed(&core, &storage.id).await;
        let pending = || core.reader.lock().unwrap().count_pending_files(&storage.id).unwrap();
        core.list_files(&storage).unwrap();
        assert_eq!(pending(), 1);

        core.scanning.lock().unwrap().insert(storage.id.clone(), Indexing::ResumeMakingWay);
        core.read_pending_metadata(&storage).unwrap();
        assert_eq!(pending(), 1, "left to the scan");
        drop(turn);
        core.scan_storage(&storage.id).await.unwrap();
        assert_eq!(pending(), 0);
    }
}
