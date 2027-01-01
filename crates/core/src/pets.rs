//! Finding cats and dogs in the library, and suggesting which of the user's pets they are.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rayon::prelude::*;
use serde::Serialize;
use shibapix_faces::pets::{self, DetectedPet, PetModelStatus, PetSession};
use shibapix_faces::{Seen, cosine_similarity, keep_distinct};
use image::DynamicImage;
use shibapix_media::thumbs::{ThumbSize, decode_image_for, fast_resize_fit, save_face_crop, thumb_path};
use shibapix_media::video;
use shibapix_store::{NewSighting, Pet, PetWork, Sighting, SpeciesCount, StorageKind};
use uuid::Uuid;

use crate::{Core, CoreError, Event, Result};

const BATCH: i64 = 16;
const MIN_CONFIDENCE: f32 = 0.45;
/// Enough pixels to tell a small animal in a large photo, without keeping whole photos in memory.
const WORK_DIM: u32 = 1280;
/// Photos of a pet that new finds are compared with.
const MAX_EXAMPLES: usize = 60;
/// Below this, two animals do not look alike at all.
const MIN_LIKENESS: f32 = 0.3;

#[derive(Debug, Clone, Serialize)]
pub struct PetStatus {
    pub models: PetModelStatus,
    pub scanning: bool,
    /// Photos nobody has looked at yet.
    pub waiting: i64,
    pub species: HashMap<String, SpeciesCount>,
    pub pets: Vec<Pet>,
}

/// What came out of looking at one photo or video.
enum Looked {
    Found(Vec<NewSighting>),
    Unreadable,
    /// The user stopped the scan before it was done.
    Stopped,
}

/// Two animals in one video are taken for the same only if they are very alike.
const SAME_IN_VIDEO: f32 = 0.75;

impl Core {
    pub fn pet_status(&self) -> Result<PetStatus> {
        let store = self.reader.lock().unwrap();
        Ok(PetStatus {
            models: pets::model_status(&self.data_dir),
            scanning: self.pet_scanning.load(Ordering::SeqCst),
            waiting: store.count_pet_work()?,
            species: store.species_counts()?,
            pets: store.list_pets()?,
        })
    }

    pub(crate) fn pet_session(&self) -> Result<Arc<PetSession>> {
        let mut guard = self.pet_session.lock().unwrap();
        if let Some(session) = guard.as_ref() {
            return Ok(Arc::clone(session));
        }
        let session = PetSession::open(&self.data_dir).map_err(|e| CoreError::BadRequest(e.to_string()))?;
        Ok(Arc::clone(guard.insert(Arc::new(session))))
    }

