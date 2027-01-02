mod backup;
mod browse;
mod classify;
mod folder_data;
mod index;
mod live;
pub mod models;
mod pets;
mod semantic;
mod tags;
mod transcripts;
mod trash;
mod vlogs;

use std::collections::{HashMap, HashSet};
use std::path::Path;

use chrono::Utc;
pub use backup::{BackupInfo, read_backup_info, snapshot_for_migration, write_backup};
pub use browse::PeriodCount;
pub use classify::*;
pub use folder_data::{Merge, MergeReport, folder_data_digest, write_folder_data};
pub use index::*;
pub use live::{LIVE_CLIP, LIVE_EMBEDDED};
pub use models::*;
pub use pets::{NewSighting, Pet, PetWork, Position, Sighting, SpeciesCount};
pub use tags::{Facets, NameCount};
pub use transcripts::{MediaTranscript, TranscriptCue};
pub use trash::{TrashItem, Trashed};
pub use vlogs::{Moment, VlogRow};
use rusqlite::{Connection, OptionalExtension, params};
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    InvalidBackup(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("album name already exists: {0}")]
    DuplicateAlbumName(String),
    #[error("invalid input: {0}")]
    InvalidInput(String),
}

pub type Result<T> = std::result::Result<T, StoreError>;

impl StoreError {
    pub fn is_newer_version(&self) -> bool {
        matches!(self, Self::InvalidBackup(reason) if reason.contains("newer version"))
    }

    /// The database file itself is broken, as opposed to busy, locked or out of reach.
    pub fn is_damaged_file(&self) -> bool {
        use rusqlite::ErrorCode::{DatabaseCorrupt, NotADatabase};
        matches!(self, Self::Sqlite(e) if matches!(e.sqlite_error_code(), Some(DatabaseCorrupt | NotADatabase)))
    }
}

