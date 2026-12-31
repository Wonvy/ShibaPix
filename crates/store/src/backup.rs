//! Copies of the library database: everything people put work into (ratings, albums, names, places)
//! without passwords, keys and the task queue. The photos themselves are not part of it.

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::pets::read_position;
use crate::{Position, Result, Store, StoreError};

/// Raised when an older version could no longer read a backup correctly.
const FORMAT: i64 = 1;
const SECRET_CONFIG: &str = "secret_access_key";
const SECRET_SETTINGS: [&str; 1] = ["lan_password"];
/// Belong to this computer, so a restored library does not change them.
const LOCAL_SETTINGS: [&str; 6] =
    ["lan_password", "library_id", "backup_dir", "ffmpeg_path", "folder_data", "auto_recognise"];

#[derive(Debug, Clone, Serialize)]
pub struct BackupInfo {
    pub created_at: Option<i64>,
    pub app_version: Option<String>,
    pub photos: i64,
    pub albums: i64,
    pub people: i64,
    /// Photos with stars or a heart.
    pub marked: i64,
    pub storages: Vec<String>,
}

fn invalid(reason: impl Into<String>) -> StoreError {
    StoreError::InvalidBackup(reason.into())
}

fn info_of(conn: &Connection) -> Result<BackupInfo> {
    let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0));
    let has_info = count("SELECT COUNT(*) FROM sqlite_master WHERE name = 'backup_info'")? > 0;
    let (created_at, app_version) = if has_info {
        conn.query_row("SELECT created_at, app_version FROM backup_info", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?
            .unzip()
    } else {
        (None, None)
    };
    let mut stmt = conn.prepare("SELECT name FROM storages ORDER BY created_at")?;
    let storages = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(BackupInfo {
        created_at,
        app_version,
        photos: count("SELECT COUNT(*) FROM media_items WHERE deleted = 0")?,
        albums: count("SELECT COUNT(*) FROM albums")?,
        people: count("SELECT COUNT(DISTINCT person_id) FROM faces WHERE person_id IS NOT NULL")?,
        marked: count("SELECT COUNT(*) FROM media_items WHERE deleted = 0 AND (rating > 0 OR is_favorite = 1)")?,
        storages,
    })
}

/// Opens a backup for reading and makes sure it is intact and one this version understands.
fn open_checked(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let check = || -> rusqlite::Result<(String, i64, bool)> {
        let ok = conn.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        let tables = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'
                AND name IN ('storages', 'media_items', 'albums', 'album_media', 'persons', 'faces', 'settings')",
            [],
            |r| r.get(0),
        )?;
        let info = conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'backup_info'", [], |r| {
            r.get::<_, i64>(0)
        })?;
        Ok((ok, tables, info > 0))
    };
    let (ok, tables, has_info) = check().map_err(|_| invalid("not a ShibaPix backup"))?;
    if tables != 7 {
        return Err(invalid("not a ShibaPix backup"));
    }
    if ok != "ok" {
        return Err(invalid("the file is damaged"));
    }
    if has_info {
        let format: i64 = conn.query_row("SELECT format FROM backup_info", [], |r| r.get(0))?;
        if format > FORMAT {
            return Err(invalid("made by a newer version of ShibaPix"));
        }
    }
    Ok(conn)
}

pub fn read_backup_info(path: &Path) -> Result<BackupInfo> {
    info_of(&open_checked(path)?)
}