    /// Look at every photo that was not looked at yet, in the background.
    pub fn start_pet_scan(self: &Arc<Self>) -> Result<()> {
        if !pets::model_status(&self.data_dir).ready {
            return Err(CoreError::BadRequest(shibapix_faces::FaceError::ModelsMissing.to_string()));
        }
        self.pet_scan_stop.store(false, Ordering::SeqCst);
        self.unplayable.lock().unwrap().clear();
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || core.run_pet_scan(false));
        Ok(())
    }

    /// `quiet` if nobody asked for it: then there is no word about videos that cannot be opened.
    pub(crate) fn run_pet_scan(&self, quiet: bool) {
        if self.pet_scanning.swap(true, Ordering::SeqCst) {
            return;
        }
        crate::thumb_cache::lower_current_thread_priority();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.scan_pets()));
        self.pet_scanning.store(false, Ordering::SeqCst);
        // Hundreds of megabytes that nothing else needs.
        *self.pet_session.lock().unwrap() = None;
        let (unreadable, error) = match result {
            Ok(Ok(unreadable)) => (unreadable, None),
            Ok(Err(e)) => (0, Some(e.to_string())),
            Err(_) => (0, Some("Pet scan stopped unexpectedly".to_string())),
        };
        if unreadable > 0 && !quiet {
            self.emit(Event::VideosUnreadable { count: unreadable });
        }
        self.emit(Event::PetScanProgress { processed: 0, total: 0, found: 0, done: true, error });
    }

    pub fn stop_pet_scan(&self) {
        self.pet_scan_stop.store(true, Ordering::SeqCst);
    }

    /// Newest photos first. Every batch is saved, so stopping loses nothing.
    pub fn scan_pets(&self) -> Result<usize> {
        let session = self.pet_session()?;
        let (storages, total, ffmpeg) = {
            let store = self.bg_reader.lock().unwrap();
            (store.list_storages()?, store.count_pet_work()? as usize, self.custom_ffmpeg_locked(&store))
        };
        // Keep background ONNX threads gentle (1–2 below-normal worker threads) so UI & WebView2 stay 60fps.
        let threads = std::thread::available_parallelism()
            .map_or(1, |n| (n.get() / 4).clamp(1, 2));
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|i| format!("pets-{i}"))
            .start_handler(|_| crate::thumb_cache::lower_current_thread_priority())
            .build()
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        let (mut found, mut unreadable) = (0, 0);
        let processed = AtomicUsize::new(0);
        let told = Mutex::new(Instant::now());
        let mut last_pets_emit = Instant::now();
        self.emit(Event::PetScanProgress { processed: 0, total, found, done: false, error: None });
        for storage in storages.iter().filter(|s| s.enabled && s.kind != StorageKind::R2) {
            let root = Path::new(&storage.root_path);
            let mut last = (i64::MAX, i64::MAX);
            while !self.pet_scan_stop.load(Ordering::SeqCst) {
                let work = self.bg_reader.lock().unwrap().list_pet_work(&storage.id, last, BATCH)?;
                let Some((taken_at, item)) = work.last() else { break };
                last = (*taken_at, item.rowid);
                if std::fs::read_dir(root).is_err() {
                    break;
                }
                let look = |(_, item): &(i64, PetWork)| {
                    let looked = self.look_for_pets(&session, item, ffmpeg.as_deref());
                    let processed = processed.fetch_add(1, Ordering::Relaxed) + 1;
                    // A video can take a minute, so tell after each one, not after each batch.
                    let due = told.lock().is_ok_and(|mut told| {
                        let due = told.elapsed() > Duration::from_millis(500);
                        if due {
                            *told = Instant::now();
                        }
                        due
                    });
                    if due {
                        self.emit(Event::PetScanProgress { processed, total, found, done: false, error: None });
                    }
                    looked
                };
                let results: Vec<Looked> = pool.install(|| work.par_iter().map(look).collect());
                if results.iter().any(|r| matches!(r, Looked::Unreadable)) && std::fs::read_dir(root).is_err() {
                    break; // the drive went away: the photos are fine
                }
                let mut to_commit: Vec<(&str, &[NewSighting])> = Vec::with_capacity(work.len());
                for ((_, item), looked) in work.iter().zip(&results) {
                    match looked {
                        Looked::Found(sightings) => to_commit.push((&item.media_id, sightings.as_slice())),
                        // Stays on the list, since installing a decoder can help.
                        Looked::Unreadable if item.is_video => {
                            self.unplayable.lock().unwrap().insert(item.media_id.clone());
                            unreadable += 1;
                        }
                        // A photo that cannot be read has no pets, until it changes.
                        Looked::Unreadable => to_commit.push((&item.media_id, &[])),
                        Looked::Stopped => {}
                    }
                }
                if !to_commit.is_empty() {
                    let batch_added = self.store.lock().unwrap().save_sightings_batch(&to_commit)?;
                    found += batch_added;
                    if batch_added > 0 && last_pets_emit.elapsed() >= Duration::from_secs(3) {
                        last_pets_emit = Instant::now();
                        self.emit(Event::PetsUpdated);
                    }
                }
            }
        }
        Ok(unreadable)
    }

    fn look_for_pets(&self, session: &PetSession, item: &PetWork, ffmpeg: Option<&str>) -> Looked {
        let stopped = || self.pet_scan_stop.load(Ordering::SeqCst);
        if stopped() || self.unplayable.lock().unwrap().contains(&item.media_id) {
            return Looked::Stopped;
        }
        self.thumb_cache.yield_to_viewer();
        let cache = self.cache_dir();
        let path = Path::new(&item.abs_path);
        let kept = if item.is_video {
            let frames = video::sample_frames(path, ffmpeg, WORK_DIM).map_err(|e| e.to_string());
            frames.and_then(|frames| {
                look_through_video(session, frames, &stopped, &|| self.thumb_cache.yield_to_viewer())
                    .map_err(|e| e.to_string())
            })
        } else {
            let preview = thumb_path(&cache, &item.media_id, ThumbSize::Lg);
            let img = if preview.is_file() { image_from(&preview) } else { None };
            let img = img.map_or_else(|| decode_image_for(path, &item.format, &cache, ffmpeg, WORK_DIM), Ok);
            img.map_err(|e| e.to_string()).and_then(|img| {
                let img = Arc::new(fast_resize_fit(&img, WORK_DIM));
                let found = session.find(&img, MIN_CONFIDENCE).map_err(|e| e.to_string())?;
                Ok(found.into_iter().map(|p| (None, p, Arc::clone(&img))).collect())
            })
        };
        let kept: Vec<View> = match kept {
            // Half a video is not looked at.
            Ok(_) if item.is_video && stopped() => return Looked::Stopped,
            Ok(kept) => kept,
            Err(e) => {
                tracing::warn!("Could not look for pets in {}: {e}", item.abs_path);
                return Looked::Unreadable;
            }
        };
        let sightings = kept
            .into_iter()
            .map(|(at_ms, pet, img)| {
                let sighting = NewSighting {
                    id: Uuid::new_v4().to_string(),
                    species: pet.species.to_string(),
                    bbox: pet.bbox,
                    at_ms,
                    confidence: pet.confidence,
                    embedding: pet.embedding,
                };
                let _ = save_face_crop(&cache, &sighting.id, &img, sighting.bbox);
                sighting
            })
            .collect();
        Looked::Found(sightings)
    }

    /// The small picture of one animal.
    pub fn resolve_pet_crop(&self, sighting_id: &str) -> Result<std::path::PathBuf> {
        self.thumb_cache.note_ui_activity(160);
        let not_found = || CoreError::BadRequest("Pet picture not found".into());
        let cache = self.cache_dir();
        let id = Uuid::parse_str(sighting_id).map_err(|_| not_found())?.to_string();
        let path = cache.join("faces").join(format!("{id}.jpg"));
        if path.is_file() {
            return Ok(path);
        }
        let (item, bbox, at_ms, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let (media_id, bbox, at_ms) = store.sighting_position(&id)?.ok_or_else(not_found)?;
            (store.get_media(&media_id)?, bbox, at_ms, self.custom_ffmpeg_locked(&store))
        };
        let _slot = self.thumb_cache.acquire_decode_slot();
        let path = Path::new(&item.abs_path);
        let img = match at_ms {
            Some(at) => video::frame_at(path, ffmpeg.as_deref(), WORK_DIM, at),
            None => decode_image_for(path, &item.format, &cache, ffmpeg.as_deref(), WORK_DIM),
        }
        .map_err(|_| not_found())?;
        save_face_crop(&cache, &id, &img, bbox).map_err(|_| not_found())
    }

    /// Unnamed animals that look most like this pet, likeliest first.
    pub fn suggest_for_pet(&self, pet_id: &str, limit: usize) -> Result<Vec<Sighting>> {
        let (all, refused) = {
            let store = self.reader.lock().unwrap();
            let pet = store.get_pet(pet_id)?;
            (store.looks_of_species(&pet.species)?, store.refused_for_pet(pet_id)?)
        };
        Ok(suggest(all, &refused.into_iter().collect(), pet_id, limit))
    }
}