/// Jobs of different lanes run side by side.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lane {
    Files,
    Vlogs,
    Others,
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        if let Some(parent) = path.as_ref().parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(path)?;
        // The app keeps one writer and one reader connection open.
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "cache_size", -32000)?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<()> {
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS storages (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'reference',
                root_path TEXT NOT NULL,
                config_json TEXT NOT NULL DEFAULT '{}',
                enabled INTEGER NOT NULL DEFAULT 1,
                last_scanned_at INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS media_items (
                id TEXT PRIMARY KEY,
                storage_id TEXT NOT NULL REFERENCES storages(id) ON DELETE CASCADE,
                rel_path TEXT NOT NULL,
                abs_path TEXT NOT NULL,
                file_name TEXT NOT NULL,
                media_type TEXT NOT NULL,
                format TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER,
                taken_at INTEGER NOT NULL,
                modified_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                camera_make TEXT,
                camera_model TEXT,
                lens_model TEXT,
                iso INTEGER,
                aperture TEXT,
                shutter_speed TEXT,
                focal_length TEXT,
                gps_lat REAL,
                gps_lon REAL,
                video_codec TEXT,
                audio_codec TEXT,
                bitrate INTEGER,
                sha256 TEXT,
                dhash TEXT,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                rating INTEGER NOT NULL DEFAULT 0,
                thumb_ready INTEGER NOT NULL DEFAULT 0,
                faces_scanned INTEGER NOT NULL DEFAULT 0,
                compressed_path TEXT,
                compressed_size INTEGER,
                original_cleaned INTEGER NOT NULL DEFAULT 0,
                deleted INTEGER NOT NULL DEFAULT 0,
                UNIQUE(storage_id, rel_path)
            );

            CREATE INDEX IF NOT EXISTS idx_media_taken ON media_items(deleted, taken_at DESC);
            CREATE INDEX IF NOT EXISTS idx_media_storage ON media_items(storage_id, deleted);
            CREATE INDEX IF NOT EXISTS idx_media_sha256 ON media_items(sha256);
            CREATE INDEX IF NOT EXISTS idx_media_dhash ON media_items(dhash);
            CREATE INDEX IF NOT EXISTS idx_media_fav ON media_items(deleted, is_favorite);
            CREATE INDEX IF NOT EXISTS idx_media_type ON media_items(deleted, media_type);
            CREATE INDEX IF NOT EXISTS idx_media_faces_scanned ON media_items(deleted, media_type, faces_scanned);
            CREATE INDEX IF NOT EXISTS idx_media_gps ON media_items(deleted, gps_lat, gps_lon);

            CREATE TABLE IF NOT EXISTS albums (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                cover_media_id TEXT REFERENCES media_items(id) ON DELETE SET NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS album_media (
                album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
                media_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
                added_at INTEGER NOT NULL,
                PRIMARY KEY (album_id, media_id)
            );

            CREATE TABLE IF NOT EXISTS persons (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                cover_face_id TEXT,
                is_hidden INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS faces (
                id TEXT PRIMARY KEY,
                media_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
                person_id TEXT REFERENCES persons(id) ON DELETE SET NULL,
                bbox_x REAL NOT NULL,
                bbox_y REAL NOT NULL,
                bbox_w REAL NOT NULL,
                bbox_h REAL NOT NULL,
                confidence REAL NOT NULL,
                embedding BLOB NOT NULL,
                crop_path TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_faces_media ON faces(media_id);
            CREATE INDEX IF NOT EXISTS idx_faces_person ON faces(person_id);

            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                status TEXT NOT NULL,
                media_id TEXT REFERENCES media_items(id) ON DELETE SET NULL,
                storage_id TEXT,
                target_storage_id TEXT,
                params_json TEXT NOT NULL DEFAULT '{}',
                progress REAL NOT NULL DEFAULT 0,
                input_bytes INTEGER NOT NULL DEFAULT 0,
                output_bytes INTEGER NOT NULL DEFAULT 0,
                output_path TEXT,
                original_retained INTEGER NOT NULL DEFAULT 1,
                retries INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at DESC);

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );

            DELETE FROM storages WHERE kind = 'r2';
            UPDATE media_items SET compressed_path = NULL, compressed_size = NULL WHERE compressed_path = '';
            "#,
        )?;
        self.migrate_tags()?;
        self.migrate_pets()?;
        self.migrate_index_columns()?;
        self.migrate_vlogs()?;
        self.migrate_person_groups()?;
        self.migrate_semantic()?;
        self.migrate_transcripts()?;
        self.migrate_folder_data()
    }

    fn migrate_person_groups(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS person_groups (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                collapsed INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
             );",
        )?;
        let mut stmt = self.conn.prepare("SELECT name FROM pragma_table_info('persons')")?;
        let cols: HashSet<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        if !cols.contains("group_id") {
            self.conn.execute(
                "ALTER TABLE persons ADD COLUMN group_id TEXT REFERENCES person_groups(id) ON DELETE SET NULL",
                [],
            )?;
        }
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_persons_group ON persons(group_id)",
            [],
        )?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Storages
    // -----------------------------------------------------------------------

    pub fn add_storage(&self, input: NewStorage) -> Result<StorageLocation> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let cfg = serde_json::to_string(&input.config)?;
        self.conn.execute(
            "INSERT INTO storages (id, name, kind, mode, root_path, config_json, enabled, created_at)
             VALUES (?1, ?2, ?3, 'reference', ?4, ?5, 1, ?6)",
            params![id, input.name, input.kind.as_str(), input.root_path, cfg, now],
        )?;
        self.get_storage(&id)
    }

    pub fn get_storage(&self, id: &str) -> Result<StorageLocation> {
        self.conn
            .query_row(
                r#"
                SELECT s.id, s.name, s.kind, s.mode, s.root_path, s.config_json,
                       s.enabled, s.last_scanned_at, s.created_at,
                       COUNT(m.id) - COUNT(m.live_of) AS item_count,
                       COALESCE(SUM(m.size_bytes), 0) AS total_bytes
                FROM storages s
                LEFT JOIN media_items m ON m.storage_id = s.id AND m.deleted = 0
                WHERE s.id = ?1
                GROUP BY s.id
                "#,
                params![id],
                row_to_storage,
            )
            .optional()?
            .ok_or_else(|| StoreError::NotFound(format!("storage {id}")))
    }

    pub fn list_storages(&self) -> Result<Vec<StorageLocation>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT s.id, s.name, s.kind, s.mode, s.root_path, s.config_json,
                   s.enabled, s.last_scanned_at, s.created_at,
                   COUNT(m.id) - COUNT(m.live_of) AS item_count,
                   COALESCE(SUM(m.size_bytes), 0) AS total_bytes
            FROM storages s
            LEFT JOIN media_items m ON m.storage_id = s.id AND m.deleted = 0
            GROUP BY s.id
            ORDER BY s.created_at ASC
            "#,
        )?;
        let rows = stmt.query_map([], row_to_storage)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn update_storage_scanned(&self, id: &str) -> Result<()> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE storages SET last_scanned_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
        Ok(())
    }

    pub fn rename_storage(&self, id: &str, name: &str) -> Result<StorageLocation> {
        let updated = self.conn.execute(
            "UPDATE storages SET name = ?1 WHERE id = ?2",
            params![name, id],
        )?;
        if updated == 0 {
            return Err(StoreError::NotFound(format!("storage {id}")));
        }
        self.get_storage(id)
    }

    pub fn remove_storage(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM storages WHERE id = ?1", params![id])?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Media Items
    // -----------------------------------------------------------------------

    pub fn upsert_media(&self, item: &MediaItem) -> Result<String> {
        let existing: Option<(String, i64, i64)> = self
            .conn
            .query_row(
                "SELECT id, size_bytes, modified_at FROM media_items WHERE storage_id = ?1 AND rel_path = ?2",
                params![item.storage_id, item.rel_path],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        if let Some((existing_id, old_size, old_mtime)) = existing {
            if old_size == item.size_bytes && old_mtime == item.modified_at {
                // Ensure not marked deleted if re-discovered
                self.conn.execute(
                    "UPDATE media_items SET deleted = 0, abs_path = ?1 WHERE id = ?2",
                    params![item.abs_path, existing_id],
                )?;
                return Ok(existing_id);
            }
            self.conn.execute(
                r#"
                UPDATE media_items SET
                    abs_path = ?1, file_name = ?2, media_type = ?3, format = ?4, mime_type = ?5,
                    size_bytes = ?6, width = ?7, height = ?8, duration_ms = ?9,
                    taken_at = ?10, modified_at = ?11,
                    camera_make = ?12, camera_model = ?13, lens_model = ?14,
                    iso = ?15, aperture = ?16, shutter_speed = ?17, focal_length = ?18,
                    gps_lat = ?19, gps_lon = ?20,
                    video_codec = ?21, audio_codec = ?22, bitrate = ?23,
                    sha256 = COALESCE(?24, sha256), dhash = COALESCE(?25, dhash),
                    deleted = 0
                WHERE id = ?26
                "#,
                params![
                    item.abs_path,
                    item.file_name,
                    item.media_type,
                    item.format,
                    item.mime_type,
                    item.size_bytes,
                    item.width,
                    item.height,
                    item.duration_ms,
                    item.taken_at,
                    item.modified_at,
                    item.camera_make,
                    item.camera_model,
                    item.lens_model,
                    item.iso,
                    item.aperture,
                    item.shutter_speed,
                    item.focal_length,
                    item.gps_lat,
                    item.gps_lon,
                    item.video_codec,
                    item.audio_codec,
                    item.bitrate,
                    item.sha256,
                    item.dhash,
                    existing_id,
                ],
            )?;
            return Ok(existing_id);
        }

        self.conn.execute(
            r#"
            INSERT INTO media_items (
                id, storage_id, rel_path, abs_path, file_name, media_type, format, mime_type,
                size_bytes, width, height, duration_ms, taken_at, modified_at, created_at,
                camera_make, camera_model, lens_model, iso, aperture, shutter_speed, focal_length,
                gps_lat, gps_lon, video_codec, audio_codec, bitrate, sha256, dhash,
                is_favorite, rating, thumb_ready, faces_scanned
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                ?16, ?17, ?18, ?19, ?20, ?21, ?22,
                ?23, ?24, ?25, ?26, ?27, ?28, ?29,
                ?30, ?31, ?32, ?33
            )
            "#,
            params![
                item.id,
                item.storage_id,
                item.rel_path,
                item.abs_path,
                item.file_name,
                item.media_type,
                item.format,
                item.mime_type,
                item.size_bytes,
                item.width,
                item.height,
                item.duration_ms,
                item.taken_at,
                item.modified_at,
                item.created_at,
                item.camera_make,
                item.camera_model,
                item.lens_model,
                item.iso,
                item.aperture,
                item.shutter_speed,
                item.focal_length,
                item.gps_lat,
                item.gps_lon,
                item.video_codec,
                item.audio_codec,
                item.bitrate,
                item.sha256,
                item.dhash,
                item.is_favorite as i32,
                item.rating,
                item.thumb_ready as i32,
                item.faces_scanned as i32,
            ],
        )?;
        Ok(item.id.clone())
    }

    pub fn get_media(&self, id: &str) -> Result<MediaItem> {
        self.conn
            .query_row(
                &format!("SELECT {MEDIA_COLS} FROM media_items m WHERE m.id = ?1"),
                params![id],
                row_to_media,
            )
            .optional()?
            .ok_or_else(|| StoreError::NotFound(format!("media {id}")))
    }

    pub fn list_media(&self, filter: &MediaFilter) -> Result<Vec<MediaItem>> {
        let (filter, rules) = self.resolve_album(filter)?;
        let (sql, values) = media_query(MEDIA_COLS, &filter, rules.as_ref());
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), row_to_media)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn timeline_buckets(&self) -> Result<Vec<TimelineBucket>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT
                CAST(strftime('%Y', taken_at, 'unixepoch', 'localtime') AS INTEGER) AS y,
                CAST(strftime('%m', taken_at, 'unixepoch', 'localtime') AS INTEGER) AS m,
                COUNT(*) AS cnt
            FROM media_items
            WHERE deleted = 0
            GROUP BY y, m
            ORDER BY y DESC, m DESC
            "#,
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(TimelineBucket {
                year: r.get(0)?,
                month: r.get(1)?,
                count: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Return all geotagged media items with lightweight fields for fast Map View rendering.
    /// Excludes Null Island `(0, 0)` coordinates written by cameras/drones without a GPS lock.
    pub fn list_geo_points(&self, storage_id: Option<&str>) -> Result<Vec<GeoMediaPoint>> {
        let (sql, params_vec): (&str, Vec<rusqlite::types::Value>) = match storage_id {
            Some(sid) => (
                "SELECT id, file_name, media_type, taken_at, gps_lat, gps_lon, location_name, width, height, is_favorite
                 FROM media_items
                 WHERE deleted = 0 AND storage_id = ?1 AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
                   AND gps_lat BETWEEN -90.0 AND 90.0 AND gps_lon BETWEEN -180.0 AND 180.0
                   AND NOT (ABS(gps_lat) < 0.0001 AND ABS(gps_lon) < 0.0001)
                 ORDER BY taken_at DESC",
                vec![sid.to_string().into()],
            ),
            None => (
                "SELECT id, file_name, media_type, taken_at, gps_lat, gps_lon, location_name, width, height, is_favorite
                 FROM media_items
                 WHERE deleted = 0 AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL
                   AND gps_lat BETWEEN -90.0 AND 90.0 AND gps_lon BETWEEN -180.0 AND 180.0
                   AND NOT (ABS(gps_lat) < 0.0001 AND ABS(gps_lon) < 0.0001)
                 ORDER BY taken_at DESC",
                vec![],
            ),
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params_vec), |r| {
            Ok(GeoMediaPoint {
                id: r.get(0)?,
                file_name: r.get(1)?,
                media_type: r.get(2)?,
                taken_at: r.get(3)?,
                gps_lat: r.get(4)?,
                gps_lon: r.get(5)?,
                location_name: r.get(6)?,
                width: r.get(7)?,
                height: r.get(8)?,
                is_favorite: r.get::<_, i32>(9)? != 0,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn set_media_location(&self, ids: &[String], location_name: Option<&str>) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0;
        for id in ids {
            changed += tx.execute(
                "UPDATE media_items SET location_name = ?1 WHERE id = ?2",
                params![location_name, id],
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn list_media_missing_location(&self, limit: i64) -> Result<Vec<(String, f64, f64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, gps_lat, gps_lon FROM media_items
             WHERE deleted = 0 AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND location_name IS NULL
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Clear cached reverse-geocoded place names so a newer gazetteer can re-populate them accurately.
    pub fn reset_media_locations(&self) -> Result<usize> {
        let n = self.conn.execute(
            "UPDATE media_items SET location_name = NULL
             WHERE deleted = 0 AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL",
            [],
        )?;
        Ok(n)
    }

    pub fn apply_locations(&self, updates: &[(String, String)]) -> Result<usize> {
        if updates.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0;
        {
            let mut stmt = tx.prepare_cached("UPDATE media_items SET location_name = ?2 WHERE id = ?1")?;
            for (id, loc) in updates {
                changed += stmt.execute(params![id, loc])?;
            }
        }
        tx.commit()?;
        Ok(changed)
    }

    /// Batch-update capture timestamps (`taken_at`) and keep any paired Live Photo clips in sync.
    pub fn set_media_taken_at(&self, updates: &[(String, i64)]) -> Result<usize> {
        if updates.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0usize;
        {
            let mut stmt = tx.prepare_cached("UPDATE media_items SET taken_at = ?2 WHERE id = ?1")?;
            let mut clip_stmt = tx.prepare_cached("UPDATE media_items SET taken_at = ?2 WHERE live_of = ?1")?;
            for (id, ts) in updates {
                changed += stmt.execute(params![id, ts])?;
                let _ = clip_stmt.execute(params![id, ts]);
            }
        }
        tx.commit()?;
        for (id, _) in updates {
            let _ = self.note_taken_at(id);
        }
        Ok(changed)
    }

    /// Manually assign or update GPS coordinates for a media item (e.g. from Map View or Inspector).
    pub fn set_media_gps(&self, ids: &[String], lat: Option<f64>, lon: Option<f64>) -> Result<usize> {
        let mut changed = 0;
        for id in ids {
            changed += self.conn.execute(
                "UPDATE media_items SET gps_lat = ?1, gps_lon = ?2 WHERE id = ?3",
                params![lat, lon, id],
            )?;
            self.note_place(id)?;
        }
        Ok(changed)
    }

    /// Snapshot of existing (rel_path -> (id, size_bytes, modified_at, thumb_ready)) in a storage
    /// so incremental re-scans can skip unchanged files without re-reading them from HDD / NAS!
    pub fn storage_file_index(&self, storage_id: &str) -> Result<HashMap<String, (String, i64, i64, bool)>> {
        let mut stmt = self.conn.prepare(
            "SELECT rel_path, id, size_bytes, modified_at, thumb_ready FROM media_items WHERE storage_id = ?1 AND deleted = 0",
        )?;
        let mut map = HashMap::new();
        let rows = stmt.query_map(params![storage_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i32>(4)? != 0,
            ))
        })?;
        for row in rows {
            let (rel, id, size, mtime, thumb_ready) = row?;
            map.insert(rel, (id, size, mtime, thumb_ready));
        }
        Ok(map)
    }

    pub fn set_favorite(&self, ids: &[String], favorite: bool) -> Result<usize> {
        let mut changed = 0;
        for id in ids {
            changed += self.conn.execute(
                "UPDATE media_items SET is_favorite = ?1 WHERE id = ?2",
                params![favorite as i32, id],
            )?;
        }
        Ok(changed)
    }

    /// 0 clears the rating, 1-5 stars otherwise.
    pub fn set_rating(&self, ids: &[String], rating: i64) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0;
        {
            let mut stmt = tx.prepare_cached("UPDATE media_items SET rating = ?1 WHERE id = ?2")?;
            for id in ids {
                changed += stmt.execute(params![rating.clamp(0, 5), id])?;
            }
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn update_media_path(&self, id: &str, storage_id: &str, rel_path: &str, abs_path: &str, file_name: &str) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        // Clear any previously soft-deleted tombstone at the destination slot so UNIQUE(storage_id, rel_path) succeeds.
        tx.execute(
            "DELETE FROM media_items WHERE storage_id = ?1 AND rel_path = ?2 AND deleted = 1 AND id <> ?3",
            params![storage_id, rel_path, id],
        )?;
        tx.execute(
            "UPDATE media_items SET storage_id = ?1, rel_path = ?2, abs_path = ?3, file_name = ?4 WHERE id = ?5",
            params![storage_id, rel_path, abs_path, file_name, id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// The file of an item was replaced by an edited one. Everything read from the old one is stale.
    pub fn replace_file(&self, id: &str, file: &FoundFile, moved_pixels: bool) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE media_items SET rel_path = ?2, abs_path = ?3, file_name = ?4, format = ?5, mime_type = ?6,
                size_bytes = ?7, modified_at = ?8, indexed = 0, thumb_ready = 0, thumb_attempts = 0, sha256 = NULL,
                head_hash = NULL, dhash = NULL, exif_json = NULL, live_checked = 0, text_score = NULL,
                color_palette = NULL, color_buckets = NULL, edit_json = NULL,
                compressed_path = NULL, compressed_size = NULL, original_cleaned = 0
             WHERE id = ?1",
            params![id, file.rel_path, file.abs_path, file.file_name, file.format, file.mime_type, file.size_bytes, file.modified_at],
        )?;
        if moved_pixels {
            tx.execute("DELETE FROM faces WHERE media_id = ?1", params![id])?;
            tx.execute("DELETE FROM pet_sightings WHERE media_id = ?1", params![id])?;
            tx.execute("DELETE FROM media_embeddings WHERE media_id = ?1", params![id])?;
            tx.execute(
                "UPDATE media_items SET faces_scanned = 0, pets_scanned = 0, semantic_scanned = 0 WHERE id = ?1",
                params![id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_media_edit(&self, id: &str) -> Result<Option<String>> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT edit_json FROM media_items WHERE id = ?1",
                params![id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        Ok(raw.filter(|s| !s.trim().is_empty()))
    }

    pub fn set_media_edit(&self, id: &str, edit_json: Option<&str>) -> Result<()> {
        let clean = edit_json.map(str::trim).filter(|s| !s.is_empty());
        self.conn.execute(
            "UPDATE media_items SET edit_json = ?2 WHERE id = ?1",
            params![id, clean],
        )?;
        Ok(())
    }

    /// Give a copy the stars, heart, albums and tags of the original.
    pub fn copy_marks(&self, from: &str, to: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE media_items SET (is_favorite, rating) = (SELECT is_favorite, rating FROM media_items WHERE id = ?1)
             WHERE id = ?2",
            params![from, to],
        )?;
        for sql in [
            "INSERT OR IGNORE INTO album_media (album_id, media_id, added_at)
                SELECT album_id, ?2, added_at FROM album_media WHERE media_id = ?1",
            "INSERT OR IGNORE INTO media_tags (tag, media_id) SELECT tag, ?2 FROM media_tags WHERE media_id = ?1",
        ] {
            self.conn.execute(sql, params![from, to])?;
        }
        Ok(())
    }

    pub fn mark_media_compressed(&self, id: &str, compressed_path: &str, compressed_size: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE media_items SET compressed_path = ?1, compressed_size = ?2, original_cleaned = 0 WHERE id = ?3",
            params![compressed_path, compressed_size, id],
        )?;
        Ok(())
    }

    pub fn clear_media_compressed(&self, id: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE media_items SET compressed_path = NULL, compressed_size = NULL WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    pub fn mark_original_cleaned(
        &self,
        id: &str,
        new_abs_path: &str,
        new_rel_path: &str,
        new_file_name: &str,
        new_size: i64,
        new_modified_at: i64,
        new_format: &str,
        new_mime_type: &str,
    ) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM media_items WHERE storage_id = (SELECT storage_id FROM media_items WHERE id = ?1)
               AND rel_path = ?2 AND deleted = 1 AND id <> ?1",
            params![id, new_rel_path],
        )?;
        tx.execute(
            "UPDATE media_items SET abs_path = ?1, rel_path = ?2, file_name = ?3, size_bytes = ?4,
                modified_at = ?5, format = ?6, mime_type = ?7, sha256 = NULL, head_hash = NULL,
                original_cleaned = 1, compressed_path = NULL
             WHERE id = ?8",
            params![
                new_abs_path,
                new_rel_path,
                new_file_name,
                new_size,
                new_modified_at,
                new_format,
                new_mime_type,
                id,
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn mark_media_deleted(&self, ids: &[String]) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let mut count = 0;
        for id in ids {
            count += tx.execute("DELETE FROM media_items WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn prune_missing_in_storage(&self, storage_id: &str, seen_rel_paths: &std::collections::HashSet<String>) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, rel_path FROM media_items WHERE storage_id = ?1 AND deleted = 0",
        )?;
        let existing: Vec<(String, String)> = stmt
            .query_map(params![storage_id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut removed = Vec::new();
        let tx = self.conn.unchecked_transaction()?;
        for (id, rel) in existing {
            if !seen_rel_paths.contains(&rel) {
                tx.execute("UPDATE media_items SET deleted = 1 WHERE id = ?1", params![id])?;
                removed.push(id);
            }
        }
        tx.commit()?;
        Ok(removed)
    }

    /// Mark a single externally deleted file (or every file inside an externally deleted subfolder)
    /// as `deleted = 1` without rescanning the entire storage. Returns the pruned media IDs.
    pub fn prune_path_in_storage(&self, storage_id: &str, rel_path: &str) -> Result<Vec<String>> {
        let trimmed = rel_path.trim_matches('/');
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let escaped = trimmed
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let dir_prefix = format!("{escaped}/%");
        let sql = if cfg!(windows) {
            "SELECT id FROM media_items
             WHERE storage_id = ?1 AND deleted = 0
               AND (LOWER(rel_path) = LOWER(?2) OR LOWER(rel_path) LIKE LOWER(?3) ESCAPE '\\')"
        } else {
            "SELECT id FROM media_items
             WHERE storage_id = ?1 AND deleted = 0
               AND (rel_path = ?2 OR rel_path LIKE ?3 ESCAPE '\\')"
        };
        let ids: Vec<String> = {
            let mut stmt = self.conn.prepare(sql)?;
            stmt.query_map(params![storage_id, trimmed, dir_prefix], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        if ids.is_empty() {
            return Ok(ids);
        }
        let tx = self.conn.unchecked_transaction()?;
        for id in &ids {
            tx.execute("UPDATE media_items SET deleted = 1 WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        Ok(ids)
    }

    /// Soft-delete a single missing item discovered on access (e.g. deleted outside the app).
    pub fn mark_media_missing(&self, id: &str) -> Result<bool> {
        let n = self.conn.execute(
            "UPDATE media_items SET deleted = 1 WHERE id = ?1 AND deleted = 0",
            params![id],
        )?;
        Ok(n > 0)
    }

    /// Newest photos and videos of a storage nobody has looked at for faces, after the given ones.
    pub fn list_face_work(&self, storage_id: &str, before: (i64, i64), limit: i64) -> Result<Vec<(i64, PetWork)>> {
        self.work_query("faces_scanned = 0", storage_id, before, limit)
    }

    pub fn count_face_work(&self, storage_id: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM media_items WHERE deleted = 0 AND live_of IS NULL AND media_type <> 'audio' AND faces_scanned = 0 AND storage_id = ?1",
            params![storage_id],
            |r| r.get(0),
        )?)
    }

    /// The faces found in a photo or video. Those of people with a name, and those the user took a name
    /// away from, are kept instead of new ones in the same place. Returns how many were added.
    pub fn save_faces(&self, media_id: &str, found: &[NewFace]) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM faces WHERE media_id = ?1
                AND id NOT IN (SELECT a FROM edits WHERE kind = 'face')
                AND NOT EXISTS (SELECT 1 FROM persons p WHERE p.id = faces.person_id AND p.name NOT GLOB 'Person [0-9]*')",
            params![media_id],
        )?;
        let kept: Vec<(String, [f32; 4], Option<i64>)> = tx
            .prepare_cached("SELECT id, bbox_x, bbox_y, bbox_w, bbox_h, at_ms FROM faces WHERE media_id = ?1")?
            .query_map(params![media_id], |r| {
                Ok((r.get(0)?, [r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?], r.get(5)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut added = 0;
        for f in found {
            if let Some((kept_id, ..)) = kept
                .iter()
                .find(|(_, b, at)| *at == f.at_ms && pets::overlap(*b, f.bbox) >= 0.45)
            {
                // Upgrade kept (named / user-edited) face's embedding & box in place when rescanning
                // with an improved detector/alignment pipeline, without disturbing its person assignment.
                let blob = floats_to_bytes(&f.embedding);
                tx.execute(
                    "UPDATE faces SET bbox_x = ?1, bbox_y = ?2, bbox_w = ?3, bbox_h = ?4, confidence = ?5, embedding = ?6 WHERE id = ?7",
                    params![f.bbox[0], f.bbox[1], f.bbox[2], f.bbox[3], f.confidence, blob, kept_id],
                )?;
                continue;
            }
            self.insert_face(&f.id, media_id, None, f.bbox, f.confidence, &f.embedding, f.crop_path.as_deref(), f.at_ms)?;
            added += 1;
        }
        tx.execute("UPDATE media_items SET faces_scanned = 1 WHERE id = ?1", params![media_id])?;
        tx.commit()?;
        Ok(added)
    }

    /// Reset scan status for a full library re-recognition pass.
    /// Removes stale auto-named (`Person N`, ungrouped, non-hidden, unedited) faces so old unaligned
    /// clusters cannot pollute fresh aligned detections, while strictly preserving all user-named,
    /// grouped, excluded, and manually edited faces (whose embeddings upgrade in place during scan).
    pub fn reset_faces_scanned(&self) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM faces
             WHERE id NOT IN (SELECT a FROM edits WHERE kind = 'face')
               AND (
                   person_id IS NULL
                   OR EXISTS (
                       SELECT 1 FROM persons p
                       WHERE p.id = faces.person_id
                         AND p.name GLOB 'Person [0-9]*'
                         AND p.is_hidden = 0
                         AND p.group_id IS NULL
                   )
               )",
            [],
        )?;
        tx.execute(
            "DELETE FROM persons WHERE id NOT IN (SELECT DISTINCT person_id FROM faces WHERE person_id IS NOT NULL)",
            [],
        )?;
        tx.execute("UPDATE media_items SET faces_scanned = 0", [])?;
        tx.commit()?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Albums
    // -----------------------------------------------------------------------

    fn ensure_unique_album_name(&self, name: &str, exclude_id: Option<&str>) -> Result<String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(StoreError::InvalidInput("album name cannot be empty".into()));
        }
        let target = trimmed.to_lowercase();
        let mut stmt = self.conn.prepare("SELECT id, name FROM albums")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (id, existing) = row?;
            if exclude_id == Some(id.as_str()) {
                continue;
            }
            if existing.trim().to_lowercase() == target {
                return Err(StoreError::DuplicateAlbumName(trimmed.to_string()));
            }
        }
        Ok(trimmed.to_string())
    }

    pub fn create_album(&self, name: &str, description: &str) -> Result<Album> {
        let name = self.ensure_unique_album_name(name, None)?;
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        self.conn.execute(
            "INSERT INTO albums (id, name, description, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, name, description, now, now],
        )?;
        self.get_album(&id)
    }

    pub fn get_album(&self, id: &str) -> Result<Album> {
        let mut album = self
            .conn
            .query_row(
                r#"
                SELECT a.id, a.name, a.description,
                       COALESCE(a.cover_media_id, (
                           SELECT am2.media_id FROM album_media am2
                           JOIN media_items m2 ON m2.id = am2.media_id AND m2.deleted = 0
                           WHERE am2.album_id = a.id ORDER BY (m2.media_type = 'audio') ASC, am2.added_at DESC LIMIT 1
                       )) AS cover_id,
                       COUNT(m.id) - COUNT(m.live_of) AS item_count,
                       a.created_at, a.updated_at, a.rules
                FROM albums a
                LEFT JOIN album_media am ON am.album_id = a.id
                LEFT JOIN media_items m ON m.id = am.media_id AND m.deleted = 0
                WHERE a.id = ?1
                GROUP BY a.id
                "#,
                params![id],
                row_to_album,
            )
            .optional()?
            .ok_or_else(|| StoreError::NotFound(format!("album {id}")))?;
        self.fill_smart_album(&mut album)?;
        Ok(album)
    }

    pub fn list_albums(&self) -> Result<Vec<Album>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT a.id, a.name, a.description,
                   COALESCE(a.cover_media_id, (
                       SELECT am2.media_id FROM album_media am2
                       JOIN media_items m2 ON m2.id = am2.media_id AND m2.deleted = 0
                       WHERE am2.album_id = a.id ORDER BY (m2.media_type = 'audio') ASC, am2.added_at DESC LIMIT 1
                   )) AS cover_id,
                   COUNT(m.id) - COUNT(m.live_of) AS item_count,
                   a.created_at, a.updated_at, a.rules
            FROM albums a
            LEFT JOIN album_media am ON am.album_id = a.id
            LEFT JOIN media_items m ON m.id = am.media_id AND m.deleted = 0
            GROUP BY a.id
            ORDER BY a.updated_at DESC
            "#,
        )?;
        let rows = stmt.query_map([], row_to_album)?;
        let mut albums = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        for album in &mut albums {
            self.fill_smart_album(album)?;
        }
        Ok(albums)
    }

    pub fn rename_album(&self, id: &str, name: &str, description: Option<&str>) -> Result<Album> {
        let name = self.ensure_unique_album_name(name, Some(id))?;
        let now = Utc::now().timestamp();
        if let Some(desc) = description {
            self.conn.execute(
                "UPDATE albums SET name = ?1, description = ?2, updated_at = ?3 WHERE id = ?4",
                params![name, desc, now, id],
            )?;
        } else {
            self.conn.execute(
                "UPDATE albums SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![name, now, id],
            )?;
        }
        self.get_album(id)
    }

    pub fn delete_album(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM albums WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn add_to_album(&self, album_id: &str, media_ids: &[String]) -> Result<usize> {
        let now = Utc::now().timestamp();
        let mut added = 0;
        for mid in media_ids {
            added += self.conn.execute(
                "INSERT OR IGNORE INTO album_media (album_id, media_id, added_at) VALUES (?1, ?2, ?3)",
                params![album_id, mid, now],
            )?;
        }
        self.conn.execute(
            "UPDATE albums SET updated_at = ?1 WHERE id = ?2",
            params![now, album_id],
        )?;
        Ok(added)
    }

    pub fn remove_from_album(&self, album_id: &str, media_ids: &[String]) -> Result<usize> {
        let now = Utc::now().timestamp();
        let mut removed = 0;
        for mid in media_ids {
            removed += self.conn.execute(
                "DELETE FROM album_media WHERE album_id = ?1 AND media_id = ?2",
                params![album_id, mid],
            )?;
            self.conn.execute(
                "UPDATE albums SET cover_media_id = NULL WHERE id = ?1 AND cover_media_id = ?2",
                params![album_id, mid],
            )?;
        }
        self.conn.execute(
            "UPDATE albums SET updated_at = ?1 WHERE id = ?2",
            params![now, album_id],
        )?;
        Ok(removed)
    }

    pub fn set_album_cover(&self, album_id: &str, media_id: Option<&str>) -> Result<Album> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE albums SET cover_media_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![media_id, now, album_id],
        )?;
        self.get_album(album_id)
    }

    /// Return non-hidden people appearing in an album (works for both manual and smart albums),
    /// ordered by photo count inside that album.
    pub fn list_persons_in_album(&self, album_id: &str) -> Result<Vec<Person>> {
        let probe = MediaFilter {
            album_id: Some(album_id.to_string()),
            ..Default::default()
        };
        let (filter, rules) = self.resolve_album(&probe)?;
        let (id_sql, values) = media_query("m.id", &filter, rules.as_ref());
        let sql = format!(
            r#"
            SELECT p.id, p.name,
                   COALESCE(p.cover_face_id, (SELECT f2.id FROM faces f2 WHERE f2.person_id = p.id ORDER BY f2.confidence DESC LIMIT 1)) AS cover_id,
                   COUNT(f.id) AS face_count,
                   COUNT(DISTINCT f.media_id) AS media_count,
                   p.is_hidden, p.group_id, p.created_at, p.updated_at
            FROM faces f
            JOIN persons p ON p.id = f.person_id
            WHERE f.media_id IN ({id_sql})
              AND p.is_hidden = 0
            GROUP BY p.id
            HAVING media_count > 0
            ORDER BY media_count DESC, p.name ASC
            "#
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), row_to_person)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn albums_for_media(&self, media_id: &str) -> Result<Vec<Album>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT a.id, a.name, a.description, a.cover_media_id,
                   (SELECT COUNT(*) FROM album_media am2 WHERE am2.album_id = a.id) AS item_count,
                   a.created_at, a.updated_at, a.rules
            FROM albums a
            JOIN album_media am ON am.album_id = a.id
            WHERE am.media_id = ?1
            ORDER BY a.name ASC
            "#,
        )?;
        let rows = stmt.query_map(params![media_id], row_to_album)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    // -----------------------------------------------------------------------
    // Faces & Persons
    // -----------------------------------------------------------------------

    pub fn insert_face(
        &self,
        id: &str,
        media_id: &str,
        person_id: Option<&str>,
        bbox: [f32; 4],
        confidence: f32,
        embedding: &[f32],
        crop_path: Option<&str>,
        at_ms: Option<i64>,
    ) -> Result<()> {
        let now = Utc::now().timestamp();
        let blob = floats_to_bytes(embedding);
        self.conn.execute(
            r#"
            INSERT INTO faces (id, media_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h, confidence, embedding, crop_path, created_at, at_ms)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
            "#,
            params![
                id,
                media_id,
                person_id,
                bbox[0],
                bbox[1],
                bbox[2],
                bbox[3],
                confidence,
                blob,
                crop_path,
                now,
                at_ms
            ],
        )?;
        Ok(())
    }

    pub fn get_face_crop_path(&self, face_id: &str) -> Result<Option<String>> {
        let path: Option<Option<String>> = self
            .conn
            .query_row("SELECT crop_path FROM faces WHERE id = ?1", params![face_id], |r| r.get(0))
            .optional()?;
        Ok(path.flatten())
    }

    pub fn list_faces_for_media(&self, media_id: &str) -> Result<Vec<FaceDetection>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT f.id, f.media_id, f.person_id, p.name,
                   f.bbox_x, f.bbox_y, f.bbox_w, f.bbox_h, f.confidence, f.crop_path, f.created_at
            FROM faces f
            LEFT JOIN persons p ON p.id = f.person_id
            WHERE f.media_id = ?1
            ORDER BY f.bbox_x ASC
            "#,
        )?;
        let rows = stmt.query_map(params![media_id], |r| {
            Ok(FaceDetection {
                id: r.get(0)?,
                media_id: r.get(1)?,
                person_id: r.get(2)?,
                person_name: r.get(3)?,
                bbox_x: r.get(4)?,
                bbox_y: r.get(5)?,
                bbox_w: r.get(6)?,
                bbox_h: r.get(7)?,
                confidence: r.get(8)?,
                crop_path: r.get(9)?,
                created_at: r.get(10)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn list_all_face_embeddings(&self) -> Result<Vec<FaceEmbeddingRow>> {
        let mut stmt = self.conn.prepare(
            // Not those the user took out of a person: they would go straight back in.
            "SELECT f.id, f.media_id, f.person_id, f.embedding FROM faces f JOIN media_items m ON m.id = f.media_id AND m.deleted = 0
             WHERE f.person_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM edits e WHERE e.kind = 'face' AND e.a = f.id)",
        )?;
        let rows = stmt.query_map([], |r| {
            let blob: Vec<u8> = r.get(3)?;
            Ok(FaceEmbeddingRow {
                face_id: r.get(0)?,
                media_id: r.get(1)?,
                person_id: r.get(2)?,
                embedding: bytes_to_floats(&blob),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Count detected faces that have not yet been clustered into a person
    /// (excluding faces the user explicitly unassigned).
    pub fn count_unclustered_faces(&self) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM faces f JOIN media_items m ON m.id = f.media_id AND m.deleted = 0
             WHERE f.person_id IS NULL AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.kind = 'face' AND e.a = f.id)",
            [],
            |r| r.get(0),
        )?)
    }

    /// Apply a batch of clustering assignments in a single fast SQLite transaction so real-time
    /// incremental clustering during scanning never stalls browsing or duplicates `Person N` names.
    pub fn apply_face_clusters(
        &self,
        assignments: &[(String, Option<String>, Option<usize>)],
    ) -> Result<usize> {
        if assignments.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let now = Utc::now().timestamp();

        // Find the next unique "Person N" number across all existing persons.
        let mut next_num: usize = 1;
        {
            let mut stmt = tx.prepare("SELECT name FROM persons")?;
            let names = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut count = 0usize;
            for name in names.flatten() {
                count += 1;
                if let Some(rest) = name.strip_prefix("Person ") {
                    if let Ok(n) = rest.trim().parse::<usize>() {
                        next_num = next_num.max(n + 1);
                    }
                }
            }
            next_num = next_num.max(count + 1);
        }

        let mut new_person_ids: HashMap<usize, String> = HashMap::new();
        let mut assigned = 0usize;

        for (face_id, existing_pid, new_cluster_idx) in assignments {
            if let Some(pid) = existing_pid {
                let updated = tx.execute(
                    "UPDATE faces SET person_id = ?1
                     WHERE id = ?2
                       AND person_id IS NULL
                       AND EXISTS (SELECT 1 FROM persons WHERE id = ?1)
                       AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.kind = 'face' AND e.a = ?2)",
                    params![pid, face_id],
                )?;
                if updated > 0 {
                    tx.execute(
                        "UPDATE persons SET updated_at = ?1, cover_face_id = COALESCE(cover_face_id, ?2) WHERE id = ?3",
                        params![now, face_id, pid],
                    )?;
                    // The app only guessed who this is, so anything a person said elsewhere counts for more.
                    tx.execute(
                        "UPDATE edits SET at = 1 WHERE kind = 'face' AND a = ?1 AND b = ''",
                        params![face_id],
                    )?;
                    assigned += 1;
                }
            } else if let Some(cidx) = new_cluster_idx {
                let pid = if let Some(existing) = new_person_ids.get(cidx) {
                    existing.clone()
                } else {
                    let id = Uuid::new_v4().to_string();
                    let label = format!("Person {next_num}");
                    next_num += 1;
                    tx.execute(
                        "INSERT INTO persons (id, name, cover_face_id, is_hidden, created_at, updated_at)
                         VALUES (?1, ?2, ?3, 0, ?4, ?5)",
                        params![id, label, face_id, now, now],
                    )?;
                    new_person_ids.insert(*cidx, id.clone());
                    id
                };
                let updated = tx.execute(
                    "UPDATE faces SET person_id = ?1
                     WHERE id = ?2
                       AND person_id IS NULL
                       AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.kind = 'face' AND e.a = ?2)",
                    params![pid, face_id],
                )?;
                if updated > 0 {
                    tx.execute(
                        "UPDATE persons SET updated_at = ?1, cover_face_id = COALESCE(cover_face_id, ?2) WHERE id = ?3",
                        params![now, face_id, pid],
                    )?;
                    assigned += 1;
                }
            }
        }

        tx.execute(
            "DELETE FROM persons WHERE id NOT IN (SELECT DISTINCT person_id FROM faces WHERE person_id IS NOT NULL)",
            [],
        )?;
        tx.commit()?;
        Ok(assigned)
    }

    /// Atomically apply a full auto-face re-clustering plan in a single transaction.
    /// Only faces currently unassigned or belonging to ungrouped, non-hidden, auto-named (`Person N`)
    /// persons without manual `edits` may be reassigned; locked (named/grouped/hidden) persons are
    /// never modified as sources.
    pub fn apply_recluster_plan(
        &self,
        updates: &[(String, Option<String>, Option<usize>)],
    ) -> Result<usize> {
        if updates.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let now = Utc::now().timestamp();

        let mut next_num: usize = 1;
        {
            let mut stmt = tx.prepare("SELECT name FROM persons")?;
            let names = stmt.query_map([], |r| r.get::<_, String>(0))?;
            let mut count = 0usize;
            for name in names.flatten() {
                count += 1;
                if let Some(rest) = name.strip_prefix("Person ") {
                    if let Ok(n) = rest.trim().parse::<usize>() {
                        next_num = next_num.max(n + 1);
                    }
                }
            }
            next_num = next_num.max(count + 1);
        }

        let mut new_person_ids: HashMap<usize, String> = HashMap::new();
        let mut changed = 0usize;
        let mut touched_persons: HashSet<String> = HashSet::new();

        for (face_id, existing_pid, new_cluster_idx) in updates {
            let pid = if let Some(pid) = existing_pid {
                pid.clone()
            } else if let Some(cidx) = new_cluster_idx {
                if let Some(existing) = new_person_ids.get(cidx) {
                    existing.clone()
                } else {
                    let id = Uuid::new_v4().to_string();
                    let label = format!("Person {next_num}");
                    next_num += 1;
                    tx.execute(
                        "INSERT INTO persons (id, name, cover_face_id, is_hidden, created_at, updated_at)
                         VALUES (?1, ?2, ?3, 0, ?4, ?5)",
                        params![id, label, face_id, now, now],
                    )?;
                    new_person_ids.insert(*cidx, id.clone());
                    id
                }
            } else {
                continue;
            };

            let updated = tx.execute(
                "UPDATE faces SET person_id = ?1
                 WHERE id = ?2
                   AND (
                       person_id IS NULL
                       OR EXISTS (
                           SELECT 1 FROM persons p
                           WHERE p.id = faces.person_id
                             AND p.name GLOB 'Person [0-9]*'
                             AND p.is_hidden = 0
                             AND p.group_id IS NULL
                       )
                   )
                   AND EXISTS (SELECT 1 FROM persons WHERE id = ?1)
                   AND NOT EXISTS (SELECT 1 FROM edits e WHERE e.kind = 'face' AND e.a = ?2)",
                params![pid, face_id],
            )?;
            if updated > 0 {
                // Automatic assignment into a named person is a guess, not a user override.
                tx.execute(
                    "UPDATE edits SET at = 1 WHERE kind = 'face' AND a = ?1 AND b = ''",
                    params![face_id],
                )?;
                touched_persons.insert(pid);
                changed += 1;
            }
        }

        // Refresh cover_face_id for any person whose cover moved away or is missing.
        tx.execute(
            "UPDATE persons
             SET cover_face_id = (
                 SELECT f.id FROM faces f
                 WHERE f.person_id = persons.id
                 ORDER BY f.confidence DESC LIMIT 1
             ), updated_at = ?1
             WHERE cover_face_id IS NULL
                OR NOT EXISTS (
                    SELECT 1 FROM faces f
                    WHERE f.id = persons.cover_face_id AND f.person_id = persons.id
                )",
            params![now],
        )?;
        for pid in touched_persons {
            tx.execute("UPDATE persons SET updated_at = ?1 WHERE id = ?2", params![now, pid])?;
        }
        tx.execute(
            "DELETE FROM persons WHERE id NOT IN (SELECT DISTINCT person_id FROM faces WHERE person_id IS NOT NULL)",
            [],
        )?;
        tx.commit()?;
        Ok(changed)
    }

    pub fn create_person(&self, name: &str, cover_face_id: Option<&str>) -> Result<Person> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        self.conn.execute(
            "INSERT INTO persons (id, name, cover_face_id, is_hidden, created_at, updated_at) VALUES (?1, ?2, ?3, 0, ?4, ?5)",
            params![id, name, cover_face_id, now, now],
        )?;
        self.get_person(&id)
    }

    pub fn get_person(&self, id: &str) -> Result<Person> {
        self.conn
            .query_row(
                r#"
                SELECT p.id, p.name,
                       COALESCE(p.cover_face_id, (SELECT f2.id FROM faces f2 WHERE f2.person_id = p.id ORDER BY f2.confidence DESC LIMIT 1)) AS cover_id,
                       COUNT(f.id) AS face_count,
                       COUNT(DISTINCT f.media_id) AS media_count,
                       p.is_hidden, p.group_id, p.created_at, p.updated_at
                FROM persons p
                LEFT JOIN faces f ON f.person_id = p.id
                    AND EXISTS (SELECT 1 FROM media_items m WHERE m.id = f.media_id AND m.deleted = 0)
                WHERE p.id = ?1
                GROUP BY p.id
                "#,
                params![id],
                row_to_person,
            )
            .optional()?
            .ok_or_else(|| StoreError::NotFound(format!("person {id}")))
    }

    pub fn list_persons(&self, include_hidden: bool) -> Result<Vec<Person>> {
        let where_clause = if include_hidden {
            ""
        } else {
            "WHERE p.is_hidden = 0"
        };
        let mut stmt = self.conn.prepare(&format!(
            r#"
            SELECT p.id, p.name,
                   COALESCE(p.cover_face_id, (SELECT f2.id FROM faces f2 WHERE f2.person_id = p.id ORDER BY f2.confidence DESC LIMIT 1)) AS cover_id,
                   COUNT(f.id) AS face_count,
                   COUNT(DISTINCT f.media_id) AS media_count,
                   p.is_hidden, p.group_id, p.created_at, p.updated_at
            FROM persons p
            LEFT JOIN faces f ON f.person_id = p.id
                    AND EXISTS (SELECT 1 FROM media_items m WHERE m.id = f.media_id AND m.deleted = 0)
            {where_clause}
            GROUP BY p.id
            HAVING face_count > 0
            ORDER BY media_count DESC, p.updated_at DESC
            "#
        ))?;
        let rows = stmt.query_map([], row_to_person)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn rename_person(&self, id: &str, name: &str) -> Result<Person> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE persons SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, now, id],
        )?;
        self.get_person(id)
    }

    pub fn assign_face_to_person(&self, face_id: &str, person_id: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE faces SET person_id = ?1 WHERE id = ?2",
            params![person_id, face_id],
        )?;
        if let Some(pid) = person_id {
            let now = Utc::now().timestamp();
            self.conn.execute(
                "UPDATE persons SET updated_at = ?1, cover_face_id = COALESCE(cover_face_id, ?2) WHERE id = ?3",
                params![now, face_id, pid],
            )?;
        }
        Ok(())
    }

    /// Detach all faces belonging to `person_id` in the given media items ("Not this person").
    /// Triggered `edits` entries prevent auto-clustering from placing them back automatically.
    pub fn unassign_person_media(&self, person_id: &str, media_ids: &[String]) -> Result<usize> {
        if media_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().timestamp();
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0usize;
        for mid in media_ids {
            changed += tx.execute(
                "UPDATE faces SET person_id = NULL WHERE person_id = ?1 AND media_id = ?2",
                params![person_id, mid],
            )?;
        }
        if changed > 0 {
            tx.execute(
                "UPDATE persons SET cover_face_id = (
                    SELECT id FROM faces WHERE person_id = ?1 ORDER BY confidence DESC LIMIT 1
                 ), updated_at = ?2 WHERE id = ?1",
                params![person_id, now],
            )?;
        }
        tx.commit()?;
        let _ = self.cleanup_empty_persons();
        Ok(changed)
    }

    /// Reassign all faces of `from_person_id` in `media_ids` to `to_person_id`.
    pub fn reassign_person_media(
        &self,
        from_person_id: &str,
        to_person_id: &str,
        media_ids: &[String],
    ) -> Result<usize> {
        if media_ids.is_empty() || from_person_id == to_person_id {
            return Ok(0);
        }
        let now = Utc::now().timestamp();
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0usize;
        for mid in media_ids {
            changed += tx.execute(
                "UPDATE faces SET person_id = ?1 WHERE person_id = ?2 AND media_id = ?3",
                params![to_person_id, from_person_id, mid],
            )?;
        }
        if changed > 0 {
            tx.execute(
                "UPDATE persons SET cover_face_id = COALESCE(cover_face_id, (
                    SELECT id FROM faces WHERE person_id = ?1 ORDER BY confidence DESC LIMIT 1
                 )), updated_at = ?2 WHERE id = ?1",
                params![to_person_id, now],
            )?;
            tx.execute(
                "UPDATE persons SET cover_face_id = (
                    SELECT id FROM faces WHERE person_id = ?1 ORDER BY confidence DESC LIMIT 1
                 ), updated_at = ?2 WHERE id = ?1",
                params![from_person_id, now],
            )?;
        }
        tx.commit()?;
        let _ = self.cleanup_empty_persons();
        Ok(changed)
    }

    pub fn merge_persons(&self, target_id: &str, source_ids: &[String]) -> Result<Person> {
        let now = Utc::now().timestamp();
        let mut target_group: Option<String> = self
            .conn
            .query_row("SELECT group_id FROM persons WHERE id = ?1", params![target_id], |r| r.get(0))
            .optional()?
            .flatten();
        for src in source_ids {
            if src == target_id {
                continue;
            }
            if target_group.is_none() {
                target_group = self
                    .conn
                    .query_row("SELECT group_id FROM persons WHERE id = ?1", params![src], |r| r.get(0))
                    .optional()?
                    .flatten();
            }
            self.conn.execute(
                "UPDATE faces SET person_id = ?1 WHERE person_id = ?2",
                params![target_id, src],
            )?;
            self.conn.execute("DELETE FROM persons WHERE id = ?1", params![src])?;
        }
        self.conn.execute(
            "UPDATE persons SET group_id = COALESCE(group_id, ?1), updated_at = ?2 WHERE id = ?3",
            params![target_group, now, target_id],
        )?;
        // Keep person-linked smart albums in sync when source persons are merged into target_id.
        let src_set: std::collections::HashSet<&str> = source_ids
            .iter()
            .map(String::as_str)
            .filter(|s| *s != target_id)
            .collect();
        if !src_set.is_empty() {
            let mut stmt = self
                .conn
                .prepare("SELECT id, rules FROM albums WHERE rules IS NOT NULL")?;
            let rows: Vec<(String, String)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(stmt);
            for (aid, rules_json) in rows {
                let Ok(mut mf) = serde_json::from_str::<MediaFilter>(&rules_json) else {
                    continue;
                };
                let mut changed = false;
                if let Some(ref mut pid) = mf.person_id {
                    if src_set.contains(pid.as_str()) {
                        *pid = target_id.to_string();
                        changed = true;
                    }
                }
                if let Some(ref mut pids) = mf.person_ids {
                    let mut next = Vec::with_capacity(pids.len());
                    for pid in pids.iter() {
                        let mapped = if src_set.contains(pid.as_str()) {
                            changed = true;
                            target_id.to_string()
                        } else {
                            pid.clone()
                        };
                        if !next.contains(&mapped) {
                            next.push(mapped);
                        }
                    }
                    if next.len() != pids.len() {
                        changed = true;
                    }
                    *pids = next;
                }
                if changed {
                    if let Ok(updated) = serde_json::to_string(&mf) {
                        self.conn.execute(
                            "UPDATE albums SET rules = ?1, updated_at = ?2 WHERE id = ?3",
                            params![updated, now, aid],
                        )?;
                    }
                }
            }
        }
        self.get_person(target_id)
    }

    pub fn set_persons_hidden(&self, ids: &[String], hidden: bool) -> Result<usize> {
        if ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().timestamp();
        let flag = if hidden { 1 } else { 0 };
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0usize;
        for id in ids {
            changed += tx.execute(
                "UPDATE persons SET is_hidden = ?1, updated_at = ?2 WHERE id = ?3",
                params![flag, now, id],
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn list_person_groups(&self) -> Result<Vec<PersonGroup>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, sort_order, collapsed, created_at, updated_at
             FROM person_groups
             ORDER BY sort_order ASC, created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(PersonGroup {
                id: r.get(0)?,
                name: r.get(1)?,
                sort_order: r.get(2)?,
                collapsed: r.get::<_, i32>(3)? != 0,
                created_at: r.get(4)?,
                updated_at: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn create_person_group(&self, name: &str) -> Result<PersonGroup> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let next_order: i64 = self
            .conn
            .query_row("SELECT COALESCE(MAX(sort_order) + 1, 0) FROM person_groups", [], |r| r.get(0))?;
        self.conn.execute(
            "INSERT INTO person_groups (id, name, sort_order, collapsed, created_at, updated_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?5)",
            params![id, name.trim(), next_order, now, now],
        )?;
        Ok(PersonGroup {
            id,
            name: name.trim().to_string(),
            sort_order: next_order,
            collapsed: false,
            created_at: now,
            updated_at: now,
        })
    }

    pub fn rename_person_group(&self, id: &str, name: &str) -> Result<PersonGroup> {
        let now = Utc::now().timestamp();
        let changed = self.conn.execute(
            "UPDATE person_groups SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name.trim(), now, id],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound(format!("person group {id}")));
        }
        self.conn
            .query_row(
                "SELECT id, name, sort_order, collapsed, created_at, updated_at FROM person_groups WHERE id = ?1",
                params![id],
                |r| {
                    Ok(PersonGroup {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        sort_order: r.get(2)?,
                        collapsed: r.get::<_, i32>(3)? != 0,
                        created_at: r.get(4)?,
                        updated_at: r.get(5)?,
                    })
                },
            )
            .map_err(Into::into)
    }

    pub fn set_person_group_collapsed(&self, id: &str, collapsed: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE person_groups SET collapsed = ?1 WHERE id = ?2",
            params![if collapsed { 1 } else { 0 }, id],
        )?;
        Ok(())
    }

    pub fn delete_person_group(&self, id: &str) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("UPDATE persons SET group_id = NULL WHERE group_id = ?1", params![id])?;
        tx.execute("DELETE FROM person_groups WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn set_persons_group(&self, person_ids: &[String], group_id: Option<&str>) -> Result<usize> {
        if person_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().timestamp();
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0usize;
        for pid in person_ids {
            changed += tx.execute(
                "UPDATE persons SET group_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![group_id, now, pid],
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    /// Return `(auto_mergeable_ids, visible_person_ids)` for safe automatic cluster consolidation:
    /// only unnamed `Person N`, non-hidden, ungrouped clusters may be merged as sources,
    /// and hidden (excluded) persons are never mixed with visible ones.
    pub fn person_consolidation_sets(&self) -> Result<(HashSet<String>, HashSet<String>)> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, group_id FROM persons WHERE is_hidden = 0",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))
        })?;
        let mut auto_ids = HashSet::new();
        let mut visible_ids = HashSet::new();
        for row in rows {
            let (id, name, group_id) = row?;
            let is_auto = name
                .strip_prefix("Person ")
                .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()));
            if is_auto && group_id.is_none() {
                auto_ids.insert(id.clone());
            }
            visible_ids.insert(id);
        }
        Ok((auto_ids, visible_ids))
    }

    pub fn cleanup_empty_persons(&self) -> Result<usize> {
        Ok(self.conn.execute(
            "DELETE FROM persons WHERE id NOT IN (SELECT DISTINCT person_id FROM faces WHERE person_id IS NOT NULL)",
            [],
        )?)
    }

    // -----------------------------------------------------------------------
    // Jobs (Task Queue)
    // -----------------------------------------------------------------------

    pub fn create_job(
        &self,
        kind: &str,
        media_id: Option<&str>,
        storage_id: Option<&str>,
        target_storage_id: Option<&str>,
        params: &serde_json::Value,
        input_bytes: i64,
    ) -> Result<Job> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let params_json = serde_json::to_string(params)?;
        self.conn.execute(
            r#"
            INSERT INTO jobs (
                id, kind, status, media_id, storage_id, target_storage_id,
                params_json, progress, input_bytes, output_bytes, original_retained, retries, created_at, updated_at
            ) VALUES (?1, ?2, 'pending', ?3, ?4, ?5, ?6, 0, ?7, 0, 1, 0, ?8, ?9)
            "#,
            params![id, kind, media_id, storage_id, target_storage_id, params_json, input_bytes, now, now],
        )?;
        self.get_job(&id)
    }

    pub fn get_job(&self, id: &str) -> Result<Job> {
        self.conn
            .query_row(
                r#"
                SELECT j.id, j.kind, j.status, j.media_id, m.file_name,
                       j.storage_id, j.target_storage_id, j.params_json,
                       j.progress, j.input_bytes, j.output_bytes, j.output_path,
                       j.original_retained, j.retries, j.error, j.created_at, j.updated_at
                FROM jobs j
                LEFT JOIN media_items m ON m.id = j.media_id
                WHERE j.id = ?1
                "#,
                params![id],
                row_to_job,
            )
            .optional()?
            .ok_or_else(|| StoreError::NotFound(format!("job {id}")))
    }

    pub fn list_jobs(&self, limit: i64) -> Result<Vec<Job>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT j.id, j.kind, j.status, j.media_id, m.file_name,
                   j.storage_id, j.target_storage_id, j.params_json,
                   j.progress, j.input_bytes, j.output_bytes, j.output_path,
                   j.original_retained, j.retries, j.error, j.created_at, j.updated_at
            FROM jobs j
            LEFT JOIN media_items m ON m.id = j.media_id
            ORDER BY j.created_at DESC
            LIMIT ?1
            "#,
        )?;
        let rows = stmt.query_map(params![limit], row_to_job)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Copying files and making vlogs wait in lines of their own, not behind hours of video conversion.
    pub fn next_pending_job(&self, lane: Lane) -> Result<Option<Job>> {
        self.conn
            .query_row(
                r#"
                SELECT j.id, j.kind, j.status, j.media_id, m.file_name,
                       j.storage_id, j.target_storage_id, j.params_json,
                       j.progress, j.input_bytes, j.output_bytes, j.output_path,
                       j.original_retained, j.retries, j.error, j.created_at, j.updated_at
                FROM jobs j
                LEFT JOIN media_items m ON m.id = j.media_id
                WHERE j.status = 'pending' AND CASE WHEN j.kind IN ('export', 'import') THEN 0 WHEN j.kind = 'vlog' THEN 1 ELSE 2 END = ?1
                ORDER BY j.created_at ASC, j.rowid ASC
                LIMIT 1
                "#,
                params![lane as i64],
                row_to_job,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn recover_interrupted_jobs(&self) -> Result<usize> {
        let now = Utc::now().timestamp();
        Ok(self.conn.execute(
            "UPDATE jobs SET status = 'pending', updated_at = ?1 WHERE status = 'running'",
            params![now],
        )?)
    }

    pub fn update_job_status(
        &self,
        id: &str,
        status: &str,
        progress: f32,
        output_bytes: Option<i64>,
        output_path: Option<&str>,
        error: Option<&str>,
    ) -> Result<()> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            r#"
            UPDATE jobs SET
                status = ?1,
                progress = ?2,
                output_bytes = COALESCE(?3, output_bytes),
                output_path = COALESCE(?4, output_path),
                error = ?5,
                updated_at = ?6
            WHERE id = ?7
            "#,
            params![status, progress, output_bytes, output_path, error, now, id],
        )?;
        Ok(())
    }

    /// Whether the job was still waiting, and now is `to`.
    pub fn move_pending_job(&self, id: &str, to: &str) -> Result<bool> {
        let now = Utc::now().timestamp();
        Ok(self.conn.execute(
            "UPDATE jobs SET status = ?1, updated_at = ?2 WHERE id = ?3 AND status = 'pending'",
            params![to, now, id],
        )? > 0)
    }

    pub fn set_job_progress(&self, id: &str, progress: f32) -> Result<()> {
        self.conn
            .execute("UPDATE jobs SET progress = ?1 WHERE id = ?2 AND status = 'running'", params![progress, id])?;
        Ok(())
    }

    /// Kept inside the parameters, as `result`.
    pub fn set_job_result(&self, id: &str, result: &serde_json::Value) -> Result<()> {
        self.conn.execute(
            "UPDATE jobs SET params_json = json_set(params_json, '$.result', json(?1)) WHERE id = ?2",
            params![serde_json::to_string(result)?, id],
        )?;
        Ok(())
    }

    /// The photo or video at a place in a storage, unless it was deleted.
    pub fn media_at(&self, storage_id: &str, rel_path: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id FROM media_items WHERE storage_id = ?1 AND rel_path = ?2 AND deleted = 0",
                params![storage_id, rel_path],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn retry_job(&self, id: &str) -> Result<Job> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE jobs SET status = 'pending', progress = 0, error = NULL, retries = retries + 1, updated_at = ?1
             WHERE id = ?2 AND status IN ('failed', 'cancelled')",
            params![now, id],
        )?;
        self.get_job(id)
    }

    pub fn mark_job_original_cleaned(&self, id: &str) -> Result<()> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE jobs SET original_retained = 0, updated_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
        Ok(())
    }

    pub fn clear_finished_jobs(&self) -> Result<usize> {
        Ok(self.conn.execute(
            "DELETE FROM jobs WHERE status IN ('completed', 'cancelled')",
            [],
        )?)
    }

    // -----------------------------------------------------------------------
    // Duplicates & Space Statistics
    // -----------------------------------------------------------------------

    pub fn list_media_for_dedup(&self) -> Result<Vec<MediaItem>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {MEDIA_COLS} FROM media_items m WHERE m.deleted = 0 AND m.live_of IS NULL ORDER BY m.taken_at ASC"
        ))?;
        let rows = stmt.query_map([], row_to_media)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn space_stats(&self, cache_bytes: i64) -> Result<SpaceStats> {
        let (total_items, image_count, video_count, audio_count, favorite_count, total_bytes): (i64, i64, i64, i64, i64, i64) =
            self.conn.query_row(
                r#"
                SELECT
                    COUNT(*) - COUNT(live_of),
                    COALESCE(SUM(CASE WHEN media_type = 'image' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'video' AND live_of IS NULL THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'audio' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(size_bytes), 0)
                FROM media_items WHERE deleted = 0
                "#,
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )?;

        let album_count: i64 = self.conn.query_row("SELECT COUNT(*) FROM albums", [], |r| r.get(0))?;
        let person_count: i64 = self.conn.query_row(
            "SELECT COUNT(DISTINCT f.person_id) FROM faces f
             JOIN persons p ON p.id = f.person_id AND p.is_hidden = 0
             WHERE f.person_id IS NOT NULL
                AND EXISTS (SELECT 1 FROM media_items m WHERE m.id = f.media_id AND m.deleted = 0)",
            [],
            |r| r.get(0),
        )?;
        let face_count: i64 = self.conn.query_row("SELECT COUNT(*) FROM faces", [], |r| r.get(0))?;

        let (compressed_items, saved_bytes): (i64, i64) = self.conn.query_row(
            r#"
            SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN input_bytes > output_bytes AND output_bytes > 0 THEN input_bytes - output_bytes ELSE 0 END), 0)
            FROM jobs
            WHERE kind IN ('compress_image', 'transcode_video') AND status = 'completed'
            "#,
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        let mut stmt = self.conn.prepare(
            r#"
            SELECT format, media_type, COUNT(*), COALESCE(SUM(size_bytes), 0)
            FROM media_items
            WHERE deleted = 0
            GROUP BY format, media_type
            ORDER BY SUM(size_bytes) DESC
            "#,
        )?;
        let by_format = stmt
            .query_map([], |r| {
                Ok(FormatBreakdown {
                    format: r.get(0)?,
                    media_type: r.get(1)?,
                    count: r.get(2)?,
                    bytes: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let storages = self.list_storages()?;

        Ok(SpaceStats {
            trash_count: self.trash_count()?,
            total_items,
            image_count,
            video_count,
            audio_count,
            favorite_count,
            album_count,
            person_count,
            face_count,
            total_bytes,
            compressed_items,
            saved_bytes,
            cache_bytes,
            by_format,
            storages,
        })
    }

    /// Aggregate personal photography gear, focal-length, aperture, ISO, capture-year and
    /// highest-altitude footprint statistics directly from SQLite.
    pub fn photography_stats(&self) -> Result<PhotographyStats> {
        let mut stats = PhotographyStats::default();
        let mut cameras: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        let mut lenses: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        let mut places: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut years: std::collections::BTreeMap<i32, i64> = std::collections::BTreeMap::new();

        let mut focal_counts = [0i64; 5]; // <24, 24-35, 36-65, 66-120, >120
        let mut aperture_counts = [0i64; 5]; // <=1.8, 2.0-2.8, 3.2-5.6, 6.3-11, >=13
        let mut iso_counts = [0i64; 4]; // <=200, 201-800, 801-3200, >3200

        #[derive(serde::Deserialize)]
        struct ExifSnippet {
            #[serde(default)]
            focal_length: Option<f64>,
            #[serde(default)]
            focal_length_35mm: Option<f64>,
            #[serde(default)]
            f_number: Option<f64>,
            #[serde(default)]
            gps_altitude: Option<f64>,
        }

        let mut stmt = self.conn.prepare(
            r#"
            SELECT id, file_name, taken_at,
                   camera_make, camera_model, lens_model,
                   focal_length, aperture, iso,
                   gps_lat, gps_lon, location_name,
                   edit_json, exif_json,
                   CAST(strftime('%Y', taken_at, 'unixepoch', 'localtime') AS INTEGER) AS yr
            FROM media_items
            WHERE deleted = 0 AND live_of IS NULL AND media_type = 'image'
            "#,
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            stats.total_photos += 1;
            let id: String = r.get(0)?;
            let file_name: String = r.get(1)?;
            let taken_at: i64 = r.get(2)?;
            let cam_make: Option<String> = r.get(3)?;
            let cam_model: Option<String> = r.get(4)?;
            let lens_model: Option<String> = r.get(5)?;
            let focal_str: Option<String> = r.get(6)?;
            let ap_str: Option<String> = r.get(7)?;
            let iso: Option<i32> = r.get(8)?;
            let gps_lat: Option<f64> = r.get(9)?;
            let gps_lon: Option<f64> = r.get(10)?;
            let location_name: Option<String> = r.get(11)?;
            let edit_json: Option<String> = r.get(12)?;
            let exif_json: Option<String> = r.get(13)?;
            let yr: Option<i32> = r.get(14)?;

            if let Some(y) = yr.filter(|&y| (1970..=2100).contains(&y)) {
                *years.entry(y).or_insert(0) += 1;
            }
            if edit_json.as_deref().is_some_and(|s| !s.is_empty()) {
                stats.edited_count += 1;
            }
            if gps_lat.is_some() && gps_lon.is_some() {
                stats.geotagged_count += 1;
            }
            if let Some(loc) = location_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                places.insert(loc.to_string());
            }
            if let Some(model) = cam_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let display = match cam_make.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(make) if !model.to_ascii_lowercase().starts_with(&make.split_whitespace().next().unwrap_or("").to_ascii_lowercase()) => {
                        format!("{make} {model}")
                    }
                    _ => model.to_string(),
                };
                *cameras.entry(display).or_insert(0) += 1;
            }
            if let Some(lens) = lens_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                *lenses.entry(lens.to_string()).or_insert(0) += 1;
            }

            let snippet = exif_json
                .as_deref()
                .filter(|s| s.starts_with('{'))
                .and_then(|s| serde_json::from_str::<ExifSnippet>(s).ok());

            let focal_mm = snippet
                .as_ref()
                .and_then(|s| s.focal_length_35mm.filter(|v| *v > 0.0).or(s.focal_length.filter(|v| *v > 0.0)))
                .or_else(|| {
                    focal_str
                        .as_deref()
                        .and_then(|s| s.trim_end_matches("mm").trim().parse::<f64>().ok())
                        .filter(|v| *v > 0.0)
                });
            if let Some(mm) = focal_mm {
                let idx = if mm < 24.0 {
                    0
                } else if mm <= 35.0 {
                    1
                } else if mm <= 65.0 {
                    2
                } else if mm <= 120.0 {
                    3
                } else {
                    4
                };
                focal_counts[idx] += 1;
            }

            let fnum = snippet
                .as_ref()
                .and_then(|s| s.f_number.filter(|v| *v > 0.0))
                .or_else(|| {
                    ap_str.as_deref().and_then(|s| {
                        let cleaned = s.trim().trim_start_matches(['f', 'F', '/']).trim();
                        cleaned.parse::<f64>().ok().filter(|v| *v > 0.0)
                    })
                });
            if let Some(f) = fnum {
                let idx = if f <= 1.85 {
                    0
                } else if f <= 2.85 {
                    1
                } else if f <= 5.65 {
                    2
                } else if f <= 11.5 {
                    3
                } else {
                    4
                };
                aperture_counts[idx] += 1;
            }

            if let Some(iso_val) = iso.filter(|&v| v > 0) {
                let idx = if iso_val <= 200 {
                    0
                } else if iso_val <= 800 {
                    1
                } else if iso_val <= 3200 {
                    2
                } else {
                    3
                };
                iso_counts[idx] += 1;
            }

            if let Some(alt) = snippet
                .as_ref()
                .and_then(|s| s.gps_altitude)
                .filter(|a| a.is_finite() && *a > -1500.0 && *a < 100_000.0)
            {
                let is_higher = stats
                    .highest_altitude
                    .as_ref()
                    .is_none_or(|cur| alt > cur.altitude_m);
                if is_higher {
                    stats.highest_altitude = Some(AltitudeRecord {
                        media_id: id,
                        file_name,
                        altitude_m: alt,
                        location_name,
                        taken_at,
                    });
                }
            }
        }

        stats.unique_places = places.len() as i64;

        let mut cam_vec: Vec<_> = cameras.into_iter().map(|(label, count)| StatBucket { label, count }).collect();
        cam_vec.sort_by(|a, b| b.count.cmp(&a.count).then(a.label.cmp(&b.label)));
        cam_vec.truncate(6);
        stats.cameras = cam_vec;

        let mut lens_vec: Vec<_> = lenses.into_iter().map(|(label, count)| StatBucket { label, count }).collect();
        lens_vec.sort_by(|a, b| b.count.cmp(&a.count).then(a.label.cmp(&b.label)));
        lens_vec.truncate(6);
        stats.lenses = lens_vec;

        const FOCAL_LABELS: [&str; 5] = ["<24mm", "24-35mm", "36-65mm", "66-120mm", ">120mm"];
        if focal_counts.iter().any(|&c| c > 0) {
            stats.focal_buckets = FOCAL_LABELS
                .iter()
                .zip(focal_counts)
                .map(|(l, count)| StatBucket { label: (*l).into(), count })
                .collect();
        }

        const APERTURE_LABELS: [&str; 5] = ["≤f/1.8", "f/2-2.8", "f/3.2-5.6", "f/6.3-11", "≥f/13"];
        if aperture_counts.iter().any(|&c| c > 0) {
            stats.aperture_buckets = APERTURE_LABELS
                .iter()
                .zip(aperture_counts)
                .map(|(l, count)| StatBucket { label: (*l).into(), count })
                .collect();
        }

        const ISO_LABELS: [&str; 4] = ["≤200", "201-800", "801-3200", ">3200"];
        if iso_counts.iter().any(|&c| c > 0) {
            stats.iso_buckets = ISO_LABELS
                .iter()
                .zip(iso_counts)
                .map(|(l, count)| StatBucket { label: (*l).into(), count })
                .collect();
        }

        stats.years = years
            .into_iter()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|(y, count)| StatBucket { label: y.to_string(), count })
            .collect();

        Ok(stats)
    }

    // -----------------------------------------------------------------------
    // Key-Value Settings
    // -----------------------------------------------------------------------

    pub fn get_settings(&self) -> Result<HashMap<String, serde_json::Value>> {
        let mut stmt = self.conn.prepare("SELECT key, value_json FROM settings")?;
        let mut map = HashMap::new();
        let rows = stmt.query_map([], |r| {
            let k: String = r.get(0)?;
            let v: String = r.get(1)?;
            Ok((k, v))
        })?;
        for row in rows {
            let (k, v) = row?;
            if let Ok(parsed) = serde_json::from_str(&v) {
                map.insert(k, parsed);
            }
        }
        Ok(map)
    }

    pub fn set_setting(&self, key: &str, value: &serde_json::Value) -> Result<()> {
        let json = serde_json::to_string(value)?;
        self.conn.execute(
            "INSERT INTO settings (key, value_json) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![key, json],
        )?;
        Ok(())
    }
}

