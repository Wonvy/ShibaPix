pub mod ai;
mod backup;
mod contact_sheet;
pub mod dirs;
mod edit;
mod export;
pub mod file_ops;
mod folder_data;
pub mod geo;
mod import;
pub mod mcp;
pub mod music;
mod local_api;
mod indexer;
mod lan;
mod lan_upload;
pub mod logs;
pub mod queue;
pub mod rpc;
pub mod thumb_cache;
mod live;
mod pets;
mod pick;
mod recognise;
pub mod semantic;
pub mod speech;
mod tiles;
mod trash_bin;
pub mod vlog;
mod watcher;
pub mod weather;

pub use export::{Export, Photos};
pub use import::Import;
pub use local_api::AiChange;
pub use shibapix_media::film::VideoStreamWriter;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};
use shibapix_faces::{
    OnnxFaceSession, cluster_unassigned_faces, consolidate_auto_clusters, detector_path,
    embedder_path, recluster_auto_faces,
};
use shibapix_media::thumbs::{
    ThumbSize, decode_image_any, ensure_preview, ensure_thumbnail, ensure_thumbnail_with_facts,
    forget_thumbs, save_face_crop, thumb_path,
};
use shibapix_media::video;
use shibapix_store::{Store, StoreError};
use thiserror::Error;
use thumb_cache::{DEFAULT_RAM_BUDGET_BYTES, ThumbCache};
use tokio::sync::{Notify, broadcast};

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("store error: {0}")]
    Store(#[from] StoreError),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("bad request: {0}")]
    BadRequest(String),
    #[error("{0}")]
    Internal(String),
}

impl Serialize for CoreError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, CoreError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanPhase {
    List,
    Metadata,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    LibraryChanged,
    /// Incremental face clustering updated people without altering the main photo grid or albums.
    FacesUpdated,
    /// Incremental pet detections arrived without altering the main photo grid or albums.
    PetsUpdated,
    /// Another program wants the user to look at these.
    ShowPhotos {
        ids: Vec<String>,
    },
    /// Drafts of vlogs were added, changed or deleted.
    VlogsChanged,
    JobUpdated {
        job_id: String,
    },
    ScanProgress {
        storage_id: String,
        scanned: usize,
        /// 0 while the number of files is not known yet.
        total: usize,
        phase: ScanPhase,
        done: bool,
    },
    ScanFailed {
        storage_id: String,
        error: String,
    },
    /// Neither FFmpeg nor the system could open these, so nobody was looked for in them.
    VideosUnreadable {
        count: usize,
    },
    PetScanProgress {
        processed: usize,
        total: usize,
        found: usize,
        done: bool,
        error: Option<String>,
    },
    FaceScanProgress {
        processed: usize,
        total: usize,
        faces_found: usize,
        done: bool,
        error: Option<String>,
    },
    SemanticScanProgress {
        processed: usize,
        total: usize,
        done: bool,
        error: Option<String>,
    },
    ModelDownloadProgress {
        model: String,
        downloaded: u64,
        total: Option<u64>,
    },
    ThumbWarmProgress {
        processed: usize,
        total: usize,
        done: bool,
    },
    SpeechModelProgress {
        id: String,
        received: u64,
        total: u64,
        state: String,
        error: Option<String>,
    },
    AudioTranscriptUpdate {
        media_id: String,
        state: String,
        model: String,
        full_text: String,
        cues: Vec<shibapix_store::TranscriptCue>,
        progress: f64,
        error: Option<String>,
    },
    AudioBatchProgress {
        processed: usize,
        total: usize,
        current_media_id: Option<String>,
        done: bool,
        error: Option<String>,
    },
}

/// Large enough for a face across the room.
pub(crate) const VIDEO_DIM: u32 = 1600;

