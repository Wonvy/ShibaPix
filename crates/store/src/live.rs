//! Live Photos: a photo and the short clip next to it are one thing to people. The clip's row points
//! to its photo and is left out of lists; the photo is marked as having one.

use std::collections::HashMap;

use rusqlite::params;

use crate::{MediaItem, Result, Store};

/// The clip is a file of its own.
pub const LIVE_CLIP: i64 = 1;
/// The clip is inside the picture file, as phones with Android do it.
pub const LIVE_EMBEDDED: i64 = 2;

/// Longer ones are videos somebody shot with a camera that numbers photos and videos alike.
const MAX_CLIP_MS: i64 = 8_000;
/// Used where the length is not known (covers high-bitrate 4K/HDR iPhone Live Photos).
const MAX_CLIP_BYTES: i64 = 30 * 1024 * 1024;

fn split_name(rel_path: &str) -> (String, String) {
    let lower = rel_path.to_lowercase();
    let (stem, ext) = lower.rsplit_once('.').unwrap_or((&lower, ""));
    (stem.strip_suffix("_hevc").unwrap_or(stem).to_string(), ext.to_string())
}

/// iOS edited Live Photos are exported as `IMG_E1234.HEIC` while the original clip may still be
/// named `IMG_1234.MOV`. Map `dir/img_e1234` -> `dir/img_1234` for fallback pairing.
fn edited_fallback_stem(stem: &str) -> Option<String> {
    let (dir, base) = match stem.rsplit_once('/') {
        Some((d, b)) => (Some(d), b),
        None => (None, stem),
    };
    let digits = base.strip_prefix("img_e")?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(match dir {
        Some(d) => format!("{d}/img_{digits}"),
        None => format!("img_{digits}"),
    })
}

impl Store {
    /// Finds the photos of a storage that have a clip next to them. Returns whether anything changed.
    pub fn pair_live_photos(&self, storage_id: &str) -> Result<bool> {
        struct Row {
            id: String,
            rel: String,
            video: bool,
            clip: bool,
            live: i64,
            live_of: Option<String>,
        }
        let rows: Vec<Row> = {
            let mut stmt = self.conn.prepare_cached(
                "SELECT id, rel_path, media_type = 'video',
                        CASE WHEN duration_ms > 0 THEN duration_ms <= ?2 ELSE size_bytes <= ?3 END, live, live_of
                 FROM media_items WHERE storage_id = ?1 AND deleted = 0 AND (media_type = 'video' OR format IN ('jpeg', 'heic'))",
            )?;
            stmt.query_map(params![storage_id, MAX_CLIP_MS, MAX_CLIP_BYTES], |r| {
                Ok(Row { id: r.get(0)?, rel: r.get(1)?, video: r.get(2)?, clip: r.get(3)?, live: r.get(4)?, live_of: r.get(5)? })
            })?
            .collect::<rusqlite::Result<_>>()?
        };
        let mut clips: HashMap<String, &Row> = HashMap::new();
        for row in rows.iter().filter(|r| r.video && r.clip) {
            let (stem, ext) = split_name(&row.rel);
            if ext == "mov" || ext == "mp4" {
                clips.insert(stem, row);
            }
        }
        // With the same picture as HEIC and JPEG, the HEIC is the original.
        let mut photos: Vec<(&Row, String, bool)> = rows
            .iter()
            .filter(|r| !r.video)
            .map(|r| {
                let (stem, ext) = split_name(&r.rel);
                (r, stem, ext != "heic")
            })
            .collect();
        photos.sort_by_key(|(_, _, not_heic)| *not_heic);

        // Pass 1: exact stem matches (`IMG_1234.HEIC` <-> `IMG_1234.MOV`, `IMG_E1234` <-> `IMG_E1234`).
        let mut matched_clip: Vec<Option<&Row>> = Vec::with_capacity(photos.len());
        for (_, stem, _) in &photos {
            matched_clip.push(clips.remove(stem));
        }
        // Pass 2: fallback for iOS edited Live Photos (`IMG_E1234.HEIC` <-> unclaimed `IMG_1234.MOV`).
        for (idx, (_, stem, _)) in photos.iter().enumerate() {
            if matched_clip[idx].is_none() {
                if let Some(orig_stem) = edited_fallback_stem(stem) {
                    matched_clip[idx] = clips.remove(&orig_stem);
                }
            }
        }

        let mut photo_of: HashMap<&str, &str> = HashMap::new();
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = false;
        for ((photo, _, _), clip) in photos.iter().zip(matched_clip) {
            if let Some(clip) = clip {
                photo_of.insert(&clip.id, &photo.id);
            }
            let live = match clip {
                Some(_) => LIVE_CLIP,
                None if photo.live == LIVE_CLIP => 0,
                None => photo.live,
            };
            if live != photo.live {
                tx.prepare_cached("UPDATE media_items SET live = ?2 WHERE id = ?1")?.execute(params![photo.id, live])?;
                changed = true;
            }
        }
        for video in rows.iter().filter(|r| r.video) {
            let photo = photo_of.get(video.id.as_str()).copied();
            if photo != video.live_of.as_deref() {
                tx.prepare_cached("UPDATE media_items SET live_of = ?2 WHERE id = ?1")?.execute(params![video.id, photo])?;
                changed = true;
            }
        }
        tx.commit()?;
        Ok(changed)
    }

