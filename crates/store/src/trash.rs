//! Deleted photos keep their row (`deleted = 2`) while their file waits in the trash folder, so that
//! restoring brings back ratings, albums and people as well.

use std::collections::{HashMap, HashSet};

use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use crate::{FoundFile, Result, Store};

pub(crate) const TRASHED: i64 = 2;

/// Where a file went inside its storage.
#[derive(Debug, Clone)]
pub struct Trashed {
    pub id: String,
    pub rel_path: String,
    pub abs_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TrashItem {
    pub id: String,
    pub storage_id: String,
    pub storage_name: String,
    pub file_name: String,
    pub media_type: String,
    pub is_video: bool,
    pub size_bytes: i64,
    pub duration_ms: Option<i64>,
    pub trashed_at: i64,
    /// Path inside the storage before it was deleted.
    pub original_path: String,
    #[serde(skip)]
    pub abs_path: String,
    #[serde(skip)]
    pub rel_path: String,
    /// The photo this clip belongs to.
    #[serde(skip)]
    pub live_of: Option<String>,
}

impl Store {
    pub(crate) fn mark_one_trashed(conn: &rusqlite::Connection, t: &Trashed, now: i64) -> Result<usize> {
        // A leftover entry of a file that is no longer there must not block the new one.
        conn.execute(
            "DELETE FROM media_items WHERE id <> ?1 AND rel_path = ?2
                AND storage_id = (SELECT storage_id FROM media_items WHERE id = ?1)",
            params![t.id, t.rel_path],
        )?;
        Ok(conn.execute(
            "UPDATE media_items SET deleted = ?1, trashed_at = ?2, trashed_from = rel_path, rel_path = ?3, abs_path = ?4
             WHERE id = ?5 AND deleted <> ?1",
            params![TRASHED, now, t.rel_path, t.abs_path, t.id],
        )?)
    }

    pub fn mark_trashed(&self, files: &[Trashed], now: i64) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let mut count = 0;
        for t in files {
            count += Self::mark_one_trashed(&tx, t, now)?;
        }
        tx.commit()?;
        Ok(count)
    }

    /// Newest deletion first.
    pub fn list_trash(&self) -> Result<Vec<TrashItem>> {
        let mut stmt = self.conn.prepare(
            "SELECT m.id, m.storage_id, s.name, m.file_name, m.media_type, m.size_bytes, m.duration_ms,
                    COALESCE(m.trashed_at, 0), COALESCE(m.trashed_from, m.file_name), m.abs_path, m.rel_path, m.live_of
             FROM media_items m JOIN storages s ON s.id = m.storage_id
             WHERE m.deleted = ?1 ORDER BY m.trashed_at DESC, m.taken_at DESC, m.id",
        )?;
        let rows = stmt.query_map(params![TRASHED], |r| {
            let media_type: String = r.get(4)?;
            let is_video = media_type == "video";
            Ok(TrashItem {
                id: r.get(0)?,
                storage_id: r.get(1)?,
                storage_name: r.get(2)?,
                file_name: r.get(3)?,
                media_type,
                is_video,
                size_bytes: r.get(5)?,
                duration_ms: r.get(6)?,
                trashed_at: r.get(7)?,
                original_path: r.get(8)?,
                abs_path: r.get(9)?,
                rel_path: r.get(10)?,
                live_of: r.get(11)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn trash_count(&self) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM media_items WHERE deleted = ?1 AND live_of IS NULL", params![TRASHED], |r| r.get(0))?)
    }

    /// Whether a photo of the library is registered under this path.
    pub fn is_path_in_use(&self, storage_id: &str, rel_path: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM media_items WHERE storage_id = ?1 AND rel_path = ?2 AND deleted = 0",
                params![storage_id, rel_path],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    /// Put a photo whose file has been moved back into the library.
    pub fn mark_restored(&self, id: &str, rel_path: &str, abs_path: &str, file_name: &str) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM media_items WHERE id <> ?1 AND rel_path = ?2 AND deleted <> 0
                AND storage_id = (SELECT storage_id FROM media_items WHERE id = ?1)",
            params![id, rel_path],
        )?;
        tx.execute(
            "UPDATE media_items SET deleted = 0, trashed_at = NULL, trashed_from = NULL,
                rel_path = ?1, abs_path = ?2, file_name = ?3 WHERE id = ?4 AND deleted = ?5",
            params![rel_path, abs_path, file_name, id, TRASHED],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Bring the entries in line with the files that are really in a storage's trash folder: takes in
    /// files moved there by an older version or another computer, and drops entries whose file is gone.
    /// `found` pairs each file with its original path; `complete` is false if some could not be listed.
    pub fn sync_trash(&self, storage_id: &str, found: &[(FoundFile, String)], complete: bool, now: i64) -> Result<bool> {
        let known: HashMap<String, String> = {
            let mut stmt =
                self.conn.prepare("SELECT rel_path, id FROM media_items WHERE storage_id = ?1 AND deleted = ?2")?;
            stmt.query_map(params![storage_id, TRASHED], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?
        };
        let mut changed = false;
        let mut unknown = Vec::new();
        for (file, original) in found.iter().filter(|(f, _)| !known.contains_key(&f.rel_path)) {
            // Its entry may still be there, marked as missing by a scan.
            let missing: Option<String> = self
                .conn
                .query_row(
                    "SELECT id FROM media_items WHERE storage_id = ?1 AND rel_path = ?2 AND size_bytes = ?3 AND deleted = 1",
                    params![storage_id, original, file.size_bytes],
                    |r| r.get(0),
                )
                .optional()?;
            match missing {
                Some(id) => {
                    let t = Trashed { id, rel_path: file.rel_path.clone(), abs_path: file.abs_path.clone() };
                    self.mark_trashed(&[t], now)?;
                    changed = true;
                }
                None => unknown.push((file.clone(), original)),
            }
        }
        if !unknown.is_empty() {
            let files: Vec<FoundFile> = unknown.iter().map(|(f, _)| f.clone()).collect();
            self.index_files(storage_id, &files, now)?;
            let tx = self.conn.unchecked_transaction()?;
            for (file, original) in &unknown {
                tx.execute(
                    "UPDATE media_items SET deleted = ?1, trashed_at = ?2, trashed_from = ?3
                     WHERE storage_id = ?4 AND rel_path = ?5",
                    params![TRASHED, now, original, storage_id, file.rel_path],
                )?;
            }
            tx.commit()?;
            changed = true;
        }
        if complete {
            let present: HashSet<&str> = found.iter().map(|(f, _)| f.rel_path.as_str()).collect();
            let gone: Vec<String> =
                known.into_iter().filter(|(rel, _)| !present.contains(rel.as_str())).map(|(_, id)| id).collect();
            changed |= self.mark_media_deleted(&gone)? > 0;
        }
        Ok(changed)
    }
}