pub struct Core {
    pub data_dir: PathBuf,
    /// OS default app data dir where `paths.json` lives (None in unit tests using `Core::open`).
    pub(crate) bootstrap_dir: Option<PathBuf>,
    /// Independent thumbnail & preview cache directory (hot-swappable via `migrate_cache_dir`).
    pub(crate) cache_dir: RwLock<PathBuf>,
    /// True when `SHIBAPIX_DATA_DIR` env var forced `data_dir`.
    pub(crate) env_data_override: bool,
    pub(crate) migrate_lock: Mutex<()>,
    pub store: Arc<Mutex<Store>>,
    /// Dedicated reader connection for interactive UI queries, never contended by background scans.
    pub reader: Arc<Mutex<Store>>,
    /// Dedicated reader connection for background indexers and AI scanners (WAL concurrent reads).
    pub bg_reader: Arc<Mutex<Store>>,
    pub events: broadcast::Sender<Event>,
    /// One for each `Lane` of jobs.
    pub(crate) lane_notify: [Arc<Notify>; 3],
    pub(crate) running_jobs: Mutex<HashMap<String, Arc<queue::JobControl>>>,
    pub paused: Arc<AtomicBool>,
    pub face_session: Arc<Mutex<Option<Arc<OnnxFaceSession>>>>,
    pub(crate) pet_session: Mutex<Option<Arc<shibapix_faces::pets::PetSession>>>,
    pub(crate) pet_scanning: AtomicBool,
    pub(crate) pet_scan_stop: AtomicBool,
    pub(crate) semantic_vision: Mutex<Option<Arc<shibapix_faces::semantic::SemanticVisionSession>>>,
    pub(crate) semantic_text: Mutex<Option<Arc<shibapix_faces::semantic::SemanticTextSession>>>,
    pub(crate) semantic_cache: Mutex<semantic::SemanticIndexCache>,
    pub(crate) semantic_scanning: AtomicBool,
    pub(crate) semantic_scan_stop: AtomicBool,
    pub speech: Arc<shibapix_speech::Speech>,
    pub(crate) speech_runtime: Mutex<speech::SpeechRuntime>,
    pub(crate) face_scanning: AtomicBool,
    pub(crate) face_scan_stop: AtomicBool,
    pub(crate) recognising: AtomicBool,
    pub(crate) recognise_requested: AtomicBool,
    /// Videos that could not be opened since the start, not to be tried again and again.
    pub(crate) unplayable: Mutex<HashSet<String>>,
    pub thumb_cache: Arc<ThumbCache>,
    /// Storages whose index is being brought up to date, and by whom.
    pub(crate) scanning: Mutex<HashMap<String, indexer::Indexing>>,
    /// Told whenever a storage is taken off `scanning`.
    pub(crate) scan_ended: Notify,
    /// Held while faces are grouped, from reading them until the groups are saved.
    pub(crate) cluster_lock: Mutex<()>,
    pub(crate) warming: AtomicBool,
    pub(crate) warm_requested: AtomicBool,
    /// Size of the local cache folder; -1 until measured. Walking it on every refresh is too slow.
    cache_bytes: AtomicI64,
    /// Set while phones on the local network may read the library.
    pub(crate) lan: Mutex<Option<lan::LanServer>>,
    /// Set while other programs on this computer may ask about the library.
    pub(crate) local_api: Mutex<Option<local_api::LocalServer>>,
    /// Held while files move into or out of the recycle bin, until the index agrees.
    pub(crate) trash_lock: Mutex<()>,
    pub(crate) backup_lock: Mutex<()>,
    pub(crate) backup_error: Mutex<Option<String>>,
    /// Held while the data next to the photos is read or written.
    pub(crate) folder_lock: Mutex<()>,
    pub(crate) folder_states: Mutex<HashMap<String, folder_data::FolderState>>,
    pub(crate) folder_pace: Mutex<folder_data::Pace>,
    /// Set if the library file was damaged at this start: whether a backup could be restored.
    pub(crate) recovered: Option<bool>,
    pub(crate) watcher: Mutex<watcher::WatcherState>,
}

/// Default cosine similarity threshold for SCRFD 5-point aligned MobileFaceNet (ArcFace) clustering.
pub const DEFAULT_FACE_THRESHOLD: f32 = 0.45;

impl Core {
    pub fn open(data_dir: PathBuf) -> Result<Arc<Self>> {
        let cache_dir = data_dir.join("cache");
        Self::open_with_dirs(None, data_dir, cache_dir, false)
    }

