//! What people did with the photos of one folder (stars, tags, albums, names), as a small database
//! that lives in that folder, and putting the ones of several computers together. For every single
//! mark the newest change wins, so the order in which the files are read does not matter.

use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hasher};
use std::path::Path;

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction, params};
use uuid::Uuid;

use crate::pets::overlap;
use crate::{MediaFilter, Result, Store, StoreError, bytes_to_floats, floats_to_bytes};

/// Raised when an older version could no longer read the file correctly.
const FORMAT: i64 = 1;
/// People the app found but the user did not name yet are not worth telling others about.
const AUTO_NAME: &str = "Person [0-9]*";
/// Stands for the folder itself in the rules of an album.
const HERE: &str = "@here";
/// Far in the future, so that a broken clock elsewhere cannot overflow ours.
const LATEST: i64 = 1 << 40;

const TABLES: [(&str, &str); 9] = [
    ("marks", "rel TEXT, kind TEXT, value INTEGER, at INTEGER"),
    ("places", "rel TEXT, lat REAL, lon REAL, at INTEGER"),
    ("tags", "rel TEXT, tag TEXT, present INTEGER, at INTEGER"),
    ("albums", "id TEXT, alive INTEGER, name TEXT, description TEXT, rules TEXT, created_at INTEGER, at INTEGER"),
    ("members", "rel TEXT, album TEXT, present INTEGER, added_at INTEGER, at INTEGER"),
    ("names", "kind TEXT, id TEXT, name TEXT, species TEXT, at INTEGER"),
    (
        "faces",
        "rel TEXT, x REAL, y REAL, w REAL, h REAL, ms INTEGER, person TEXT, at INTEGER, confidence REAL, look BLOB",
    ),
    (
        "animals",
        "rel TEXT, x REAL, y REAL, w REAL, h REAL, ms INTEGER, species TEXT, pet TEXT, at INTEGER, confidence REAL,
         look BLOB",
    ),
    ("refusals", "rel TEXT, x REAL, y REAL, w REAL, h REAL, ms INTEGER, pet TEXT"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Merge {
    /// The newest change of every mark wins.
    Newest,
    /// This library was put back to an earlier state on purpose, so it wins everywhere.
    Mine,
}

#[derive(Debug, Default)]
pub struct MergeReport {
    pub changed: usize,
    /// Paths the file knows and this library does not.
    pub unknown: Vec<String>,
}

fn invalid(reason: &str) -> StoreError {
    StoreError::InvalidBackup(reason.into())
}

/// Notes the time of a change. Always later than the change before, even if the clock was set back.
fn touch(kind: &str, a: &str, b: &str) -> String {
    let row = format!("kind = '{kind}' AND a = {a} AND b = {b}");
    format!(
        "UPDATE edits SET at = MAX(at + 1, unixepoch()) WHERE {row};
         INSERT INTO edits (kind, a, b, at) SELECT '{kind}', {a}, {b}, unixepoch()
            WHERE NOT EXISTS (SELECT 1 FROM edits WHERE {row});"
    )
}

/// Four signs per number instead of four bytes are plenty for comparing looks.
fn pack(look: &[f32]) -> Vec<u8> {
    let top = look.iter().fold(0f32, |m, v| m.max(v.abs())).max(1e-9);
    let mut out = top.to_le_bytes().to_vec();
    out.extend(look.iter().map(|v| (v / top * 127.0).round() as i8 as u8));
    out
}

fn unpack(bytes: &[u8]) -> Vec<f32> {
    let Some((top, rest)) = bytes.split_first_chunk::<4>() else { return Vec::new() };
    let top = f32::from_le_bytes(*top);
    if !top.is_finite() || rest.len() > 4096 {
        return Vec::new();
    }
    rest.iter().map(|b| *b as i8 as f32 / 127.0 * top).collect()
}

/// The rules of an album in a form that means the same on every computer. `None` if they are about
/// another folder.
fn rules_out(rules: &str, storage_id: &str) -> Option<String> {
    let mut value: serde_json::Value = serde_json::from_str(rules).ok()?;
    match value.get("storage_id").and_then(|v| v.as_str()) {
        Some(id) if id == storage_id => value["storage_id"] = HERE.into(),
        Some(_) => return None,
        None => {}
    }
    Some(value.to_string())
}

fn rules_in(rules: &str, storage_id: &str) -> Option<String> {
    let mut filter: MediaFilter = serde_json::from_str(rules).ok()?;
    if filter.storage_id.is_some() {
        filter.storage_id = Some(storage_id.to_string());
    }
    serde_json::to_string(&filter).ok()
}

type Spot = ([f32; 4], Option<i64>);

fn same_spot(a: &Spot, b: &Spot) -> bool {
    let same_time = match (a.1, b.1) {
        (None, None) => true,
        (Some(a), Some(b)) => (a - b).abs() <= 1500,
        _ => false,
    };
    same_time && overlap(a.0, b.0) >= 0.5
}

fn spot(r: &rusqlite::Row<'_>, first: usize) -> rusqlite::Result<Spot> {
    Ok(([r.get(first)?, r.get(first + 1)?, r.get(first + 2)?, r.get(first + 3)?], r.get(first + 4)?))
}

/// Inside the picture, and not a bogus number.
fn sane(b: &[f32; 4]) -> bool {
    b.iter().all(|v| v.is_finite() && (-0.5..=1.5).contains(v)) && b[2] > 0.0 && b[3] > 0.0
}

/// A number for all that is in the file, to see whether it is worth writing again.
fn digest_of(conn: &Connection) -> Result<String> {
    let mut hash = DefaultHasher::new();
    for (table, cols) in TABLES {
        let order: Vec<String> = (1..=cols.split(',').count()).map(|i| i.to_string()).collect();
        let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY {}", order.join(",")))?;
        let n = stmt.column_count();
        hash.write(table.as_bytes());
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            for i in 0..n {
                match row.get_ref(i)? {
                    ValueRef::Null => hash.write_u8(0),
                    ValueRef::Integer(v) => hash.write_i64(v),
                    ValueRef::Real(v) => hash.write_u64(v.to_bits()),
                    ValueRef::Text(v) | ValueRef::Blob(v) => {
                        hash.write_usize(v.len());
                        hash.write(v);
                    }
                }
            }
        }
    }
    Ok(format!("{:016x}", hash.finish()))
}

/// Writes what is known about the photos of a storage to the new file `out`, over a connection of its
/// own. Returns a digest of the content, or `None` if there is nothing to tell.
pub fn write_folder_data(db: &Path, storage_id: &str, out: &Path, app_version: &str) -> Result<Option<String>> {
    // Attaching a new file needs the right to create one.
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db, flags)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.execute("ATTACH ?1 AS f", params![out.to_string_lossy()])?;
    conn.execute_batch("PRAGMA f.journal_mode = OFF; PRAGMA f.synchronous = OFF;")?;
    let tx = conn.unchecked_transaction()?;
    for (table, cols) in TABLES {
        tx.execute(&format!("CREATE TABLE f.{table} ({cols})"), [])?;
    }
    // Photos in the recycle bin come back with their marks from the library itself.
    let mine = "JOIN media_items m ON m.id = %a AND m.storage_id = ?1 AND m.deleted = 0";
    let on = |a: &str| mine.replace("%a", a);
    for (kind, column) in [("fav", "is_favorite"), ("rating", "rating")] {
        tx.execute(
            &format!(
                "INSERT INTO f.marks SELECT m.rel_path, '{kind}', m.{column}, COALESCE(e.at, 1) FROM media_items m
                 LEFT JOIN edits e ON e.kind = '{kind}' AND e.a = m.id AND e.b = ''
                 WHERE m.storage_id = ?1 AND m.deleted = 0 AND (m.{column} <> 0 OR e.at IS NOT NULL)"
            ),
            params![storage_id],
        )?;
    }
    tx.execute(
        &format!(
            "INSERT INTO f.marks SELECT m.rel_path, 'taken', m.taken_at, e.at FROM edits e {} WHERE e.kind = 'taken'",
            on("e.a")
        ),
        params![storage_id],
    )?;
    tx.execute(
        &format!(
            "INSERT INTO f.places SELECT m.rel_path, m.gps_lat, m.gps_lon, e.at FROM edits e {} WHERE e.kind = 'gps'",
            on("e.a")
        ),
        params![storage_id],
    )?;
    tx.execute(
        &format!(
            "INSERT INTO f.tags
             SELECT m.rel_path, t.tag, 1, COALESCE(e.at, 1) FROM media_tags t {}
                LEFT JOIN edits e ON e.kind = 'tag' AND e.a = t.media_id AND e.b = lower(t.tag)
             UNION ALL
             SELECT m.rel_path, e.b, 0, e.at FROM edits e {}
                WHERE e.kind = 'tag' AND NOT EXISTS (SELECT 1 FROM media_tags t WHERE t.tag = e.b AND t.media_id = e.a)",
            on("t.media_id"),
            on("e.a")
        ),
        params![storage_id],
    )?;

    // Albums with photos in this folder or with rules, and the ids of deleted ones.
    let albums: Vec<(String, String, String, Option<String>, i64, i64)> = tx
        .prepare(&format!(
            "SELECT a.id, a.name, a.description, a.rules, a.created_at, COALESCE(e.at, 1) FROM albums a
             LEFT JOIN edits e ON e.kind = 'album' AND e.a = a.id AND e.b = ''
             WHERE a.rules IS NOT NULL OR EXISTS (SELECT 1 FROM album_media am {} WHERE am.album_id = a.id)",
            on("am.media_id")
        ))?
        .query_map(params![storage_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (id, name, description, rules, created_at, at) in albums {
        let rules = match rules.map(|r| rules_out(&r, storage_id)) {
            Some(None) => continue,
            rules => rules.flatten(),
        };
        tx.execute(
            "INSERT INTO f.albums VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6)",
            params![id, name, description, rules, created_at, at],
        )?;
    }
    tx.execute(
        "INSERT INTO f.albums SELECT e.a, 0, '', '', NULL, 0, e.at FROM edits e
         WHERE e.kind = 'album' AND NOT EXISTS (SELECT 1 FROM albums a WHERE a.id = e.a)",
        [],
    )?;
    tx.execute(
        &format!(
            "INSERT INTO f.members
             SELECT m.rel_path, am.album_id, 1, am.added_at, COALESCE(e.at, 1) FROM album_media am {}
                LEFT JOIN edits e ON e.kind = 'in' AND e.a = am.media_id AND e.b = am.album_id
             UNION ALL
             SELECT m.rel_path, e.b, 0, 0, e.at FROM edits e {}
                WHERE e.kind = 'in' AND EXISTS (SELECT 1 FROM albums a WHERE a.id = e.b)
                    AND NOT EXISTS (SELECT 1 FROM album_media am WHERE am.album_id = e.b AND am.media_id = e.a)",
            on("am.media_id"),
            on("e.a")
        ),
        params![storage_id],
    )?;

    // Faces of people with a name, and those the user took a name away from.
    let mut people = HashSet::new();
    let mut stmt = tx.prepare(&format!(
        "SELECT m.rel_path, f.bbox_x, f.bbox_y, f.bbox_w, f.bbox_h, f.at_ms, p.id, COALESCE(e.at, 1), f.confidence, f.embedding
         FROM faces f {} LEFT JOIN persons p ON p.id = f.person_id AND p.name NOT GLOB '{AUTO_NAME}'
         LEFT JOIN edits e ON e.kind = 'face' AND e.a = f.id AND e.b = ''
         WHERE p.id IS NOT NULL OR e.at IS NOT NULL",
        on("f.media_id")
    ))?;
    let mut rows = stmt.query(params![storage_id])?;
    while let Some(r) = rows.next()? {
        let (at, person): (Spot, Option<String>) = (spot(r, 1)?, r.get(6)?);
        tx.prepare_cached("INSERT INTO f.faces VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)")?.execute(params![
            r.get::<_, String>(0)?, at.0[0], at.0[1], at.0[2], at.0[3], at.1, person, r.get::<_, i64>(7)?,
            r.get::<_, f64>(8)?, pack(&bytes_to_floats(r.get_ref(9)?.as_blob().unwrap_or_default()))
        ])?;
        people.extend(person);
    }
    drop(rows);
    drop(stmt);

    // Animals with a name, and those the user said something else about.
    let mut pets = HashSet::new();
    let mut stmt = tx.prepare(&format!(
        "SELECT m.rel_path, s.x, s.y, s.w, s.h, s.at_ms, s.species, s.pet_id, COALESCE(e.at, 1), s.confidence, s.embedding,
                (SELECT json_group_array(pet_id) FROM pet_refusals r WHERE r.sighting_id = s.id)
         FROM pet_sightings s {} LEFT JOIN edits e ON e.kind = 'animal' AND e.a = s.id AND e.b = ''
         WHERE s.pet_id IS NOT NULL OR s.species = '' OR e.at IS NOT NULL
            OR EXISTS (SELECT 1 FROM pet_refusals r WHERE r.sighting_id = s.id)",
        on("s.media_id")
    ))?;
    let mut rows = stmt.query(params![storage_id])?;
    while let Some(r) = rows.next()? {
        let (rel, at, pet): (String, Spot, Option<String>) = (r.get(0)?, spot(r, 1)?, r.get(7)?);
        tx.prepare_cached("INSERT INTO f.animals VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)")?.execute(params![
            rel, at.0[0], at.0[1], at.0[2], at.0[3], at.1, r.get::<_, String>(6)?, pet, r.get::<_, i64>(8)?,
            r.get::<_, f64>(9)?, pack(&bytes_to_floats(r.get_ref(10)?.as_blob().unwrap_or_default()))
        ])?;
        pets.extend(pet);
        let refused: Vec<String> = serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or_default();
        for pet in refused {
            tx.prepare_cached("INSERT INTO f.refusals VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")?
                .execute(params![rel, at.0[0], at.0[1], at.0[2], at.0[3], at.1, pet])?;
        }
    }
    drop(rows);
    drop(stmt);
    for (kind, table, species, ids) in [("person", "persons", "''", people), ("pet", "pets", "species", pets)] {
        for id in ids {
            tx.prepare_cached(&format!(
                "INSERT INTO f.names SELECT '{kind}', t.id, t.name, {species}, COALESCE(e.at, 1) FROM {table} t
                 LEFT JOIN edits e ON e.kind = '{kind}' AND e.a = t.id AND e.b = '' WHERE t.id = ?1"
            ))?
            .execute(params![id])?;
        }
    }
    tx.commit()?;
    conn.execute("DETACH f", [])?;

    let copy = Connection::open(out)?;
    let empty = TABLES.iter().try_fold(true, |empty, (table, _)| -> Result<bool> {
        // That something was deleted is only worth telling along with something else.
        let real = if *table == "albums" { "WHERE alive = 1" } else { "" };
        Ok(empty && copy.query_row(&format!("SELECT COUNT(*) = 0 FROM {table} {real}"), [], |r| r.get(0))?)
    })?;
    let digest = digest_of(&copy)?;
    copy.execute_batch("CREATE TABLE info (format INTEGER, app_version TEXT, digest TEXT)")?;
    copy.execute("INSERT INTO info VALUES (?1, ?2, ?3)", params![FORMAT, app_version, digest])?;
    Ok((!empty).then_some(digest))
}

/// Opens a file from a folder for reading and makes sure it is intact and one this version understands.
fn open_checked(path: &Path) -> Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let format = conn.query_row("SELECT format FROM info", [], |r| r.get::<_, i64>(0));
    match format {
        Ok(f) if f > FORMAT => return Err(invalid("made by a newer version of ShibaPix")),
        Ok(_) => {}
        Err(_) => return Err(invalid("not made by ShibaPix")),
    }
    let ok: String = conn.query_row("PRAGMA quick_check(1)", [], |r| r.get(0)).map_err(|_| invalid("damaged"))?;
    if ok != "ok" {
        return Err(invalid("damaged"));
    }
    Ok(conn)
}

pub fn folder_data_digest(path: &Path) -> Result<String> {
    Ok(open_checked(path)?.query_row("SELECT digest FROM info", [], |r| r.get(0))?)
}

/// One merge in progress.
struct Merging<'a> {
    tx: &'a Transaction<'a>,
    how: Merge,
    changed: usize,
}

