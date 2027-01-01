//! What belongs together, and which photos and clips of it are worth showing.

use std::collections::HashMap;

use chrono::{Local, TimeZone};
use serde::Serialize;
use shibapix_media::dedup::hamming_hex64;
use shibapix_media::scanner::compute_dhash_from_image;
use shibapix_store::{MediaFilter, MediaItem, Moment};

use crate::{Core, Result};

/// A longer break starts something new.
const BREAK: i64 = 4 * 3600;
/// So does a night, even a short one.
const NIGHT_BREAK: i64 = 2 * 3600;
/// And a journey.
const FAR_KM: f64 = 60.0;
const FAR_BREAK: i64 = 1800;
/// More are not looked at one by one.
const MAX_CANDIDATES: usize = 1_200;
/// Pictures this alike, taken within a few minutes, are the same motif.
const ALIKE: u32 = 12;
const ALIKE_SECONDS: i64 = 600;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EventGroup {
    /// Unix seconds of the first and the last one.
    pub from: i64,
    pub to: i64,
    pub photos: usize,
    pub videos: usize,
    pub favorites: usize,
    /// A few of them to show, favorites first.
    pub covers: Vec<String>,
    #[serde(skip)]
    pub place: Option<(f64, f64)>,
}

fn distance_km(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (la, lb) = (a.0.to_radians(), b.0.to_radians());
    let (dy, dx) = ((lb - la) / 2.0, (b.1 - a.1).to_radians() / 2.0);
    let h = dy.sin().powi(2) + la.cos() * lb.cos() * dx.sin().powi(2);
    2.0 * 6371.0 * h.sqrt().min(1.0).asin()
}

fn day(at: i64) -> Option<chrono::NaiveDate> {
    // The night until four belongs to the evening before.
    Local.timestamp_opt(at - 4 * 3600, 0).earliest().map(|t| t.date_naive())
}

/// Splits what is sorted by time wherever something new begins.
fn split(moments: &[Moment]) -> Vec<&[Moment]> {
    let mut place = None;
    moments
        .chunk_by(|a, b| {
            let gap = b.taken_at - a.taken_at;
            place = a.place.or(place);
            let far = place.zip(b.place).is_some_and(|(a, b)| distance_km(a, b) > FAR_KM);
            !(gap > BREAK || (gap > NIGHT_BREAK && day(a.taken_at) != day(b.taken_at)) || (far && gap > FAR_BREAK))
        })
        .collect()
}

/// Newest first.
pub fn events(moments: &[Moment], min_items: usize) -> Vec<EventGroup> {
    let group = |list: &[Moment]| {
        let videos = list.iter().filter(|m| m.is_video).count();
        let liked: Vec<&Moment> = list.iter().filter(|m| m.liked).collect();
        let step = (list.len() / 4).max(1);
        let others = list.iter().step_by(step).chain(list);
        let mut covers: Vec<String> = Vec::new();
        for m in liked.iter().copied().chain(others) {
            if covers.len() < 4 && !covers.contains(&m.id) {
                covers.push(m.id.clone());
            }
        }
        EventGroup {
            from: list[0].taken_at,
            to: list[list.len() - 1].taken_at,
            photos: list.len() - videos,
            videos,
            favorites: liked.len(),
            covers,
            place: list.iter().find_map(|m| m.place),
        }
    };
    let mut out: Vec<_> = split(moments).into_iter().filter(|l| l.len() >= min_items.max(1)).map(group).collect();
    out.reverse();
    out
}

/// How a picture looks, from a small copy of it.
#[derive(Debug, Clone, Copy)]
struct Look {
    /// How strong the finest details are.
    sharp: f32,
    /// 0 is well lit, 1 is black or white.
    badly_lit: f32,
}

