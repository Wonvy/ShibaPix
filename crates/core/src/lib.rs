mod backup;
mod edit;
pub mod file_ops;
mod indexer;
mod lan;
mod lan_upload;
pub mod queue;
pub mod rpc;
pub mod thumb_cache;
mod live;
mod tiles;
mod trash_bin;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use shibapix_faces::{OnnxFaceSession, cluster_unassigned_faces, detector_path, embedder_path};
use shibapix_media::thumbs::{
    ThumbSize, decode_image_any, ensure_preview, ensure_thumbnail, save_face_crop, thumb_path,
};
use shibapix_store::{Store, StoreError};
use thiserror::Error;
use thumb_cache::{DEFAULT_RAM_BUDGET_BYTES, ThumbCache};
use tokio::sync::{Notify, broadcast};
use uuid::Uuid;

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
    FaceScanProgress {
        processed: usize,
        total: usize,
        faces_found: usize,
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
}

pub struct Core {
    pub data_dir: PathBuf,
    pub store: Arc<Mutex<Store>>,
    /// Second connection for queries, so browsing never waits for the indexer's writes.
    pub reader: Arc<Mutex<Store>>,
    pub events: broadcast::Sender<Event>,
    pub queue_notify: Arc<Notify>,
    pub paused: Arc<AtomicBool>,
    pub face_session: Arc<Mutex<Option<Arc<OnnxFaceSession>>>>,
    pub thumb_cache: Arc<ThumbCache>,
    pub(crate) scanning: Mutex<HashSet<String>>,
    pub(crate) warming: AtomicBool,
    pub(crate) warm_requested: AtomicBool,
    /// Size of the local cache folder; -1 until measured. Walking it on every refresh is too slow.
    cache_bytes: AtomicI64,
    /// Set while phones on the local network may read the library.
    pub(crate) lan: Mutex<Option<lan::LanServer>>,
    /// Held while files move into or out of the recycle bin, until the index agrees.
    pub(crate) trash_lock: Mutex<()>,
    pub(crate) backup_lock: Mutex<()>,
    pub(crate) backup_error: Mutex<Option<String>>,
    /// Set if the library file was damaged at this start: whether a backup could be restored.
    pub(crate) recovered: Option<bool>,
}

