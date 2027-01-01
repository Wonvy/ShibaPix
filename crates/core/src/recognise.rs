//! Looking for people, and doing so by itself (for pets too) when new photos arrive.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use shibapix_faces::{DetectedFace, OnnxFaceSession, Seen, keep_distinct, pets, semantic};
use shibapix_media::thumbs::{decode_image_any, save_face_crop};
use shibapix_media::video;
use shibapix_store::{NewFace, PetWork, StorageKind};
use uuid::Uuid;

use crate::indexer::is_online;
use crate::{Core, DEFAULT_FACE_THRESHOLD, Event, Result, VIDEO_DIM};

const BATCH: i64 = 50;
/// Cluster newly discovered faces incrementally every N faces or every 2 seconds so people appear live.
const CLUSTER_EVERY_FACES: usize = 8;
const CLUSTER_INTERVAL: Duration = Duration::from_secs(2);

impl Core {
    fn auto_recognise(&self) -> bool {
        let settings = self.reader.lock().unwrap().get_settings().unwrap_or_default();
        settings.get("auto_recognise").and_then(|v| v.as_bool()) != Some(false)
    }

    pub(crate) fn auto_recognise_changed(self: &Arc<Self>, on: bool) {
        if on {
            self.pet_scan_stop.store(false, Ordering::SeqCst);
            self.semantic_scan_stop.store(false, Ordering::SeqCst);
            self.recognise_new();
        } else if self.recognising.load(Ordering::SeqCst) {
            self.pet_scan_stop.store(true, Ordering::SeqCst);
            self.semantic_scan_stop.store(true, Ordering::SeqCst);
        }
    }