/// Build the filtered, sorted library query for the given columns (table alias `m`). `also` narrows it
/// further, for albums defined by rules.
pub(crate) fn media_query(
    cols: &str,
    filter: &MediaFilter,
    also: Option<&MediaFilter>,
) -> (String, Vec<rusqlite::types::Value>) {
    let mut conds = vec!["m.deleted = 0".to_string(), "m.live_of IS NULL".to_string()];
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    for f in [Some(filter), also].into_iter().flatten() {
        add_conditions(f, &mut conds, &mut values);
    }
    let mut sql = format!("SELECT {cols} FROM media_items m WHERE {}", conds.join(" AND "));

    let order = match filter.sort.as_deref() {
        Some("taken_asc") => "m.taken_at ASC, m.file_name ASC",
        Some("size_desc") => "m.size_bytes DESC, m.taken_at DESC",
        Some("name_asc") => "m.file_name ASC",
        Some("text_desc") => "COALESCE(m.text_score, -1) DESC, m.taken_at DESC",
        _ => "m.taken_at DESC, m.created_at DESC",
    };
    sql.push_str(" ORDER BY ");
    sql.push_str(order);

    if filter.limit.is_some() || filter.offset.is_some() {
        let limit = filter.limit.unwrap_or(-1);
        let offset = filter.offset.unwrap_or(0).max(0);
        sql.push_str(&format!(" LIMIT {limit} OFFSET {offset}"));
    }
    (sql, values)
}