/// Run pet detection on an already-decoded in-memory image (shared by unified single-pass scan).
pub(crate) fn detect_pets_on_image(
    session: &PetSession,
    cache: &Path,
    img: &Arc<DynamicImage>,
) -> std::result::Result<Vec<NewSighting>, String> {
    let found = session.find(img, MIN_CONFIDENCE).map_err(|e| e.to_string())?;
    Ok(found
        .into_iter()
        .map(|pet| {
            let sighting = NewSighting {
                id: Uuid::new_v4().to_string(),
                species: pet.species.to_string(),
                bbox: pet.bbox,
                at_ms: None,
                confidence: pet.confidence,
                embedding: pet.embedding,
            };
            let _ = save_face_crop(cache, &sighting.id, img, sighting.bbox);
            sighting
        })
        .collect())
}

/// Run pet detection on already-sampled video frames (shared by unified single-pass scan).
pub(crate) fn detect_pets_on_frames(
    session: &PetSession,
    cache: &Path,
    frames: &[(i64, Arc<DynamicImage>)],
    stopped: &dyn Fn() -> bool,
    yield_step: &dyn Fn(),
) -> std::result::Result<Vec<NewSighting>, String> {
    let mut kinds: HashMap<&str, Vec<Seen<(DetectedPet, Arc<DynamicImage>)>>> = HashMap::new();
    for (at_ms, img) in frames {
        if stopped() {
            break;
        }
        yield_step();
        for pet in session.find(img, MIN_CONFIDENCE).map_err(|e| e.to_string())? {
            let quality = pet.confidence * (pet.bbox[2] * pet.bbox[3]).sqrt();
            let seen = Seen { at_ms: *at_ms, quality, look: pet.embedding.clone(), what: (pet, Arc::clone(img)) };
            kinds.entry(seen.what.0.species).or_default().push(seen);
        }
    }
    let views = kinds.into_values().flat_map(|seen| keep_distinct(seen, SAME_IN_VIDEO));
    Ok(views
        .map(|s| {
            let (pet, img) = s.what;
            let sighting = NewSighting {
                id: Uuid::new_v4().to_string(),
                species: pet.species.to_string(),
                bbox: pet.bbox,
                at_ms: Some(s.at_ms),
                confidence: pet.confidence,
                embedding: pet.embedding,
            };
            let _ = save_face_crop(cache, &sighting.id, &img, sighting.bbox);
            sighting
        })
        .collect())
}