    /// Looks for people and pets in new photos, as far as their models have been downloaded.
    pub(crate) fn recognise_new(self: &Arc<Self>) {
        self.recognise_requested.store(true, Ordering::SeqCst);
        if self.recognising.swap(true, Ordering::SeqCst) {
            return;
        }
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            while core.recognise_requested.swap(false, Ordering::SeqCst) {
                if let Err(e) = core.recognise_waiting() {
                    tracing::warn!("Could not look for people and pets: {e}");
                }
            }
            core.recognising.store(false, Ordering::SeqCst);
        });
    }

    fn recognise_waiting(&self) -> Result<()> {
        if self.reader.lock().unwrap().count_unclustered_faces()? > 0 {
            if self.cluster_faces(DEFAULT_FACE_THRESHOLD)? > 0 {
                self.emit(Event::LibraryChanged);
            }
        }
        if !self.auto_recognise() {
            return Ok(());
        }
        // Videos that cannot be opened keep waiting for a decoder.
        let more_than_broken = |waiting: i64| waiting > self.unplayable.lock().unwrap().len() as i64;
        let has_models = shibapix_faces::model_status(&self.data_dir).ready;
        let faces_waiting = self.count_faces_waiting()?;
        if has_models && more_than_broken(faces_waiting) {
            tracing::info!(waiting = faces_waiting, "Auto-scanning newly imported photos for faces");
            self.scan_faces(true)?;
        }
        let waiting = self.reader.lock().unwrap().count_pet_work()?;
        // Whoever pressed stop does not want it to start again by itself.
        let stopped = self.pet_scan_stop.load(Ordering::SeqCst);
        if pets::model_status(&self.data_dir).ready && !stopped && self.auto_recognise() && more_than_broken(waiting) {
            tracing::info!(waiting, "Auto-scanning newly imported photos for pets");
            self.run_pet_scan(true);
        }
        let semantic_waiting = self.reader.lock().unwrap().count_semantic_work()?;
        let semantic_stopped = self.semantic_scan_stop.load(Ordering::SeqCst);
        if semantic::model_status(&self.data_dir).visual_ready
            && !semantic_stopped
            && self.auto_recognise()
            && semantic_waiting > 0
        {
            tracing::info!(waiting = semantic_waiting, "Auto-indexing newly imported photos for semantic search");
            self.run_semantic_scan();
        }
        Ok(())
    }

    fn count_faces_waiting(&self) -> Result<i64> {
        let store = self.reader.lock().unwrap();
        let mut waiting = 0;
        for storage in store.list_storages()?.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            waiting += store.count_face_work(&storage.id)?;
        }
        Ok(waiting)
    }

    /// Finds the faces in everything that was not looked at yet, newest first, and groups them into
    /// people. `auto` if nobody asked for it.
    pub fn scan_faces(&self, auto: bool) -> Result<()> {
        if self.face_scanning.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        let result = self.scan_faces_inner(auto);
        self.face_scanning.store(false, Ordering::SeqCst);
        result
    }

    fn scan_faces_inner(&self, auto: bool) -> Result<()> {
        let session = self.get_or_load_face_session()?;
        let total = self.count_faces_waiting()? as usize;
        let (storages, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            (store.list_storages()?, self.custom_ffmpeg_locked(&store))
        };
        let progress = |processed, faces_found, done| {
            self.emit(Event::FaceScanProgress { processed, total, faces_found, done, error: None });
        };
        let (mut processed, mut faces_found, mut unreadable) = (0, 0, 0);
        let mut unclustered_faces = 0usize;
        let mut last_cluster: Option<Instant> = None;
        if total > 0 {
            progress(0, 0, false);
        }

        'storages: for storage in storages.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            let root = Path::new(&storage.root_path);
            let mut last = (i64::MAX, i64::MAX);
            while is_online(root) {
                let work = self.reader.lock().unwrap().list_face_work(&storage.id, last, BATCH)?;
                let Some((taken_at, item)) = work.last() else { break };
                last = (*taken_at, item.rowid);
                if auto && !self.auto_recognise() {
                    break 'storages;
                }
                for (_, item) in &work {
                    processed += 1;
                    if self.unplayable.lock().unwrap().contains(&item.media_id) {
                        continue;
                    }
                    self.thumb_cache.yield_to_viewer();
                    let look = || self.look_for_faces(&session, item, ffmpeg.as_deref());
                    match catch_unwind(AssertUnwindSafe(look)).ok().flatten() {
                        Some(found) => {
                            let added = self.store.lock().unwrap().save_faces(&item.media_id, &found)?;
                            faces_found += added;
                            unclustered_faces += added;
                        }
                        None if item.is_video => {
                            // Stays on the list, since installing a decoder can help.
                            self.unplayable.lock().unwrap().insert(item.media_id.clone());
                            unreadable += 1;
                        }
                        // The drive went away: the photos are fine.
                        None if !is_online(root) => continue 'storages,
                        None => drop(self.store.lock().unwrap().save_faces(&item.media_id, &[])?),
                    }
                    let should_cluster = unclustered_faces >= CLUSTER_EVERY_FACES
                        || (unclustered_faces > 0
                            && last_cluster.map_or(true, |t| t.elapsed() >= CLUSTER_INTERVAL));
                    if should_cluster {
                        if self.cluster_faces(DEFAULT_FACE_THRESHOLD)? > 0 {
                            self.emit(Event::LibraryChanged);
                        }
                        unclustered_faces = 0;
                        last_cluster = Some(Instant::now());
                    }
                    if processed % 3 == 0 {
                        progress(processed.min(total), faces_found, false);
                    }
                }
            }
        }
        if unclustered_faces > 0 || !auto || self.reader.lock().unwrap().count_unclustered_faces()? > 0 {
            self.cluster_faces(DEFAULT_FACE_THRESHOLD)?;
        }
        if unreadable > 0 && !auto {
            self.emit(Event::VideosUnreadable { count: unreadable });
        }
        progress(total, faces_found, true);
        self.emit(Event::LibraryChanged);
        Ok(())
    }

    fn look_for_faces(&self, session: &OnnxFaceSession, item: &PetWork, ffmpeg: Option<&str>) -> Option<Vec<NewFace>> {
        let (cache, path) = (self.cache_dir(), Path::new(&item.abs_path));
        let faces = if item.is_video {
            faces_in_video(session, path, ffmpeg)?
        } else {
            let img = Arc::new(decode_image_any(path, &item.format, &cache, ffmpeg).ok()?);
            let faces = session.detect_and_embed(&img, 0.72, 0.35).ok()?;
            faces.into_iter().map(|f| (None, f, Arc::clone(&img))).collect()
        };
        let keep = |(at_ms, face, img): FaceView| {
            let id = Uuid::new_v4().to_string();
            let crop = save_face_crop(&cache, &id, &img, face.bbox).ok();
            NewFace {
                crop_path: crop.map(|p| p.to_string_lossy().into_owned()),
                id,
                bbox: face.bbox,
                confidence: face.confidence,
                embedding: face.embedding,
                at_ms,
            }
        };
        Some(faces.into_iter().map(keep).collect())
    }
}

type FaceView = (Option<i64>, DetectedFace, Arc<image::DynamicImage>);

/// One view of every face in a video.
fn faces_in_video(session: &OnnxFaceSession, path: &Path, ffmpeg: Option<&str>) -> Option<Vec<FaceView>> {
    let mut seen = Vec::new();
    for (at_ms, img) in video::sample_frames(path, ffmpeg, VIDEO_DIM).ok()? {
        let img = Arc::new(img);
        for face in session.detect_and_embed(&img, 0.72, 0.35).ok()? {
            let quality = face.confidence * (face.bbox[2] * face.bbox[3]).sqrt();
            seen.push(Seen { at_ms, quality, look: face.embedding.clone(), what: (face, Arc::clone(&img)) });
        }
    }
    Some(keep_distinct(seen, 0.6).into_iter().map(|s| (Some(s.at_ms), s.what.0, s.what.1)).collect())
}