fn look(img: &image::GrayImage) -> Option<Look> {
    let (w, h) = (img.width() as usize, img.height() as usize);
    if w < 8 || h < 8 {
        return None;
    }
    let at = |x: usize, y: usize| f32::from(img.as_raw()[y * w + x]);
    // The sharpest parts count: a portrait has a soft background on purpose.
    let mut tiles: Vec<f32> = Vec::new();
    let (tw, th) = ((w / 6).max(3), (h / 6).max(3));
    for top in (1..h - 1).step_by(th) {
        for left in (1..w - 1).step_by(tw) {
            let (mut sum, mut n) = (0.0, 0.0f32);
            for y in top..(top + th).min(h - 1) {
                for x in left..(left + tw).min(w - 1) {
                    let edge = 4.0 * at(x, y) - at(x - 1, y) - at(x + 1, y) - at(x, y - 1) - at(x, y + 1);
                    (sum, n) = (sum + edge * edge, n + 1.0);
                }
            }
            tiles.push(sum / n.max(1.0));
        }
    }
    tiles.sort_by(|a, b| b.total_cmp(a));
    let best = &tiles[..tiles.len().div_ceil(4)];
    let sharp = (best.iter().sum::<f32>() / best.len() as f32 + 1.0).ln();
    let count = img.as_raw().len() as f32;
    let part = |wanted: &dyn Fn(u8) -> bool| img.as_raw().iter().filter(|v| wanted(**v)).count() as f32 / count;
    let badly_lit = (part(&|v| v < 12).max(part(&|v| v > 250)) * 1.4).min(1.0);
    Some(Look { sharp, badly_lit })
}

pub(crate) fn sharpness(img: &image::DynamicImage) -> f32 {
    look(&img.to_luma8()).map_or(0.0, |l| l.sharp * (1.0 - l.badly_lit * 0.7))
}

/// Higher is better. `sharp` is the rank among all, from 0 to 1.
fn score(item: &MediaItem, look: Option<Look>, sharp: f32, faces: usize) -> f32 {
    let stars = match item.rating {
        0 => 0.0,
        n => (n - 2) as f32 * 1.2, // one star means "not this one"
    };
    let small = item.width > 0 && i64::from(item.width) * i64::from(item.height) < 700_000;
    stars
        + if item.is_favorite { 3.0 } else { 0.0 }
        + sharp * 2.0
        + faces.min(3) as f32 * 0.35
        + if item.media_type == "video" { 0.6 } else { 0.0 }
        - look.map_or(0.5, |l| l.badly_lit * 2.0)
        - if small { 1.5 } else { 0.0 }
}

fn alike(a: &MediaItem, b: &MediaItem) -> bool {
    a.media_type == b.media_type
        && (a.taken_at - b.taken_at).abs() <= ALIKE_SECONDS
        && a.dhash.as_ref().zip(b.dhash.as_ref()).and_then(|(a, b)| hamming_hex64(a, b)).is_some_and(|d| d <= ALIKE)
}

/// Takes the best, but from every event and from all of its time. In order of time.
fn choose(items: Vec<(MediaItem, f32)>, count: usize) -> Vec<(MediaItem, f32)> {
    let moments: Vec<Moment> = items
        .iter()
        .map(|(m, _)| Moment {
            id: m.id.clone(),
            taken_at: m.taken_at,
            is_video: false,
            liked: false,
            place: m.gps_lat.zip(m.gps_lon),
        })
        .collect();
    let sizes: Vec<usize> = split(&moments).into_iter().map(|l| l.len()).collect();
    // A day with 400 photos gets more than one with 10, but not 40 times as many.
    let weights: Vec<f64> = sizes.iter().map(|n| (*n as f64).sqrt()).collect();
    let whole: f64 = weights.iter().sum::<f64>().max(1.0);
    let mut slots: Vec<Vec<usize>> = Vec::new();
    let mut from = 0;
    for (size, weight) in sizes.iter().zip(&weights) {
        let parts = ((count as f64 * weight / whole).round() as usize).clamp(1, *size);
        for part in 0..parts {
            slots.push((from + size * part / parts..from + size * (part + 1) / parts).collect());
        }
        from += size;
    }
    let mut taken: Vec<usize> = Vec::new();
    let better = |a: &usize, b: &usize| items[*b].1.total_cmp(&items[*a].1).then(a.cmp(b));
    let new = |taken: &[usize], i: usize| !taken.iter().any(|t| *t == i || alike(&items[*t].0, &items[i].0));
    // The slot with the best picture chooses first.
    let mut ranked: Vec<Vec<usize>> = slots
        .into_iter()
        .map(|mut slot| {
            slot.sort_by(better);
            slot
        })
        .collect();
    ranked.sort_by(|a, b| better(&a[0], &b[0]));
    for slot in &ranked {
        if taken.len() < count {
            taken.extend(slot.iter().copied().find(|i| new(&taken, *i)));
        }
    }
    // Slots full of doubles leave room for the best of the others.
    let mut rest: Vec<usize> = (0..items.len()).collect();
    rest.sort_by(better);
    for i in rest {
        if taken.len() >= count {
            break;
        }
        if new(&taken, i) {
            taken.push(i);
        }
    }
    taken.sort_unstable();
    let mut items: Vec<Option<(MediaItem, f32)>> = items.into_iter().map(Some).collect();
    taken.into_iter().filter_map(|i| items[i].take()).collect()
}