fn add_conditions(filter: &MediaFilter, conds: &mut Vec<String>, values: &mut Vec<rusqlite::types::Value>) {
    for (sql, value) in [
        ("m.id IN (SELECT media_id FROM album_media WHERE album_id = ?)", &filter.album_id),
        ("m.id IN (SELECT media_id FROM faces WHERE person_id = ?)", &filter.person_id),
        ("m.id IN (SELECT media_id FROM media_tags WHERE tag = ?)", &filter.tag),
        ("m.id IN (SELECT media_id FROM pet_sightings WHERE pet_id = ?)", &filter.pet_id),
        ("m.id IN (SELECT media_id FROM pet_sightings WHERE species = ?)", &filter.species),
        ("m.camera_model = ?", &filter.camera),
        ("m.lens_model = ?", &filter.lens),
        ("strftime('%m-%d', m.taken_at, 'unixepoch', 'localtime') = ?", &filter.on_day),
    ] {
        if let Some(value) = value.as_ref().filter(|v| !v.is_empty()) {
            conds.push(sql.to_string());
            values.push(value.clone().into());
        }
    }
    if let Some(pids) = &filter.person_ids {
        let clean: Vec<&String> = pids.iter().filter(|id| !id.is_empty()).collect();
        if !clean.is_empty() {
            if filter.person_match.as_deref() == Some("all") {
                for pid in clean {
                    conds.push("m.id IN (SELECT media_id FROM faces WHERE person_id = ?)".to_string());
                    values.push(pid.clone().into());
                }
            } else {
                conds.push(
                    "m.id IN (SELECT media_id FROM faces WHERE person_id IN (SELECT value FROM json_each(?)))"
                        .to_string(),
                );
                values.push(serde_json::json!(clean).to_string().into());
            }
        }
    }
    for (sql, value) in [("m.taken_at >= ?", filter.taken_from), ("m.taken_at < ?", filter.taken_to)] {
        if let Some(value) = value {
            conds.push(sql.to_string());
            values.push(value.into());
        }
    }
    if let Some(storage_id) = &filter.storage_id {
        conds.push("m.storage_id = ?".to_string());
        values.push(storage_id.clone().into());
    }
    if let Some(media_type) = &filter.media_type {
        if media_type == "visual" {
            conds.push("m.media_type <> 'audio'".to_string());
        } else if !media_type.is_empty() && media_type != "all" {
            conds.push("m.media_type = ?".to_string());
            values.push(media_type.clone().into());
        }
    }
    if let Some(format) = &filter.format {
        if !format.is_empty() && format != "all" {
            conds.push("m.format = ?".to_string());
            values.push(format.to_lowercase().into());
        }
    }
    match filter.category.as_deref() {
        None | Some("" | "all") => {}
        Some("screenshot") => conds.push("m.category IN ('screenshot', 'chat_screenshot')".to_string()),
        Some(category) => {
            conds.push("m.category = ?".to_string());
            values.push(category.to_string().into());
        }
    }
    if let Some(min) = filter.min_size {
        conds.push("m.size_bytes >= ?".to_string());
        values.push(min.into());
    }
    if let Some(ids) = &filter.ids {
        conds.push("m.id IN (SELECT value FROM json_each(?))".to_string());
        values.push(serde_json::json!(ids).to_string().into());
    }
    if let Some(path) = filter.path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        conds.push("instr(lower(m.rel_path), lower(?)) > 0".to_string());
        values.push(path.replace('\\', "/").into());
    }
    if filter.no_screenshots == Some(true) {
        conds.push("COALESCE(m.category, '') NOT IN ('screenshot', 'chat_screenshot')".to_string());
    }
    if let Some(min_text) = filter.min_text_score {
        conds.push("COALESCE(m.text_score, -1) >= ?".to_string());
        values.push(min_text.into());
    }
    if let Some(max_text) = filter.max_text_score {
        conds.push("m.text_score IS NOT NULL AND m.text_score <= ?".to_string());
        values.push(max_text.into());
    }
    if let Some(color_str) = filter.color.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut mask = 0i32;
        for tok in color_str.split(',') {
            if let Some(bit) = color_bucket_bit(tok) {
                mask |= bit;
            }
        }
        if mask != 0 {
            conds.push("(COALESCE(m.color_buckets, 0) & ?) = ?".to_string());
            values.push(mask.into());
            values.push(mask.into());
        }
    }
    if filter.favorites_only == Some(true) {
        conds.push("m.is_favorite = 1".to_string());
    }
    if filter.has_gps == Some(true) {
        conds.push("m.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL".to_string());
    }
    if filter.edited_only == Some(true) {
        conds.push("m.edit_json IS NOT NULL AND m.edit_json != ''".to_string());
    }
    if filter.large_aperture == Some(true) {
        conds.push(
            "m.aperture IS NOT NULL AND CAST(REPLACE(LOWER(m.aperture), 'f/', '') AS REAL) > 0 AND CAST(REPLACE(LOWER(m.aperture), 'f/', '') AS REAL) <= 2.85"
                .to_string(),
        );
    }
    if let Some(band) = filter.focal_band.as_deref() {
        let expr = "CASE WHEN m.exif_json LIKE '{%' AND json_valid(m.exif_json) THEN COALESCE(CAST(json_extract(m.exif_json, '$.focal_length_35mm') AS REAL), CAST(json_extract(m.exif_json, '$.focal_length') AS REAL), CAST(m.focal_length AS REAL)) ELSE CAST(m.focal_length AS REAL) END";
        match band {
            "wide" => conds.push(format!("({expr}) > 0 AND ({expr}) < 35.0")),
            "standard" => conds.push(format!("({expr}) >= 35.0 AND ({expr}) <= 70.0")),
            "tele" => conds.push(format!("({expr}) > 70.0")),
            _ => {}
        }
    }
    if let Some(min) = filter.min_rating.filter(|n| *n > 0) {
        conds.push("m.rating >= ?".to_string());
        values.push(min.into());
    }
    if let Some(q) = &filter.query {
        let trimmed = q.trim();
        if !trimmed.is_empty() {
            let pattern = format!("%{trimmed}%");
            conds.push(
                "(m.file_name LIKE ? OR m.rel_path LIKE ? OR COALESCE(m.camera_model,'') LIKE ? OR COALESCE(m.camera_make,'') LIKE ? OR COALESCE(m.location_name,'') LIKE ? OR EXISTS (SELECT 1 FROM faces f JOIN persons p ON p.id = f.person_id WHERE f.media_id = m.id AND p.name LIKE ?) OR m.id IN (SELECT media_id FROM media_tags WHERE tag LIKE ?) OR m.id IN (SELECT s.media_id FROM pet_sightings s JOIN pets p ON p.id = s.pet_id WHERE p.name LIKE ?) OR EXISTS (SELECT 1 FROM media_transcripts mt WHERE mt.media_id = m.id AND mt.full_text LIKE ?))"
                    .to_string(),
            );
            for _ in 0..9 {
                values.push(pattern.clone().into());
            }
        }
    }
    if let Some(year) = filter.year {
        conds.push("CAST(strftime('%Y', m.taken_at, 'unixepoch', 'localtime') AS INTEGER) = ?".to_string());
        values.push((year as i64).into());
    }
    if let Some(month) = filter.month {
        conds.push("CAST(strftime('%m', m.taken_at, 'unixepoch', 'localtime') AS INTEGER) = ?".to_string());
        values.push((month as i64).into());
    }
}

