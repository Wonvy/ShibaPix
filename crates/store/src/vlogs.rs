//! Edit plans of vlogs, and the questions that are asked to make one.

use std::collections::HashMap;

use chrono::Utc;
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use crate::{MediaFilter, Result, Store};

#[derive(Debug, Clone, Serialize)]
pub struct VlogRow {
    pub id: String,
    /// Goes up with every change, so that nobody overwrites what somebody else did meanwhile.
    pub version: i64,
    pub plan: serde_json::Value,
    /// The last video that was made of it.
    pub output_path: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Just enough of a photo or video to see what belongs together.
#[derive(Debug, Clone, PartialEq)]
pub struct Moment {
    pub id: String,
    pub taken_at: i64,
    pub is_video: bool,
    /// Marked as a favorite or given at least four stars.
    pub liked: bool,
    pub place: Option<(f64, f64)>,
}

const COLS: &str = "id, version, plan, output_path, created_at, updated_at";

fn row(r: &rusqlite::Row) -> rusqlite::Result<VlogRow> {
    let plan: String = r.get(2)?;
    Ok(VlogRow {
        id: r.get(0)?,
        version: r.get(1)?,
        plan: serde_json::from_str(&plan).unwrap_or_default(),
        output_path: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
    })
}

impl Store {
    pub(crate) fn migrate_vlogs(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS vlogs (
                id TEXT PRIMARY KEY,
                version INTEGER NOT NULL,
                plan TEXT NOT NULL,
                output_path TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
             );",
        )?;
        Ok(())
    }

    pub fn list_vlogs(&self) -> Result<Vec<VlogRow>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {COLS} FROM vlogs ORDER BY updated_at DESC, rowid DESC"))?;
        let rows = stmt.query_map([], row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get_vlog(&self, id: &str) -> Result<Option<VlogRow>> {
        Ok(self.conn.query_row(&format!("SELECT {COLS} FROM vlogs WHERE id = ?1"), params![id], row).optional()?)
    }

    pub fn add_vlog(&self, plan: &serde_json::Value) -> Result<String> {
        let (id, now) = (uuid::Uuid::new_v4().to_string(), Utc::now().timestamp());
        self.conn.execute(
            "INSERT INTO vlogs (id, version, plan, created_at, updated_at) VALUES (?1, 1, ?2, ?3, ?3)",
            params![id, serde_json::to_string(plan)?, now],
        )?;
        Ok(id)
    }

    /// False if it is gone, or was changed since `version`.
    pub fn save_vlog(&self, id: &str, version: i64, plan: &serde_json::Value) -> Result<bool> {
        let changed = self.conn.execute(
            "UPDATE vlogs SET plan = ?3, version = version + 1, updated_at = ?4 WHERE id = ?1 AND version = ?2",
            params![id, version, serde_json::to_string(plan)?, Utc::now().timestamp()],
        )?;
        Ok(changed > 0)
    }

    pub fn set_vlog_output(&self, id: &str, path: &str) -> Result<()> {
        self.conn.execute("UPDATE vlogs SET output_path = ?2 WHERE id = ?1", params![id, path])?;
        Ok(())
    }

    pub fn delete_vlog(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM vlogs WHERE id = ?1", params![id])?;
        Ok(())
    }

    /// Oldest first. Only visual items (photos and videos) become moments.
    pub fn moments(&self, filter: &MediaFilter) -> Result<Vec<Moment>> {
        let (filter, rules) = self.resolve_album(filter)?;
        let filter = MediaFilter { limit: None, offset: None, sort: Some("taken_asc".into()), ..filter };
        let cols = "m.id, m.taken_at, m.media_type, m.is_favorite <> 0 OR m.rating >= 4, m.gps_lat, m.gps_lon";
        let (sql, values) = crate::media_query(cols, &filter, rules.as_ref());
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), |r| {
            let media_type: String = r.get(2)?;
            let (lat, lon): (Option<f64>, Option<f64>) = (r.get(4)?, r.get(5)?);
            Ok((
                media_type,
                Moment { id: r.get(0)?, taken_at: r.get(1)?, is_video: false, liked: r.get(3)?, place: lat.zip(lon) },
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (media_type, mut moment) = row?;
            if media_type == "audio" {
                continue;
            }
            moment.is_video = media_type == "video";
            out.push(moment);
        }
        Ok(out)
    }

    /// How many faces a photo has, and the middle of the largest, as parts of width and height.
    pub fn main_faces(&self, media_ids: &[String]) -> Result<HashMap<String, (usize, (f32, f32))>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT media_id, bbox_x + bbox_w / 2, bbox_y + bbox_h / 2 FROM faces
             WHERE media_id IN (SELECT value FROM json_each(?1)) ORDER BY bbox_w * bbox_h DESC",
        )?;
        let rows = stmt.query_map(params![serde_json::to_string(media_ids)?], |r| {
            Ok((r.get::<_, String>(0)?, (r.get::<_, f64>(1)? as f32, r.get::<_, f64>(2)? as f32)))
        })?;
        let mut out = HashMap::new();
        for found in rows {
            let (id, middle) = found?;
            out.entry(id).or_insert((0, middle)).0 += 1;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_in_between_is_noticed() {
        let store = Store::open_in_memory().unwrap();
        let id = store.add_vlog(&serde_json::json!({ "title": "a" })).unwrap();
        assert!(store.save_vlog(&id, 1, &serde_json::json!({ "title": "b" })).unwrap());
        assert!(!store.save_vlog(&id, 1, &serde_json::json!({ "title": "c" })).unwrap());
        let row = store.get_vlog(&id).unwrap().unwrap();
        assert_eq!((row.version, &row.plan["title"]), (2, &serde_json::json!("b")));
        store.set_vlog_output(&id, "x.mp4").unwrap();
        assert_eq!(store.list_vlogs().unwrap()[0].output_path.as_deref(), Some("x.mp4"));
        store.delete_vlog(&id).unwrap();
        assert!(store.get_vlog(&id).unwrap().is_none());
    }
}
