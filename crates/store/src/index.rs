//! Staged library indexing: files are listed first (path, size, date), then read for metadata, then
//! thumbnailed. Each stage commits in batches and remembers its progress, so a scan of a large NAS
//! shows photos early and continues where it stopped after a restart.

use std::collections::{HashMap, HashSet};

use rusqlite::params;

use crate::{
    CATEGORY_CHAT_MEDIA, CATEGORY_CHAT_SCREENSHOT, CATEGORY_SCREENSHOT, CLASSIFIER_VERSION, MediaFilter, Result,
    Store, classify_source,
};

/// A file found on disk, before anything has been read from it.
#[derive(Debug, Clone)]
pub struct FoundFile {
    pub id: String,
    pub rel_path: String,
    pub abs_path: String,
    pub file_name: String,
    pub media_type: &'static str,
    pub format: &'static str,
    pub mime_type: &'static str,
    pub size_bytes: i64,
    pub modified_at: i64,
}

#[derive(Debug, Clone)]
pub struct PendingFile {
    pub rowid: i64,
    pub id: String,
    pub rel_path: String,
    pub abs_path: String,
    pub media_type: String,
    pub format: String,
    pub size_bytes: i64,
    pub width: i32,
    pub height: i32,
    pub modified_at: i64,
    pub category: String,
    pub has_sha256: bool,
}

#[derive(Debug, Clone, Default)]
pub struct MetaUpdate {
    pub id: String,
    pub width: i32,
    pub height: i32,
    pub duration_ms: Option<i64>,
    pub taken_at: i64,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub iso: Option<i32>,
    pub aperture: Option<String>,
    pub shutter_speed: Option<String>,
    pub focal_length: Option<String>,
    pub gps_lat: Option<f64>,
    pub gps_lon: Option<f64>,
    pub location_name: Option<String>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub bitrate: Option<i64>,
    pub category: String,
    /// The picture file has a clip inside.
    pub embedded_clip: bool,
    /// SHA-256 hex digest of the first 64 KB (computed for free during metadata read).
    pub head_hash: Option<String>,
    /// Full-file SHA-256 hex digest when the entire file already fit in the metadata read buffer.
    pub sha256: Option<String>,
    /// Cached serialized `PhotoInfo` JSON (`""` when confirmed to have no EXIF).
    pub exif_json: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ThumbUpdate {
    pub id: String,
    pub ok: bool,
    pub dhash: Option<String>,
    /// Full-file SHA-256 computed in-memory while decoding the image (zero extra disk I/O).
    pub sha256: Option<String>,
    /// 0 = none, 1 = likely chat screenshot (applies to known screenshots),
    /// 2 = strong conversation layout (also applies to vertical non-camera images & chat_media).
    pub chat_confidence: u8,
    /// Offline visual text-density score (`0..=100`) for images.
    pub text_score: Option<u8>,
    /// Comma-separated top dominant hex swatches (up to 5).
    pub color_palette: Option<String>,
    /// Bitmask of prominent perceptual color buckets.
    pub color_buckets: Option<i32>,
}

/// One media item queued for the unified single-pass AI scanner (decode once, run all needed models).
#[derive(Debug, Clone)]
pub struct UnifiedAiWork {
    pub rowid: i64,
    pub media_id: String,
    pub abs_path: String,
    pub format: String,
    pub is_video: bool,
    pub width: i32,
    pub height: i32,
    pub need_faces: bool,
    pub need_pets: bool,
    pub need_semantic: bool,
    pub need_thumb: bool,
}

#[derive(Debug, Clone)]
pub struct ChatCandidate {
    pub id: String,
    pub abs_path: String,
    pub format: String,
    pub width: i32,
    pub height: i32,
}

/// Thumbnails that failed this often (corrupt file, missing decoder) are left alone.
const MAX_THUMB_ATTEMPTS: i64 = 3;

impl Store {
    pub(crate) fn migrate_index_columns(&self) -> Result<()> {
        let mut stmt = self.conn.prepare("SELECT name FROM pragma_table_info('media_items')")?;
        let cols: HashSet<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        for (name, ddl) in [
            // Rows from before staged indexing were fully read, so they default to done.
            ("indexed", "indexed INTEGER NOT NULL DEFAULT 1"),
            ("category", "category TEXT"),
            ("trashed_at", "trashed_at INTEGER"),
            ("trashed_from", "trashed_from TEXT"),
            ("pets_scanned", "pets_scanned INTEGER NOT NULL DEFAULT 0"),
            ("live", "live INTEGER NOT NULL DEFAULT 0"),
            ("live_of", "live_of TEXT"),
            ("thumb_attempts", "thumb_attempts INTEGER NOT NULL DEFAULT 0"),
            ("location_name", "location_name TEXT"),
            ("semantic_scanned", "semantic_scanned INTEGER NOT NULL DEFAULT 0"),
            ("text_score", "text_score INTEGER"),
            ("color_palette", "color_palette TEXT"),
            ("color_buckets", "color_buckets INTEGER"),
            ("head_hash", "head_hash TEXT"),
            ("exif_json", "exif_json TEXT"),
            ("live_checked", "live_checked INTEGER NOT NULL DEFAULT 0"),
        ] {
            if !cols.contains(name) {
                self.conn.execute(&format!("ALTER TABLE media_items ADD COLUMN {ddl}"), [])?;
            }
        }
        let has_position: bool = self.conn.query_row(
            "SELECT COUNT(*) > 0 FROM pragma_table_info('faces') WHERE name = 'at_ms'",
            [],
            |r| r.get(0),
        )?;
        if !has_position {
            // Where in a video, NULL for photos.
            self.conn.execute("ALTER TABLE faces ADD COLUMN at_ms INTEGER", [])?;
        }
        // Since version 1, RAW files need no external tools: look again at those from before.
        if self.conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 1 {
            self.conn.execute_batch(
                "UPDATE media_items SET indexed = 0, thumb_attempts = 0,
                        faces_scanned = CASE WHEN thumb_ready = 1 THEN faces_scanned ELSE 0 END
                 WHERE format = 'raw' AND storage_id IN (SELECT id FROM storages WHERE kind <> 'r2');
                 PRAGMA user_version = 1;",
            )?;
        }
        // Since version 2, FFmpeg thumbnail extraction converts 10-bit HDR / Dolby Vision H.265
        // frames to `yuvj420p` and skips unnecessary `ffprobe` spawns: retry previously failed videos once.
        if self.conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 2 {
            self.conn.execute_batch(
                "UPDATE media_items SET thumb_attempts = 0
                 WHERE media_type = 'video' AND thumb_ready = 0 AND thumb_attempts > 0 AND deleted = 0;
                 PRAGMA user_version = 2;",
            )?;
        }
        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_media_category ON media_items(deleted, category);
             CREATE INDEX IF NOT EXISTS idx_media_live_of ON media_items(live_of) WHERE live_of IS NOT NULL;
             CREATE INDEX IF NOT EXISTS idx_media_pending ON media_items(storage_id) WHERE indexed = 0;
             CREATE INDEX IF NOT EXISTS idx_media_unthumbed ON media_items(taken_at DESC) WHERE thumb_ready = 0;
             CREATE INDEX IF NOT EXISTS idx_media_location ON media_items(location_name) WHERE location_name IS NOT NULL;
             CREATE INDEX IF NOT EXISTS idx_media_text_score ON media_items(deleted, text_score);
             CREATE INDEX IF NOT EXISTS idx_media_color_buckets ON media_items(deleted, color_buckets);
             CREATE INDEX IF NOT EXISTS idx_media_size_head ON media_items(deleted, size_bytes, head_hash) WHERE size_bytes > 0;",
        )?;
        Ok(())
    }

