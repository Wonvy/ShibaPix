//! Offline semantic image search & visual similarity powered by Chinese-CLIP ONNX embeddings
//! cached in SQLite (`media_embeddings`).

use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use rayon::prelude::*;
use serde::Serialize;
use shibapix_faces::cosine_similarity;
use shibapix_faces::semantic::{
    self, SEMANTIC_MODEL_ID, SemanticModelStatus, SemanticTextSession, SemanticVisionSession,
};
use shibapix_media::thumbs::{ThumbSize, decode_image_for, thumb_path};
use shibapix_media::video;
use shibapix_store::PetWork;

use crate::indexer::is_online;
use crate::{Core, CoreError, Event, Result};

const BATCH: i64 = 32;
const WORK_DIM: u32 = 640;

#[derive(Debug, Clone, Serialize)]
pub struct SemanticStatus {
    pub models: SemanticModelStatus,
    pub scanning: bool,
    pub indexed: i64,
    pub waiting: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SemanticHit {
    pub id: String,
    pub score: f32,
}

/// Flat contiguous L2-normalized embedding matrix cached in RAM so repeated semantic queries
/// scan tens of thousands of vectors in <2ms via SIMD dot products without SQLite BLOB reads.
#[derive(Default)]
pub(crate) struct SemanticIndexCache {
    stamp: Option<(i64, i64, i64)>,
    dim: usize,
    ids: Vec<String>,
    flat: Vec<f32>,
}

fn normalize_unit(v: &[f32]) -> Option<Vec<f32>> {
    if v.is_empty() {
        return None;
    }
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if !norm.is_finite() || norm <= 1e-8 {
        return None;
    }
    let inv = 1.0 / norm;
    Some(v.iter().map(|x| x * inv).collect())
}

impl SemanticIndexCache {
    fn sync_from(&mut self, rows: Vec<(String, Vec<f32>)>, stamp: (i64, i64, i64)) {
        let dim = rows.first().map(|(_, e)| e.len()).unwrap_or(0);
        let mut ids = Vec::with_capacity(rows.len());
        let mut flat = Vec::with_capacity(rows.len() * dim);
        for (id, emb) in rows {
            if dim == 0 || emb.len() != dim {
                continue;
            }
            if let Some(unit) = normalize_unit(&emb) {
                ids.push(id);
                flat.extend_from_slice(&unit);
            }
        }
        self.stamp = Some(stamp);
        self.dim = dim;
        self.ids = ids;
        self.flat = flat;
    }

    pub(crate) fn rank(
        &self,
        query: &[f32],
        limit: usize,
        min_score: f32,
        exclude_id: Option<&str>,
    ) -> Vec<SemanticHit> {
        if limit == 0 || self.dim == 0 || query.len() != self.dim || self.ids.is_empty() {
            return Vec::new();
        }
        let Some(q_unit) = normalize_unit(query) else {
            return Vec::new();
        };
        let dim = self.dim;
        let score_at = |idx: usize| -> Option<SemanticHit> {
            let id = &self.ids[idx];
            if exclude_id.is_some_and(|ex| ex == id) {
                return None;
            }
            let slice = &self.flat[idx * dim..(idx + 1) * dim];
            let dot: f32 = slice.iter().zip(q_unit.iter()).map(|(a, b)| a * b).sum();
            if dot.is_finite() && dot >= min_score {
                Some(SemanticHit { id: id.clone(), score: dot })
            } else {
                None
            }
        };

        let mut hits: Vec<SemanticHit> = if self.ids.len() >= 4096 {
            (0..self.ids.len()).into_par_iter().filter_map(score_at).collect()
        } else {
            (0..self.ids.len()).filter_map(score_at).collect()
        };
        hits.sort_by(|a, b| b.score.total_cmp(&a.score));
        hits.truncate(limit);
        hits
    }
}

pub fn rank_embeddings(
    query: &[f32],
    rows: &[(String, Vec<f32>)],
    limit: usize,
    min_score: f32,
    exclude_id: Option<&str>,
) -> Vec<SemanticHit> {
    if query.is_empty() || limit == 0 {
        return Vec::new();
    }
    let mut hits: Vec<SemanticHit> = rows
        .iter()
        .filter(|(id, emb)| {
            exclude_id.is_none_or(|ex| ex != id) && emb.len() == query.len()
        })
        .filter_map(|(id, emb)| {
            let score = cosine_similarity(query, emb);
            if score.is_finite() && score >= min_score {
                Some(SemanticHit { id: id.clone(), score })
            } else {
                None
            }
        })
        .collect();
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    hits.truncate(limit);
    hits
}

impl Core {
    pub fn semantic_status(&self) -> Result<SemanticStatus> {
        let store = self.reader.lock().unwrap();
        Ok(SemanticStatus {
            models: semantic::model_status(&self.data_dir),
            scanning: self.semantic_scanning.load(Ordering::SeqCst),
            indexed: store.count_semantic_indexed()?,
            waiting: store.count_semantic_work()?,
        })
    }