impl Core {
    pub fn open(data_dir: PathBuf) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&data_dir)?;
        let db_path = data_dir.join("shibapix.db");
        let (store, recovered) = backup::open_or_recover(&data_dir)?;
        let reader = Store::open(&db_path)?;
        let _ = store.recover_interrupted_jobs();

        let (tx, _) = broadcast::channel(256);
        let core = Arc::new(Self {
            data_dir,
            store: Arc::new(Mutex::new(store)),
            reader: Arc::new(Mutex::new(reader)),
            events: tx,
            queue_notify: Arc::new(Notify::new()),
            paused: Arc::new(AtomicBool::new(false)),
            face_session: Arc::new(Mutex::new(None)),
            thumb_cache: Arc::new(ThumbCache::new(DEFAULT_RAM_BUDGET_BYTES)),
            scanning: Mutex::new(HashSet::new()),
            warming: AtomicBool::new(false),
            warm_requested: AtomicBool::new(false),
            cache_bytes: AtomicI64::new(-1),
            lan: Mutex::new(None),
            trash_lock: Mutex::new(()),
            backup_lock: Mutex::new(()),
            backup_error: Mutex::new(None),
            recovered,
        });

        queue::spawn_worker(Arc::clone(&core));
        core.resume_indexing();
        core.start_housekeeping();
        Ok(core)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    pub fn emit(&self, ev: Event) {
        let _ = self.events.send(ev);
    }

    pub fn cache_dir(&self) -> PathBuf {
        self.data_dir.join("cache")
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

    /// Ultra-fast 3-tier thumbnail bytes lookup:
    /// 1. L1 RAM LRU cache (zero SQLite lock, zero disk I/O)
    /// 2. L2 Local SSD disk cache (zero SQLite lock!)
    /// 3. L3 On-demand decode with singleflight deduplication & bounded concurrency gate
    pub fn resolve_thumbnail_bytes(&self, media_id: &str, size_str: &str) -> Result<Arc<Vec<u8>>> {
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

        let (item, custom_ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(media_id)?;
            let ff = self.custom_ffmpeg_locked(&store);
            (item, ff)
        };

        let out_path = ensure_thumbnail(
            &cache_dir,
            &item.id,
            Path::new(&item.abs_path),
            &item.media_type,
            &item.format,
            size,
            custom_ffmpeg.as_deref(),
        )
        .map_err(|e| CoreError::Internal(e.to_string()))?;

        if !item.thumb_ready && matches!(size, ThumbSize::Sm) {
            let update = indexer::thumb_update(&item.id, &item.media_type, Some(&out_path));
            let _ = self.store.lock().unwrap().apply_thumbs(&[update]);
        }

        let raw = std::fs::read(&out_path)?;
        let arc = Arc::new(raw);
        self.thumb_cache.put_ram(cache_key, Arc::clone(&arc));
        Ok(arc)
    }

    /// Resolve the file to serve for `shibapix://localhost/media/{id}`.
    /// For HEIC/RAW images, returns a high-res cached JPEG preview for cross-platform WebView rendering.
    pub fn resolve_media_file(&self, media_id: &str) -> Result<(PathBuf, String)> {
        let (item, custom_ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let item = store.get_media(media_id)?;
            let ff = self.custom_ffmpeg_locked(&store);
            (item, ff)
        };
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
        let not_found = || CoreError::BadRequest("Face crop not found".into());
        let (item, bbox, custom_ffmpeg) = {
            let store = self.reader.lock().unwrap();
            if let Some(path) = store.get_face_crop_path(face_id)?.map(PathBuf::from).filter(|p| p.is_file()) {
                return Ok(path);
            }
            let (media_id, bbox) = store.face_position(face_id)?.ok_or_else(not_found)?;
            (store.get_media(&media_id)?, bbox, self.custom_ffmpeg_locked(&store))
        };
        // After a restore on another computer, or a cleared cache: cut it out again.
        let _slot = self.thumb_cache.acquire_decode_slot();
        let cache = self.cache_dir();
        let img = decode_image_any(Path::new(&item.abs_path), &item.format, &cache, custom_ffmpeg.as_deref())
            .map_err(|_| not_found())?;
        let path = save_face_crop(&cache, face_id, &img, bbox).map_err(|_| not_found())?;
        self.store.lock().unwrap().set_face_crop_path(face_id, &path.to_string_lossy())?;
        Ok(path)
    }

    fn get_or_load_face_session(&self) -> Result<Arc<OnnxFaceSession>> {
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
        let session = OnnxFaceSession::load(&dp, ep.is_file().then_some(ep.as_path()))
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        let arc = Arc::new(session);
        *guard = Some(Arc::clone(&arc));
        Ok(arc)
    }

    /// Run offline ONNX face detection & embedding on unscanned images, then cluster into Persons.
    pub async fn scan_faces_background(self: &Arc<Self>) -> Result<()> {
        let session = self.get_or_load_face_session()?;
        let (items, custom_ffmpeg) = {
            let store = self.store.lock().unwrap();
            let list = store.list_unscanned_for_faces(5000)?;
            let ff = self.custom_ffmpeg_locked(&store);
            (list, ff)
        };

        let total = items.len();
        if total == 0 {
            self.emit(Event::FaceScanProgress {
                processed: 0,
                total: 0,
                faces_found: 0,
                done: true,
                error: None,
            });
            return Ok(());
        }

        let cache_dir = self.cache_dir();
        let mut faces_found = 0usize;

        for (idx, item) in items.into_iter().enumerate() {
            let sess = Arc::clone(&session);
            let cache = cache_dir.clone();
            let ff = custom_ffmpeg.clone();
            let src_path = PathBuf::from(&item.abs_path);
            let format = item.format.clone();

            let detected = tokio::task::spawn_blocking(move || {
                let img = decode_image_any(&src_path, &format, &cache, ff.as_deref()).ok()?;
                let faces = sess.detect_and_embed(&img, 0.72, 0.35).ok()?;
                let mut saved = Vec::with_capacity(faces.len());
                for f in faces {
                    let fid = Uuid::new_v4().to_string();
                    let crop = save_face_crop(&cache, &fid, &img, f.bbox)
                        .ok()
                        .map(|p| p.to_string_lossy().to_string());
                    saved.push((fid, f, crop));
                }
                Some(saved)
            })
            .await
            .ok()
            .flatten();

            {
                let store = self.store.lock().unwrap();
                let _ = store.delete_faces_for_media(&item.id);
                if let Some(list) = detected {
                    faces_found += list.len();
                    for (fid, det, crop) in list {
                        let _ = store.insert_face(
                            &fid,
                            &item.id,
                            None,
                            det.bbox,
                            det.confidence,
                            &det.embedding,
                            crop.as_deref(),
                        );
                    }
                }
                let _ = store.mark_faces_scanned(&item.id, true);
            }

            if (idx + 1) % 3 == 0 || idx + 1 == total {
                self.emit(Event::FaceScanProgress {
                    processed: idx + 1,
                    total,
                    faces_found,
                    done: false,
                    error: None,
                });
            }
        }

        let _ = self.cluster_faces(0.58);
        self.emit(Event::FaceScanProgress {
            processed: total,
            total,
            faces_found,
            done: true,
            error: None,
        });
        self.emit(Event::LibraryChanged);
        Ok(())
    }

    pub fn cluster_faces(&self, threshold: f32) -> Result<usize> {
        let store = self.store.lock().unwrap();
        let rows = store.list_all_face_embeddings()?;
        let assignments = cluster_unassigned_faces(&rows, threshold);
        let existing_count = store.list_persons(true)?.len();
        let mut new_person_ids: HashMap<usize, String> = HashMap::new();
        let mut assigned = 0usize;

        for a in assignments {
            if let Some(pid) = a.existing_person_id {
                store.assign_face_to_person(&a.face_id, Some(&pid))?;
                assigned += 1;
            } else if let Some(cidx) = a.new_cluster_idx {
                let pid = if let Some(existing) = new_person_ids.get(&cidx) {
                    existing.clone()
                } else {
                    let label = format!("Person {}", existing_count + new_person_ids.len() + 1);
                    let person = store.create_person(&label, Some(&a.face_id))?;
                    new_person_ids.insert(cidx, person.id.clone());
                    person.id
                };
                store.assign_face_to_person(&a.face_id, Some(&pid))?;
                assigned += 1;
            }
        }
        let _ = store.cleanup_empty_persons();
        Ok(assigned)
    }
}
