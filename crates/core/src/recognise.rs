//! Looking for people, and doing so by itself (for pets too) when new photos arrive.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use shibapix_faces::{
    DetectedFace, DetectorKind, OnnxFaceSession, Seen, keep_distinct, pets, semantic,
};
use shibapix_media::thumbs::{
    ThumbSize, color_facts_from_image, decode_image_for, facts_from_image, fast_resize_fit,
    save_face_crop, save_thumbnail_from_image, thumb_path,
};
use shibapix_media::video;
use shibapix_store::{NewFace, NewSighting, PetWork, StorageKind, ThumbUpdate, UnifiedAiWork};
use uuid::Uuid;

use crate::indexer::is_online;
use crate::pets::{detect_pets_on_frames, detect_pets_on_image};
use crate::{Core, Event, Result, VIDEO_DIM};

const BATCH: i64 = 32;
/// 1280px preserves small faces for 320x240 UltraFace + 112x112 MobileFaceNet crops while avoiding
/// 40-50MP full-resolution RAW/JPEG decodes that saturate CPU and RAM.
const FACE_WORK_DIM: u32 = 1280;
/// Cluster newly discovered faces every 24 faces or every 4s so people appear live without event storms.
const CLUSTER_EVERY_FACES: usize = 24;
/// Periodically consolidate auto-named clusters during long scans so fragments merge early.
const CONSOLIDATE_EVERY_FACES: usize = 160;
const CLUSTER_INTERVAL: Duration = Duration::from_secs(4);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(450);

fn detector_thresholds(kind: DetectorKind) -> (f32, f32) {
    match kind {
        DetectorKind::Scrfd => (0.55, 0.40),
        DetectorKind::UltraFace => (0.72, 0.35),
    }
}

impl Core {
    fn auto_recognise(&self) -> bool {
        let settings = self.bg_reader.lock().unwrap().get_settings().unwrap_or_default();
        settings.get("auto_recognise").and_then(|v| v.as_bool()) != Some(false)
    }

    pub(crate) fn auto_recognise_changed(self: &Arc<Self>, on: bool) {
        if on {
            self.face_scan_stop.store(false, Ordering::SeqCst);
            self.pet_scan_stop.store(false, Ordering::SeqCst);
            self.semantic_scan_stop.store(false, Ordering::SeqCst);
            self.recognise_new();
        } else if self.recognising.load(Ordering::SeqCst) || self.face_scanning.load(Ordering::SeqCst) {
            self.face_scan_stop.store(true, Ordering::SeqCst);
            self.pet_scan_stop.store(true, Ordering::SeqCst);
            self.semantic_scan_stop.store(true, Ordering::SeqCst);
        }
    }

    pub fn stop_face_scan(&self) {
        self.face_scan_stop.store(true, Ordering::SeqCst);
    }

