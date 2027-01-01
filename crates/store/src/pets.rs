//! Cats and dogs found in photos, and the pets they were recognised as. Which pet it is, is always
//! the user's word: the app only suggests, and remembers what was turned down.

use std::collections::HashMap;

use chrono::Utc;
use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;
use uuid::Uuid;

use crate::{Result, Store, StoreError, bytes_to_floats, floats_to_bytes};

#[derive(Debug, Clone, Serialize)]
pub struct Pet {
    pub id: String,
    pub name: String,
    pub species: String,
    pub cover_id: Option<String>,
    pub photos: i64,
}

/// One animal in one photo.
#[derive(Debug, Clone, Serialize)]
pub struct Sighting {
    pub id: String,
    pub media_id: String,
    pub species: String,
    /// Left, top, width, height, from 0 to 1.
    pub bbox: [f32; 4],
    /// Where in a video, in milliseconds.
    pub at_ms: Option<i64>,
    pub pet_id: Option<String>,
    pub pet_name: Option<String>,
    pub taken_at: i64,
    /// How alike it is to what was asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub score: Option<f32>,
    #[serde(skip)]
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone)]
pub struct NewSighting {
    pub id: String,
    pub species: String,
    pub bbox: [f32; 4],
    pub at_ms: Option<i64>,
    pub confidence: f32,
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PetWork {
    #[serde(skip)]
    pub rowid: i64,
    pub media_id: String,
    pub abs_path: String,
    pub format: String,
    pub is_video: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SpeciesCount {
    pub photos: i64,
    /// Animals without a name.
    pub unnamed: i64,
}

/// Wrong finds stay as rows without a species, so that they are not found again.
const NOT_A_PET: &str = "";
/// Screenshots are full of animals nobody owns.
const WORTH_LOOKING: &str = "m.deleted = 0 AND m.live_of IS NULL AND m.media_type <> 'audio' AND m.pets_scanned = 0
    AND COALESCE(m.category, '') NOT IN ('screenshot', 'chat_screenshot')
    AND m.storage_id IN (SELECT id FROM storages WHERE enabled = 1 AND kind <> 'r2')";

pub(crate) fn overlap(a: [f32; 4], b: [f32; 4]) -> f32 {
    let side = |i: usize| ((a[i] + a[i + 2]).min(b[i] + b[i + 2]) - a[i].max(b[i])).max(0.0);
    let shared = side(0) * side(1);
    shared / (a[2] * a[3] + b[2] * b[3] - shared).max(1e-6)
}

/// Photo or video, the place in the picture, and for a video the time in milliseconds.
pub type Position = (String, [f32; 4], Option<i64>);

pub(crate) fn read_position(r: &Row<'_>) -> rusqlite::Result<Position> {
    Ok((r.get(0)?, [r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?], r.get(5)?))
}

impl Store {
    pub(crate) fn migrate_pets(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS pets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                species TEXT NOT NULL,
                cover_id TEXT,
                created_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS pet_sightings (
                id TEXT PRIMARY KEY,
                media_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
                species TEXT NOT NULL,
                x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
                at_ms INTEGER,
                confidence REAL NOT NULL,
                embedding BLOB NOT NULL,
                pet_id TEXT REFERENCES pets(id) ON DELETE SET NULL
             );
             CREATE INDEX IF NOT EXISTS idx_sightings_media ON pet_sightings(media_id);
             CREATE INDEX IF NOT EXISTS idx_sightings_pet ON pet_sightings(pet_id);
             CREATE TABLE IF NOT EXISTS pet_refusals (
                sighting_id TEXT NOT NULL REFERENCES pet_sightings(id) ON DELETE CASCADE,
                pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
                PRIMARY KEY (sighting_id, pet_id)
             ) WITHOUT ROWID;",
        )?;
        Ok(())
    }

    /// Newest photos nobody has looked at for pets, after the given ones.
    pub fn list_pet_work(&self, storage_id: &str, before: (i64, i64), limit: i64) -> Result<Vec<(i64, PetWork)>> {
        self.work_query(WORTH_LOOKING, storage_id, before, limit)
    }

    pub(crate) fn work_query(
        &self,
        which: &str,
        storage_id: &str,
        before: (i64, i64),
        limit: i64,
    ) -> Result<Vec<(i64, PetWork)>> {
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT m.taken_at, m.rowid, m.id, m.abs_path, m.format, m.media_type = 'video' FROM media_items m
             WHERE m.deleted = 0 AND m.live_of IS NULL AND m.media_type <> 'audio' AND {which} AND m.storage_id = ?1 AND (m.taken_at, m.rowid) < (?2, ?3)
             ORDER BY m.taken_at DESC, m.rowid DESC LIMIT ?4"
        ))?;
        let rows = stmt.query_map(params![storage_id, before.0, before.1, limit], |r| {
            let work = PetWork {
                rowid: r.get(1)?,
                media_id: r.get(2)?,
                abs_path: r.get(3)?,
                format: r.get(4)?,
                is_video: r.get(5)?,
            };
            Ok((r.get(0)?, work))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn count_pet_work(&self) -> Result<i64> {
        Ok(self.conn.query_row(&format!("SELECT COUNT(*) FROM media_items m WHERE {WORTH_LOOKING}"), [], |r| r.get(0))?)
    }

    /// What was found in a photo. Finds the user has already judged are kept instead of new ones in
    /// the same place. Returns the ids that were added.
    pub fn save_sightings(&self, media_id: &str, found: &[NewSighting]) -> Result<Vec<String>> {
        let tx = self.conn.unchecked_transaction()?;
        let added = Self::save_sightings_tx(&tx, media_id, found)?;
        tx.commit()?;
        Ok(added)
    }

    /// Commit an entire batch of pet scan results in a single fast WAL transaction.
    pub fn save_sightings_batch(&self, batch: &[(&str, &[NewSighting])]) -> Result<usize> {
        if batch.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut added = 0usize;
        for (media_id, found) in batch {
            added += Self::save_sightings_tx(&tx, media_id, found)?.len();
        }
        tx.commit()?;
        Ok(added)
    }

    fn save_sightings_tx(
        tx: &rusqlite::Transaction<'_>,
        media_id: &str,
        found: &[NewSighting],
    ) -> Result<Vec<String>> {
        tx.execute(
            "DELETE FROM pet_sightings WHERE media_id = ?1 AND pet_id IS NULL AND species <> ?2
                AND id NOT IN (SELECT sighting_id FROM pet_refusals)",
            params![media_id, NOT_A_PET],
        )?;
        let judged: Vec<([f32; 4], Option<i64>)> = tx
            .prepare_cached("SELECT x, y, w, h, at_ms FROM pet_sightings WHERE media_id = ?1")?
            .query_map(params![media_id], |r| Ok(([r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?], r.get(4)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut added = Vec::new();
        let is_new = |s: &NewSighting| judged.iter().all(|(b, at)| *at != s.at_ms || overlap(*b, s.bbox) < 0.5);
        for s in found.iter().filter(|s| is_new(s)) {
            tx.prepare_cached(
                "INSERT INTO pet_sightings (id, media_id, species, x, y, w, h, confidence, embedding, at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            )?
            .execute(params![
                s.id, media_id, s.species, s.bbox[0], s.bbox[1], s.bbox[2], s.bbox[3], s.confidence,
                floats_to_bytes(&s.embedding), s.at_ms
            ])?;
            added.push(s.id.clone());
        }
        tx.execute("UPDATE media_items SET pets_scanned = 1 WHERE id = ?1", params![media_id])?;
        Ok(added)
    }

    pub fn list_pets(&self) -> Result<Vec<Pet>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT p.id, p.name, p.species, COUNT(DISTINCT m.id) AS photos,
                COALESCE(
                    (SELECT c.id FROM pet_sightings c WHERE c.id = p.cover_id AND c.pet_id = p.id),
                    (SELECT c.id FROM pet_sightings c WHERE c.pet_id = p.id ORDER BY c.confidence * c.w * c.h DESC LIMIT 1))
             FROM pets p
             LEFT JOIN pet_sightings s ON s.pet_id = p.id
             LEFT JOIN media_items m ON m.id = s.media_id AND m.deleted = 0
             GROUP BY p.id ORDER BY photos DESC, p.name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Pet { id: r.get(0)?, name: r.get(1)?, species: r.get(2)?, photos: r.get(3)?, cover_id: r.get(4)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get_pet(&self, id: &str) -> Result<Pet> {
        self.list_pets()?.into_iter().find(|p| p.id == id).ok_or_else(|| StoreError::NotFound(format!("pet {id}")))
    }

    pub fn species_counts(&self) -> Result<HashMap<String, SpeciesCount>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT s.species, COUNT(DISTINCT s.media_id), SUM(s.pet_id IS NULL)
             FROM pet_sightings s JOIN media_items m ON m.id = s.media_id AND m.deleted = 0
             WHERE s.species <> '' GROUP BY s.species",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, SpeciesCount { photos: r.get(1)?, unnamed: r.get(2)? })))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Finds of photos that are not deleted, newest first.
    fn sightings(&self, tail: &str, args: &[&dyn rusqlite::ToSql], looks: bool) -> Result<Vec<Sighting>> {
        let look = if looks { "s.embedding" } else { "x''" };
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT s.id, s.media_id, s.species, s.x, s.y, s.w, s.h, s.pet_id, m.taken_at, {look}, p.name, s.at_ms
             FROM pet_sightings s JOIN media_items m ON m.id = s.media_id AND m.deleted = 0
             LEFT JOIN pets p ON p.id = s.pet_id
             WHERE s.species <> '' AND {tail}"
        ))?;
        let read = |r: &Row<'_>| {
            Ok(Sighting {
                id: r.get(0)?,
                media_id: r.get(1)?,
                species: r.get(2)?,
                bbox: [r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?],
                at_ms: r.get(11)?,
                pet_id: r.get(7)?,
                pet_name: r.get(10)?,
                taken_at: r.get(8)?,
                score: None,
                embedding: bytes_to_floats(r.get_ref(9)?.as_blob()?),
            })
        };
        let rows = stmt.query_map(args, read)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn unnamed_sightings(&self, species: &str, limit: i64, offset: i64) -> Result<Vec<Sighting>> {
        self.sightings(
            "s.species = ?1 AND s.pet_id IS NULL ORDER BY m.taken_at DESC, s.id LIMIT ?2 OFFSET ?3",
            params![species, limit, offset],
            false,
        )
    }

    pub fn sightings_of_pet(&self, pet_id: &str) -> Result<Vec<Sighting>> {
        self.sightings("s.pet_id = ?1 ORDER BY m.taken_at DESC, s.id", params![pet_id], false)
    }

    pub fn sightings_in_photo(&self, media_id: &str) -> Result<Vec<Sighting>> {
        self.sightings("s.media_id = ?1 ORDER BY s.x", params![media_id], false)
    }

    /// Everything of one species with its looks, to compare.
    pub fn looks_of_species(&self, species: &str) -> Result<Vec<Sighting>> {
        self.sightings("s.species = ?1 ORDER BY m.taken_at DESC, s.id", params![species], true)
    }

    /// Finds that are not this pet, according to the user.
    pub fn refused_for_pet(&self, pet_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare_cached("SELECT sighting_id FROM pet_refusals WHERE pet_id = ?1")?;
        let rows = stmt.query_map(params![pet_id], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn create_pet(&self, name: &str, species: &str, sighting_ids: &[String]) -> Result<Pet> {
        let id = Uuid::new_v4().to_string();
        self.conn.execute(
            "INSERT INTO pets (id, name, species, cover_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, name, species, sighting_ids.first(), Utc::now().timestamp()],
        )?;
        self.assign_sightings(sighting_ids, Some(&id))?;
        self.get_pet(&id)
    }

    /// `None` takes the name away again.
    pub fn assign_sightings(&self, ids: &[String], pet_id: Option<&str>) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for id in ids {
            tx.prepare_cached("UPDATE pet_sightings SET pet_id = ?2 WHERE id = ?1")?.execute(params![id, pet_id])?;
            tx.prepare_cached("DELETE FROM pet_refusals WHERE sighting_id = ?1 AND pet_id = ?2")?
                .execute(params![id, pet_id])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// These are not this pet, whether it was only suggested or already accepted.
    pub fn refuse_sightings(&self, ids: &[String], pet_id: &str) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for id in ids {
            tx.prepare_cached("UPDATE pet_sightings SET pet_id = NULL WHERE id = ?1 AND pet_id = ?2")?
                .execute(params![id, pet_id])?;
            tx.prepare_cached("INSERT OR IGNORE INTO pet_refusals (sighting_id, pet_id) VALUES (?1, ?2)")?
                .execute(params![id, pet_id])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Not a cat or dog at all.
    pub fn dismiss_sightings(&self, ids: &[String]) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for id in ids {
            tx.prepare_cached("UPDATE pet_sightings SET species = ?2, pet_id = NULL WHERE id = ?1")?
                .execute(params![id, NOT_A_PET])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn rename_pet(&self, id: &str, name: &str) -> Result<Pet> {
        self.conn.execute("UPDATE pets SET name = ?2 WHERE id = ?1", params![id, name])?;
        self.get_pet(id)
    }

    /// The photos stay, only the name goes.
    pub fn delete_pet(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM pets WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn sighting_position(&self, id: &str) -> Result<Option<Position>> {
        Ok(self
            .conn
            .query_row("SELECT media_id, x, y, w, h, at_ms FROM pet_sightings WHERE id = ?1", params![id], read_position)
            .optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FoundFile, MediaFilter, NewStorage, StorageKind};

    #[test]
    fn remembers_what_the_user_said() {
        let s = Store::open_in_memory().unwrap();
        let sid = s
            .add_storage(NewStorage {
                name: "T".into(),
                kind: StorageKind::Local,
                root_path: "/r".into(),
                config: serde_json::json!({}),
            })
            .unwrap()
            .id;
        let file = |i: usize| FoundFile {
            id: format!("m{i}"),
            rel_path: format!("{i}.jpg"),
            abs_path: format!("/r/{i}.jpg"),
            file_name: format!("{i}.jpg"),
            media_type: "image",
            format: "jpeg",
            mime_type: "image/jpeg",
            size_bytes: 1,
            modified_at: i as i64,
        };
        s.index_files(&sid, &[file(1), file(2), file(3)], 1).unwrap();
        assert_eq!(s.count_pet_work().unwrap(), 3);
        let first = s.list_pet_work(&sid, (i64::MAX, i64::MAX), 2).unwrap();
        assert_eq!(first.iter().map(|(_, w)| w.media_id.as_str()).collect::<Vec<_>>(), ["m3", "m2"]);
        let rest = s.list_pet_work(&sid, (first[1].0, first[1].1.rowid), 2).unwrap();
        assert_eq!(rest.len(), 1);

        let find = |id: &str, x: f32| NewSighting {
            id: id.into(),
            species: "dog".into(),
            bbox: [x, 0.0, 0.3, 0.5],
            at_ms: None,
            confidence: 0.9,
            embedding: vec![x, 1.0],
        };
        s.save_sightings("m1", &[find("a", 0.0), find("b", 0.5)]).unwrap();
        s.save_sightings("m2", &[find("c", 0.0)]).unwrap();
        assert_eq!(s.count_pet_work().unwrap(), 1);
        let rex = s.create_pet("Rex", "dog", &["a".into(), "c".into()]).unwrap();
        assert_eq!((rex.photos, rex.cover_id.as_deref()), (2, Some("a")));
        assert_eq!(s.unnamed_sightings("dog", 9, 0).unwrap().len(), 1);
        s.refuse_sightings(&["c".into()], &rex.id).unwrap();
        assert_eq!(s.refused_for_pet(&rex.id).unwrap(), ["c"]);
        assert_eq!(s.looks_of_species("dog").unwrap()[1].embedding.len(), 2);

        let by = |f: MediaFilter| s.list_media(&f).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(by(MediaFilter { pet_id: Some(rex.id.clone()), ..Default::default() }), ["m1"]);
        assert_eq!(by(MediaFilter { species: Some("dog".into()), ..Default::default() }), ["m2", "m1"]);
        assert_eq!(by(MediaFilter { query: Some("rex".into()), ..Default::default() }), ["m1"]);

        // Looking again: what was judged stays, the rest is new.
        s.dismiss_sightings(&["b".into()]).unwrap();
        s.conn.execute("UPDATE media_items SET pets_scanned = 0", []).unwrap();
        assert_eq!(s.save_sightings("m1", &[find("a2", 0.02), find("b2", 0.5)]).unwrap(), Vec::<String>::new());
        assert_eq!(s.save_sightings("m2", &[find("c2", 0.0), find("d", 0.6)]).unwrap(), ["d"]);
        assert_eq!(s.sightings_in_photo("m1").unwrap().len(), 1, "a wrong find is not shown");
        assert_eq!(s.species_counts().unwrap()["dog"].unnamed, 2);

        s.delete_pet(&rex.id).unwrap();
        assert!(s.sightings_in_photo("m1").unwrap()[0].pet_id.is_none(), "the photo stays");
    }
}