    /// Insert new files and reset files whose content changed. Unchanged rows only come back to life
    /// if they had been marked missing.
    pub fn index_files(&self, storage_id: &str, files: &[FoundFile], now: i64) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        {
            const SAME: &str = "size_bytes = excluded.size_bytes AND modified_at = excluded.modified_at";
            let mut stmt = tx.prepare_cached(&format!(
                "INSERT INTO media_items (id, storage_id, rel_path, abs_path, file_name, media_type, format,
                    mime_type, size_bytes, taken_at, modified_at, created_at, category, indexed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11, ?12, 0)
                 ON CONFLICT(storage_id, rel_path) DO UPDATE SET
                    deleted = 0,
                    abs_path = excluded.abs_path,
                    indexed = CASE WHEN {SAME} THEN indexed ELSE 0 END,
                    thumb_ready = CASE WHEN {SAME} THEN thumb_ready ELSE 0 END,
                    thumb_attempts = CASE WHEN {SAME} THEN thumb_attempts ELSE 0 END,
                    faces_scanned = CASE WHEN {SAME} THEN faces_scanned ELSE 0 END,
                    pets_scanned = CASE WHEN {SAME} THEN pets_scanned ELSE 0 END,
                    semantic_scanned = CASE WHEN {SAME} THEN semantic_scanned ELSE 0 END,
                    sha256 = CASE WHEN {SAME} THEN sha256 END,
                    head_hash = CASE WHEN {SAME} THEN head_hash END,
                    dhash = CASE WHEN {SAME} THEN dhash END,
                    exif_json = CASE WHEN {SAME} THEN exif_json END,
                    live_checked = CASE WHEN {SAME} THEN live_checked ELSE 0 END,
                    text_score = CASE WHEN {SAME} THEN text_score END,
                    color_palette = CASE WHEN {SAME} THEN color_palette END,
                    color_buckets = CASE WHEN {SAME} THEN color_buckets END,
                    category = CASE WHEN {SAME} THEN category ELSE excluded.category END,
                    size_bytes = excluded.size_bytes,
                    modified_at = excluded.modified_at"
            ))?;
            for f in files {
                let category = if f.media_type == "audio" {
                    ""
                } else {
                    classify_source(&f.rel_path, f.format, 0, 0, false)
                };
                stmt.execute(params![
                    f.id, storage_id, f.rel_path, f.abs_path, f.file_name, f.media_type, f.format,
                    f.mime_type, f.size_bytes, f.modified_at, now, category
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Next files of a storage whose metadata has not been read yet, in insertion order.
    pub fn list_pending_files(&self, storage_id: &str, after_rowid: i64, limit: i64) -> Result<Vec<PendingFile>> {
        self.pending_query(
            "m.indexed = 0 AND m.storage_id = ?1 AND m.rowid > ?2 ORDER BY m.rowid LIMIT ?3",
            params![storage_id, after_rowid, limit],
        )
    }

    pub fn count_pending_files(&self, storage_id: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM media_items WHERE indexed = 0 AND storage_id = ?1 AND deleted = 0",
            params![storage_id],
            |r| r.get(0),
        )?)
    }

    /// Newest items that still need a thumbnail, for one storage.
    pub fn list_thumb_work(&self, storage_id: &str, limit: i64) -> Result<Vec<PendingFile>> {
        self.pending_query(
            "m.thumb_ready = 0 AND m.media_type <> 'audio' AND m.storage_id = ?1 AND m.thumb_attempts < ?2 ORDER BY m.taken_at DESC LIMIT ?3",
            params![storage_id, MAX_THUMB_ATTEMPTS, limit],
        )
    }

    pub fn count_unthumbed(&self) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM media_items m JOIN storages s ON s.id = m.storage_id
             WHERE m.thumb_ready = 0 AND m.media_type <> 'audio' AND m.deleted = 0 AND m.thumb_attempts < ?1 AND s.kind <> 'r2'",
            params![MAX_THUMB_ATTEMPTS],
            |r| r.get(0),
        )?)
    }

    fn pending_query(&self, tail: &str, args: &[&dyn rusqlite::ToSql]) -> Result<Vec<PendingFile>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT m.rowid, m.id, m.rel_path, m.abs_path, m.media_type, m.format, m.size_bytes,
                    m.width, m.height, m.modified_at, COALESCE(m.category, ''),
                    (m.sha256 IS NOT NULL AND m.sha256 <> '')
             FROM media_items m WHERE m.deleted = 0 AND {tail}"
        ))?;
        let rows = stmt.query_map(args, |r| {
            Ok(PendingFile {
                rowid: r.get(0)?,
                id: r.get(1)?,
                rel_path: r.get(2)?,
                abs_path: r.get(3)?,
                media_type: r.get(4)?,
                format: r.get(5)?,
                size_bytes: r.get(6)?,
                width: r.get(7)?,
                height: r.get(8)?,
                modified_at: r.get(9)?,
                category: r.get(10)?,
                has_sha256: r.get::<_, i32>(11)? != 0,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Items in a storage that still need at least one of the requested AI models (newest first).
    pub fn list_unified_ai_work(
        &self,
        storage_id: &str,
        before: (i64, i64),
        limit: i64,
        want_faces: bool,
        want_pets: bool,
        want_semantic: bool,
    ) -> Result<Vec<(i64, UnifiedAiWork)>> {
        if !want_faces && !want_pets && !want_semantic {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare_cached(
            "SELECT m.taken_at, m.rowid, m.id, m.abs_path, m.format, m.media_type = 'video',
                    m.width, m.height,
                    (?5 = 1 AND m.faces_scanned = 0) AS need_faces,
                    (?6 = 1 AND m.pets_scanned = 0 AND COALESCE(m.category, '') NOT IN ('screenshot', 'chat_screenshot')) AS need_pets,
                    (?7 = 1 AND m.semantic_scanned = 0) AS need_semantic,
                    (m.thumb_ready = 0) AS need_thumb
             FROM media_items m
             WHERE m.deleted = 0
               AND m.live_of IS NULL
               AND m.media_type <> 'audio'
               AND m.storage_id = ?1
               AND (m.taken_at, m.rowid) < (?2, ?3)
               AND (
                   (?5 = 1 AND m.faces_scanned = 0)
                   OR (?6 = 1 AND m.pets_scanned = 0 AND COALESCE(m.category, '') NOT IN ('screenshot', 'chat_screenshot'))
                   OR (?7 = 1 AND m.semantic_scanned = 0)
               )
             ORDER BY m.taken_at DESC, m.rowid DESC
             LIMIT ?4",
        )?;
        let rows = stmt.query_map(
            params![
                storage_id,
                before.0,
                before.1,
                limit,
                i32::from(want_faces),
                i32::from(want_pets),
                i32::from(want_semantic),
            ],
            |r| {
                let work = UnifiedAiWork {
                    rowid: r.get(1)?,
                    media_id: r.get(2)?,
                    abs_path: r.get(3)?,
                    format: r.get(4)?,
                    is_video: r.get(5)?,
                    width: r.get(6)?,
                    height: r.get(7)?,
                    need_faces: r.get::<_, i32>(8)? != 0,
                    need_pets: r.get::<_, i32>(9)? != 0,
                    need_semantic: r.get::<_, i32>(10)? != 0,
                    need_thumb: r.get::<_, i32>(11)? != 0,
                };
                Ok((r.get(0)?, work))
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn pending_file(&self, id: &str) -> Result<Option<PendingFile>> {
        Ok(self.pending_query("m.id = ?1", params![id])?.pop())
    }

    pub fn apply_metadata(&self, updates: &[MetaUpdate]) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare_cached(
                "UPDATE media_items SET width = ?2, height = ?3, duration_ms = ?4, taken_at = ?5,
                    camera_make = ?6, camera_model = ?7, lens_model = ?8, iso = ?9, aperture = ?10,
                    shutter_speed = ?11, focal_length = ?12,
                    gps_lat = COALESCE(?13, gps_lat), gps_lon = COALESCE(?14, gps_lon),
                    location_name = COALESCE(?20, location_name),
                    video_codec = ?15, audio_codec = ?16, bitrate = ?17,
                    category = CASE WHEN category = 'chat_screenshot' AND ?18 = 'screenshot' THEN category ELSE ?18 END,
                    live = CASE WHEN ?19 THEN 2 WHEN live = 2 THEN 0 ELSE live END,
                    live_checked = 1,
                    head_hash = COALESCE(?21, head_hash),
                    sha256 = COALESCE(?22, sha256),
                    exif_json = COALESCE(?23, exif_json),
                    indexed = 1
                 WHERE id = ?1",
            )?;
            for u in updates {
                stmt.execute(params![
                    u.id, u.width, u.height, u.duration_ms, u.taken_at, u.camera_make, u.camera_model,
                    u.lens_model, u.iso, u.aperture, u.shutter_speed, u.focal_length, u.gps_lat, u.gps_lon,
                    u.video_codec, u.audio_codec, u.bitrate, u.category, u.embedded_clip, u.location_name,
                    u.head_hash, u.sha256, u.exif_json
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Record thumbnail results; returns how many screenshots turned out to be chat screenshots.
    pub fn apply_thumbs(&self, updates: &[ThumbUpdate]) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let mut chats = 0;
        for u in updates {
            if u.ok {
                tx.prepare_cached(
                    "UPDATE media_items SET thumb_ready = 1, dhash = COALESCE(?2, dhash),
                        text_score = COALESCE(?3, text_score),
                        color_palette = COALESCE(?4, color_palette),
                        color_buckets = COALESCE(?5, color_buckets),
                        sha256 = COALESCE(?6, sha256)
                     WHERE id = ?1",
                )?
                .execute(params![
                    u.id,
                    u.dhash,
                    u.text_score.map(i32::from),
                    u.color_palette,
                    u.color_buckets,
                    u.sha256,
                ])?;
            } else {
                tx.prepare_cached("UPDATE media_items SET thumb_attempts = thumb_attempts + 1 WHERE id = ?1")?
                    .execute(params![u.id])?;
            }
            if u.chat_confidence >= 2 {
                chats += tx
                    .prepare_cached(
                        "UPDATE media_items SET category = ?2
                         WHERE id = ?1
                           AND media_type = 'image'
                           AND camera_make IS NULL
                           AND camera_model IS NULL
                           AND (
                               category = ?3
                               OR (COALESCE(category, '') IN ('', ?4) AND width > 0 AND height * 100 >= width * 125)
                           )",
                    )?
                    .execute(params![u.id, CATEGORY_CHAT_SCREENSHOT, CATEGORY_SCREENSHOT, CATEGORY_CHAT_MEDIA])?;
            } else if u.chat_confidence == 1 {
                chats += tx
                    .prepare_cached(
                        "UPDATE media_items SET category = ?2
                         WHERE id = ?1 AND category = ?3 AND camera_make IS NULL AND camera_model IS NULL",
                    )?
                    .execute(params![u.id, CATEGORY_CHAT_SCREENSHOT, CATEGORY_SCREENSHOT])?;
            }
        }
        tx.commit()?;
        Ok(chats)
    }

    /// After the thumbnail cache is emptied, everything needs a thumbnail again.
    pub fn reset_thumbs(&self) -> Result<()> {
        self.conn.execute("UPDATE media_items SET thumb_ready = 0, thumb_attempts = 0", [])?;
        Ok(())
    }

    /// Clear previous thumbnail failure counts (e.g. right after installing FFmpeg so H.265/HEIC
    /// items that previously exceeded `MAX_THUMB_ATTEMPTS` get generated automatically).
    pub fn reset_failed_thumbs(&self) -> Result<usize> {
        Ok(self.conn.execute(
            "UPDATE media_items SET thumb_attempts = 0 WHERE thumb_ready = 0 AND thumb_attempts > 0 AND deleted = 0",
            [],
        )?)
    }

    pub fn set_sha256(&self, hashes: &[(String, String)]) -> Result<()> {
        if hashes.is_empty() {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        for (id, sha) in hashes {
            tx.prepare_cached("UPDATE media_items SET sha256 = ?2 WHERE id = ?1")?.execute(params![id, sha])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn set_head_hashes(&self, hashes: &[(String, String, Option<String>)]) -> Result<()> {
        if hashes.is_empty() {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        for (id, head, full_sha) in hashes {
            tx.prepare_cached(
                "UPDATE media_items SET head_hash = ?2, sha256 = COALESCE(?3, sha256) WHERE id = ?1",
            )?
            .execute(params![id, head, full_sha])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Active non-R2 files sharing `size_bytes` with at least one other active file that do not yet
    /// have a cached 64 KB `head_hash` (e.g. legacy rows created before single-pass prefix hashing).
    pub fn list_missing_head_hash_candidates(&self) -> Result<Vec<(String, String, i64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT m.id, m.abs_path, m.size_bytes
             FROM media_items m
             JOIN storages s ON s.id = m.storage_id
             WHERE m.deleted = 0
               AND m.live_of IS NULL
               AND s.kind <> 'r2'
               AND m.size_bytes > 0
               AND m.head_hash IS NULL
               AND m.sha256 IS NULL
               AND m.size_bytes IN (
                   SELECT size_bytes
                   FROM media_items
                   WHERE deleted = 0 AND live_of IS NULL AND size_bytes > 0
                   GROUP BY size_bytes
                   HAVING COUNT(*) > 1
               )",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Active non-R2 files sharing an identical `(size_bytes, head_hash)` with at least one other
    /// file in the library whose full `sha256` has not been stored yet.
    ///
    /// When `defer_unthumbed_standard_images` is true, standard images still queued for Stage 3
    /// thumbnail warm-up are skipped because warm-up will read them once into memory and compute
    /// `sha256` for free without an extra disk read.
    pub fn list_missing_sha256_candidates(&self, defer_unthumbed_standard_images: bool) -> Result<Vec<(String, String)>> {
        let defer_clause = if defer_unthumbed_standard_images {
            "AND NOT (m.media_type = 'image' AND m.format NOT IN ('heic', 'raw') AND m.thumb_ready = 0 AND m.thumb_attempts < ?1)"
        } else {
            ""
        };
        let sql = format!(
            "WITH dup_keys AS (
                 SELECT size_bytes, head_hash
                 FROM media_items
                 WHERE deleted = 0 AND live_of IS NULL AND size_bytes > 0 AND head_hash IS NOT NULL
                 GROUP BY size_bytes, head_hash
                 HAVING COUNT(*) > 1
             )
             SELECT m.id, m.abs_path
             FROM media_items m
             JOIN storages s ON s.id = m.storage_id
             JOIN dup_keys d ON d.size_bytes = m.size_bytes AND d.head_hash = m.head_hash
             WHERE m.deleted = 0
               AND m.live_of IS NULL
               AND s.kind <> 'r2'
               AND m.sha256 IS NULL
               {defer_clause}"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = if defer_unthumbed_standard_images {
            stmt.query_map(params![MAX_THUMB_ATTEMPTS], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?
        } else {
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?
        };
        Ok(rows)
    }

    /// Cached-thumbnail images whose `dhash` is still NULL (for zero-HDD-read backfill from SSD).
    pub fn list_missing_dhash_cached_images(&self, limit: i64) -> Result<Vec<ChatCandidate>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, abs_path, format, width, height
             FROM media_items
             WHERE deleted = 0 AND live_of IS NULL AND media_type = 'image'
               AND thumb_ready = 1 AND dhash IS NULL
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit], |r| {
            Ok(ChatCandidate {
                id: r.get(0)?,
                abs_path: r.get(1)?,
                format: r.get(2)?,
                width: r.get(3)?,
                height: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Cached full shooting EXIF JSON (`None` = not yet cached; `Some("")` = no EXIF in file).
    pub fn get_exif_json(&self, media_id: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row(
            "SELECT exif_json FROM media_items WHERE id = ?1",
            params![media_id],
            |r| r.get(0),
        )?)
    }

    pub fn set_exif_json(&self, media_id: &str, json: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE media_items SET exif_json = ?2 WHERE id = ?1",
            params![media_id, json],
        )?;
        Ok(())
    }

    /// Classify rows written before source categories existed. Returns the number updated.
    pub fn backfill_categories(&self) -> Result<usize> {
        let mut stmt = self.conn.prepare(
            "SELECT id, rel_path, format, width, height, camera_make IS NOT NULL OR camera_model IS NOT NULL
             FROM media_items WHERE category IS NULL",
        )?;
        let rows: Vec<(String, &'static str)> = stmt
            .query_map([], |r| {
                let (rel, format): (String, String) = (r.get(1)?, r.get(2)?);
                Ok((r.get(0)?, classify_source(&rel, &format, r.get(3)?, r.get(4)?, r.get(5)?)))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let tx = self.conn.unchecked_transaction()?;
        for (id, category) in &rows {
            tx.prepare_cached("UPDATE media_items SET category = ?2 WHERE id = ?1")?.execute(params![id, category])?;
        }
        tx.commit()?;
        Ok(rows.len())
    }

    /// Re-run path/format/dimension classification for all non-deleted items (e.g. after upgrading
    /// screenshot rules). Clears stale visual-only labels so the visual pass starts clean.
    pub fn reclassify_sources(&self) -> Result<usize> {
        let mut stmt = self.conn.prepare(
            "SELECT id, rel_path, format, width, height, camera_make IS NOT NULL OR camera_model IS NOT NULL
             FROM media_items WHERE deleted = 0",
        )?;
        let rows: Vec<(String, &'static str)> = stmt
            .query_map([], |r| {
                let (rel, format): (String, String) = (r.get(1)?, r.get(2)?);
                Ok((r.get(0)?, classify_source(&rel, &format, r.get(3)?, r.get(4)?, r.get(5)?)))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let tx = self.conn.unchecked_transaction()?;
        for (id, category) in &rows {
            tx.prepare_cached("UPDATE media_items SET category = ?2 WHERE id = ?1")?.execute(params![id, category])?;
        }
        tx.commit()?;
        Ok(rows.len())
    }

    /// Candidate cached-thumbnail images to check for chat-log layout and/or missing text density.
    pub fn list_chat_candidates(&self) -> Result<Vec<ChatCandidate>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, abs_path, format, width, height
             FROM media_items
             WHERE deleted = 0
               AND media_type = 'image'
               AND thumb_ready = 1
               AND (
                   text_score IS NULL
                   OR (
                       camera_make IS NULL
                       AND camera_model IS NULL
                       AND (
                           category = ?1
                           OR (COALESCE(category, '') IN ('', ?2) AND width > 0 AND height * 100 >= width * 125)
                       )
                   )
               )",
        )?;
        let rows = stmt.query_map(
            params![CATEGORY_SCREENSHOT, CATEGORY_CHAT_MEDIA],
            |r| {
                Ok(ChatCandidate {
                    id: r.get(0)?,
                    abs_path: r.get(1)?,
                    format: r.get(2)?,
                    width: r.get(3)?,
                    height: r.get(4)?,
                })
            },
        )?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn needs_category_upgrade(&self) -> bool {
        let current = self
            .get_settings()
            .ok()
            .and_then(|s| s.get("category_version").and_then(|v| v.as_u64()))
            .unwrap_or(0);
        current < u64::from(CLASSIFIER_VERSION)
    }

    pub fn mark_category_version(&self) -> Result<()> {
        self.set_setting("category_version", &serde_json::json!(CLASSIFIER_VERSION))
    }

    /// Cached-thumbnail images & videos (including screenshots / WeChat screenshots) whose color
    /// card has not been extracted yet.
    pub fn list_color_backfill_ids(&self, limit: i64) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT id FROM media_items
             WHERE deleted = 0 AND media_type IN ('image', 'video') AND thumb_ready = 1
               AND color_buckets IS NULL
             ORDER BY taken_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Persist extracted color palettes & bucket bitmasks in a single transaction.
    pub fn apply_colors(&self, updates: &[(String, String, i32)]) -> Result<usize> {
        if updates.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0usize;
        for (id, palette, buckets) in updates {
            changed += tx
                .prepare_cached(
                    "UPDATE media_items SET color_palette = ?2, color_buckets = ?3 WHERE id = ?1",
                )?
                .execute(params![id, palette, buckets])?;
        }
        tx.commit()?;
        Ok(changed)
    }

    /// Number of items per source category, for the filter menu.
    pub fn category_counts(&self, storage_id: Option<&str>) -> Result<HashMap<String, i64>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT category, COUNT(*) FROM media_items
             WHERE deleted = 0 AND category > '' AND (?1 IS NULL OR storage_id = ?1) GROUP BY category",
        )?;
        let rows = stmt.query_map(params![storage_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The whole (filtered) library as a JSON array of compact rows: only what the grid needs, so
    /// 100k+ items stay cheap to query, send and parse. Column order is mirrored in `src/lib/api.ts`.
    pub fn list_media_compact(&self, filter: &MediaFilter) -> Result<String> {
        const COLS: &str = "m.id, m.file_name, CASE m.media_type WHEN 'video' THEN 1 WHEN 'audio' THEN 2 ELSE 0 END, m.format, m.width, m.height, m.duration_ms,
            m.taken_at, m.size_bytes, m.is_favorite, m.compressed_path IS NOT NULL, m.compressed_size,
            m.original_cleaned, COALESCE(m.category, ''), m.rating, m.live, COALESCE(m.text_score, -1)";
        let (filter, rules) = self.resolve_album(filter)?;
        let (sql, values) = crate::media_query(COLS, &filter, rules.as_ref());
        let mut stmt = self.conn.prepare(&sql)?;
        let n = stmt.column_count();
        let mut rows = stmt.query(rusqlite::params_from_iter(values))?;
        let mut out = Vec::with_capacity(1 << 20);
        out.push(b'[');
        while let Some(r) = rows.next()? {
            if out.len() > 1 {
                out.push(b',');
            }
            out.push(b'[');
            for i in 0..n {
                if i > 0 {
                    out.push(b',');
                }
                match r.get_ref(i)? {
                    rusqlite::types::ValueRef::Integer(v) => serde_json::to_writer(&mut out, &v)?,
                    rusqlite::types::ValueRef::Text(t) => serde_json::to_writer(&mut out, &String::from_utf8_lossy(t))?,
                    _ => out.extend_from_slice(b"null"),
                }
            }
            out.push(b']');
        }
        out.push(b']');
        Ok(String::from_utf8(out).expect("serde_json writes UTF-8"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{NewStorage, StorageKind};

    fn found(i: usize, size: i64) -> FoundFile {
        FoundFile {
            id: format!("id{i}-{size}"),
            rel_path: format!("d/IMG_{i}.jpg"),
            abs_path: format!("/r/d/IMG_{i}.jpg"),
            file_name: format!("IMG_{i}.jpg"),
            media_type: "image",
            format: "jpeg",
            mime_type: "image/jpeg",
            size_bytes: size,
            modified_at: 1_000 + i as i64,
        }
    }

    fn store() -> (Store, String) {
        let s = Store::open_in_memory().unwrap();
        let st = s
            .add_storage(NewStorage {
                name: "n".into(),
                kind: StorageKind::Nas,
                root_path: "/r".into(),
                config: serde_json::json!({}),
            })
            .unwrap();
        (s, st.id)
    }

    #[test]
    fn staged_index_resumes_and_resets_only_changed_files() {
        let (s, sid) = store();
        s.index_files(&sid, &[found(1, 10), found(2, 10)], 1).unwrap();
        assert_eq!(s.count_pending_files(&sid).unwrap(), 2);
        assert_eq!(s.list_media(&MediaFilter::default()).unwrap().len(), 2, "listed before metadata is read");

        s.apply_metadata(&[MetaUpdate { id: "id1-10".into(), width: 4, height: 3, taken_at: 5, ..Default::default() }])
            .unwrap();
        assert_eq!(s.list_pending_files(&sid, 0, 10).unwrap().len(), 1, "a restart only sees what is left");

        let thumb = |ok| ThumbUpdate { id: "id1-10".into(), ok, dhash: Some("ff".into()), sha256: Some("abc".into()), chat_confidence: 0, text_score: Some(10), color_palette: Some("#1e88e5,#ffffff".into()), color_buckets: Some((1 << 5) | (1 << 9)) };
        s.apply_thumbs(&[thumb(true)]).unwrap();
        s.set_favorite(&["id1-10".into()], true).unwrap();
        s.set_rating(&["id1-10".into()], 4).unwrap();

        s.index_files(&sid, &[found(1, 10)], 2).unwrap();
        let same = s.get_media("id1-10").unwrap();
        assert!(same.thumb_ready && same.dhash.is_some() && same.taken_at == 5);

        s.index_files(&sid, &[found(1, 99)], 3).unwrap();
        let changed = s.get_media("id1-10").unwrap();
        assert!(!changed.thumb_ready && changed.dhash.is_none() && changed.size_bytes == 99);
        assert!(changed.is_favorite && changed.rating == 4, "user data survives an edit");
    }

    #[test]
    fn raw_files_from_before_the_built_in_reader_are_read_once_more() {
        let (s, sid) = store();
        let raw = FoundFile { format: "raw", ..found(2, 10) };
        s.index_files(&sid, &[found(1, 10), raw], 1).unwrap();
        let read = |id: &str| MetaUpdate { id: id.into(), taken_at: 5, ..Default::default() };
        let failed = ThumbUpdate { id: "id2-10".into(), ok: false, ..Default::default() };
        s.apply_metadata(&[read("id1-10"), read("id2-10")]).unwrap();
        for _ in 0..MAX_THUMB_ATTEMPTS {
            let _ = s.apply_thumbs(std::slice::from_ref(&failed)).unwrap();
        }
        s.migrate_index_columns().unwrap();
        assert_eq!(s.count_pending_files(&sid).unwrap(), 0, "nothing to do for a library of this version");

        s.conn.execute_batch("PRAGMA user_version = 0").unwrap();
        s.migrate_index_columns().unwrap();
        let pending = s.list_pending_files(&sid, 0, 10).unwrap();
        assert_eq!(pending.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(), ["id2-10"]);
        assert!(s.list_thumb_work(&sid, 10).unwrap().iter().any(|f| f.id == "id2-10"));
    }

    #[test]
    fn broken_thumbnails_are_not_retried_forever() {
        let (s, sid) = store();
        s.index_files(&sid, &[found(1, 10)], 1).unwrap();
        for _ in 0..MAX_THUMB_ATTEMPTS {
            assert_eq!(s.list_thumb_work(&sid, 10).unwrap().len(), 1);
            s.apply_thumbs(&[ThumbUpdate { id: "id1-10".into(), ok: false, ..Default::default() }])
                .unwrap();
        }
        assert!(s.list_thumb_work(&sid, 10).unwrap().is_empty());
        assert_eq!(s.count_unthumbed().unwrap(), 0);
        s.reset_thumbs().unwrap();
        assert_eq!(s.count_unthumbed().unwrap(), 1);
    }

    #[test]
    fn failed_video_thumbs_reset_for_ffmpeg_retry_without_touching_ready_items() {
        let (s, sid) = store();
        let vid = FoundFile { media_type: "video", format: "mp4", mime_type: "video/mp4", ..found(2, 10) };
        s.index_files(&sid, &[found(1, 10), vid], 1).unwrap();
        // Image succeeds; H.265 video fails MAX_THUMB_ATTEMPTS times before FFmpeg is installed.
        s.apply_thumbs(&[ThumbUpdate { id: "id1-10".into(), ok: true, ..Default::default() }]).unwrap();
        for _ in 0..MAX_THUMB_ATTEMPTS {
            s.apply_thumbs(&[ThumbUpdate { id: "id2-10".into(), ok: false, ..Default::default() }]).unwrap();
        }
        assert_eq!(s.count_unthumbed().unwrap(), 0);

        // Installing FFmpeg calls reset_failed_thumbs: only failed items re-enter the warm queue.
        let reset = s.reset_failed_thumbs().unwrap();
        assert_eq!(reset, 1);
        assert_eq!(s.count_unthumbed().unwrap(), 1);
        assert!(s.get_media("id1-10").unwrap().thumb_ready, "already-ready thumbnails stay ready");

        // Upgrading from user_version = 1 also retries previously failed video thumbnails once.
        for _ in 0..MAX_THUMB_ATTEMPTS {
            s.apply_thumbs(&[ThumbUpdate { id: "id2-10".into(), ok: false, ..Default::default() }]).unwrap();
        }
        assert_eq!(s.count_unthumbed().unwrap(), 0);
        s.conn.execute_batch("PRAGMA user_version = 1").unwrap();
        s.migrate_index_columns().unwrap();
        assert_eq!(s.count_unthumbed().unwrap(), 1);
    }

    #[test]
    fn filters_by_star_rating() {
        let (s, sid) = store();
        s.index_files(&sid, &[found(1, 10), found(2, 10), found(3, 10)], 1).unwrap();
        s.set_rating(&["id1-10".into()], 5).unwrap();
        s.set_rating(&["id2-10".into()], 2).unwrap();
        s.set_rating(&["id3-10".into()], 99).unwrap();
        let rows = |min| {
            let f = MediaFilter { min_rating: Some(min), ..Default::default() };
            serde_json::from_str::<Vec<Vec<serde_json::Value>>>(&s.list_media_compact(&f).unwrap()).unwrap()
        };
        assert_eq!((rows(0).len(), rows(2).len(), rows(3).len()), (3, 3, 2));
        assert!(rows(5).iter().all(|r| r[14] == 5), "out-of-range ratings are clamped, rating is column 14");
        s.set_rating(&["id1-10".into()], 0).unwrap();
        assert_eq!(rows(5).len(), 1);
    }

    #[test]
    fn filters_by_source_and_size() {
        let (s, sid) = store();
        let mut shot = found(1, 10);
        shot.rel_path = "Screenshots/Screenshot_1_com.tencent.mm.jpg".into();
        let mut plain = found(2, 5_000_000);
        plain.rel_path = "Screenshots/Screenshot_2.jpg".into();
        s.index_files(&sid, &[shot, plain, found(3, 10)], 1).unwrap();
        let count = |category: &str, min_size: Option<i64>| {
            let f = MediaFilter { category: Some(category.into()), min_size, ..Default::default() };
            let rows: Vec<serde_json::Value> = serde_json::from_str(&s.list_media_compact(&f).unwrap()).unwrap();
            rows.len()
        };
        assert_eq!(count("chat_screenshot", None), 1);
        assert_eq!(count("screenshot", None), 2, "all screenshots include chat screenshots");
        assert_eq!(count("screenshot", Some(1_000_000)), 1);
        assert_eq!(count("all", None), 3);
    }

    #[test]
    fn chat_confidence_promotes_safely_without_touching_camera_photos() {
        let (s, sid) = store();
        let mut shot = found(1, 10);
        shot.rel_path = "Screenshots/Screenshot_1.png".into();
        let mut saved = found(2, 10);
        saved.rel_path = "WeiXin/mmexport123.jpg".into();
        let mut renamed = found(3, 10);
        renamed.rel_path = "Archive/003.jpg".into();
        let mut camera = found(4, 10);
        camera.rel_path = "DCIM/IMG_004.jpg".into();
        let mut landscape = found(5, 10);
        landscape.rel_path = "Archive/005.jpg".into();
        s.index_files(&sid, &[shot, saved, renamed, camera, landscape], 1).unwrap();
        s.apply_metadata(&[
            MetaUpdate { id: "id1-10".into(), width: 1170, height: 2532, taken_at: 1, category: CATEGORY_SCREENSHOT.into(), ..Default::default() },
            MetaUpdate { id: "id2-10".into(), width: 1080, height: 2340, taken_at: 2, category: CATEGORY_CHAT_MEDIA.into(), ..Default::default() },
            MetaUpdate { id: "id3-10".into(), width: 1080, height: 2340, taken_at: 3, category: "".into(), ..Default::default() },
            MetaUpdate { id: "id4-10".into(), width: 1080, height: 2340, taken_at: 4, camera_make: Some("Apple".into()), category: "".into(), ..Default::default() },
            MetaUpdate { id: "id5-10".into(), width: 1920, height: 1080, taken_at: 5, category: "".into(), ..Default::default() },
        ]).unwrap();

        // Confidence 1 promotes only known screenshots, not chat_media or uncategorized.
        s.apply_thumbs(&[
            ThumbUpdate { id: "id1-10".into(), ok: true, chat_confidence: 1, text_score: Some(60), color_palette: Some("#95ec69,#ededed".into()), color_buckets: Some((1 << 3) | (1 << 9)), ..Default::default() },
            ThumbUpdate { id: "id2-10".into(), ok: true, chat_confidence: 1, text_score: Some(5), color_palette: Some("#e53935,#ffffff".into()), color_buckets: Some((1 << 0) | (1 << 9)), ..Default::default() },
            ThumbUpdate { id: "id3-10".into(), ok: true, chat_confidence: 1, text_score: Some(30), color_palette: Some("#1e88e5".into()), color_buckets: Some(1 << 5), ..Default::default() },
        ]).unwrap();
        let count_chat = || {
            let f = MediaFilter { category: Some(CATEGORY_CHAT_SCREENSHOT.into()), ..Default::default() };
            s.list_media(&f).unwrap().len()
        };
        assert_eq!(count_chat(), 1);

        // Confidence 2 promotes chat_media + vertical non-camera images, never camera or landscape.
        s.apply_thumbs(&[
            ThumbUpdate { id: "id2-10".into(), ok: true, chat_confidence: 2, text_score: Some(5), ..Default::default() },
            ThumbUpdate { id: "id3-10".into(), ok: true, chat_confidence: 2, text_score: Some(30), ..Default::default() },
            ThumbUpdate { id: "id4-10".into(), ok: true, chat_confidence: 2, text_score: Some(0), ..Default::default() },
            ThumbUpdate { id: "id5-10".into(), ok: true, chat_confidence: 2, text_score: Some(0), ..Default::default() },
        ]).unwrap();
        assert_eq!(count_chat(), 3);
        assert_eq!(s.list_chat_candidates().unwrap().len(), 0);
        assert!(s.needs_category_upgrade());
        s.mark_category_version().unwrap();
        assert!(!s.needs_category_upgrade());

        // Text-density filter & sort separate text-heavy screenshots from photo-like ones.
        let text_heavy = s.list_media(&MediaFilter {
            category: Some(CATEGORY_CHAT_SCREENSHOT.into()),
            min_text_score: Some(42),
            ..Default::default()
        }).unwrap();
        assert_eq!(text_heavy.len(), 1);
        assert_eq!(text_heavy[0].id, "id1-10");

        let no_text = s.list_media(&MediaFilter {
            category: Some(CATEGORY_CHAT_SCREENSHOT.into()),
            max_text_score: Some(12),
            ..Default::default()
        }).unwrap();
        assert_eq!(no_text.len(), 1);
        assert_eq!(no_text[0].id, "id2-10");

        // Color filter works on WeChat screenshots as well as regular photos, and preserves palette.
        let green_chats = s.list_media(&MediaFilter {
            category: Some(CATEGORY_CHAT_SCREENSHOT.into()),
            color: Some("green".into()),
            ..Default::default()
        }).unwrap();
        assert_eq!(green_chats.len(), 1);
        assert_eq!(green_chats[0].id, "id1-10");
        assert_eq!(green_chats[0].color_palette.as_deref(), Some("#95ec69,#ededed"));

        let red_and_white = s.list_media(&MediaFilter {
            color: Some("red,white".into()),
            ..Default::default()
        }).unwrap();
        assert_eq!(red_and_white.len(), 1);
        assert_eq!(red_and_white[0].id, "id2-10");

        let sorted: Vec<Vec<serde_json::Value>> = serde_json::from_str(
            &s.list_media_compact(&MediaFilter {
                category: Some(CATEGORY_CHAT_SCREENSHOT.into()),
                sort: Some("text_desc".into()),
                ..Default::default()
            }).unwrap(),
        ).unwrap();
        assert_eq!(
            sorted.iter().map(|r| r[0].as_str().unwrap()).collect::<Vec<_>>(),
            ["id1-10", "id3-10", "id2-10"]
        );
        assert_eq!(sorted[0][16], 60);

        // Unified AI work returns items needing any enabled model in one query.
        let unified = s.list_unified_ai_work(&sid, (i64::MAX, i64::MAX), 10, true, true, true).unwrap();
        assert_eq!(unified.len(), 5);
        assert!(unified.iter().any(|(_, w)| w.media_id == "id1-10" && w.need_faces && !w.need_pets && w.need_semantic));
        assert!(unified.iter().any(|(_, w)| w.media_id == "id4-10" && w.need_faces && w.need_pets && w.need_semantic));
    }

    /// Not a benchmark, but guards against the grid query becoming quadratic or hugely wide.
    #[test]
    fn lists_a_hundred_thousand_items_quickly() {
        let (s, sid) = store();
        for chunk in (0..100_000).collect::<Vec<_>>().chunks(5_000) {
            s.index_files(&sid, &chunk.iter().map(|i| found(*i, 10)).collect::<Vec<_>>(), 1).unwrap();
        }
        let t = std::time::Instant::now();
        let json = s.list_media_compact(&MediaFilter::default()).unwrap();
        println!("100k compact rows: {} KB in {:?}", json.len() / 1024, t.elapsed());
        assert_eq!(json.matches("IMG_").count(), 100_000);
        assert!(json.len() < 20 * 1024 * 1024);
        assert!(t.elapsed().as_secs() < 5);
    }
}