    pub(crate) fn semantic_vision_session(&self) -> Result<Arc<SemanticVisionSession>> {
        let mut guard = self.semantic_vision.lock().unwrap();
        if let Some(s) = guard.as_ref() {
            return Ok(Arc::clone(s));
        }
        let s = SemanticVisionSession::open(&self.data_dir)
            .map_err(|e| CoreError::BadRequest(e.to_string()))?;
        Ok(Arc::clone(guard.insert(Arc::new(s))))
    }

    fn semantic_text_session(&self) -> Result<Arc<SemanticTextSession>> {
        let mut guard = self.semantic_text.lock().unwrap();
        if let Some(s) = guard.as_ref() {
            return Ok(Arc::clone(s));
        }
        let s = SemanticTextSession::open(&self.data_dir)
            .map_err(|e| CoreError::BadRequest(e.to_string()))?;
        Ok(Arc::clone(guard.insert(Arc::new(s))))
    }

    pub fn start_semantic_scan(self: &Arc<Self>, rescan_all: bool) -> Result<()> {
        if !semantic::model_status(&self.data_dir).visual_ready {
            return Err(CoreError::BadRequest(
                shibapix_faces::FaceError::ModelsMissing.to_string(),
            ));
        }
        if rescan_all {
            self.store.lock().unwrap().reset_semantic_scanned()?;
        }
        self.semantic_scan_stop.store(false, Ordering::SeqCst);
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || core.run_semantic_scan());
        Ok(())
    }

    pub fn stop_semantic_scan(&self) {
        self.semantic_scan_stop.store(true, Ordering::SeqCst);
    }