impl Merging<'_> {
    fn note(&self, kind: &str, a: &str, b: &str, at: i64) -> Result<()> {
        self.tx
            .prepare_cached("INSERT OR REPLACE INTO edits (kind, a, b, at) VALUES (?1, ?2, ?3, ?4)")?
            .execute(params![kind, a, b, at])?;
        Ok(())
    }

    /// Whether to take over their value. `blank` is what a mark is before anybody touches it. After
    /// applying it, the caller `note`s their time.
    fn take<T: Ord>(&mut self, key: (&str, &str, &str), mine: &T, blank: &T, theirs: &T, their_at: i64) -> Result<bool> {
        let their_at = their_at.clamp(0, LATEST);
        let (kind, a, b) = key;
        let known: Option<i64> = self
            .tx
            .prepare_cached("SELECT at FROM edits WHERE kind = ?1 AND a = ?2 AND b = ?3")?
            .query_row(params![kind, a, b], |r| r.get(0))
            .optional()?;
        let my_at = known.unwrap_or(if mine == blank { 0 } else { 1 });
        if mine == theirs {
            if their_at > my_at {
                self.note(kind, a, b, their_at)?;
            }
            return Ok(false);
        }
        if (their_at, theirs) <= (my_at, mine) {
            return Ok(false);
        }
        if self.how == Merge::Mine {
            self.note(kind, a, b, their_at + 1)?;
            return Ok(false);
        }
        self.changed += 1;
        Ok(true)
    }

    fn exists(&self, table: &str, id: &str) -> Result<bool> {
        let sql = format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1)");
        Ok(self.tx.prepare_cached(&sql)?.query_row(params![id], |r| r.get(0))?)
    }
}