fn color_bucket_bit(name: &str) -> Option<i32> {
    let idx = match name.trim().to_ascii_lowercase().as_str() {
        "red" => 0,
        "orange" => 1,
        "yellow" => 2,
        "green" => 3,
        "cyan" => 4,
        "blue" => 5,
        "purple" => 6,
        "pink" => 7,
        "brown" => 8,
        "white" => 9,
        "gray" | "grey" => 10,
        "black" => 11,
        _ => return None,
    };
    Some(1 << idx)
}

const MEDIA_COLS: &str = r#"
    m.id, m.storage_id, m.rel_path, m.abs_path, m.file_name, m.media_type, m.format, m.mime_type,
    m.size_bytes, m.width, m.height, m.duration_ms, m.taken_at, m.modified_at, m.created_at,
    m.camera_make, m.camera_model, m.lens_model, m.iso, m.aperture, m.shutter_speed, m.focal_length,
    m.gps_lat, m.gps_lon, m.location_name, m.video_codec, m.audio_codec, m.bitrate, m.sha256, m.dhash,
    m.is_favorite, m.rating, m.thumb_ready, m.faces_scanned,
    m.compressed_path, m.compressed_size, m.original_cleaned, m.color_palette, m.color_buckets
"#;

fn row_to_storage(r: &rusqlite::Row<'_>) -> rusqlite::Result<StorageLocation> {
    let kind_str: String = r.get(2)?;
    let cfg_str: String = r.get(5)?;
    let enabled: i32 = r.get(6)?;
    Ok(StorageLocation {
        id: r.get(0)?,
        name: r.get(1)?,
        kind: StorageKind::from_str(&kind_str),
        mode: r.get(3)?,
        root_path: r.get(4)?,
        config: serde_json::from_str(&cfg_str).unwrap_or(serde_json::json!({})),
        enabled: enabled != 0,
        last_scanned_at: r.get(7)?,
        created_at: r.get(8)?,
        item_count: r.get(9)?,
        total_bytes: r.get(10)?,
    })
}

