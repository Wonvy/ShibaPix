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
            // Pre-hash exact-duplicate candidates (video/audio/HEIC/RAW/already-thumbed) whose
            // (size_bytes, head_hash) matches another file; unthumbed standard images get hashed
            // for free moments later in Stage 3 (`warm_thumbnails`) without a second disk read.
            if let Err(e) = core.prehash_duplicate_candidates(true) {
                tracing::warn!("Could not pre-hash duplicate candidates: {e}");
            }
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

        // Only forget files when their folder was really read. An unreachable folder, or a NAS share
        // that is mounted but suddenly empty, must not wipe favourites and albums. Local folders that
        // exist and are readable are allowed to become empty when the user deletes all files inside.
        let suddenly_empty = storage.kind == StorageKind::Nas && seen.is_empty() && !known.is_empty();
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
        let pruned = self.store.lock().unwrap().prune_missing_in_storage(&storage.id, &seen)?;
        if !pruned.is_empty() {
            for id in &pruned {
                forget_thumbs(&cache_dir, id);
                self.thumb_cache.forget(id);
            }
            changed += pruned.len();
        }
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
                                !f.has_sha256,
                                ffmpeg.as_deref(),
                            );
                            ThumbUpdate {
                                id: f.id.clone(),
                                ok,
                                dhash: facts.dhash,
                                sha256: facts.sha256,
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
        // Finish hashing any remaining exact-duplicate candidates (e.g. videos, audio, HEIC/RAW,
        // or images whose thumbnail decode failed) once thumbnail warm-up completes so future
        // duplicate checks are instant SQLite lookups with zero disk reads.
        if let Err(e) = self.prehash_duplicate_candidates(false) {
            tracing::warn!("Could not finalize exact-duplicate hashes: {e}");
        }
        Ok(made)
    }

    /// Hash ONLY files that can mathematically be exact duplicates (matching `size_bytes` and
    /// 64 KB `head_hash` with at least one other file in SQLite) and persist the results to the
    /// index so clicking Duplicates later reads zero bytes from disk.
    pub fn prehash_duplicate_candidates(&self, defer_unthumbed_standard_images: bool) -> Result<usize> {
        let worker_pool = pool(THUMB_THREADS)?;

        // 1. Legacy fallback: backfill 64 KB `head_hash` only for rows sharing `size_bytes`
        //    that were indexed before prefix hashing existed.
        let missing_heads = self.bg_reader.lock().unwrap().list_missing_head_hash_candidates()?;
        for chunk in missing_heads.chunks(64) {
            let computed: Vec<(String, String, Option<String>)> = worker_pool.install(|| {
                chunk
                    .par_iter()
                    .filter_map(|(id, abs_path, _)| {
                        self.thumb_cache.yield_to_viewer();
                        let (head, full) = shibapix_media::scanner::compute_head_hash(Path::new(abs_path))?;
                        Some((id.clone(), head, full))
                    })
                    .collect()
            });
            if !computed.is_empty() {
                self.store.lock().unwrap().set_head_hashes(&computed)?;
            }
        }

        // 2. Full SHA-256 only for real `(size_bytes, head_hash)` collision groups.
        let missing_sha = self
            .bg_reader
            .lock()
            .unwrap()
            .list_missing_sha256_candidates(defer_unthumbed_standard_images)?;
        if missing_sha.is_empty() {
            return Ok(0);
        }
        let mut hashed = 0usize;
        for chunk in missing_sha.chunks(32) {
            let computed: Vec<(String, String)> = worker_pool.install(|| {
                chunk
                    .par_iter()
                    .filter_map(|(id, abs_path)| {
                        self.thumb_cache.yield_to_viewer();
                        let sha = shibapix_media::scanner::compute_sha256(Path::new(abs_path))?;
                        Some((id.clone(), sha))
                    })
                    .collect()
            });
            if !computed.is_empty() {
                hashed += computed.len();
                self.store.lock().unwrap().set_sha256(&computed)?;
            }
        }
        Ok(hashed)
    }

    /// Backfill missing `dhash` (plus colors/text facts) purely from local SSD `Sm` thumbnails
    /// without ever opening the original HDD/NAS files.
    pub fn backfill_cached_dhashes(&self) -> Result<usize> {
        let cache_dir = self.cache_dir();
        let worker_pool = pool(THUMB_THREADS)?;
        let mut updated = 0usize;
        loop {
            let batch = self.bg_reader.lock().unwrap().list_missing_dhash_cached_images(200)?;
            if batch.is_empty() {
                break;
            }
            let updates: Vec<ThumbUpdate> = worker_pool.install(|| {
                batch
                    .par_iter()
                    .filter_map(|m| {
                        let thumb = thumb_path(&cache_dir, &m.id, ThumbSize::Sm);
                        if !thumb.is_file() {
                            return None;
                        }
                        let facts = shibapix_media::thumbs::read_thumb_facts(&thumb);
                        facts.dhash.as_ref()?;
                        Some(ThumbUpdate {
                            id: m.id.clone(),
                            ok: true,
                            dhash: facts.dhash,
                            sha256: None,
                            chat_confidence: facts.chat_confidence.as_u8(),
                            text_score: Some(facts.text_score),
                            color_palette: facts.color_palette,
                            color_buckets: facts.color_buckets,
                        })
                    })
                    .collect()
            });
            if updates.is_empty() {
                break;
            }
            updated += updates.len();
            self.store.lock().unwrap().apply_thumbs(&updates)?;
            if batch.len() < 200 {
                break;
            }
        }
        Ok(updated)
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
        let watch_local = self.watch_local_enabled();
        let storages = self.reader.lock().unwrap().list_storages()?;
        for storage in storages.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            if !is_online(Path::new(&storage.root_path)) {
                continue;
            }
            let Some(turn) = self.resume_turn(&storage.id) else { continue };
            let result = (|| -> Result<()> {
                // Reconcile previously-scanned local folders on startup so files added or deleted
                // in Explorer/Finder while ShibaPix was closed sync immediately (fast metadata-only
                // dir walk). Skip storages that have never completed a scan yet.
                if watch_local
                    && storage.kind == StorageKind::Local
                    && storage.last_scanned_at.is_some()
                    && !self.must_make_way(&storage.id)
                {
                    if self.list_files(storage)? > 0 {
                        self.emit(Event::LibraryChanged);
                    }
                }
                self.read_pending_metadata(storage)?;
                if self.store.lock().unwrap().pair_live_photos(&storage.id)? {
                    self.emit(Event::LibraryChanged);
                }
                Ok(())
            })();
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
        sha256: facts.sha256,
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

    fn make_jpeg(w: u32, h: u32, seed: u8) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([
                ((x.wrapping_mul(3) + u32::from(seed)) % 256) as u8,
                ((y.wrapping_mul(5) + u32::from(seed) * 2) % 256) as u8,
                (((x ^ y).wrapping_add(u32::from(seed) * 7)) % 256) as u8,
            ])
        });
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Jpeg).unwrap();
        out.into_inner()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn first_scan_caches_dedup_exif_and_live_so_later_checks_never_reread_disk() {
        let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        // Create two identical large JPEGs (>256 KB so full SHA-256 is computed during Stage 3
        // in-memory thumbnail decode rather than Stage 2's 256 KB head buffer).
        let big_jpg = {
            let mut b = make_jpeg(1600, 1200, 11);
            // Pad trailing comment bytes if needed to exceed 256 KB while remaining valid JPEG.
            if b.len() <= 270 * 1024 {
                let extra = 275 * 1024 - b.len();
                b.extend(std::iter::repeat_n(0x00u8, extra));
            }
            b
        };
        assert!(big_jpg.len() > 262_144);
        let small_jpg = make_jpeg(320, 240, 29);
        assert!(small_jpg.len() < 262_144);
        // Two identical large MP4 files (>256 KB) plus one unique MP4 file.
        let dup_vid = vec![0x42u8; 320 * 1024];
        let uniq_vid = vec![0x77u8; 321 * 1024];

        std::fs::write(photos.path().join("photo_a.jpg"), &big_jpg).unwrap();
        std::fs::write(photos.path().join("photo_b.jpg"), &big_jpg).unwrap();
        std::fs::write(photos.path().join("small_1.jpg"), &small_jpg).unwrap();
        std::fs::write(photos.path().join("small_2.jpg"), &small_jpg).unwrap();
        std::fs::write(photos.path().join("clip_a.mp4"), &dup_vid).unwrap();
        std::fs::write(photos.path().join("clip_b.mp4"), &dup_vid).unwrap();
        std::fs::write(photos.path().join("clip_uniq.mp4"), &uniq_vid).unwrap();

        let (core, storage) = library(data.path(), photos.path());
        core.scan_storage(&storage.id).await.unwrap();
        core.warm_thumbnails().unwrap();

        let items = core.reader.lock().unwrap().list_media(&Default::default()).unwrap();
        assert_eq!(items.len(), 7);
        // Images all got full SHA-256 + dHash during first scan & single-pass thumb warmup.
        for img in items.iter().filter(|m| m.media_type == "image") {
            assert!(img.sha256.is_some(), "missing sha256 for {}", img.file_name);
            assert!(img.dhash.is_some(), "missing dhash for {}", img.file_name);
        }
        // Colliding duplicate videos were pre-hashed automatically, while the unique video was NEVER
        // full-hashed (zero wasted disk reads on unique gigabyte videos).
        let clip_a = items.iter().find(|m| m.file_name == "clip_a.mp4").unwrap();
        let clip_b = items.iter().find(|m| m.file_name == "clip_b.mp4").unwrap();
        let clip_u = items.iter().find(|m| m.file_name == "clip_uniq.mp4").unwrap();
        assert!(clip_a.sha256.is_some() && clip_a.sha256 == clip_b.sha256);
        assert!(clip_u.sha256.is_none(), "unique video should not be full-hashed needlessly");

        // Disable auto-watcher before intentionally deleting source files in this zero-disk-read test
        // so the watcher does not prune the rows out from under the SQLite cache verification.
        core.store
            .lock()
            .unwrap()
            .set_setting("watch_local_folders", &serde_json::json!(false))
            .unwrap();
        core.refresh_watchers();

        // Now REMOVE ALL ORIGINAL FILES from disk to PROVE subsequent operations read ZERO bytes!
        for entry in std::fs::read_dir(photos.path()).unwrap() {
            std::fs::remove_file(entry.unwrap().path()).unwrap();
        }

        // 1. duplicates.scan succeeds purely from SQLite and finds all 3 exact duplicate groups!
        let dup_val = core
            .rpc("duplicates.scan", serde_json::json!({ "max_hamming": 6 }))
            .await
            .unwrap();
        let groups: Vec<shibapix_store::DuplicateGroup> = serde_json::from_value(dup_val).unwrap();
        let exact_groups: Vec<_> = groups.iter().filter(|g| g.match_type == "exact").collect();
        assert_eq!(exact_groups.len(), 3, "expected exact groups for big jpg, small jpg, and dup mp4");

        // 2. check_live answers directly from SQLite with zero disk reads (original file is gone!).
        let photo_a = items.iter().find(|m| m.file_name == "photo_a.jpg").unwrap();
        assert!(!core.check_live(&photo_a.id).unwrap());

        // 3. media.exif answers directly from cached SQLite exif_json with zero disk reads!
        let exif_val = core
            .rpc("media.exif", serde_json::json!({ "id": photo_a.id }))
            .await
            .unwrap();
        assert!(exif_val.is_object());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn emptying_local_folder_and_opening_missing_file_prune_ghosts() {
        let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let p1 = photos.path().join("only_one.jpg");
        std::fs::write(&p1, make_jpeg(160, 120, 3)).unwrap();
        let (core, storage) = library(data.path(), photos.path());
        core.store
            .lock()
            .unwrap()
            .set_setting("watch_local_folders", &serde_json::json!(false))
            .unwrap();
        core.refresh_watchers();
        core.scan_storage(&storage.id).await.unwrap();
        let id = core.reader.lock().unwrap().list_media(&Default::default()).unwrap()[0].id.clone();

        // Delete the sole file in a local folder externally: opening it auto-heals the ghost entry!
        std::fs::remove_file(&p1).unwrap();
        assert!(core.resolve_media_file_with(&id, false).is_err());
        assert!(
            core.reader.lock().unwrap().list_media(&Default::default()).unwrap().is_empty(),
            "missing file should be auto-pruned when its local storage is online"
        );

        // Also verify full scan of an emptied local folder prunes all rows cleanly.
        let p2 = photos.path().join("second.jpg");
        std::fs::write(&p2, make_jpeg(160, 120, 9)).unwrap();
        core.scan_storage(&storage.id).await.unwrap();
        assert_eq!(core.reader.lock().unwrap().list_media(&Default::default()).unwrap().len(), 1);
        std::fs::remove_file(&p2).unwrap();
        core.scan_storage(&storage.id).await.unwrap();
        assert!(
            core.reader.lock().unwrap().list_media(&Default::default()).unwrap().is_empty(),
            "emptied local folder should prune its last file on scan"
        );
    }
}