fn read<T>(conn: &Connection, sql: &str, row: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

struct TheirFind {
    rel: String,
    spot: Spot,
    species: String,
    who: Option<String>,
    at: i64,
    confidence: f64,
    look: Vec<f32>,
}

impl Store {
    pub(crate) fn migrate_folder_data(&self) -> Result<()> {
        let mut sql = String::from(
            "CREATE TABLE IF NOT EXISTS edits (
                kind TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL,
                PRIMARY KEY (kind, a, b)
             ) WITHOUT ROWID;",
        );
        let named = |id: &str| format!("EXISTS (SELECT 1 FROM persons WHERE id = {id} AND name NOT GLOB '{AUTO_NAME}')");
        // When a photo goes, what was attached to it goes too. That is not the user removing a tag.
        let photo = "EXISTS (SELECT 1 FROM media_items WHERE id = OLD.media_id)";
        for (name, event, when, note) in [
            (
                "fav",
                "UPDATE OF is_favorite ON media_items",
                "OLD.is_favorite IS NOT NEW.is_favorite".to_string(),
                touch("fav", "NEW.id", "''"),
            ),
            (
                "rating",
                "UPDATE OF rating ON media_items",
                "OLD.rating IS NOT NEW.rating".to_string(),
                touch("rating", "NEW.id", "''"),
            ),
            ("tag_add", "INSERT ON media_tags", "1".to_string(), touch("tag", "NEW.media_id", "lower(NEW.tag)")),
            ("tag_del", "DELETE ON media_tags", photo.to_string(), touch("tag", "OLD.media_id", "lower(OLD.tag)")),
            ("in_add", "INSERT ON album_media", "1".to_string(), touch("in", "NEW.media_id", "NEW.album_id")),
            (
                "in_del",
                "DELETE ON album_media",
                format!("{photo} AND EXISTS (SELECT 1 FROM albums WHERE id = OLD.album_id)"),
                touch("in", "OLD.media_id", "OLD.album_id"),
            ),
            ("album_add", "INSERT ON albums", "1".to_string(), touch("album", "NEW.id", "''")),
            (
                "album_edit",
                "UPDATE OF name, description, rules ON albums",
                "(OLD.name, OLD.description, OLD.rules) IS NOT (NEW.name, NEW.description, NEW.rules)".to_string(),
                touch("album", "NEW.id", "''"),
            ),
            ("album_del", "DELETE ON albums", "1".to_string(), touch("album", "OLD.id", "''")),
            ("person", "UPDATE OF name ON persons", "OLD.name <> NEW.name".to_string(), touch("person", "NEW.id", "''")),
            ("pet", "UPDATE OF name ON pets", "OLD.name <> NEW.name".to_string(), touch("pet", "NEW.id", "''")),
            (
                "face",
                "UPDATE OF person_id ON faces",
                format!(
                    "OLD.person_id IS NOT NEW.person_id AND ({} OR {})",
                    named("OLD.person_id"),
                    named("NEW.person_id")
                ),
                touch("face", "NEW.id", "''"),
            ),
            (
                "animal",
                "UPDATE OF pet_id, species ON pet_sightings",
                "(OLD.pet_id, OLD.species) IS NOT (NEW.pet_id, NEW.species)".to_string(),
                touch("animal", "NEW.id", "''"),
            ),
            (
                "photo_gone",
                "DELETE ON media_items",
                "1".to_string(),
                "DELETE FROM edits WHERE kind IN ('fav', 'rating', 'gps', 'tag', 'in', 'taken') AND a = OLD.id;".to_string(),
            ),
            (
                "face_gone",
                "DELETE ON faces",
                "1".to_string(),
                "DELETE FROM edits WHERE kind = 'face' AND a = OLD.id;".to_string(),
            ),
            (
                "animal_gone",
                "DELETE ON pet_sightings",
                "1".to_string(),
                "DELETE FROM edits WHERE kind = 'animal' AND a = OLD.id;".to_string(),
            ),
        ] {
            sql += &format!("CREATE TRIGGER IF NOT EXISTS edit_{name} AFTER {event} WHEN {when} BEGIN {note} END;");
        }
        self.conn.execute_batch(&sql)?;
        Ok(())
    }

    /// Changes whenever something is edited or photos come and go.
    pub fn edits_mark(&self) -> Result<(i64, i64, i64)> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(at), 0), (SELECT COUNT(*) FROM media_items WHERE deleted = 0) FROM edits",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?)
    }

    pub(crate) fn note_place(&self, media_id: &str) -> Result<()> {
        self.conn.execute_batch(&touch("gps", &format!("'{}'", media_id.replace('\'', "''")), "''"))?;
        Ok(())
    }

    pub(crate) fn note_taken_at(&self, media_id: &str) -> Result<()> {
        self.conn.execute_batch(&touch("taken", &format!("'{}'", media_id.replace('\'', "''")), "''"))?;
        Ok(())
    }

    /// The app only guessed who this is, so anything a person said elsewhere counts for more.
    pub fn note_guess(&self, face_id: &str) -> Result<()> {
        self.conn
            .prepare_cached("UPDATE edits SET at = 1 WHERE kind = 'face' AND a = ?1 AND b = ''")?
            .execute(params![face_id])?;
        Ok(())
    }

    /// Takes over what the file at `path` knows about the photos of a storage.
    pub fn merge_folder_data(&self, storage_id: &str, path: &Path, how: Merge) -> Result<MergeReport> {
        let file = open_checked(path)?;
        let tx = self.conn.unchecked_transaction()?;
        let photos: HashMap<String, String> = tx
            .prepare("SELECT rel_path, id FROM media_items WHERE storage_id = ?1 AND deleted = 0")?
            .query_map(params![storage_id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut unknown = HashSet::new();
        let mut find = |rel: String| {
            let id = photos.get(&rel);
            if id.is_none() {
                unknown.insert(rel);
            }
            id
        };
        let mut m = Merging { tx: &tx, how, changed: 0 };

        type Mark = (String, String, i64, i64);
        let marks: Vec<Mark> =
            read(&file, "SELECT rel, kind, value, at FROM marks", |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        for (rel, kind, value, at) in marks {
            let Some(id) = find(rel) else { continue };
            let (column, value) = match kind.as_str() {
                "fav" => ("is_favorite", value.clamp(0, 1)),
                "rating" => ("rating", value.clamp(0, 5)),
                "taken" if value > 0 => ("taken_at", value),
                _ => continue,
            };
            let sql = format!("SELECT {column} FROM media_items WHERE id = ?1");
            let mine: i64 = tx.prepare_cached(&sql)?.query_row(params![id], |r| r.get(0))?;
            if m.take((&kind, id, ""), &mine, &0, &value, at)? {
                let sql = format!("UPDATE media_items SET {column} = ?2 WHERE id = ?1");
                tx.prepare_cached(&sql)?.execute(params![id, value])?;
                m.note(&kind, id, "", at.clamp(0, LATEST))?;
            }
        }

        type Place = (String, Option<f64>, Option<f64>, i64);
        let places: Vec<Place> =
            read(&file, "SELECT rel, lat, lon, at FROM places", |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        let exact = |lat: Option<f64>, lon: Option<f64>| {
            let whole = |v: f64| (v * 1e7).round() as i64;
            lat.zip(lon).filter(|(a, o)| a.abs() <= 90.0 && o.abs() <= 180.0).map(|(a, o)| (whole(a), whole(o)))
        };
        for (rel, lat, lon, at) in places {
            let Some(id) = find(rel) else { continue };
            let mine = tx
                .prepare_cached("SELECT gps_lat, gps_lon FROM media_items WHERE id = ?1")?
                .query_row(params![id], |r| Ok(exact(r.get(0)?, r.get(1)?)))?;
            let theirs = exact(lat, lon);
            // A place read from the photo itself is no edit, so there `mine` is as good as blank.
            if m.take(("gps", id, ""), &mine, &mine, &theirs, at)? {
                let (lat, lon) = theirs.and(lat.zip(lon)).unzip();
                tx.prepare_cached("UPDATE media_items SET gps_lat = ?2, gps_lon = ?3 WHERE id = ?1")?
                    .execute(params![id, lat, lon])?;
                m.note("gps", id, "", at.clamp(0, LATEST))?;
            }
        }

        let tags: Vec<(String, String, bool, i64)> =
            read(&file, "SELECT rel, tag, present, at FROM tags", |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        for (rel, tag, present, at) in tags {
            let (Some(id), Some(tag)) = (find(rel), crate::tags::clean_tag(&tag)) else { continue };
            let key = tag.to_ascii_lowercase();
            let mine: bool = tx
                .prepare_cached("SELECT EXISTS (SELECT 1 FROM media_tags WHERE tag = ?1 AND media_id = ?2)")?
                .query_row(params![tag, id], |r| r.get(0))?;
            if m.take(("tag", id, &key), &mine, &false, &present, at)? {
                let sql = if present {
                    "INSERT OR IGNORE INTO media_tags (tag, media_id)
                     VALUES (COALESCE((SELECT tag FROM media_tags WHERE tag = ?1 LIMIT 1), ?1), ?2)"
                } else {
                    "DELETE FROM media_tags WHERE tag = ?1 AND media_id = ?2"
                };
                tx.prepare_cached(sql)?.execute(params![tag, id])?;
                m.note("tag", id, &key, at.clamp(0, LATEST))?;
            }
        }

        type AlbumRow = (String, bool, String, String, Option<String>, i64, i64);
        let albums: Vec<AlbumRow> =
            read(&file, "SELECT id, alive, name, description, rules, created_at, at FROM albums", |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?))
            })?;
        for (id, alive, name, description, rules, created_at, at) in albums {
            let rules = match rules.map(|r| rules_in(&r, storage_id)) {
                Some(None) => continue, // from a newer version, or nonsense
                rules => rules.flatten(),
            };
            type Look = (bool, String, String, Option<String>);
            let mine: Look = tx
                .prepare_cached("SELECT name, description, rules FROM albums WHERE id = ?1")?
                .query_row(params![id], |r| Ok((true, r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?
                .unwrap_or_default();
            // The same rules can be written in more than one way.
            let mine = (mine.0, mine.1, mine.2, mine.3.map(|r| rules_in(&r, storage_id).unwrap_or(r)));
            let theirs: Look = if alive { (true, name, description, rules) } else { Look::default() };
            if m.take(("album", &id, ""), &mine, &Look::default(), &theirs, at)? {
                if alive {
                    tx.execute(
                        "INSERT INTO albums (id, name, description, rules, created_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?5)
                         ON CONFLICT(id) DO UPDATE SET name = ?2, description = ?3, rules = ?4",
                        params![id, theirs.1, theirs.2, theirs.3, created_at],
                    )?;
                } else {
                    tx.execute("DELETE FROM albums WHERE id = ?1", params![id])?;
                }
                m.note("album", &id, "", at.clamp(0, LATEST))?;
            }
        }
        type Member = (String, String, bool, i64, i64);
        let members: Vec<Member> = read(&file, "SELECT rel, album, present, added_at, at FROM members", |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?;
        for (rel, album, present, added_at, at) in members {
            let Some(id) = find(rel) else { continue };
            if !m.exists("albums", &album)? {
                continue;
            }
            let mine: bool = tx
                .prepare_cached("SELECT EXISTS (SELECT 1 FROM album_media WHERE album_id = ?1 AND media_id = ?2)")?
                .query_row(params![album, id], |r| r.get(0))?;
            if m.take(("in", id, &album), &mine, &false, &present, at)? {
                if present {
                    tx.prepare_cached("INSERT OR IGNORE INTO album_media (album_id, media_id, added_at) VALUES (?1, ?2, ?3)")?
                        .execute(params![album, id, added_at])?;
                } else {
                    tx.prepare_cached("DELETE FROM album_media WHERE album_id = ?1 AND media_id = ?2")?
                        .execute(params![album, id])?;
                }
                m.note("in", id, &album, at.clamp(0, LATEST))?;
            }
        }

        type Name = (String, String, String, String, i64);
        let names: Vec<Name> = read(&file, "SELECT kind, id, name, species, at FROM names", |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?;
        for (kind, id, name, _, at) in &names {
            let table = match kind.as_str() {
                "person" => "persons",
                "pet" => "pets",
                _ => continue,
            };
            let sql = format!("SELECT name FROM {table} WHERE id = ?1");
            // New ones are added along with the first face or animal that needs them.
            let Some(mine): Option<String> = tx.prepare_cached(&sql)?.query_row(params![id], |r| r.get(0)).optional()?
            else {
                continue;
            };
            if m.take((kind, id, ""), &mine, &String::new(), name, *at)? {
                tx.execute(&format!("UPDATE {table} SET name = ?2 WHERE id = ?1"), params![id, name])?;
                m.note(kind, id, "", (*at).clamp(0, LATEST))?;
            }
        }
        let names: HashMap<(&str, &str), (&str, &str, i64)> = names
            .iter()
            .map(|(kind, id, name, species, at)| ((kind.as_str(), id.as_str()), (name.as_str(), species.as_str(), *at)))
            .collect();

        let faces = read(
            &file,
            "SELECT rel, x, y, w, h, ms, '', person, at, confidence, look FROM faces",
            their_find,
        )?;
        let mut emptied = HashSet::new();
        for f in faces {
            let Some(media) = find(f.rel) else { continue };
            if !sane(&f.spot.0) || f.who.as_deref().is_some_and(|p| !names.contains_key(&("person", p))) {
                continue;
            }
            let local: Vec<(String, Spot, Option<String>, Option<String>)> = tx
                .prepare_cached(&format!(
                    "SELECT f.id, f.bbox_x, f.bbox_y, f.bbox_w, f.bbox_h, f.at_ms, f.person_id, p.id FROM faces f
                     LEFT JOIN persons p ON p.id = f.person_id AND p.name NOT GLOB '{AUTO_NAME}' WHERE f.media_id = ?1"
                ))?
                .query_map(params![media], |r| Ok((r.get(0)?, spot(r, 1)?, r.get(6)?, r.get(7)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let known = local.into_iter().find(|(_, s, ..)| same_spot(s, &f.spot));
            let (id, before) = match known {
                Some((id, _, before, named)) => {
                    if !m.take(("face", &id, ""), &named, &None, &f.who, f.at)? {
                        continue;
                    }
                    (id, before)
                }
                None if f.who.is_some() && m.how == Merge::Newest => {
                    let id = Uuid::new_v4().to_string();
                    self.insert_face(&id, media, None, f.spot.0, f.confidence as f32, &f.look, None, f.spot.1)?;
                    m.changed += 1;
                    (id, None)
                }
                None => continue,
            };
            if let Some(person) = f.who.as_deref() {
                if !m.exists("persons", person)? {
                    let (name, _, at) = names[&("person", person)];
                    tx.execute(
                        "INSERT INTO persons (id, name, is_hidden, created_at, updated_at)
                         VALUES (?1, ?2, 0, unixepoch(), unixepoch())",
                        params![person, name],
                    )?;
                    m.note("person", person, "", at.clamp(0, LATEST))?;
                }
            }
            tx.prepare_cached("UPDATE faces SET person_id = ?2 WHERE id = ?1")?.execute(params![id, f.who])?;
            tx.prepare_cached("UPDATE persons SET cover_face_id = NULL WHERE cover_face_id = ?1 AND id IS NOT ?2")?
                .execute(params![id, f.who])?;
            m.note("face", &id, "", f.at.clamp(0, LATEST))?;
            emptied.extend(before);
        }
        for person in emptied {
            tx.execute(
                "DELETE FROM persons WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM faces WHERE person_id = ?1)",
                params![person],
            )?;
        }

        let add_pet = |m: &Merging<'_>, pet: &str| -> Result<()> {
            if !m.exists("pets", pet)? {
                let (name, species, at) = names[&("pet", pet)];
                tx.execute(
                    "INSERT INTO pets (id, name, species, created_at) VALUES (?1, ?2, ?3, unixepoch())",
                    params![pet, name, species],
                )?;
                m.note("pet", pet, "", at.clamp(0, LATEST))?;
            }
            Ok(())
        };
        let known_animal = |media: &str, at: &Spot| -> Result<Option<(String, String, Option<String>)>> {
            let local: Vec<(String, Spot, String, Option<String>)> = tx
                .prepare_cached("SELECT id, x, y, w, h, at_ms, species, pet_id FROM pet_sightings WHERE media_id = ?1")?
                .query_map(params![media], |r| Ok((r.get(0)?, spot(r, 1)?, r.get(6)?, r.get(7)?)))?
                .collect::<rusqlite::Result<_>>()?;
            Ok(local.into_iter().find(|(_, s, ..)| same_spot(s, at)).map(|(id, _, species, pet)| (id, species, pet)))
        };
        let animals = read(
            &file,
            "SELECT rel, x, y, w, h, ms, species, pet, at, confidence, look FROM animals",
            their_find,
        )?;
        let mut emptied = HashSet::new();
        for f in animals {
            let Some(media) = find(f.rel) else { continue };
            let fits = |p: &str| names.get(&("pet", p)).is_some_and(|(_, species, _)| *species == f.species);
            if !sane(&f.spot.0) || !["", "cat", "dog"].contains(&f.species.as_str()) || !f.who.as_deref().is_none_or(fits) {
                continue;
            }
            let (id, before) = match known_animal(media, &f.spot)? {
                Some((id, species, pet)) => {
                    // What the app thinks it is, is no edit: only a pet or "not an animal" is.
                    let said = |species: &str, pet: Option<String>| (species.is_empty(), pet);
                    let (mine, theirs) = (said(&species, pet.clone()), said(&f.species, f.who.clone()));
                    if !m.take(("animal", &id, ""), &mine, &(false, None), &theirs, f.at)? {
                        continue;
                    }
                    (id, pet)
                }
                None if m.how == Merge::Newest => {
                    let id = Uuid::new_v4().to_string();
                    let [x, y, w, h] = f.spot.0;
                    tx.prepare_cached(
                        "INSERT INTO pet_sightings (id, media_id, species, x, y, w, h, at_ms, confidence, embedding)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    )?
                    .execute(params![id, media, f.species, x, y, w, h, f.spot.1, f.confidence, floats_to_bytes(&f.look)])?;
                    m.changed += 1;
                    (id, None)
                }
                None => continue,
            };
            if let Some(pet) = &f.who {
                add_pet(&m, pet)?;
            }
            tx.prepare_cached("UPDATE pet_sightings SET species = ?2, pet_id = ?3 WHERE id = ?1")?
                .execute(params![id, f.species, f.who])?;
            m.note("animal", &id, "", f.at.clamp(0, LATEST))?;
            emptied.extend(before);
        }
        if how == Merge::Newest {
            let refusals: Vec<(String, Spot, String)> =
                read(&file, "SELECT rel, x, y, w, h, ms, pet FROM refusals", |r| Ok((r.get(0)?, spot(r, 1)?, r.get(6)?)))?;
            for (rel, at, pet) in refusals {
                let Some(media) = find(rel) else { continue };
                let Some((id, _, now)) = known_animal(media, &at)? else { continue };
                if now.as_deref() != Some(pet.as_str()) && m.exists("pets", &pet)? {
                    m.changed += tx
                        .prepare_cached("INSERT OR IGNORE INTO pet_refusals (sighting_id, pet_id) VALUES (?1, ?2)")?
                        .execute(params![id, pet])?;
                }
            }
        }
        // An animal cannot be a pet and not be it.
        tx.execute(
            "DELETE FROM pet_refusals WHERE EXISTS
                (SELECT 1 FROM pet_sightings s WHERE s.id = pet_refusals.sighting_id AND s.pet_id = pet_refusals.pet_id)",
            [],
        )?;
        for pet in emptied {
            tx.execute(
                "DELETE FROM pets WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM pet_sightings WHERE pet_id = ?1)",
                params![pet],
            )?;
        }

        let changed = m.changed;
        tx.commit()?;
        Ok(MergeReport { changed, unknown: unknown.into_iter().collect() })
    }
}

fn their_find(r: &rusqlite::Row<'_>) -> rusqlite::Result<TheirFind> {
    Ok(TheirFind {
        rel: r.get(0)?,
        spot: spot(r, 1)?,
        species: r.get(6)?,
        who: r.get(7)?,
        at: r.get(8)?,
        confidence: r.get(9)?,
        look: unpack(&r.get::<_, Vec<u8>>(10)?),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FoundFile, NewFace, NewSighting, NewStorage, StorageKind};

    /// A computer with the photos a.jpg to d.jpg of one shared folder. Ids differ between computers.
    struct Pc {
        store: Store,
        dir: tempfile::TempDir,
        sid: String,
        name: &'static str,
    }

    impl Pc {
        fn new(name: &'static str) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let store = Store::open(dir.path().join("lib.db")).unwrap();
            let mut pc = Self { store, dir, sid: String::new(), name };
            pc.add_folder();
            pc
        }

        fn add_folder(&mut self) {
            let config = serde_json::json!({});
            let input = NewStorage { name: "n".into(), kind: StorageKind::Nas, root_path: "/r".into(), config };
            self.sid = self.store.add_storage(input).unwrap().id;
            let files: Vec<FoundFile> = ["a", "b", "c", "d"]
                .iter()
                .map(|n| FoundFile {
                    id: format!("{}-{n}-{}", self.name, &self.sid[..4]),
                    rel_path: format!("2024/{n}.jpg"),
                    abs_path: format!("/r/2024/{n}.jpg"),
                    file_name: format!("{n}.jpg"),
                    media_type: "image",
                    format: "jpeg",
                    mime_type: "image/jpeg",
                    size_bytes: 10,
                    modified_at: 1_000,
                })
                .collect();
            self.store.index_files(&self.sid, &files, 1).unwrap();
        }

        fn id(&self, n: &str) -> Vec<String> {
            vec![format!("{}-{n}-{}", self.name, &self.sid[..4])]
        }

        fn save(&self) -> (std::path::PathBuf, Option<String>) {
            let out = self.dir.path().join(format!("{}.out", Uuid::new_v4()));
            let digest = write_folder_data(&self.dir.path().join("lib.db"), &self.sid, &out, "1").unwrap();
            (out, digest)
        }

        fn load(&self, from: &Pc) -> usize {
            self.store.merge_folder_data(&self.sid, &from.save().0, Merge::Newest).unwrap().changed
        }

        /// Everything there is to see about the photos, in words.
        fn sees(&self) -> Vec<String> {
            let mut all = Vec::new();
            for n in ["a", "b", "c", "d"] {
                let id = &self.id(n)[0];
                let m = self.store.get_media(id).unwrap();
                all.push(format!("{n} {} {} {:?}", m.rating, m.is_favorite, m.gps_lat));
                all.extend(self.store.tags_of(&self.id(n)).unwrap().into_iter().map(|t| format!("{n} #{}", t.name)));
                all.extend(self.store.albums_for_media(id).unwrap().into_iter().map(|a| format!("{n} in {}", a.name)));
                for f in self.store.list_faces_for_media(id).unwrap() {
                    all.push(format!("{n} face {:?}", f.person_name));
                }
                for s in self.store.sightings_in_photo(id).unwrap() {
                    all.push(format!("{n} {} {:?}", s.species, s.pet_name));
                }
            }
            all.sort();
            all
        }
    }

    fn face(id: &str) -> NewFace {
        let look = vec![0.6, -0.8, 0.0];
        NewFace { id: id.into(), bbox: [0.1, 0.1, 0.2, 0.2], confidence: 0.9, embedding: look, crop_path: None, at_ms: None }
    }

    fn animal(id: &str, x: f32) -> NewSighting {
        let look = vec![0.6, 0.8];
        let bbox = [x, 0.1, 0.2, 0.2];
        NewSighting { id: id.into(), species: "cat".into(), bbox, at_ms: None, confidence: 0.9, embedding: look }
    }

    #[test]
    fn another_computer_gets_everything_and_changes_travel_back() {
        let (one, two) = (Pc::new("one"), Pc::new("two"));
        assert_eq!(one.save().1, None, "nothing to tell yet");
        let s = &one.store;
        s.set_rating(&one.id("a"), 5).unwrap();
        s.set_favorite(&one.id("b"), true).unwrap();
        s.set_media_gps(&one.id("c"), Some(31.25), Some(121.5)).unwrap();
        s.update_tags(&one.id("a"), &["Beach".into()], &[]).unwrap();
        let trip = s.create_album("trip", "").unwrap().id;
        s.add_to_album(&trip, &[one.id("a"), one.id("b")].concat()).unwrap();
        let here = MediaFilter { storage_id: Some(one.sid.clone()), min_rating: Some(4), ..Default::default() };
        let best = s.create_album("best", "").unwrap().id;
        s.set_album_rules(&best, &here).unwrap();
        s.save_faces(&one.id("a")[0], &[face("f1")]).unwrap();
        let gran = s.create_person("Person 1", None).unwrap().id;
        s.assign_face_to_person("f1", Some(&gran)).unwrap();
        s.save_sightings(&one.id("b")[0], &[animal("s1", 0.1), animal("s2", 0.6)]).unwrap();
        assert!(one.save().0.exists());
        assert!(!two.sees().iter().any(|l| l.contains("face")));
        s.rename_person(&gran, "奶奶").unwrap();
        let rex = s.create_pet("Rex", "cat", &["s1".into()]).unwrap().id;
        s.dismiss_sightings(&["s2".into()]).unwrap();

        // The second computer has found the face too, but does not know whose it is.
        two.store.save_faces(&two.id("a")[0], &[face("g1")]).unwrap();
        let auto = two.store.create_person("Person 7", Some("g1")).unwrap().id;
        two.store.assign_face_to_person("g1", Some(&auto)).unwrap();
        assert!(two.load(&one) > 0);
        assert_eq!(two.sees(), one.sees());
        assert!(two.sees().contains(&"a face Some(\"奶奶\")".to_string()));
        assert_eq!(two.store.list_persons(true).unwrap().len(), 1, "the one without a name is gone");
        let rules = two.store.get_album(&best).unwrap().rules.unwrap();
        assert_eq!((rules.storage_id.as_ref(), rules.min_rating), (Some(&two.sid), Some(4)));
        assert_eq!(two.load(&one), 0, "nothing new the second time");
        assert_eq!(one.load(&two), 0);
        assert_eq!(one.save().1, two.save().1, "both tell the same, so nobody writes again");

        // Looking for faces and animals again keeps what is known.
        two.store.save_faces(&two.id("a")[0], &[face("g2")]).unwrap();
        two.store.save_sightings(&two.id("b")[0], &[animal("t1", 0.1), animal("t2", 0.6)]).unwrap();
        assert_eq!(two.sees(), one.sees());

        // Taking things away counts as much as adding them.
        let t = &two.store;
        t.set_rating(&two.id("a"), 0).unwrap();
        t.set_favorite(&two.id("b"), false).unwrap();
        t.update_tags(&two.id("a"), &["Sea".into()], &["beach".into()]).unwrap();
        t.remove_from_album(&trip, &two.id("a")).unwrap();
        t.rename_album(&trip, "Trip 2024", None).unwrap();
        t.delete_album(&best).unwrap();
        t.rename_pet(&rex, "Max").unwrap();
        let g = t.list_faces_for_media(&two.id("a")[0]).unwrap()[0].id.clone();
        t.assign_face_to_person(&g, None).unwrap();
        s.set_rating(&one.id("d"), 3).unwrap();
        assert!(one.load(&two) > 0 && two.load(&one) > 0);
        assert_eq!(one.sees(), two.sees());
        let sees = one.sees();
        for line in ["a 0 false None", "a #Sea", "b in Trip 2024", "b cat Some(\"Max\")", "a face None", "d 3 false None"] {
            assert!(sees.contains(&line.to_string()), "{line}: {sees:?}");
        }
        assert_eq!(s.list_albums().unwrap().len(), 1);
        t.delete_pet(&rex).unwrap();
        one.load(&two);
        assert!(one.sees().contains(&"b cat None".to_string()) && s.list_pets().unwrap().is_empty());
    }

    #[test]
    fn removing_and_adding_a_folder_brings_its_marks_back() {
        let mut pc = Pc::new("pc");
        pc.store.set_rating(&pc.id("a"), 4).unwrap();
        pc.store.update_tags(&pc.id("a"), &["x".into()], &[]).unwrap();
        let album = pc.store.create_album("trip", "").unwrap().id;
        pc.store.add_to_album(&album, &pc.id("a")).unwrap();
        let (file, before) = (pc.save().0, pc.sees());
        pc.store.remove_storage(&pc.sid).unwrap();
        assert_eq!(pc.store.edits_mark().unwrap().0, 1, "only the album is left");
        pc.add_folder();
        assert!(pc.store.merge_folder_data(&pc.sid, &file, Merge::Newest).unwrap().changed > 0);
        assert_eq!(pc.sees(), before);
    }

    #[test]
    fn a_restored_library_is_not_undone_by_newer_files() {
        let (one, two) = (Pc::new("one"), Pc::new("two"));
        one.store.set_rating(&one.id("a"), 2).unwrap();
        two.load(&one);
        two.store.set_rating(&two.id("a"), 5).unwrap();
        two.store.update_tags(&two.id("b"), &["wrong".into()], &[]).unwrap();
        let file = two.save().0;
        let wanted = one.sees();
        assert_eq!(one.store.merge_folder_data(&one.sid, &file, Merge::Mine).unwrap().changed, 0);
        assert_eq!(one.load(&two), 0, "from now on it is the newest");
        two.load(&one);
        assert_eq!((one.sees(), two.sees()), (wanted.clone(), wanted));
    }

    #[test]
    fn a_guess_never_beats_a_person_and_bad_files_are_refused() {
        let (one, two) = (Pc::new("one"), Pc::new("two"));
        for (pc, name) in [(&one, "Ann"), (&two, "Bea")] {
            pc.store.save_faces(&pc.id("a")[0], &[face(pc.name)]).unwrap();
            let p = pc.store.create_person(name, None).unwrap().id;
            pc.store.assign_face_to_person(pc.name, Some(&p)).unwrap();
        }
        two.store.note_guess("two").unwrap();
        one.load(&two);
        two.load(&one);
        assert_eq!(one.sees(), two.sees());
        assert!(one.sees().contains(&"a face Some(\"Ann\")".to_string()));

        let odd = one.dir.path().join("odd");
        std::fs::write(&odd, b"not a database").unwrap();
        assert!(one.store.merge_folder_data(&one.sid, &odd, Merge::Newest).is_err());
        let (file, _) = two.save();
        let conn = Connection::open(&file).unwrap();
        conn.execute("INSERT INTO marks VALUES ('2024/zzz.jpg', 'rating', 5, 9), ('2024/d.jpg', 'rating', 99, 9)", []).unwrap();
        let report = one.store.merge_folder_data(&one.sid, &file, Merge::Newest).unwrap();
        assert_eq!((report.changed, report.unknown), (1, vec!["2024/zzz.jpg".to_string()]));
        assert_eq!(one.store.get_media(&one.id("d")[0]).unwrap().rating, 5);
        conn.execute("UPDATE info SET format = 99", []).unwrap();
        assert!(one.store.merge_folder_data(&one.sid, &file, Merge::Newest).is_err());
    }
}