fn row_to_media(r: &rusqlite::Row<'_>) -> rusqlite::Result<MediaItem> {
    Ok(MediaItem {
        id: r.get(0)?,
        storage_id: r.get(1)?,
        rel_path: r.get(2)?,
        abs_path: r.get(3)?,
        file_name: r.get(4)?,
        media_type: r.get(5)?,
        format: r.get(6)?,
        mime_type: r.get(7)?,
        size_bytes: r.get(8)?,
        width: r.get(9)?,
        height: r.get(10)?,
        duration_ms: r.get(11)?,
        taken_at: r.get(12)?,
        modified_at: r.get(13)?,
        created_at: r.get(14)?,
        camera_make: r.get(15)?,
        camera_model: r.get(16)?,
        lens_model: r.get(17)?,
        iso: r.get(18)?,
        aperture: r.get(19)?,
        shutter_speed: r.get(20)?,
        focal_length: r.get(21)?,
        gps_lat: r.get(22)?,
        gps_lon: r.get(23)?,
        location_name: r.get(24)?,
        video_codec: r.get(25)?,
        audio_codec: r.get(26)?,
        bitrate: r.get(27)?,
        sha256: r.get(28)?,
        dhash: r.get(29)?,
        is_favorite: r.get::<_, i32>(30)? != 0,
        rating: r.get(31)?,
        thumb_ready: r.get::<_, i32>(32)? != 0,
        faces_scanned: r.get::<_, i32>(33)? != 0,
        compressed_path: r.get(34)?,
        compressed_size: r.get(35)?,
        original_cleaned: r.get::<_, i32>(36)? != 0,
        color_palette: r.get(37)?,
        color_buckets: r.get(38)?,
    })
}