/// One animal, when it was seen if in a video, and the picture it is in.
type View = (Option<i64>, DetectedPet, Arc<DynamicImage>);

/// One view of every animal in a video.
fn look_through_video(
    session: &PetSession,
    frames: Vec<video::Frame>,
    stopped: &dyn Fn() -> bool,
    yield_step: &dyn Fn(),
) -> shibapix_faces::Result<Vec<View>> {
    let mut kinds: HashMap<&str, Vec<Seen<(DetectedPet, Arc<DynamicImage>)>>> = HashMap::new();
    for (at_ms, img) in frames {
        if stopped() {
            break;
        }
        yield_step();
        let img = Arc::new(img);
        for pet in session.find(&img, MIN_CONFIDENCE)? {
            let quality = pet.confidence * (pet.bbox[2] * pet.bbox[3]).sqrt();
            let seen = Seen { at_ms, quality, look: pet.embedding.clone(), what: (pet, Arc::clone(&img)) };
            kinds.entry(seen.what.0.species).or_default().push(seen);
        }
    }
    let views = kinds.into_values().flat_map(|seen| keep_distinct(seen, SAME_IN_VIDEO));
    Ok(views.map(|s| (Some(s.at_ms), s.what.0, s.what.1)).collect())
}

fn image_from(path: &Path) -> Option<DynamicImage> {
    image::load_from_memory(&std::fs::read(path).ok()?).ok()
}

/// How alike to the closest few examples. One lucky match says little, and a pet looks different
/// from every side, so neither the best nor the average of all would do.
fn likeness(look: &[f32], examples: &[&[f32]]) -> f32 {
    let mut best: Vec<f32> = examples.iter().map(|e| cosine_similarity(look, e)).collect();
    best.sort_by(|a, b| b.total_cmp(a));
    best.truncate(3);
    if best.is_empty() { 0.0 } else { best.iter().sum::<f32>() / best.len() as f32 }
}