    /// Looks for people and pets in new photos, as far as their models have been downloaded.
    pub(crate) fn recognise_new(self: &Arc<Self>) {
        self.recognise_requested.store(true, Ordering::SeqCst);
        if self.recognising.swap(true, Ordering::SeqCst) {
            return;
        }
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            crate::thumb_cache::lower_current_thread_priority();
            while core.recognise_requested.swap(false, Ordering::SeqCst) {
                if let Err(e) = core.recognise_waiting() {
                    tracing::warn!("Could not look for people and pets: {e}");
                }
            }
            core.recognising.store(false, Ordering::SeqCst);
        });
    }

    fn recognise_waiting(&self) -> Result<()> {
        if self.bg_reader.lock().unwrap().count_unclustered_faces()? > 0 {
            let thresh = self.face_cluster_threshold();
            if self.cluster_faces(thresh)? > 0 {
                self.emit(Event::FacesUpdated);
            }
        }
        if !self.auto_recognise() {
            return Ok(());
        }
        // Videos that cannot be opened keep waiting for a decoder.
        let more_than_broken = |waiting: i64| waiting > self.unplayable.lock().unwrap().len() as i64;
        let want_faces = shibapix_faces::model_status(&self.data_dir).ready
            && !self.face_scan_stop.load(Ordering::SeqCst)
            && more_than_broken(self.count_faces_waiting()?);
        let want_pets = pets::model_status(&self.data_dir).ready
            && !self.pet_scan_stop.load(Ordering::SeqCst)
            && more_than_broken(self.bg_reader.lock().unwrap().count_pet_work()?);
        let want_semantic = semantic::model_status(&self.data_dir).visual_ready
            && !self.semantic_scan_stop.load(Ordering::SeqCst)
            && self.bg_reader.lock().unwrap().count_semantic_work()? > 0;

        let active_models = usize::from(want_faces) + usize::from(want_pets) + usize::from(want_semantic);
        if active_models >= 2 {
            tracing::info!(
                faces = want_faces,
                pets = want_pets,
                semantic = want_semantic,
                "Running unified single-pass AI scan across installed models"
            );
            return self.scan_unified_ai(want_faces, want_pets, want_semantic);
        }

        if want_faces {
            tracing::info!("Auto-scanning newly imported photos for faces");
            self.scan_faces(true)?;
        }
        if want_pets && self.auto_recognise() {
            tracing::info!("Auto-scanning newly imported photos for pets");
            self.run_pet_scan(true);
        }
        if want_semantic && self.auto_recognise() {
            tracing::info!("Auto-indexing newly imported photos for semantic search");
            self.run_semantic_scan();
        }
        Ok(())
    }

    /// Unified single-pass AI pipeline: decodes each photo or samples each video ONCE and runs
    /// all ready models (Faces, Pets, Semantic CLIP) + opportunistic `Sm` thumbnail/facts on the
    /// exact same in-memory pixels, cutting disk/NAS I/O and CPU decode work by up to 3x.
    fn scan_unified_ai(&self, want_faces: bool, want_pets: bool, want_semantic: bool) -> Result<()> {
        let use_faces = want_faces && !self.face_scanning.swap(true, Ordering::SeqCst);
        let use_pets = want_pets && !self.pet_scanning.swap(true, Ordering::SeqCst);
        let use_semantic = want_semantic && !self.semantic_scanning.swap(true, Ordering::SeqCst);
        if !use_faces && !use_pets && !use_semantic {
            return Ok(());
        }

        struct Guard<'a> {
            core: &'a Core,
            faces: bool,
            pets: bool,
            semantic: bool,
        }
        impl Drop for Guard<'_> {
            fn drop(&mut self) {
                if self.faces {
                    self.core.face_scanning.store(false, Ordering::SeqCst);
                }
                if self.pets {
                    self.core.pet_scanning.store(false, Ordering::SeqCst);
                    *self.core.pet_session.lock().unwrap() = None;
                }
                if self.semantic {
                    self.core.semantic_scanning.store(false, Ordering::SeqCst);
                    *self.core.semantic_vision.lock().unwrap() = None;
                }
            }
        }
        let _guard = Guard { core: self, faces: use_faces, pets: use_pets, semantic: use_semantic };

        let face_session = if use_faces { self.get_or_load_face_session().ok() } else { None };
        let pet_session = if use_pets { self.pet_session().ok() } else { None };
        let sem_session = if use_semantic { self.semantic_vision_session().ok() } else { None };

        let active_faces = face_session.is_some();
        let active_pets = pet_session.is_some();
        let active_semantic = sem_session.is_some();
        if !active_faces && !active_pets && !active_semantic {
            return Ok(());
        }

        let (storages, ffmpeg, faces_total, pets_total, sem_total) = {
            let store = self.bg_reader.lock().unwrap();
            let storages = store.list_storages()?;
            let ffmpeg = self.custom_ffmpeg_locked(&store);
            let f_tot = if active_faces { self.count_faces_waiting()? as usize } else { 0 };
            let p_tot = if active_pets { store.count_pet_work()? as usize } else { 0 };
            let s_tot = if active_semantic { store.count_semantic_work()? as usize } else { 0 };
            (storages, ffmpeg, f_tot, p_tot, s_tot)
        };

        if active_faces && faces_total > 0 {
            self.emit(Event::FaceScanProgress { processed: 0, total: faces_total, faces_found: 0, done: false, error: None });
        }
        if active_pets && pets_total > 0 {
            self.emit(Event::PetScanProgress { processed: 0, total: pets_total, found: 0, done: false, error: None });
        }
        if active_semantic && sem_total > 0 {
            self.emit(Event::SemanticScanProgress { processed: 0, total: sem_total, done: false, error: None });
        }

        let mut faces_done = 0usize;
        let mut faces_found = 0usize;
        let mut pets_done = 0usize;
        let mut pets_found = 0usize;
        let mut sem_done = 0usize;
        let mut unclustered_faces = 0usize;
        let mut faces_since_consolidate = 0usize;
        let mut last_cluster: Option<Instant> = None;
        let mut last_pets_emit = Instant::now();
        let mut last_progress = Instant::now();

        'storages: for storage in storages.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            let root = Path::new(&storage.root_path);
            let mut last = (i64::MAX, i64::MAX);
            while is_online(root) && self.auto_recognise() {
                let cache_dir = self.cache_dir();
                let f_on = active_faces && !self.face_scan_stop.load(Ordering::SeqCst);
                let p_on = active_pets && !self.pet_scan_stop.load(Ordering::SeqCst);
                let s_on = active_semantic && !self.semantic_scan_stop.load(Ordering::SeqCst);
                if !f_on && !p_on && !s_on {
                    break 'storages;
                }
                let work = self.bg_reader.lock().unwrap().list_unified_ai_work(
                    &storage.id,
                    last,
                    16,
                    f_on,
                    p_on,
                    s_on,
                )?;
                let Some((taken_at, tail)) = work.last() else { break };
                last = (*taken_at, tail.rowid);

                let mut pet_batch: Vec<(String, Vec<NewSighting>)> = Vec::new();
                let mut sem_batch: Vec<(String, Option<Vec<f32>>)> = Vec::new();
                let mut thumb_batch: Vec<ThumbUpdate> = Vec::new();

                for (_, item) in &work {
                    if !self.auto_recognise() {
                        break 'storages;
                    }
                    let do_faces = item.need_faces && active_faces && !self.face_scan_stop.load(Ordering::SeqCst);
                    let do_pets = item.need_pets && active_pets && !self.pet_scan_stop.load(Ordering::SeqCst);
                    let do_sem = item.need_semantic && active_semantic && !self.semantic_scan_stop.load(Ordering::SeqCst);
                    if !do_faces && !do_pets && !do_sem {
                        continue;
                    }
                    if self.unplayable.lock().unwrap().contains(&item.media_id) {
                        if do_faces { faces_done += 1; }
                        if do_pets { pets_done += 1; }
                        if do_sem { sem_done += 1; }
                        continue;
                    }
                    self.thumb_cache.yield_to_viewer();

                    let decoded = catch_unwind(AssertUnwindSafe(|| {
                        self.decode_once_for_unified(&cache_dir, item, do_faces, do_pets, ffmpeg.as_deref())
                    }))
                    .ok()
                    .flatten();

                    let Some(media) = decoded else {
                        if !is_online(root) {
                            continue 'storages;
                        }
                        if item.is_video {
                            self.unplayable.lock().unwrap().insert(item.media_id.clone());
                        } else {
                            if do_faces {
                                let _ = self.store.lock().unwrap().save_faces(&item.media_id, &[]);
                                faces_done += 1;
                            }
                            if do_pets {
                                pet_batch.push((item.media_id.clone(), Vec::new()));
                                pets_done += 1;
                            }
                            if do_sem {
                                sem_batch.push((item.media_id.clone(), None));
                                sem_done += 1;
                            }
                        }
                        continue;
                    };

                    // Opportunistically produce Sm thumbnail + visual facts from the same decoded pixels!
                    if item.need_thumb {
                        if let Some(u) = build_thumb_update_from_decoded(&cache_dir, item, &media) {
                            thumb_batch.push(u);
                        }
                    }

                    // 1. Faces
                    if do_faces {
                        if let Some(ref fs) = face_session {
                            let res = catch_unwind(AssertUnwindSafe(|| {
                                faces_on_decoded(
                                    fs,
                                    &cache_dir,
                                    &media,
                                    &|| self.face_scan_stop.load(Ordering::SeqCst),
                                    &|| self.thumb_cache.yield_to_viewer(),
                                )
                            }))
                            .ok()
                            .flatten();
                            if let Some(found) = res {
                                let added = self.store.lock().unwrap().save_faces(&item.media_id, &found)?;
                                faces_found += added;
                                unclustered_faces += added;
                                faces_since_consolidate += added;
                            }
                        }
                        faces_done += 1;
                    }

                    // 2. Pets (reusing the EXACT same decoded image / video frames!)
                    if do_pets {
                        if let Some(ref ps) = pet_session {
                            let res = catch_unwind(AssertUnwindSafe(|| match &media {
                                DecodedMedia::Image(img) => detect_pets_on_image(ps, &cache_dir, img).ok(),
                                DecodedMedia::VideoFrames(frames) => detect_pets_on_frames(
                                    ps,
                                    &cache_dir,
                                    frames,
                                    &|| self.pet_scan_stop.load(Ordering::SeqCst),
                                    &|| self.thumb_cache.yield_to_viewer(),
                                )
                                .ok(),
                            }))
                            .ok()
                            .flatten();
                            if let Some(sightings) = res {
                                if !self.pet_scan_stop.load(Ordering::SeqCst) {
                                    pet_batch.push((item.media_id.clone(), sightings));
                                }
                            }
                        }
                        pets_done += 1;
                    }

                    // 3. Semantic CLIP (reusing the EXACT same decoded image / middle video frame!)
                    if do_sem {
                        if let Some(ref ss) = sem_session {
                            let emb = catch_unwind(AssertUnwindSafe(|| match &media {
                                DecodedMedia::Image(img) => ss.encode_image(img).ok(),
                                DecodedMedia::VideoFrames(frames) => {
                                    let mid = frames.len() / 2;
                                    frames.get(mid).and_then(|(_, f)| ss.encode_image(f).ok())
                                }
                            }))
                            .ok()
                            .flatten();
                            sem_batch.push((item.media_id.clone(), emb));
                        }
                        sem_done += 1;
                    }

                    let should_cluster = unclustered_faces >= CLUSTER_EVERY_FACES
                        || (unclustered_faces > 0
                            && last_cluster.map_or(true, |t| t.elapsed() >= CLUSTER_INTERVAL));
                    if should_cluster {
                        let thresh = self.face_cluster_threshold();
                        let mut changed = self.cluster_faces(thresh)? > 0;
                        if faces_since_consolidate >= CONSOLIDATE_EVERY_FACES {
                            changed |= self.consolidate_faces(thresh)? > 0;
                            faces_since_consolidate = 0;
                        }
                        if changed {
                            self.emit(Event::FacesUpdated);
                        }
                        unclustered_faces = 0;
                        last_cluster = Some(Instant::now());
                    }

                    if last_progress.elapsed() >= PROGRESS_INTERVAL {
                        last_progress = Instant::now();
                        if active_faces && faces_total > 0 {
                            self.emit(Event::FaceScanProgress {
                                processed: faces_done.min(faces_total),
                                total: faces_total,
                                faces_found,
                                done: false,
                                error: None,
                            });
                        }
                        if active_pets && pets_total > 0 {
                            self.emit(Event::PetScanProgress {
                                processed: pets_done.min(pets_total),
                                total: pets_total,
                                found: pets_found,
                                done: false,
                                error: None,
                            });
                        }
                        if active_semantic && sem_total > 0 {
                            self.emit(Event::SemanticScanProgress {
                                processed: sem_done.min(sem_total),
                                total: sem_total,
                                done: false,
                                error: None,
                            });
                        }
                    }
                }

                // Commit batched results for this chunk.
                if !thumb_batch.is_empty() {
                    let _ = self.store.lock().unwrap().apply_thumbs(&thumb_batch);
                }
                if !pet_batch.is_empty() {
                    let refs: Vec<(&str, &[NewSighting])> =
                        pet_batch.iter().map(|(id, s)| (id.as_str(), s.as_slice())).collect();
                    let added = self.store.lock().unwrap().save_sightings_batch(&refs)?;
                    pets_found += added;
                    if added > 0 && last_pets_emit.elapsed() >= Duration::from_secs(3) {
                        last_pets_emit = Instant::now();
                        self.emit(Event::PetsUpdated);
                    }
                }
                if !sem_batch.is_empty() {
                    let refs: Vec<(&str, Option<&[f32]>)> = sem_batch
                        .iter()
                        .map(|(id, v)| (id.as_str(), v.as_deref()))
                        .collect();
                    self.store.lock().unwrap().save_media_embeddings_batch(
                        &refs,
                        semantic::SEMANTIC_MODEL_ID,
                    )?;
                }
            }
        }

        // Finalize clustering and close progress indicators for all active models.
        if active_faces {
            let thresh = self.face_cluster_threshold();
            if self.face_scan_stop.load(Ordering::SeqCst) {
                if unclustered_faces > 0 {
                    let _ = self.cluster_faces(thresh);
                }
            } else if faces_found > 0
                || unclustered_faces > 0
                || self.bg_reader.lock().unwrap().count_unclustered_faces()? > 0
            {
                let _ = self.recluster_faces(thresh);
            }
            self.emit(Event::FaceScanProgress {
                processed: faces_done.min(faces_total),
                total: faces_total,
                faces_found,
                done: true,
                error: None,
            });
            self.emit(Event::FacesUpdated);
        }
        if active_pets {
            self.emit(Event::PetScanProgress {
                processed: 0,
                total: 0,
                found: pets_found,
                done: true,
                error: None,
            });
            if pets_found > 0 {
                self.emit(Event::PetsUpdated);
            }
        }
        if active_semantic {
            self.emit(Event::SemanticScanProgress {
                processed: 0,
                total: 0,
                done: true,
                error: None,
            });
        }
        self.emit(Event::LibraryChanged);
        Ok(())
    }

    fn decode_once_for_unified(
        &self,
        cache: &Path,
        item: &UnifiedAiWork,
        need_faces: bool,
        need_pets: bool,
        ffmpeg: Option<&str>,
    ) -> Option<DecodedMedia> {
        let path = Path::new(&item.abs_path);
        if item.is_video {
            let dim = if need_faces { VIDEO_DIM } else if need_pets { FACE_WORK_DIM } else { 640 };
            let frames = video::sample_frames(path, ffmpeg, dim).ok()?;
            if frames.is_empty() {
                return None;
            }
            return Some(DecodedMedia::VideoFrames(
                frames.into_iter().map(|(ms, img)| (ms, Arc::new(img))).collect(),
            ));
        }
        // Photo: pick the smallest cached preview or scaled decode that satisfies all active models.
        let need_hi = need_faces || need_pets;
        if !need_hi {
            for size in [ThumbSize::Md, ThumbSize::Sm, ThumbSize::Lg] {
                let p = thumb_path(cache, &item.media_id, size);
                if p.is_file() {
                    if let Ok(raw) = std::fs::read(&p) {
                        if let Ok(img) = image::load_from_memory(&raw) {
                            return Some(DecodedMedia::Image(Arc::new(img)));
                        }
                    }
                }
            }
            let decoded = decode_image_for(path, &item.format, cache, ffmpeg, 640).ok()?;
            return Some(DecodedMedia::Image(Arc::new(decoded)));
        }

        let preview = thumb_path(cache, &item.media_id, ThumbSize::Lg);
        if preview.is_file() {
            if let Ok(raw) = std::fs::read(&preview) {
                if let Ok(img) = image::load_from_memory(&raw) {
                    return Some(DecodedMedia::Image(Arc::new(fast_resize_fit(&img, FACE_WORK_DIM))));
                }
            }
        }
        let decoded = decode_image_for(path, &item.format, cache, ffmpeg, FACE_WORK_DIM).ok()?;
        Some(DecodedMedia::Image(Arc::new(fast_resize_fit(&decoded, FACE_WORK_DIM))))
    }

    fn count_faces_waiting(&self) -> Result<i64> {
        let store = self.bg_reader.lock().unwrap();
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
        crate::thumb_cache::lower_current_thread_priority();
        let result = self.scan_faces_inner(auto);
        self.face_scanning.store(false, Ordering::SeqCst);
        result
    }

    fn scan_faces_inner(&self, auto: bool) -> Result<()> {
        let session = self.get_or_load_face_session()?;
        let total = self.count_faces_waiting()? as usize;
        let (storages, ffmpeg) = {
            let store = self.bg_reader.lock().unwrap();
            (store.list_storages()?, self.custom_ffmpeg_locked(&store))
        };
        let progress = |processed, faces_found, done| {
            self.emit(Event::FaceScanProgress { processed, total, faces_found, done, error: None });
        };
        let (mut processed, mut faces_found, mut unreadable) = (0, 0, 0);
        let mut unclustered_faces = 0usize;
        let mut faces_since_consolidate = 0usize;
        let mut last_cluster: Option<Instant> = None;
        let mut last_progress = Instant::now();
        if total > 0 {
            progress(0, 0, false);
        }

        'storages: for storage in storages.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            let root = Path::new(&storage.root_path);
            let mut last = (i64::MAX, i64::MAX);
            while !self.face_scan_stop.load(Ordering::SeqCst) && is_online(root) {
                let work = self.bg_reader.lock().unwrap().list_face_work(&storage.id, last, BATCH)?;
                let Some((taken_at, item)) = work.last() else { break };
                last = (*taken_at, item.rowid);
                if (auto && !self.auto_recognise()) || self.face_scan_stop.load(Ordering::SeqCst) {
                    break 'storages;
                }
                for (_, item) in &work {
                    if self.face_scan_stop.load(Ordering::SeqCst) {
                        break 'storages;
                    }
                    processed += 1;
                    if self.unplayable.lock().unwrap().contains(&item.media_id) {
                        continue;
                    }
                    self.thumb_cache.yield_to_viewer();
                    if self.face_scan_stop.load(Ordering::SeqCst) {
                        break 'storages;
                    }
                    let look = || self.look_for_faces(&session, item, ffmpeg.as_deref());
                    match catch_unwind(AssertUnwindSafe(look)).ok().flatten() {
                        Some(found) => {
                            let added = self.store.lock().unwrap().save_faces(&item.media_id, &found)?;
                            faces_found += added;
                            unclustered_faces += added;
                            faces_since_consolidate += added;
                        }
                        None if self.face_scan_stop.load(Ordering::SeqCst) => break 'storages,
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
                        let thresh = self.face_cluster_threshold();
                        let mut changed = self.cluster_faces(thresh)? > 0;
                        if faces_since_consolidate >= CONSOLIDATE_EVERY_FACES {
                            changed |= self.consolidate_faces(thresh)? > 0;
                            faces_since_consolidate = 0;
                        }
                        if changed {
                            self.emit(Event::FacesUpdated);
                        }
                        unclustered_faces = 0;
                        last_cluster = Some(Instant::now());
                    }
                    if last_progress.elapsed() >= PROGRESS_INTERVAL {
                        last_progress = Instant::now();
                        progress(processed.min(total), faces_found, false);
                    }
                }
            }
        }
        let stopped = self.face_scan_stop.load(Ordering::SeqCst);
        let thresh = self.face_cluster_threshold();
        if stopped {
            if unclustered_faces > 0 {
                let _ = self.cluster_faces(thresh);
            }
            progress(processed.min(total), faces_found, true);
            self.emit(Event::FacesUpdated);
            return Ok(());
        }
        if faces_found > 0
            || unclustered_faces > 0
            || !auto
            || self.bg_reader.lock().unwrap().count_unclustered_faces()? > 0
        {
            self.recluster_faces(thresh)?;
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
            faces_in_video(
                session,
                path,
                ffmpeg,
                &|| self.face_scan_stop.load(Ordering::SeqCst),
                &|| self.thumb_cache.yield_to_viewer(),
            )?
        } else {
            // Fast path: reuse cached 1600px SSD preview if available, else downscaled decode (<=1280px).
            let preview = thumb_path(&cache, &item.media_id, ThumbSize::Lg);
            let cached = if preview.is_file() {
                std::fs::read(&preview).ok().and_then(|b| image::load_from_memory(&b).ok())
            } else {
                None
            };
            let img = match cached {
                Some(img) => fast_resize_fit(&img, FACE_WORK_DIM),
                None => {
                    let decoded = decode_image_for(path, &item.format, &cache, ffmpeg, FACE_WORK_DIM).ok()?;
                    fast_resize_fit(&decoded, FACE_WORK_DIM)
                }
            };
            let img = Arc::new(img);
            let (score_t, iou_t) = detector_thresholds(session.detector_kind());
            let faces = session.detect_and_embed(&img, score_t, iou_t).ok()?;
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

enum DecodedMedia {
    Image(Arc<image::DynamicImage>),
    VideoFrames(Vec<(i64, Arc<image::DynamicImage>)>),
}

fn build_thumb_update_from_decoded(
    cache: &Path,
    item: &UnifiedAiWork,
    media: &DecodedMedia,
) -> Option<ThumbUpdate> {
    match media {
        DecodedMedia::Image(img) => {
            let ok = save_thumbnail_from_image(cache, &item.media_id, img, ThumbSize::Sm).is_ok();
            let tall = item.width > 0 && i64::from(item.height) * 100 >= i64::from(item.width) * 260;
            let analysis = if tall {
                img.as_ref().clone()
            } else {
                fast_resize_fit(img, ThumbSize::Sm.max_dim())
            };
            let facts = facts_from_image(&analysis);
            Some(ThumbUpdate {
                id: item.media_id.clone(),
                ok,
                dhash: facts.dhash,
                sha256: None,
                chat_confidence: facts.chat_confidence.as_u8(),
                text_score: ok.then_some(facts.text_score),
                color_palette: ok.then_some(facts.color_palette).flatten(),
                color_buckets: ok.then_some(facts.color_buckets).flatten(),
            })
        }
        DecodedMedia::VideoFrames(frames) => {
            let (_, first) = frames.first()?;
            let ok = save_thumbnail_from_image(cache, &item.media_id, first, ThumbSize::Sm).is_ok();
            let (color_palette, color_buckets) = if ok {
                color_facts_from_image(first)
            } else {
                (None, None)
            };
            Some(ThumbUpdate {
                id: item.media_id.clone(),
                ok,
                dhash: None,
                sha256: None,
                chat_confidence: 0,
                text_score: None,
                color_palette,
                color_buckets,
            })
        }
    }
}

fn faces_on_decoded(
    session: &OnnxFaceSession,
    cache: &Path,
    media: &DecodedMedia,
    stopped: &dyn Fn() -> bool,
    yield_step: &dyn Fn(),
) -> Option<Vec<NewFace>> {
    let (score_t, iou_t) = detector_thresholds(session.detector_kind());
    let views: Vec<FaceView> = match media {
        DecodedMedia::Image(img) => {
            let faces = session.detect_and_embed(img, score_t, iou_t).ok()?;
            faces.into_iter().map(|f| (None, f, Arc::clone(img))).collect()
        }
        DecodedMedia::VideoFrames(frames) => {
            let mut seen = Vec::new();
            for (at_ms, img) in frames {
                if stopped() {
                    return None;
                }
                yield_step();
                for face in session.detect_and_embed(img, score_t, iou_t).ok()? {
                    let quality = face.confidence * (face.bbox[2] * face.bbox[3]).sqrt();
                    seen.push(Seen {
                        at_ms: *at_ms,
                        quality,
                        look: face.embedding.clone(),
                        what: (face, Arc::clone(img)),
                    });
                }
            }
            if stopped() {
                return None;
            }
            keep_distinct(seen, 0.50)
                .into_iter()
                .map(|s| (Some(s.at_ms), s.what.0, s.what.1))
                .collect()
        }
    };
    Some(
        views
            .into_iter()
            .map(|(at_ms, face, img)| {
                let id = Uuid::new_v4().to_string();
                let crop = save_face_crop(cache, &id, &img, face.bbox).ok();
                NewFace {
                    crop_path: crop.map(|p| p.to_string_lossy().into_owned()),
                    id,
                    bbox: face.bbox,
                    confidence: face.confidence,
                    embedding: face.embedding,
                    at_ms,
                }
            })
            .collect(),
    )
}

/// One view of every face in a video, yielding between frames so UI stays responsive.
fn faces_in_video(
    session: &OnnxFaceSession,
    path: &Path,
    ffmpeg: Option<&str>,
    stopped: &dyn Fn() -> bool,
    yield_step: &dyn Fn(),
) -> Option<Vec<FaceView>> {
    let mut seen = Vec::new();
    let (score_t, iou_t) = detector_thresholds(session.detector_kind());
    for (at_ms, img) in video::sample_frames(path, ffmpeg, VIDEO_DIM).ok()? {
        if stopped() {
            return None;
        }
        yield_step();
        let img = Arc::new(img);
        for face in session.detect_and_embed(&img, score_t, iou_t).ok()? {
            let quality = face.confidence * (face.bbox[2] * face.bbox[3]).sqrt();
            seen.push(Seen { at_ms, quality, look: face.embedding.clone(), what: (face, Arc::clone(&img)) });
        }
    }
    if stopped() {
        return None;
    }
    Some(keep_distinct(seen, 0.50).into_iter().map(|s| (Some(s.at_ms), s.what.0, s.what.1)).collect())
}