fn row_to_album(r: &rusqlite::Row<'_>) -> rusqlite::Result<Album> {
    Ok(Album {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        cover_media_id: r.get(3)?,
        item_count: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
        rules: r.get::<_, Option<String>>(7)?.and_then(|json| serde_json::from_str(&json).ok()),
    })
}

fn row_to_person(r: &rusqlite::Row<'_>) -> rusqlite::Result<Person> {
    Ok(Person {
        id: r.get(0)?,
        name: r.get(1)?,
        cover_face_id: r.get(2)?,
        face_count: r.get(3)?,
        media_count: r.get(4)?,
        is_hidden: r.get::<_, i32>(5)? != 0,
        group_id: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
    })
}

fn row_to_job(r: &rusqlite::Row<'_>) -> rusqlite::Result<Job> {
    let params_str: String = r.get(7)?;
    Ok(Job {
        id: r.get(0)?,
        kind: r.get(1)?,
        status: r.get(2)?,
        media_id: r.get(3)?,
        file_name: r.get(4)?,
        storage_id: r.get(5)?,
        target_storage_id: r.get(6)?,
        params: serde_json::from_str(&params_str).unwrap_or(serde_json::json!({})),
        progress: r.get(8)?,
        input_bytes: r.get(9)?,
        output_bytes: r.get(10)?,
        output_path: r.get(11)?,
        original_retained: r.get::<_, i32>(12)? != 0,
        retries: r.get(13)?,
        error: r.get(14)?,
        created_at: r.get(15)?,
        updated_at: r.get(16)?,
    })
}