fn suggest(all: Vec<Sighting>, refused: &HashSet<String>, pet_id: &str, limit: usize) -> Vec<Sighting> {
    let mut examples: HashMap<&str, Vec<&[f32]>> = HashMap::new();
    let mut wrong: Vec<&[f32]> = Vec::new();
    let mut in_photos: HashSet<&str> = HashSet::new();
    for s in &all {
        if let Some(pet) = s.pet_id.as_deref() {
            examples.entry(pet).or_default().push(&s.embedding);
            if pet == pet_id {
                in_photos.insert(&s.media_id);
            }
        } else if refused.contains(&s.id) {
            wrong.push(&s.embedding);
        }
    }
    // Spread over the years, since the list is sorted by date.
    for list in examples.values_mut() {
        let step = list.len().div_ceil(MAX_EXAMPLES);
        *list = list.iter().step_by(step.max(1)).copied().collect();
    }
    let Some(own) = examples.remove(pet_id) else { return Vec::new() };
    let mut scores: Vec<(usize, f32)> = all
        .par_iter()
        .enumerate()
        .filter(|(_, s)| s.pet_id.is_none() && !refused.contains(&s.id) && !in_photos.contains(s.media_id.as_str()))
        .filter_map(|(i, s)| {
            let score = likeness(&s.embedding, &own);
            let someone_else = examples.values().any(|other| likeness(&s.embedding, other) > score);
            let turned_down = wrong.iter().any(|w| cosine_similarity(&s.embedding, w) > score.max(0.8));
            (score >= MIN_LIKENESS && !someone_else && !turned_down).then_some((i, score))
        })
        .collect();
    scores.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    // The same pet is not twice in one photo.
    let mut photos = HashSet::new();
    let picked: HashMap<usize, (usize, f32)> = scores
        .into_iter()
        .filter(|(i, _)| photos.insert(all[*i].media_id.clone()))
        .take(limit)
        .enumerate()
        .map(|(rank, (i, score))| (i, (rank, score)))
        .collect();
    let mut out: Vec<(usize, Sighting)> = all
        .into_iter()
        .enumerate()
        .filter_map(|(i, mut s)| {
            let (rank, score) = *picked.get(&i)?;
            s.score = Some(score);
            Some((rank, s))
        })
        .collect();
    out.sort_by_key(|(rank, _)| *rank);
    out.into_iter().map(|(_, s)| s).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(id: &str, photo: &str, pet: Option<&str>, look: [f32; 3]) -> Sighting {
        let len = look.iter().map(|v| v * v).sum::<f32>().sqrt();
        Sighting {
            id: id.into(),
            media_id: photo.into(),
            species: "dog".into(),
            bbox: [0.0; 4],
            at_ms: None,
            pet_id: pet.map(Into::into),
            pet_name: None,
            taken_at: 0,
            score: None,
            embedding: look.map(|v| v / len).to_vec(),
        }
    }

    #[test]
    fn suggests_the_likeliest_first_and_learns_from_answers() {
        let all = || {
            vec![
                seen("rex1", "p1", Some("rex"), [1.0, 0.0, 0.0]),
                seen("max1", "p1", Some("max"), [0.0, 1.0, 0.0]),
                seen("near", "p2", None, [1.0, 0.1, 0.0]),
                seen("same photo", "p2", None, [1.0, 0.3, 0.0]),
                seen("far", "p3", None, [1.0, 0.0, 1.0]),
                seen("max?", "p4", None, [0.5, 1.0, 0.0]),
                seen("beside rex", "p1", None, [1.0, 0.0, 0.0]),
                seen("other", "p5", None, [0.0, 0.0, 1.0]),
                seen("no", "p6", None, [1.0, 0.0, 0.9]),
            ]
        };
        let ids = |refused: &[&str], limit| {
            let refused = refused.iter().map(|s| s.to_string()).collect();
            suggest(all(), &refused, "rex", limit).into_iter().map(|s| s.id).collect::<Vec<_>>()
        };
        assert_eq!(ids(&[], 9), ["near", "no", "far"]);
        assert_eq!(ids(&[], 1), ["near"]);
        assert_eq!(ids(&["no"], 9), ["near"], "what looks like a wrong one goes too");
        assert!(suggest(all(), &HashSet::new(), "nobody", 9).is_empty());
    }
}