    /// The clips that belong to the given photos.
    pub fn live_clips(&self, media_ids: &[String]) -> Result<Vec<(String, MediaItem)>> {
        let pairs: Vec<(String, String)> = {
            let mut stmt = self.conn.prepare_cached(
                "SELECT live_of, id FROM media_items WHERE live_of IN (SELECT value FROM json_each(?1)) AND deleted = 0",
            )?;
            stmt.query_map(params![serde_json::to_string(media_ids)?], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?
        };
        pairs.into_iter().map(|(photo, clip)| Ok((photo, self.get_media(&clip)?))).collect()
    }

    pub fn live_kind(&self, media_id: &str) -> Result<i64> {
        Ok(self.conn.query_row("SELECT live FROM media_items WHERE id = ?1", params![media_id], |r| r.get(0))?)
    }

    /// Returns `(live_kind, live_checked)` so callers skip disk reads for photos already scanned.
    pub fn live_status(&self, media_id: &str) -> Result<(i64, bool)> {
        Ok(self.conn.query_row(
            "SELECT live, live_checked FROM media_items WHERE id = ?1",
            params![media_id],
            |r| Ok((r.get(0)?, r.get::<_, i32>(1)? != 0)),
        )?)
    }

    pub fn set_live_embedded(&self, media_id: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE media_items SET live = ?2, live_checked = 1 WHERE id = ?1",
            params![media_id, LIVE_EMBEDDED],
        )?;
        Ok(())
    }

    pub fn mark_live_checked(&self, media_id: &str, embedded: bool) -> Result<()> {
        if embedded {
            self.set_live_embedded(media_id)
        } else {
            self.conn.execute(
                "UPDATE media_items SET live_checked = 1 WHERE id = ?1",
                params![media_id],
            )?;
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FoundFile, MediaFilter, NewStorage, StorageKind};

    #[test]
    fn a_photo_and_its_clip_are_one() {
        let s = Store::open_in_memory().unwrap();
        let config = serde_json::json!({});
        let storage = NewStorage { name: "n".into(), kind: StorageKind::Local, root_path: "/r".into(), config };
        let sid = s.add_storage(storage).unwrap().id;
        let file = |rel: &str, size: i64| {
            let video = !rel.to_lowercase().ends_with("heic") && !rel.ends_with("jpg");
            FoundFile {
                id: rel.into(),
                rel_path: rel.into(),
                abs_path: format!("/r/{rel}"),
                file_name: rel.into(),
                media_type: if video { "video" } else { "image" },
                format: if video { "mp4" } else if rel.ends_with("jpg") { "jpeg" } else { "heic" },
                mime_type: "x/y",
                size_bytes: size,
                modified_at: 5,
            }
        };
        let mb = 1024 * 1024;
        let files = [
            file("a/IMG_1.HEIC", 2 * mb),
            file("a/IMG_1.jpg", mb),
            file("a/img_1.MOV", 3 * mb),
            file("b/IMG_1.MOV", 3 * mb),
            file("a/DSC1.jpg", mb),
            file("a/DSC1.MP4", 300 * mb),
        ];
        s.index_files(&sid, &files, 1).unwrap();
        assert!(s.pair_live_photos(&sid).unwrap());
        assert!(!s.pair_live_photos(&sid).unwrap(), "nothing new the second time");
        let shown = |s: &Store| {
            let f = MediaFilter { sort: Some("name_asc".into()), ..Default::default() };
            s.list_media(&f).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>()
        };
        assert_eq!(shown(&s), ["a/DSC1.MP4", "a/DSC1.jpg", "a/IMG_1.HEIC", "a/IMG_1.jpg", "b/IMG_1.MOV"]);
        assert_eq!((s.live_kind("a/IMG_1.HEIC").unwrap(), s.live_kind("a/IMG_1.jpg").unwrap()), (LIVE_CLIP, 0));
        assert_eq!(s.live_clips(&["a/IMG_1.HEIC".into()]).unwrap()[0].1.id, "a/img_1.MOV");
        assert_eq!(s.space_stats(0).unwrap().total_items, 5);

        // Without its photos the clip is a video again.
        s.mark_media_deleted(&["a/IMG_1.HEIC".into(), "a/IMG_1.jpg".into()]).unwrap();
        assert!(s.pair_live_photos(&sid).unwrap());
        assert!(shown(&s).contains(&"a/img_1.MOV".to_string()));
    }

    #[test]
    fn pairs_edited_ios_live_photos_and_large_hdr_clips() {
        let s = Store::open_in_memory().unwrap();
        let storage = NewStorage { name: "n".into(), kind: StorageKind::Local, root_path: "/r".into(), config: serde_json::json!({}) };
        let sid = s.add_storage(storage).unwrap().id;
        let mb = 1024 * 1024;
        let file = |rel: &str, video: bool, fmt: &'static str, size: i64| FoundFile {
            id: rel.into(),
            rel_path: rel.into(),
            abs_path: format!("/r/{rel}"),
            file_name: rel.into(),
            media_type: if video { "video" } else { "image" },
            format: fmt,
            mime_type: "x/y",
            size_bytes: size,
            modified_at: 5,
        };
        let files = [
            file("trip/IMG_E4201.HEIC", false, "heic", 3 * mb),
            file("trip/IMG_4201.MOV", true, "mov", 18 * mb),
        ];
        s.index_files(&sid, &files, 1).unwrap();
        assert!(s.pair_live_photos(&sid).unwrap());
        assert_eq!(s.live_kind("trip/IMG_E4201.HEIC").unwrap(), LIVE_CLIP);
        assert_eq!(s.live_clips(&["trip/IMG_E4201.HEIC".into()]).unwrap()[0].1.id, "trip/IMG_4201.MOV");
    }
}