fn floats_to_bytes(v: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 4);
    for &f in v {
        out.extend_from_slice(&f.to_le_bytes());
    }
    out
}

fn bytes_to_floats(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crud_storages_media_albums_persons_jobs() {
        let store = Store::open_in_memory().unwrap();
        let st = store
            .add_storage(NewStorage {
                name: "Pictures".into(),
                kind: StorageKind::Local,
                root_path: "/tmp/pics".into(),
                config: serde_json::json!({}),
            })
            .unwrap();
        assert_eq!(st.mode, "reference");

        let now = Utc::now().timestamp();
        let media = MediaItem {
            id: "m1".into(),
            storage_id: st.id.clone(),
            rel_path: "2026/a.jpg".into(),
            abs_path: "/tmp/pics/2026/a.jpg".into(),
            file_name: "a.jpg".into(),
            media_type: "image".into(),
            format: "jpeg".into(),
            mime_type: "image/jpeg".into(),
            size_bytes: 2_500_000,
            width: 4000,
            height: 3000,
            duration_ms: None,
            taken_at: now,
            modified_at: now,
            created_at: now,
            camera_make: Some("Fujifilm".into()),
            camera_model: Some("X-T5".into()),
            lens_model: None,
            iso: Some(200),
            aperture: Some("f/2.0".into()),
            shutter_speed: Some("1/500s".into()),
            focal_length: Some("35mm".into()),
            gps_lat: None,
            gps_lon: None,
            location_name: None,
            video_codec: None,
            audio_codec: None,
            bitrate: None,
            sha256: Some("abc".into()),
            dhash: Some("00ff00ff00ff00ff".into()),
            is_favorite: false,
            rating: 0,
            thumb_ready: false,
            faces_scanned: false,
            compressed_path: None,
            compressed_size: None,
            original_cleaned: false,
            color_palette: None,
            color_buckets: None,
        };
        store.upsert_media(&media).unwrap();
        store.set_favorite(&["m1".into()], true).unwrap();

        let album = store.create_album("Trip", "Japan").unwrap();
        store.add_to_album(&album.id, &["m1".into()]).unwrap();
        assert_eq!(store.get_album(&album.id).unwrap().item_count, 1);

        let p1 = store.create_person("Alice", None).unwrap();
        let p2 = store.create_person("Unknown", None).unwrap();
        store
            .insert_face("f1", "m1", Some(&p1.id), [0.1, 0.1, 0.2, 0.2], 0.95, &[0.5, 0.5], None, None)
            .unwrap();
        store
            .insert_face("f2", "m1", Some(&p2.id), [0.4, 0.1, 0.2, 0.2], 0.9, &[0.5, 0.5], None, Some(1_500))
            .unwrap();
        let merged = store.merge_persons(&p1.id, &[p2.id]).unwrap();
        assert_eq!(merged.face_count, 2);

        let job = store
            .create_job("compress_image", Some("m1"), Some(&st.id), None, &serde_json::json!({"quality": 92}), 2_500_000)
            .unwrap();
        store
            .update_job_status(&job.id, "completed", 1.0, Some(900_000), Some("/tmp/out.jpg"), None)
            .unwrap();
        let stats = store.space_stats(1024).unwrap();
        assert_eq!(stats.total_items, 1);
        assert_eq!(stats.saved_bytes, 1_600_000);
    }

    #[test]
    fn album_names_must_be_unique() {
        let store = Store::open_in_memory().unwrap();
        let a = store.create_album("  旅行  ", "").unwrap();
        assert_eq!(a.name, "旅行");

        // Exact, padded, and case-insensitive duplicates are rejected on create
        assert!(matches!(
            store.create_album("旅行", ""),
            Err(StoreError::DuplicateAlbumName(_))
        ));
        assert!(matches!(
            store.create_album("  旅行 ", ""),
            Err(StoreError::DuplicateAlbumName(_))
        ));
        assert!(matches!(
            store.create_album("   ", ""),
            Err(StoreError::InvalidInput(_))
        ));

        let b = store.create_album("Summer", "").unwrap();
        assert!(matches!(
            store.create_album("summer", ""),
            Err(StoreError::DuplicateAlbumName(_))
        ));

        // Renaming to another album's name is rejected
        assert!(matches!(
            store.rename_album(&b.id, "旅行", None),
            Err(StoreError::DuplicateAlbumName(_))
        ));

        // Updating own casing or description stays allowed
        let updated = store.rename_album(&b.id, "SUMMER", Some("2027")).unwrap();
        assert_eq!(updated.name, "SUMMER");
        assert_eq!(updated.description, "2027");
    }
}
