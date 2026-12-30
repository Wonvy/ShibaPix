pub mod file_ops;
pub mod queue;
pub mod rpc;
pub mod thumb_cache;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use shibapix_faces::{OnnxFaceSession, cluster_unassigned_faces, detector_path, embedder_path};
use shibapix_media::scanner::{classify_extension, discover_files, inspect_file};
use shibapix_media::thumbs::{
    ThumbSize, decode_image_any, ensure_preview, ensure_thumbnail, save_face_crop, thumb_path,
};
use shibapix_storage::R2Client;
use shibapix_store::{MediaItem, StorageKind, Store, StoreError};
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
        total: usize,
        done: bool,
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
    pub events: broadcast::Sender<Event>,
    pub queue_notify: Arc<Notify>,
    pub paused: Arc<AtomicBool>,
    pub face_session: Arc<Mutex<Option<Arc<OnnxFaceSession>>>>,
    pub thumb_cache: Arc<ThumbCache>,
}

impl Core {
    pub fn open(data_dir: PathBuf) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&data_dir)?;
        let db_path = data_dir.join("shibapix.db");
        let store = Store::open(&db_path)?;
        let _ = store.recover_interrupted_jobs();

        let (tx, _) = broadcast::channel(256);
        let core = Arc::new(Self {
            data_dir,
            store: Arc::new(Mutex::new(store)),
            events: tx,
            queue_notify: Arc::new(Notify::new()),
            paused: Arc::new(AtomicBool::new(false)),
            face_session: Arc::new(Mutex::new(None)),
            thumb_cache: Arc::new(ThumbCache::new(DEFAULT_RAM_BUDGET_BYTES)),
        });

        queue::spawn_worker(Arc::clone(&core));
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
        let _slot = self.thumb_cache.acquire_decode_slot();

        let (item, custom_ffmpeg) = {
            let store = self.store.lock().unwrap();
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

        if !item.thumb_ready {
            let store = self.store.lock().unwrap();
            let _ = store.mark_thumb_ready(&item.id, true);
        }

        let raw = std::fs::read(&out_path)?;
        let arc = Arc::new(raw);
        self.thumb_cache.put_ram(cache_key, Arc::clone(&arc));
        Ok(arc)
    }

    /// Low-priority background thumbnail pre-warmer so large HDD / NAS libraries scroll at 60 FPS immediately.
    pub async fn prewarm_thumbnails_background(self: &Arc<Self>) -> Result<usize> {
        let items = {
            let store = self.store.lock().unwrap();
            store.list_unthumbed_media(10_000)?
        };
        let total = items.len();
        if total == 0 {
            self.emit(Event::ThumbWarmProgress {
                processed: 0,
                total: 0,
                done: true,
            });
            return Ok(0);
        }
        self.emit(Event::ThumbWarmProgress {
            processed: 0,
            total,
            done: false,
        });

        let mut warmed = 0usize;
        for (idx, item) in items.into_iter().enumerate() {
            let core = Arc::clone(self);
            let mid = item.id.clone();
            let ok = tokio::task::spawn_blocking(move || core.resolve_thumbnail_bytes(&mid, "sm").is_ok())
                .await
                .unwrap_or(false);
            if ok {
                warmed += 1;
            }
            if (idx + 1) % 8 == 0 || idx + 1 == total {
                self.emit(Event::ThumbWarmProgress {
                    processed: idx + 1,
                    total,
                    done: false,
                });
            }
        }
        self.emit(Event::ThumbWarmProgress {
            processed: total,
            total,
            done: true,
        });
        Ok(warmed)
    }

    /// Resolve the file to serve for `shibapix://localhost/media/{id}`.
    /// For HEIC/RAW images, returns a high-res cached JPEG preview for cross-platform WebView rendering.
    pub fn resolve_media_file(&self, media_id: &str) -> Result<(PathBuf, String)> {
        let (item, custom_ffmpeg) = {
            let store = self.store.lock().unwrap();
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
        let store = self.store.lock().unwrap();
        let path = store
            .get_face_crop_path(face_id)?
            .ok_or_else(|| CoreError::BadRequest("Face crop not found".into()))?;
        Ok(PathBuf::from(path))
    }

    /// Scan a Local / NAS referenced folder or Cloudflare R2 bucket and update SQLite index.
    /// Uses incremental (size + mtime) fast-skip so unchanged files are NEVER re-read from HDD / NAS,
    /// and generates `sm` thumbnails inline in the same single pass for new images!
    pub async fn scan_storage(self: &Arc<Self>, storage_id: &str) -> Result<usize> {
        let (storage, custom_ffmpeg, existing_index) = {
            let store = self.store.lock().unwrap();
            let s = store.get_storage(storage_id)?;
            let ff = self.custom_ffmpeg_locked(&store);
            let idx = store.storage_file_index(storage_id)?;
            (s, ff, idx)
        };

        if storage.kind == StorageKind::R2 {
            return self.scan_r2_storage(&storage).await;
        }

        let root = PathBuf::from(&storage.root_path);
        let sid = storage.id.clone();
        let core_ev = Arc::clone(self);

        let files = tokio::task::spawn_blocking(move || discover_files(&root))
            .await
            .map_err(|e| CoreError::Internal(e.to_string()))?;

        let total = files.len();
        self.emit(Event::ScanProgress {
            storage_id: sid.clone(),
            scanned: 0,
            total,
            done: false,
        });

        let root2 = PathBuf::from(&storage.root_path);
        let sid2 = sid.clone();
        let cache_dir = self.cache_dir();

        // Incremental filter: skip unchanged files using cheap fs::metadata() ONLY (zero file content reads!)
        let mut seen = HashSet::with_capacity(files.len());
        let mut to_inspect = Vec::new();
        for p in files {
            let rel = p
                .strip_prefix(&root2)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            seen.insert(rel.clone());
            if let Some((_id, old_size, old_mtime, _thumb)) = existing_index.get(&rel) {
                if let Ok(meta) = std::fs::metadata(&p) {
                    let sz = meta.len() as i64;
                    let mtime = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(0);
                    if sz == *old_size && mtime == *old_mtime {
                        continue; // Unchanged — skip disk read completely!
                    }
                }
            }
            to_inspect.push(p);
        }

        let inspected: Vec<MediaItem> = tokio::task::spawn_blocking(move || {
            to_inspect
                .par_iter()
                .filter_map(|p| {
                    inspect_file(
                        &sid2,
                        &root2,
                        p,
                        custom_ffmpeg.as_deref(),
                        true,
                        Some(&cache_dir),
                    )
                })
                .collect()
        })
        .await
        .map_err(|e| CoreError::Internal(e.to_string()))?;

        let new_or_updated = inspected.len();
        {
            let store = self.store.lock().unwrap();
            for item in &inspected {
                let _ = store.upsert_media(item);
            }
            let _ = store.prune_missing_in_storage(&sid, &seen);
            let _ = store.update_storage_scanned(&sid);
        }

        core_ev.emit(Event::ScanProgress {
            storage_id: sid,
            scanned: total,
            total,
            done: true,
        });
        core_ev.emit(Event::LibraryChanged);

        // Kick off low-priority pre-warmer for any remaining videos / HEIC / RAW without cached thumbs
        let warm_core = Arc::clone(self);
        tokio::spawn(async move {
            let _ = warm_core.prewarm_thumbnails_background().await;
        });

        Ok(new_or_updated)
    }

    async fn scan_r2_storage(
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
                };
                seen.insert(item.rel_path.clone());
                let _ = store.upsert_media(&item);
                count += 1;
            }
            let _ = store.prune_missing_in_storage(&storage.id, &seen);
            let _ = store.update_storage_scanned(&storage.id);
        }

        self.emit(Event::ScanProgress {
            storage_id: storage.id.clone(),
            scanned: count,
            total,
            done: true,
        });
        self.emit(Event::LibraryChanged);
        Ok(count)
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