impl Core {
    pub fn event_groups(&self, filter: &MediaFilter, min_items: usize) -> Result<Vec<EventGroup>> {
        let filter = MediaFilter { no_screenshots: Some(true), ..filter.clone() };
        Ok(events(&self.reader.lock().unwrap().moments(&filter)?, min_items))
    }

    /// The best `count` of these with their scores, in order of time. Only small copies are looked at.
    pub fn pick_best(&self, mut items: Vec<MediaItem>, count: usize) -> Result<Vec<(MediaItem, f32)>> {
        items.sort_by(|a, b| (a.taken_at, &a.file_name).cmp(&(b.taken_at, &b.file_name)));
        items.retain(|m| !m.abs_path.starts_with("r2://") && m.media_type != "audio");
        if items.len() > MAX_CANDIDATES {
            // What the user marked stays; of the others every so many-th.
            let (liked, others): (Vec<_>, Vec<_>) = items.into_iter().partition(|m| m.is_favorite || m.rating > 0);
            let room = MAX_CANDIDATES.saturating_sub(liked.len()).max(MAX_CANDIDATES / 4);
            let step = others.len() as f64 / room as f64;
            let mut kept = 0.0;
            let others = others.into_iter().enumerate().filter(|(i, _)| {
                let take = *i as f64 >= kept;
                kept += if take { step.max(1.0) } else { 0.0 };
                take
            });
            items = liked.into_iter().chain(others.map(|(_, m)| m)).collect();
            items.sort_by(|a, b| (a.taken_at, &a.file_name).cmp(&(b.taken_at, &b.file_name)));
        }
        let ids: Vec<String> = items.iter().map(|m| m.id.clone()).collect();
        let faces: HashMap<_, _> = self.reader.lock().unwrap().main_faces(&ids)?;
        // Own threads: making a thumbnail may have to wait for its turn.
        let threads = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(1, 4);
        let see = |m: &MediaItem| {
            let bytes = self.resolve_thumbnail_bytes(&m.id, "sm").ok()?;
            let img = image::load_from_memory(&bytes).ok()?;
            // New photos do not have theirs yet.
            let pattern = m.dhash.is_none().then(|| compute_dhash_from_image(&img));
            Some((look(&img.into_luma8())?, pattern))
        };
        let seen: Vec<Option<(Look, Option<String>)>> = std::thread::scope(|scope| {
            let parts = items.chunks(items.len().div_ceil(threads).max(1));
            let running: Vec<_> = parts.map(|part| scope.spawn(move || part.iter().map(see).collect::<Vec<_>>())).collect();
            running.into_iter().flat_map(|t| t.join().unwrap_or_default()).collect()
        });
        let mut looks: Vec<Option<Look>> = Vec::with_capacity(items.len());
        for (item, seen) in items.iter_mut().zip(seen) {
            let (look, pattern) = seen.map_or((None, None), |(look, pattern)| (Some(look), pattern));
            item.dhash = item.dhash.take().or(pattern);
            looks.push(look);
        }
        let mut order: Vec<f32> = looks.iter().flatten().map(|l| l.sharp).collect();
        order.sort_by(f32::total_cmp);
        let rank = |l: Look| order.partition_point(|v| *v < l.sharp) as f32 / order.len().max(1) as f32;
        let scored = items
            .into_iter()
            .zip(looks)
            .map(|(m, l)| {
                let faces = faces.get(&m.id).map_or(0, |f| f.0);
                let score = score(&m, l, l.map_or(0.0, rank), faces);
                (m, score)
            })
            .collect();
        Ok(choose(scored, count))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn moment(id: usize, taken_at: i64, place: Option<(f64, f64)>) -> Moment {
        Moment { id: id.to_string(), taken_at, is_video: id % 5 == 0, liked: id == 3, place }
    }

    fn item(id: usize, taken_at: i64, dhash: u64) -> MediaItem {
        serde_json::from_value(json!({
            "id": id.to_string(), "storage_id": "s", "rel_path": "", "abs_path": "", "file_name": format!("{id:04}"),
            "media_type": "image", "format": "jpeg", "mime_type": "", "size_bytes": 1, "width": 4000, "height": 3000,
            "duration_ms": null, "taken_at": taken_at, "modified_at": 0, "created_at": 0, "camera_make": null,
            "camera_model": null, "lens_model": null, "iso": null, "aperture": null, "shutter_speed": null,
            "focal_length": null, "gps_lat": null, "gps_lon": null, "video_codec": null, "audio_codec": null,
            "bitrate": null, "sha256": null, "dhash": format!("{dhash:016x}"), "is_favorite": false, "rating": 0,
            "thumb_ready": true, "faces_scanned": true, "compressed_path": null, "compressed_size": null,
            "original_cleaned": false,
        }))
        .unwrap()
    }

    #[test]
    fn breaks_nights_and_journeys_start_something_new() {
        let noon = Local.with_ymd_and_hms(2026, 10, 3, 12, 0, 0).unwrap().timestamp();
        let (kyoto, tokyo) = (Some((35.0, 135.76)), Some((35.68, 139.76)));
        let h = 3600;
        let list = vec![
            moment(1, noon, kyoto),
            moment(2, noon + h, None),
            moment(3, noon + 2 * h, kyoto),
            moment(4, noon + 3 * h, tokyo),     // far away
            moment(5, noon + 12 * h, tokyo),    // after nine hours
            moment(6, noon + 13 * h, tokyo),    // past midnight, same evening
            moment(7, noon + 13 * h + 60, None),
        ];
        let found = events(&list, 1);
        let counts: Vec<_> = found.iter().map(|e| (e.photos, e.videos)).collect();
        assert_eq!(counts, [(2, 1), (1, 0), (3, 0)], "newest first");
        assert_eq!(found[2].covers[0], "3", "the favorite");
        assert_eq!((found[2].from, found[2].to), (noon, noon + 2 * h));
        assert_eq!(events(&list, 3).len(), 2);
        assert!(events(&[], 1).is_empty());
    }

    #[test]
    fn takes_the_best_of_every_time_and_no_doubles() {
        // Far apart in their patterns, unless said otherwise.
        let pattern = |i: usize| 0xffu64.rotate_left(i as u32 * 16 % 64) ^ (0xffff << (i as u32 * 7 % 48));
        let mut items: Vec<_> = (0..40).map(|i| (item(i, i as i64 * 900, pattern(i)), 1.0)).collect();
        items[7].1 = 9.0;
        items[30].1 = 5.0;
        let ids = |list: &[(MediaItem, f32)]| list.iter().map(|(m, _)| m.id.parse::<usize>().unwrap()).collect::<Vec<_>>();
        let chosen = ids(&choose(items.clone(), 4));
        assert_eq!(chosen.len(), 4);
        assert!(chosen.contains(&7) && chosen.contains(&30) && chosen.is_sorted(), "{chosen:?}");
        assert!(chosen.iter().any(|i| (10..20).contains(i)) && chosen.iter().any(|i| (20..30).contains(i)), "{chosen:?}");

        // A burst of the same motif is shown once, even if there is room.
        let burst: Vec<_> = (0..10).map(|i| (item(i, i as i64, 0xabcd ^ (i as u64 & 1)), i as f32)).collect();
        assert_eq!(ids(&choose(burst, 5)), [9]);
        assert_eq!(choose(items, 100).len(), 40);
        assert!(choose(Vec::new(), 5).is_empty());
    }

    #[test]
    fn sharp_and_well_lit_pictures_win() {
        let texture = image::GrayImage::from_fn(320, 240, |x, y| image::Luma([if (x / 3 + y / 3) % 2 == 0 { 60 } else { 190 }]));
        let soft = image::imageops::blur(&texture, 3.0);
        let black = image::GrayImage::from_pixel(320, 240, image::Luma([3]));
        let (a, b, c) = (look(&texture).unwrap(), look(&soft).unwrap(), look(&black).unwrap());
        assert!(a.sharp > b.sharp + 1.0 && a.badly_lit < 0.1 && c.badly_lit > 0.9);
        let mut liked = item(1, 0, 0);
        liked.rating = 5;
        assert!(score(&liked, Some(b), 0.1, 0) > score(&item(2, 0, 0), Some(a), 1.0, 1));
        liked.rating = 1;
        assert!(score(&liked, Some(a), 1.0, 0) < score(&item(2, 0, 0), Some(a), 1.0, 0));
    }
}