/// Writes a backup of the database at `db` to the new file `out`. Uses its own connection, so the
/// library stays usable meanwhile.
pub fn write_backup(db: &Path, out: &Path, now: i64, app_version: &str) -> Result<()> {
    let source = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    source.busy_timeout(Duration::from_secs(10))?;
    source.execute("VACUUM INTO ?1", params![out.to_string_lossy()])?;
    drop(source);

    let copy = Connection::open(out)?;
    // Overwrites what is removed, so no key can be recovered from the file.
    copy.pragma_update(None, "secure_delete", "ON")?;
    let tx = copy.unchecked_transaction()?;
    let configs: Vec<(String, String)> = {
        let mut stmt = tx.prepare("SELECT id, config_json FROM storages")?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?
    };
    for (id, config) in configs {
        let mut value: Value = serde_json::from_str(&config).unwrap_or_default();
        if value.as_object_mut().is_some_and(|o| o.remove(SECRET_CONFIG).is_some()) {
            tx.execute("UPDATE storages SET config_json = ?1 WHERE id = ?2", params![value.to_string(), id])?;
        }
    }
    for key in SECRET_SETTINGS {
        tx.execute("DELETE FROM settings WHERE key = ?1", params![key])?;
    }
    // Old tasks must not start moving files again once restored.
    tx.execute("DELETE FROM jobs", [])?;
    tx.execute_batch(
        "DROP TABLE IF EXISTS backup_info;
         CREATE TABLE backup_info (format INTEGER NOT NULL, created_at INTEGER NOT NULL, app_version TEXT NOT NULL);",
    )?;
    tx.execute("INSERT INTO backup_info VALUES (?1, ?2, ?3)", params![FORMAT, now, app_version])?;
    tx.commit()?;
    drop(copy);
    open_checked(out).map(drop)
}

impl Store {
    pub fn library_info(&self) -> Result<BackupInfo> {
        info_of(&self.conn)
    }

    /// Replaces the whole library with a backup, in one step: either all of it or nothing. No other
    /// connection of this program may be in use meanwhile.
    pub fn restore_backup(&mut self, path: &Path) -> Result<()> {
        let source = open_checked(path)?;
        let secrets: HashMap<String, Value> = self
            .list_storages()?
            .into_iter()
            .filter_map(|s| Some((s.id, s.config.get(SECRET_CONFIG)?.clone())))
            .collect();
        let settings = self.get_settings()?;

        rusqlite::backup::Backup::new(&source, &mut self.conn)?.run_to_completion(1000, Duration::ZERO, None)?;

        self.migrate()?;
        self.conn.execute_batch("DROP TABLE IF EXISTS backup_info; DELETE FROM jobs;")?;
        for key in LOCAL_SETTINGS {
            if let Some(value) = settings.get(key) {
                self.set_setting(key, value)?;
            }
        }
        for storage in self.list_storages()? {
            let (Some(secret), Some(mut config)) = (secrets.get(&storage.id), storage.config.as_object().cloned()) else {
                continue;
            };
            config.entry(SECRET_CONFIG).or_insert_with(|| secret.clone());
            self.conn.execute(
                "UPDATE storages SET config_json = ?1 WHERE id = ?2",
                params![Value::Object(config).to_string(), storage.id],
            )?;
        }
        Ok(())
    }

    /// Paths of a few photos spread over a storage, to recognise it at another place.
    pub fn sample_paths(&self, storage_id: &str, limit: i64) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT rel_path FROM media_items WHERE storage_id = ?1 AND deleted = 0 ORDER BY random() LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![storage_id, limit], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Points a storage at another folder with the same content. `abs_of` turns a path inside the
    /// storage into a full one.
    pub fn relocate_storage(&self, storage_id: &str, root: &str, abs_of: impl Fn(&str) -> String) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("UPDATE storages SET root_path = ?1 WHERE id = ?2", params![root, storage_id])?;
        let rows: Vec<(i64, String)> = {
            let mut stmt = tx.prepare("SELECT rowid, rel_path FROM media_items WHERE storage_id = ?1")?;
            stmt.query_map(params![storage_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?
        };
        {
            let mut stmt = tx.prepare("UPDATE media_items SET abs_path = ?1 WHERE rowid = ?2")?;
            for (rowid, rel) in rows {
                stmt.execute(params![abs_of(&rel), rowid])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Ids of some photos that are marked as having a thumbnail.
    pub fn sample_thumbed(&self, limit: i64) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT id FROM media_items WHERE deleted = 0 AND thumb_ready = 1 ORDER BY random() LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The photo or video a face belongs to, and where it is in it.
    pub fn face_position(&self, face_id: &str) -> Result<Option<Position>> {
        Ok(self
            .conn
            .query_row(
                "SELECT media_id, bbox_x, bbox_y, bbox_w, bbox_h, at_ms FROM faces WHERE id = ?1",
                params![face_id],
                read_position,
            )
            .optional()?)
    }

    pub fn set_face_crop_path(&self, face_id: &str, path: &str) -> Result<()> {
        self.conn.execute("UPDATE faces SET crop_path = ?1 WHERE id = ?2", params![path, face_id])?;
        Ok(())
    }
}