    pub(crate) fn run_semantic_scan(&self) {
        if self.semantic_scanning.swap(true, Ordering::SeqCst) {
            return;
        }
        crate::thumb_cache::lower_current_thread_priority();
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.scan_semantic_inner()));
        self.semantic_scanning.store(false, Ordering::SeqCst);
        // Drop vision weights once indexing finishes so idle RAM stays low.
        *self.semantic_vision.lock().unwrap() = None;
        let error = match res {
            Ok(Ok(())) => None,
            Ok(Err(e)) => Some(e.to_string()),
            Err(_) => Some("Semantic indexing stopped unexpectedly".to_string()),
        };
        self.emit(Event::SemanticScanProgress {
            processed: 0,
            total: 0,
            done: true,
            error,
        });
        self.emit(Event::LibraryChanged);
    }

    fn scan_semantic_inner(&self) -> Result<()> {
        let session = self.semantic_vision_session()?;
        let (storages, total, ffmpeg) = {
            let store = self.bg_reader.lock().unwrap();
            (
                store.list_storages()?,
                store.count_semantic_work()? as usize,
                self.custom_ffmpeg_locked(&store),
            )
        };
        if total == 0 {
            return Ok(());
        }
        let mut processed = 0usize;
        let mut last_emit = Instant::now();
        self.emit(Event::SemanticScanProgress { processed: 0, total, done: false, error: None });

        for storage in storages.iter().filter(|s| s.enabled) {
            let root = Path::new(&storage.root_path);
            let mut last = (i64::MAX, i64::MAX);
            while !self.semantic_scan_stop.load(Ordering::SeqCst) && is_online(root) {
                let work = self.bg_reader.lock().unwrap().list_semantic_work(&storage.id, last, BATCH)?;
                let Some((taken_at, item)) = work.last() else { break };
                last = (*taken_at, item.rowid);

                for (_, item) in &work {
                    if self.semantic_scan_stop.load(Ordering::SeqCst) {
                        break;
                    }
                    self.thumb_cache.yield_to_viewer();
                    let emb = self.embed_work_item(&session, item, ffmpeg.as_deref());
                    if emb.is_none() && !is_online(root) {
                        break;
                    }
                    self.store.lock().unwrap().save_media_embedding(
                        &item.media_id,
                        SEMANTIC_MODEL_ID,
                        emb.as_deref(),
                    )?;
                    processed += 1;
                    if last_emit.elapsed() >= Duration::from_millis(350) || processed == total {
                        last_emit = Instant::now();
                        self.emit(Event::SemanticScanProgress {
                            processed: processed.min(total),
                            total,
                            done: false,
                            error: None,
                        });
                    }
                }
            }
        }
        Ok(())
    }

    fn embed_work_item(
        &self,
        session: &SemanticVisionSession,
        item: &PetWork,
        ffmpeg: Option<&str>,
    ) -> Option<Vec<f32>> {
        let cache = self.cache_dir();
        // Fast path: reuse existing cached SSD thumbnail (already >= 320px, plenty for 224x224 CLIP).
        for size in [ThumbSize::Md, ThumbSize::Sm, ThumbSize::Lg] {
            let p = thumb_path(&cache, &item.media_id, size);
            if p.is_file() {
                if let Ok(img) = image::open(&p) {
                    return session.encode_image(&img).ok();
                }
            }
        }
        let path = Path::new(&item.abs_path);
        let img = if item.is_video {
            let frames = video::sample_frames(path, ffmpeg, WORK_DIM).ok()?;
            let mid = frames.len() / 2;
            frames.into_iter().nth(mid).map(|(_, img)| img)?
        } else {
            decode_image_for(path, &item.format, &cache, ffmpeg, WORK_DIM).ok()?
        };
        session.encode_image(&img).ok()
    }

    fn rank_with_cached_embeddings(
        &self,
        query_vec: &[f32],
        limit: usize,
        min_score: f32,
        exclude_id: Option<&str>,
    ) -> Result<Vec<SemanticHit>> {
        let stamp = self.reader.lock().unwrap().semantic_cache_stamp()?;
        let mut cache = self.semantic_cache.lock().unwrap();
        if cache.stamp != Some(stamp) {
            let rows = self.reader.lock().unwrap().list_media_embeddings()?;
            cache.sync_from(rows, stamp);
        }
        Ok(cache.rank(query_vec, limit, min_score, exclude_id))
    }

    pub fn semantic_search(&self, query: &str, limit: usize, min_score: f32) -> Result<Vec<SemanticHit>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let session = self.semantic_text_session()?;
        let q_vec = session
            .encode_text(q)
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        self.rank_with_cached_embeddings(&q_vec, limit, min_score, None)
    }

    pub fn semantic_similar(
        &self,
        media_id: &str,
        limit: usize,
        min_score: f32,
    ) -> Result<Vec<SemanticHit>> {
        let existing = self.reader.lock().unwrap().get_media_embedding(media_id)?;
        let q_vec = match existing {
            Some(v) => v,
            None => {
                // On-demand single-image embedding if visual model is ready.
                let item = self.reader.lock().unwrap().get_media(media_id)?;
                if item.media_type == "audio" {
                    return Err(CoreError::BadRequest("Visual similarity is not available for audio files".into()));
                }
                let ffmpeg = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
                let session = self.semantic_vision_session()?;
                let work = PetWork {
                    rowid: 0,
                    media_id: item.id.clone(),
                    abs_path: item.abs_path.clone(),
                    format: item.format.clone(),
                    is_video: item.media_type == "video",
                };
                let emb = self
                    .embed_work_item(&session, &work, ffmpeg.as_deref())
                    .ok_or_else(|| CoreError::BadRequest("Could not extract visual embedding for this item".into()))?;
                self.store.lock().unwrap().save_media_embedding(
                    media_id,
                    SEMANTIC_MODEL_ID,
                    Some(&emb),
                )?;
                emb
            }
        };
        self.rank_with_cached_embeddings(&q_vec, limit, min_score, Some(media_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_embeddings_by_cosine_similarity() {
        let q = vec![1.0, 0.0, 0.0];
        let rows = vec![
            ("a".into(), vec![0.2, 0.98, 0.0]),
            ("b".into(), vec![0.95, 0.31, 0.0]),
            ("self".into(), vec![1.0, 0.0, 0.0]),
            ("c".into(), vec![0.6, 0.8, 0.0]),
        ];
        let hits = rank_embeddings(&q, &rows, 10, 0.3, Some("self"));
        let ids: Vec<&str> = hits.iter().map(|h| h.id.as_str()).collect();
        assert_eq!(ids, vec!["b", "c"]);
        assert!(hits[0].score > hits[1].score);
    }
}