    pub fn open_with_dirs(
        bootstrap_dir: Option<PathBuf>,
        data_dir: PathBuf,
        cache_dir: PathBuf,
        env_data_override: bool,
    ) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&data_dir)?;
        std::fs::create_dir_all(&cache_dir)?;
        shibapix_media::set_managed_bin_dir(data_dir.join("bin"));
        let db_path = data_dir.join("shibapix.db");
        let (store, recovered) = backup::open_or_recover(&data_dir)?;
        let reader = Store::open(&db_path)?;
        let bg_reader = Store::open(&db_path)?;
        let _ = store.recover_interrupted_jobs();
        let speech = Arc::new(
            shibapix_speech::Speech::new(data_dir.join("speech"))
                .map_err(|e| CoreError::Internal(e.to_string()))?,
        );

        let (tx, _) = broadcast::channel(256);
        let core = Arc::new(Self {
            data_dir,
            bootstrap_dir,
            cache_dir: RwLock::new(cache_dir),
            env_data_override,
            migrate_lock: Mutex::new(()),
            store: Arc::new(Mutex::new(store)),
            reader: Arc::new(Mutex::new(reader)),
            bg_reader: Arc::new(Mutex::new(bg_reader)),
            events: tx,
            lane_notify: Default::default(),
            running_jobs: Mutex::new(HashMap::new()),
            paused: Arc::new(AtomicBool::new(false)),
            face_session: Arc::new(Mutex::new(None)),
            pet_session: Mutex::new(None),
            pet_scanning: AtomicBool::new(false),
            pet_scan_stop: AtomicBool::new(false),
            semantic_vision: Mutex::new(None),
            semantic_text: Mutex::new(None),
            semantic_cache: Mutex::new(semantic::SemanticIndexCache::default()),
            semantic_scanning: AtomicBool::new(false),
            semantic_scan_stop: AtomicBool::new(false),
            speech,
            speech_runtime: Mutex::new(speech::SpeechRuntime::default()),
            face_scanning: AtomicBool::new(false),
            face_scan_stop: AtomicBool::new(false),
            recognising: AtomicBool::new(false),
            recognise_requested: AtomicBool::new(false),
            unplayable: Mutex::new(HashSet::new()),
            thumb_cache: Arc::new(ThumbCache::new(DEFAULT_RAM_BUDGET_BYTES)),
            scanning: Mutex::new(HashMap::new()),
            scan_ended: Notify::new(),
            cluster_lock: Mutex::new(()),
            warming: AtomicBool::new(false),
            warm_requested: AtomicBool::new(false),
            cache_bytes: AtomicI64::new(-1),
            lan: Mutex::new(None),
            local_api: Mutex::new(None),
            trash_lock: Mutex::new(()),
            backup_lock: Mutex::new(()),
            backup_error: Mutex::new(None),
            folder_lock: Mutex::new(()),
            folder_states: Mutex::new(HashMap::new()),
            folder_pace: Mutex::default(),
            recovered,
            watcher: Mutex::new(watcher::WatcherState::default()),
        });

        queue::spawn_worker(Arc::clone(&core));
        core.resume_indexing();
        core.start_housekeeping();
        core.start_folder_data();
        core.resume_local_api();
        core.heal_unclustered_faces_async();
        core.backfill_locations_async();
        core.refresh_watchers();
        Ok(core)
    }

    fn backfill_locations_async(self: &Arc<Self>) {
        const GAZETTEER_VERSION: i64 = 2;
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            thumb_cache::lower_current_thread_priority();
            let current_v = core
                .bg_reader
                .lock()
                .unwrap()
                .get_settings()
                .ok()
                .and_then(|s| s.get("geo_gazetteer_v").and_then(|v| v.as_i64()))
                .unwrap_or(1);
            if current_v < GAZETTEER_VERSION {
                if let Ok(reset) = core.store.lock().unwrap().reset_media_locations() {
                    if reset > 0 {
                        tracing::info!(reset, "Refreshing offline place names with expanded gazetteer");
                    }
                }
            }
            let mut total = 0usize;
            loop {
                let batch = match core.bg_reader.lock().unwrap().list_media_missing_location(500) {
                    Ok(b) if !b.is_empty() => b,
                    _ => break,
                };
                let updates: Vec<(String, String)> = batch
                    .into_iter()
                    .map(|(id, lat, lon)| {
                        let loc = crate::geo::reverse_geocode(lat, lon).unwrap_or_default();
                        (id, loc)
                    })
                    .collect();
                match core.store.lock().unwrap().apply_locations(&updates) {
                    Ok(n) => total += n,
                    Err(e) => {
                        tracing::warn!("Location backfill failed: {e}");
                        break;
                    }
                }
            }
            if current_v < GAZETTEER_VERSION {
                let _ = core
                    .store
                    .lock()
                    .unwrap()
                    .set_setting("geo_gazetteer_v", &serde_json::json!(GAZETTEER_VERSION));
            }
            if total > 0 {
                tracing::info!(count = total, "Backfilled offline place names for geotagged media");
                core.emit(Event::LibraryChanged);
            }
        });
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    pub fn emit(&self, ev: Event) {
        let _ = self.events.send(ev);
    }

    pub fn is_warming(&self) -> bool {
        self.warming.load(Ordering::SeqCst)
    }

    pub fn cache_dir(&self) -> PathBuf {
        self.cache_dir.read().unwrap().clone()
    }

    /// Last known cache size. Measured once in the background, then again only on request.
    pub fn cache_bytes(self: &Arc<Self>, refresh: bool) -> i64 {
        let known = self.cache_bytes.load(Ordering::Relaxed);
        if refresh {
            let bytes = shibapix_media::thumbs::dir_size_bytes(&self.cache_dir());
            self.cache_bytes.store(bytes, Ordering::Relaxed);
            return bytes;
        }
        if known < 0 && self.cache_bytes.swap(0, Ordering::Relaxed) < 0 {
            let core = Arc::clone(self);
            tokio::task::spawn_blocking(move || core.cache_bytes(true));
        }
        known.max(0)
    }

    pub fn compressed_dir(&self) -> PathBuf {
        self.data_dir.join("compressed")
    }

    pub fn custom_ffmpeg_locked(&self, store: &Store) -> Option<String> {
        store
            .get_settings()
            .ok()
            .and_then(|m| m.get("ffmpeg_path").and_then(|v| v.as_str()).map(String::from))
            .filter(|s| !s.trim().is_empty())
    }

    /// Open a streaming H.264 MP4 encoder for offscreen canvas video exports (e.g. map route trail).
    pub fn open_video_stream(
        &self,
        out: &Path,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<VideoStreamWriter> {
        let ffmpeg = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
        let tools = shibapix_media::film::Tools {
            cache_dir: self.cache_dir(),
            ffmpeg,
        };
        VideoStreamWriter::create(out, width, height, fps, &tools).map_err(|e| match e {
            shibapix_media::MediaError::FfmpegMissing(msg) => {
                CoreError::Internal(format!("FFMPEG_MISSING: {msg}"))
            }
            other => CoreError::Internal(other.to_string()),
        })
    }

    /// Ultra-fast 3-tier thumbnail bytes lookup:
    /// 1. L1 RAM LRU cache (zero SQLite lock, zero disk I/O)
    /// 2. L2 Local SSD disk cache (zero SQLite lock!)
    /// 3. L3 On-demand decode with singleflight deduplication & bounded concurrency gate
    pub fn resolve_thumbnail_bytes(&self, media_id: &str, size_str: &str) -> Result<Arc<Vec<u8>>> {
        self.thumb_cache.note_ui_activity(180);
        let size = ThumbSize::from_str(size_str);
        let cache_key = format!("{}:{media_id}", size.dir_name());

        // Tier 1: L1 RAM LRU cache
        if let Some(bytes) = self.thumb_cache.get_ram(&cache_key) {
            return Ok(bytes);
        }

        // Tier 2: L2 Disk cache fast path (no SQLite lock needed!)
        let cache_dir = self.cache_dir();
        let disk_path = thumb_path(&cache_dir, media_id, size);
        if disk_path.is_file() {
            if let Ok(raw) = std::fs::read(&disk_path) {
                if !raw.is_empty() {
                    let arc = Arc::new(raw);
                    self.thumb_cache.disk_hits.fetch_add(1, Ordering::Relaxed);
                    self.thumb_cache.put_ram(cache_key, Arc::clone(&arc));
                    return Ok(arc);
                }
            }
        }

        // Tier 3: Coalesce concurrent requests for the same (media_id, size)
        let key_lock = self.thumb_cache.lock_key(&cache_key);
        let _key_guard = key_lock.lock().unwrap();

        // Double-check L1 & L2 after winning singleflight lock
        if let Some(bytes) = self.thumb_cache.get_ram(&cache_key) {
            return Ok(bytes);
        }
        if disk_path.is_file() {
            if let Ok(raw) = std::fs::read(&disk_path) {
                if !raw.is_empty() {
                    let arc = Arc::new(raw);
                    self.thumb_cache.disk_hits.fetch_add(1, Ordering::Relaxed);
                    self.thumb_cache.put_ram(cache_key, Arc::clone(&arc));
                    return Ok(arc);
                }
            }
        }

        self.thumb_cache.misses.fetch_add(1, Ordering::Relaxed);
        let _viewer = self.thumb_cache.viewer_waiting();
        let _slot = self.thumb_cache.acquire_decode_slot();

        let (item, edit_json, custom_ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(media_id)?;
            let edit_json = store.get_media_edit(media_id)?;
            let ff = self.custom_ffmpeg_locked(&store);
            (item, edit_json, ff)
        };

        let out_path = if item.media_type == "image"
            && let Some(ref ej) = edit_json
            && let Ok(edited_jpg) = self.ensure_edited_image_cached(&item, ej, custom_ffmpeg.as_deref())
        {
            ensure_thumbnail(
                &cache_dir,
                &item.id,
                &edited_jpg,
                "image",
                "jpeg",
                size,
                custom_ffmpeg.as_deref(),
            )
            .map_err(|e| CoreError::Internal(e.to_string()))?
        } else if matches!(size, ThumbSize::Sm) && !item.thumb_ready {
            // Single-pass decode: reads the original file ONCE to generate the `Sm` thumbnail AND
            // extract sha256, dhash, colors, text density, and chat-screenshot signals in memory.
            let (ok, facts) = ensure_thumbnail_with_facts(
                &cache_dir,
                &item.id,
                Path::new(&item.abs_path),
                &item.media_type,
                &item.format,
                item.width,
                item.height,
                item.sha256.as_deref().unwrap_or("").is_empty(),
                custom_ffmpeg.as_deref(),
            );
            if !ok {
                self.prune_if_externally_deleted(&item);
                return Err(CoreError::Internal(format!(
                    "Could not generate thumbnail for {}",
                    item.file_name
                )));
            }
            let update = shibapix_store::ThumbUpdate {
                id: item.id.clone(),
                ok: true,
                dhash: facts.dhash,
                sha256: facts.sha256,
                chat_confidence: facts.chat_confidence.as_u8(),
                text_score: (item.media_type == "image").then_some(facts.text_score),
                color_palette: facts.color_palette,
                color_buckets: facts.color_buckets,
            };
            let _ = self.store.lock().unwrap().apply_thumbs(&[update]);
            thumb_path(&cache_dir, &item.id, ThumbSize::Sm)
        } else {
            ensure_thumbnail(
                &cache_dir,
                &item.id,
                Path::new(&item.abs_path),
                &item.media_type,
                &item.format,
                size,
                custom_ffmpeg.as_deref(),
            )
            .map_err(|e| {
                self.prune_if_externally_deleted(&item);
                CoreError::Internal(e.to_string())
            })?
        };

        let raw = std::fs::read(&out_path)?;
        let arc = Arc::new(raw);
        self.thumb_cache.put_ram(cache_key, Arc::clone(&arc));
        Ok(arc)
    }

    /// If an item's source file no longer exists on disk while its storage root is genuinely online,
    /// mark it deleted in SQLite, drop cached thumbnails, and notify the UI so externally deleted
    /// "ghost" files disappear immediately instead of sticking around forever.
    pub(crate) fn prune_if_externally_deleted(&self, item: &shibapix_store::MediaItem) -> bool {
        if !matches!(Path::new(&item.abs_path).try_exists(), Ok(false)) {
            return false;
        }
        let Ok(storage) = self.reader.lock().unwrap().get_storage(&item.storage_id) else {
            return false;
        };
        let root = Path::new(&storage.root_path);
        let root_ready = match storage.kind {
            shibapix_store::StorageKind::Local => indexer::is_online(root),
            shibapix_store::StorageKind::Nas => {
                // Require at least one entry in a NAS share so an empty unmounted mountpoint never prunes.
                std::fs::read_dir(root).is_ok_and(|mut it| it.next().is_some())
            }
        };
        if !root_ready {
            return false;
        }
        let pruned = self
            .store
            .lock()
            .unwrap()
            .mark_media_missing(&item.id)
            .unwrap_or(false);
        if pruned {
            forget_thumbs(&self.cache_dir(), &item.id);
            self.thumb_cache.forget(&item.id);
            let _ = self.store.lock().unwrap().pair_live_photos(&item.storage_id);
            self.emit(Event::LibraryChanged);
        }
        pruned
    }
    /// For HEIC/RAW images, returns a high-res cached JPEG preview for cross-platform WebView rendering.
    /// For non-web-native audio formats (or when `converted` is requested), transcodes to cached AAC `.m4a`.
    pub fn resolve_media_file(&self, media_id: &str) -> Result<(PathBuf, String)> {
        self.resolve_media_file_opts(media_id, false, false)
    }

    pub fn resolve_media_file_with(&self, media_id: &str, converted: bool) -> Result<(PathBuf, String)> {
        self.resolve_media_file_opts(media_id, converted, false)
    }

    pub fn resolve_media_file_opts(
        &self,
        media_id: &str,
        converted: bool,
        original: bool,
    ) -> Result<(PathBuf, String)> {
        self.thumb_cache.note_ui_activity(240);
        let (item, edit_json, custom_ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(media_id)?;
            let edit_json = if !original && item.media_type == "image" {
                store.get_media_edit(media_id)?
            } else {
                None
            };
            let ff = self.custom_ffmpeg_locked(&store);
            (item, edit_json, ff)
        };
        if self.prune_if_externally_deleted(&item) {
            return Err(CoreError::BadRequest("File was removed from disk".into()));
        }
        if let Some(ref ej) = edit_json {
            if let Ok(edited_jpg) = self.ensure_edited_image_cached(&item, ej, custom_ffmpeg.as_deref()) {
                return Ok((edited_jpg, "image/jpeg".into()));
            }
        }
        if item.media_type == "image" && matches!(item.format.as_str(), "heic" | "raw") {
            let preview = ensure_preview(
                &self.cache_dir(),
                &item.id,
                Path::new(&item.abs_path),
                &item.format,
                custom_ffmpeg.as_deref(),
            )
            .map_err(|e| CoreError::Internal(e.to_string()))?;
            return Ok((preview, "image/jpeg".into()));
        }
        if item.media_type == "video" {
            // Containers WebView cannot decode natively (MKV/AVI/MTS/3GP), OR explicit `converted`
            // fallback triggered when WebView reports H.265/HEVC black screen or codec error.
            let auto_convert = matches!(item.format.as_str(), "mkv" | "avi" | "mts" | "3gp");
            if converted || auto_convert {
                let out = self
                    .cache_dir()
                    .join("video")
                    .join(format!("{}-{}-h264.mp4", item.id, item.modified_at));
                let non_empty = |p: &Path| p.metadata().is_ok_and(|m| m.len() > 0);
                if non_empty(&out) {
                    return Ok((out, "video/mp4".into()));
                }
                let key_lock = self
                    .thumb_cache
                    .lock_key(&format!("video:{}:{}", item.id, item.modified_at));
                let _key_guard = key_lock.lock().unwrap();
                if non_empty(&out) {
                    return Ok((out, "video/mp4".into()));
                }
                let _slot = self.thumb_cache.acquire_decode_slot();
                if non_empty(&out) {
                    return Ok((out, "video/mp4".into()));
                }
                match video::make_playable_video(Path::new(&item.abs_path), &out, custom_ffmpeg.as_deref()) {
                    Ok(()) => return Ok((out, "video/mp4".into())),
                    Err(shibapix_media::MediaError::FfmpegMissing(msg)) if converted => {
                        return Err(CoreError::Internal(format!("FFMPEG_MISSING: {msg}")));
                    }
                    Err(e) if converted => return Err(CoreError::Internal(e.to_string())),
                    Err(_) => {}
                }
            }
        }
        if item.media_type == "audio" {
            let auto_convert = matches!(item.format.as_str(), "amr" | "wma" | "mka" | "3ga");
            if converted || auto_convert {
                let out = self
                    .cache_dir()
                    .join("audio")
                    .join(format!("{}-{}.m4a", item.id, item.modified_at));
                if out.is_file() {
                    return Ok((out, "audio/mp4".into()));
                }
                let _slot = self.thumb_cache.acquire_decode_slot();
                if out.is_file() {
                    return Ok((out, "audio/mp4".into()));
                }
                match video::make_playable_audio(Path::new(&item.abs_path), &out, custom_ffmpeg.as_deref()) {
                    Ok(()) => return Ok((out, "audio/mp4".into())),
                    Err(e) if converted => return Err(CoreError::Internal(e.to_string())),
                    Err(_) => {}
                }
            }
        }
        Ok((PathBuf::from(item.abs_path), item.mime_type))
    }

    pub fn resolve_compressed_file(&self, media_id: &str) -> Result<(PathBuf, String)> {
        let store = self.store.lock().unwrap();
        let item = store.get_media(media_id)?;
        let path = item
            .compressed_path
            .ok_or_else(|| CoreError::BadRequest("No compressed preview available".into()))?;
        let pb = PathBuf::from(&path);
        let mime = match pb.extension().and_then(|e| e.to_str()).unwrap_or("") {
            "png" => "image/png",
            "mp4" => "video/mp4",
            "webp" => "image/webp",
            _ => "image/jpeg",
        };
        Ok((pb, mime.into()))
    }

    pub fn resolve_face_crop(&self, face_id: &str) -> Result<PathBuf> {
        self.thumb_cache.note_ui_activity(160);
        let not_found = || CoreError::BadRequest("Face crop not found".into());
        let (item, bbox, custom_ffmpeg) = {
            let store = self.reader.lock().unwrap();
            if let Some(path) = store.get_face_crop_path(face_id)?.map(PathBuf::from).filter(|p| p.is_file()) {
                return Ok(path);
            }
            let (media_id, bbox, at_ms) = store.face_position(face_id)?.ok_or_else(not_found)?;
            (store.get_media(&media_id)?, (bbox, at_ms), self.custom_ffmpeg_locked(&store))
        };
        // After a restore on another computer, or a cleared cache: cut it out again.
        let _slot = self.thumb_cache.acquire_decode_slot();
        let cache = self.cache_dir();
        let ((bbox, at_ms), path) = (bbox, Path::new(&item.abs_path));
        let img = match at_ms {
            Some(at) => video::frame_at(path, custom_ffmpeg.as_deref(), VIDEO_DIM, at),
            None => decode_image_any(path, &item.format, &cache, custom_ffmpeg.as_deref()),
        }
        .map_err(|_| not_found())?;
        let path = save_face_crop(&cache, face_id, &img, bbox).map_err(|_| not_found())?;
        self.store.lock().unwrap().set_face_crop_path(face_id, &path.to_string_lossy())?;
        Ok(path)
    }

    pub(crate) fn get_or_load_face_session(&self) -> Result<Arc<OnnxFaceSession>> {
        let mut guard = self.face_session.lock().unwrap();
        if let Some(sess) = guard.as_ref() {
            return Ok(Arc::clone(sess));
        }
        let dp = detector_path(&self.data_dir);
        if !dp.is_file() {
            return Err(CoreError::BadRequest(
                "Face detection ONNX model not installed yet. Download or import it in People → Models.".into(),
            ));
        }
        let ep = embedder_path(&self.data_dir);
        if !ep.is_file() {
            return Err(CoreError::BadRequest(
                "Face embedding ONNX model not installed yet. Download or import it in People → Models.".into(),
            ));
        }
        let session = OnnxFaceSession::load(&dp, Some(ep.as_path()))
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        let arc = Arc::new(session);
        *guard = Some(Arc::clone(&arc));
        Ok(arc)
    }

    /// Cluster any unassigned faces into existing or new persons.
    /// Computes cosine similarity outside the SQLite write lock and commits in one transaction
    /// so incremental clustering during scanning stays instantaneous.
    pub fn cluster_faces(&self, threshold: f32) -> Result<usize> {
        // Two at once would not know of each other's new people, and make two of the same person.
        let _one_at_a_time = self.cluster_lock.lock().unwrap();
        let rows = {
            let reader = self.bg_reader.lock().unwrap();
            reader.list_all_face_embeddings()?
        };
        if !rows.iter().any(|r| r.person_id.is_none() && !r.embedding.is_empty()) {
            return Ok(0);
        }
        let assignments = cluster_unassigned_faces(&rows, threshold);
        if assignments.is_empty() {
            return Ok(0);
        }
        let batch: Vec<(String, Option<String>, Option<usize>)> = assignments
            .into_iter()
            .map(|a| (a.face_id, a.existing_person_id, a.new_cluster_idx))
            .collect();
        let store = self.store.lock().unwrap();
        Ok(store.apply_face_clusters(&batch)?)
    }

    /// Consolidate fragmented auto-named clusters iteratively using exact dual-gate UPGMA.
    /// Used periodically during long scans to prevent temporary split clusters from accumulating.
    pub fn consolidate_faces(&self, threshold: f32) -> Result<usize> {
        let _one_at_a_time = self.cluster_lock.lock().unwrap();
        let (rows, auto_ids, visible_ids) = {
            let reader = self.bg_reader.lock().unwrap();
            let rows = reader.list_all_face_embeddings()?;
            let (auto_ids, visible_ids) = reader.person_consolidation_sets()?;
            (rows, auto_ids, visible_ids)
        };
        let merges = consolidate_auto_clusters(&rows, &auto_ids, &visible_ids, threshold);
        if merges.is_empty() {
            return Ok(0);
        }
        let store = self.store.lock().unwrap();
        let mut merged = 0usize;
        for (target_id, source_id) in merges {
            if store.merge_persons(&target_id, &[source_id]).is_ok() {
                merged += 1;
            }
        }
        let _ = store.cleanup_empty_persons();
        Ok(merged)
    }

    /// Re-cluster all unassigned and auto-named (`Person N`, ungrouped, non-hidden) faces from
    /// scratch using exact 2-stage Average-Linkage (UPGMA) + multi-exemplar verification.
    /// Never splits or merges two user-named persons, never touches grouped or excluded persons.
    pub fn recluster_faces(&self, threshold: f32) -> Result<(usize, usize)> {
        let _one_at_a_time = self.cluster_lock.lock().unwrap();
        let (rows, auto_ids, visible_ids) = {
            let reader = self.bg_reader.lock().unwrap();
            let rows = reader.list_all_face_embeddings()?;
            let (auto_ids, visible_ids) = reader.person_consolidation_sets()?;
            (rows, auto_ids, visible_ids)
        };
        let plan = recluster_auto_faces(&rows, &auto_ids, &visible_ids, threshold);
        if !plan.updates.is_empty() {
            let store = self.store.lock().unwrap();
            store.apply_recluster_plan(&plan.updates)?;
        }
        Ok((plan.newly_assigned, plan.consolidated_persons))
    }

    /// Active face clustering strictness mode (`"loose" | "balanced" | "strict"`).
    pub fn face_cluster_mode(&self) -> String {
        self.bg_reader
            .lock()
            .unwrap()
            .get_settings()
            .ok()
            .and_then(|s| s.get("face_cluster_mode").and_then(|v| v.as_str()).map(String::from))
            .filter(|m| matches!(m.as_str(), "loose" | "balanced" | "strict"))
            .unwrap_or_else(|| "balanced".to_string())
    }

    /// Calibrated cosine threshold for the currently active face model preset and strictness mode.
    pub fn face_cluster_threshold(&self) -> f32 {
        let preset = shibapix_faces::active_preset(&self.data_dir);
        preset.cluster_threshold(&self.face_cluster_mode())
    }

    /// On startup, cluster any faces left ungrouped from a previous interrupted scan.
    pub(crate) fn heal_unclustered_faces_async(self: &Arc<Self>) {
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            thumb_cache::lower_current_thread_priority();
            let pending = core
                .bg_reader
                .lock()
                .unwrap()
                .count_unclustered_faces()
                .unwrap_or(0);
            if pending > 0 {
                let thresh = core.face_cluster_threshold();
                if let Ok(assigned) = core.cluster_faces(thresh) {
                    if assigned > 0 {
                        core.emit(Event::LibraryChanged);
                    }
                }
            }
        });
    }
}
