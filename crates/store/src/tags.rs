//! Tags on photos, and what there is to filter by.

use rusqlite::params;
use serde::Serialize;

use crate::{Album, MediaFilter, Result, Store};

#[derive(Debug, Serialize)]
pub struct NameCount {
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct Facets {
    pub tags: Vec<NameCount>,
    pub cameras: Vec<NameCount>,
    pub lenses: Vec<NameCount>,
}

/// One line, no surrounding or repeated blanks, no `#`, at most 60 characters.
pub(crate) fn clean_tag(tag: &str) -> Option<String> {
    let words: Vec<&str> = tag.trim().trim_start_matches(['#', '＃']).split_whitespace().collect();
    let tag: String = words.join(" ").chars().take(60).collect();
    (!tag.is_empty()).then_some(tag)
}

impl Store {
    pub(crate) fn migrate_tags(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS media_tags (
                tag TEXT NOT NULL COLLATE NOCASE,
                media_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
                PRIMARY KEY (tag, media_id)
             ) WITHOUT ROWID;
             CREATE INDEX IF NOT EXISTS idx_media_tags_media ON media_tags(media_id);",
        )?;
        let has_rules: bool = self.conn.query_row(
            "SELECT COUNT(*) > 0 FROM pragma_table_info('albums') WHERE name = 'rules'",
            [],
            |r| r.get(0),
        )?;
        if !has_rules {
            self.conn.execute("ALTER TABLE albums ADD COLUMN rules TEXT", [])?;
        }
        Ok(())
    }

    pub fn update_tags(&self, media_ids: &[String], add: &[String], remove: &[String]) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for tag in add.iter().filter_map(|t| clean_tag(t)) {
            // Keep the spelling that is already in use.
            let mut stmt = tx.prepare_cached("SELECT tag FROM media_tags WHERE tag = ?1 LIMIT 1")?;
            let tag = stmt.query_row(params![tag], |r| r.get::<_, String>(0)).unwrap_or(tag);
            for id in media_ids {
                tx.prepare_cached(
                    "INSERT OR IGNORE INTO media_tags (tag, media_id) SELECT ?1, id FROM media_items WHERE id = ?2",
                )?
                .execute(params![tag, id])?;
            }
        }
        for tag in remove {
            for id in media_ids {
                tx.prepare_cached("DELETE FROM media_tags WHERE tag = ?1 AND media_id = ?2")?.execute(params![tag, id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Tags of the given photos, with how many of these photos have each.
    pub fn tags_of(&self, media_ids: &[String]) -> Result<Vec<NameCount>> {
        let mut stmt = self.conn.prepare(
            "SELECT tag, COUNT(*) FROM media_tags WHERE media_id IN (SELECT value FROM json_each(?1))
             GROUP BY tag ORDER BY tag",
        )?;
        let rows = stmt.query_map(params![serde_json::to_string(media_ids)?], name_count)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Renames a tag everywhere; onto an existing one, both become one.
    pub fn rename_tag(&self, from: &str, to: &str) -> Result<()> {
        let Some(to) = clean_tag(to) else { return Ok(()) };
        let tx = self.conn.unchecked_transaction()?;
        let ids: Vec<String> = {
            let mut stmt = tx.prepare("SELECT media_id FROM media_tags WHERE tag = ?1")?;
            stmt.query_map(params![from], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        };
        tx.execute("DELETE FROM media_tags WHERE tag = ?1", params![from])?;
        for id in ids {
            tx.prepare_cached("INSERT OR IGNORE INTO media_tags (tag, media_id) VALUES (?1, ?2)")?
                .execute(params![to, id])?;
        }
        tx.execute(
            "UPDATE albums SET rules = json_set(rules, '$.tag', ?2)
             WHERE rules IS NOT NULL AND json_extract(rules, '$.tag') = ?1 COLLATE NOCASE",
            params![from, to],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_tag(&self, tag: &str) -> Result<()> {
        self.conn.execute("DELETE FROM media_tags WHERE tag = ?1", params![tag])?;
        Ok(())
    }

    pub fn facets(&self) -> Result<Facets> {
        let top = |sql: &str| -> Result<Vec<NameCount>> {
            let mut stmt = self.conn.prepare_cached(sql)?;
            let rows = stmt.query_map([], name_count)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        let by_column = |column: &str| {
            top(&format!(
                "SELECT {column}, COUNT(*) AS n FROM media_items WHERE deleted = 0 AND {column} > ''
                 GROUP BY {column} ORDER BY n DESC LIMIT 100"
            ))
        };
        Ok(Facets {
            tags: top(
                "SELECT t.tag, COUNT(*) FROM media_tags t JOIN media_items m ON m.id = t.media_id AND m.deleted = 0 AND m.live_of IS NULL
                 GROUP BY t.tag ORDER BY t.tag",
            )?,
            cameras: by_column("camera_model")?,
            lenses: by_column("lens_model")?,
        })
    }

    /// Turns an album into one that fills itself with whatever matches `rules`.
    pub fn set_album_rules(&self, album_id: &str, rules: &MediaFilter) -> Result<Album> {
        // What an album contains must not depend on another album, or on how it is shown.
        let rules = MediaFilter { album_id: None, sort: None, limit: None, offset: None, ..rules.clone() };
        let json = serde_json::to_string(&rules)?;
        self.conn.execute("UPDATE albums SET rules = ?2 WHERE id = ?1", params![album_id, json])?;
        self.get_album(album_id)
    }

    /// The filter with a self-filling album replaced by its rules.
    pub(crate) fn resolve_album(&self, filter: &MediaFilter) -> Result<(MediaFilter, Option<MediaFilter>)> {
        let mut filter = filter.clone();
        let Some(album_id) = &filter.album_id else { return Ok((filter, None)) };
        let rules: Option<String> = self
            .conn
            .query_row("SELECT rules FROM albums WHERE id = ?1", params![album_id], |r| r.get(0))
            .unwrap_or_default();
        let rules = rules.map(|json| serde_json::from_str::<MediaFilter>(&json)).transpose()?;
        if rules.is_some() {
            filter.album_id = None;
        }
        Ok((filter, rules))
    }

    /// Number of photos in a self-filling album and its newest visual cover (falling back to any item).
    pub(crate) fn fill_smart_album(&self, album: &mut Album) -> Result<()> {
        let Some(rules) = &album.rules else { return Ok(()) };
        let (sql, values) = crate::media_query("COUNT(*)", rules, None);
        album.item_count = self.conn.query_row(&sql, rusqlite::params_from_iter(values), |r| r.get(0))?;
        let (sql, values) = crate::media_query("m.id, m.media_type, m.taken_at, m.created_at", rules, None);
        let cover_sql = format!(
            "SELECT id FROM ({sql}) ORDER BY (media_type = 'audio') ASC, taken_at DESC, created_at DESC LIMIT 1"
        );
        album.cover_media_id = self
            .conn
            .query_row(&cover_sql, rusqlite::params_from_iter(values), |r| r.get(0))
            .ok();
        Ok(())
    }
}

fn name_count(r: &rusqlite::Row<'_>) -> rusqlite::Result<NameCount> {
    Ok(NameCount { name: r.get(0)?, count: r.get(1)? })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FoundFile, NewStorage, StorageKind};

    fn store() -> Store {
        let s = Store::open_in_memory().unwrap();
        let config = serde_json::json!({});
        let storage = NewStorage { name: "n".into(), kind: StorageKind::Local, root_path: "/r".into(), config };
        let sid = s.add_storage(storage).unwrap().id;
        let files: Vec<FoundFile> = (1..=4)
            .map(|i| FoundFile {
                id: format!("p{i}"),
                rel_path: format!("IMG_{i}.jpg"),
                abs_path: format!("/r/IMG_{i}.jpg"),
                file_name: format!("IMG_{i}.jpg"),
                media_type: "image",
                format: "jpeg",
                mime_type: "image/jpeg",
                size_bytes: 10 * i,
                modified_at: 1_000 + i,
            })
            .collect();
        s.index_files(&sid, &files, 1).unwrap();
        s
    }

    fn ids(s: &Store, filter: MediaFilter) -> Vec<String> {
        let filter = MediaFilter { sort: Some("name_asc".into()), ..filter };
        s.list_media(&filter).unwrap().into_iter().map(|m| m.id).collect()
    }

    fn tag(name: &str) -> MediaFilter {
        MediaFilter { tag: Some(name.into()), ..Default::default() }
    }

    #[test]
    fn tags_are_added_found_renamed_and_removed() {
        let s = store();
        let all: Vec<String> = (1..=4).map(|i| format!("p{i}")).collect();
        s.update_tags(&all[..2], &[" #Beach  day ".into(), "".into()], &[]).unwrap();
        s.update_tags(&all[1..3], &["beach DAY".into(), "Family".into()], &[]).unwrap();
        assert_eq!(ids(&s, tag("BEACH day")), ["p1", "p2", "p3"]);
        let names: Vec<_> = s.facets().unwrap().tags.into_iter().map(|t| (t.name, t.count)).collect();
        assert_eq!(names, [("Beach day".to_string(), 3), ("Family".into(), 2)]);
        let search = MediaFilter { query: Some("fami".into()), ..Default::default() };
        assert_eq!(ids(&s, search), ["p2", "p3"]);

        s.rename_tag("Family", "beach day").unwrap();
        assert_eq!(s.tags_of(&all).unwrap().len(), 1, "merged");
        s.update_tags(&all, &[], &["Beach day".into()]).unwrap();
        assert!(s.tags_of(&all).unwrap().is_empty());
        s.update_tags(&["unknown".into()], &["x".into()], &[]).unwrap();
        s.update_tags(&all[..1], &["gone".into()], &[]).unwrap();
        s.mark_media_deleted(&all[..1]).unwrap();
        assert!(s.facets().unwrap().tags.is_empty());
    }

    #[test]
    fn smart_albums_fill_themselves_and_can_be_filtered_further() {
        let s = store();
        s.update_tags(&["p1".into(), "p2".into(), "p3".into()], &["trip".into()], &[]).unwrap();
        let album = s.create_album("trips", "").unwrap();
        let rules = MediaFilter { min_size: Some(20), album_id: Some("x".into()), ..tag("trip") };
        let album = s.set_album_rules(&album.id, &rules).unwrap();
        assert_eq!((album.item_count, album.cover_media_id.as_deref()), (2, Some("p3")));
        let inside = |f: MediaFilter| ids(&s, MediaFilter { album_id: Some(album.id.clone()), ..f });
        assert_eq!(inside(MediaFilter::default()), ["p2", "p3"]);
        assert_eq!(inside(MediaFilter { min_size: Some(30), ..Default::default() }), ["p3"]);
        s.set_rating(&["p2".into()], 4).unwrap();
        assert_eq!(inside(MediaFilter { min_rating: Some(4), ..Default::default() }), ["p2"]);
        s.rename_tag("Trip", "Travel").unwrap();
        s.update_tags(&["p4".into()], &["travel".into()], &[]).unwrap();
        assert_eq!(s.list_albums().unwrap()[0].item_count, 3, "follows the renamed tag");
    }

    #[test]
    fn filters_by_date_and_day_of_year() {
        let s = store();
        use chrono::{Local, TimeZone};
        for (id, y, m, d) in [("p1", 2024, 12, 30), ("p2", 2025, 12, 30), ("p3", 2025, 6, 1), ("p4", 2026, 12, 30)] {
            let at = Local.with_ymd_and_hms(y, m, d, 12, 0, 0).unwrap().timestamp();
            s.conn.execute("UPDATE media_items SET taken_at = ?1 WHERE id = ?2", params![at, id]).unwrap();
        }
        let day = |y, m, d| Some(Local.with_ymd_and_hms(y, m, d, 0, 0, 0).unwrap().timestamp());
        let f = MediaFilter { taken_from: day(2025, 1, 1), taken_to: day(2026, 1, 1), ..Default::default() };
        assert_eq!(ids(&s, f), ["p2", "p3"]);
        let f = MediaFilter { on_day: Some("12-30".into()), taken_to: day(2026, 12, 30), ..Default::default() };
        assert_eq!(ids(&s, f), ["p1", "p2"]);
    }

    #[test]
    fn person_smart_albums_album_persons_and_merge_sync() {
        let s = store();
        let alice = s.create_person("Alice", None).unwrap();
        let bob = s.create_person("Bob", None).unwrap();
        let bob_dup = s.create_person("Person 2", None).unwrap();
        let hidden = s.create_person("Stranger", None).unwrap();
        s.set_persons_hidden(&[hidden.id.clone()], true).unwrap();

        // p1: Alice only; p2: Alice + Bob; p3: Bob_dup + Stranger; p4: none
        s.insert_face("f1", "p1", Some(&alice.id), [0.1, 0.1, 0.2, 0.2], 0.99, &[1.0], None, None).unwrap();
        s.insert_face("f2", "p2", Some(&alice.id), [0.1, 0.1, 0.2, 0.2], 0.99, &[1.0], None, None).unwrap();
        s.insert_face("f3", "p2", Some(&bob.id), [0.5, 0.1, 0.2, 0.2], 0.99, &[1.0], None, None).unwrap();
        s.insert_face("f4", "p3", Some(&bob_dup.id), [0.2, 0.1, 0.2, 0.2], 0.99, &[1.0], None, None).unwrap();
        s.insert_face("f5", "p3", Some(&hidden.id), [0.6, 0.1, 0.2, 0.2], 0.99, &[1.0], None, None).unwrap();

        // Union ("any") & co-occurrence ("all") smart albums
        let both = s.create_album("Alice & Bob", "").unwrap();
        let both = s
            .set_album_rules(
                &both.id,
                &MediaFilter {
                    person_ids: Some(vec![alice.id.clone(), bob.id.clone()]),
                    person_match: Some("all".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(both.item_count, 1);
        assert_eq!(ids(&s, MediaFilter { album_id: Some(both.id.clone()), ..Default::default() }), ["p2"]);

        let either = s.create_album("Alice or Bob", "").unwrap();
        let either = s
            .set_album_rules(
                &either.id,
                &MediaFilter {
                    person_ids: Some(vec![alice.id.clone(), bob_dup.id.clone()]),
                    person_match: Some("any".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(either.item_count, 3);

        // Manual album -> list_persons_in_album excludes hidden persons
        let trip = s.create_album("Trip", "").unwrap();
        s.add_to_album(&trip.id, &["p1".into(), "p2".into(), "p3".into()]).unwrap();
        let in_trip: Vec<(String, i64)> = s
            .list_persons_in_album(&trip.id)
            .unwrap()
            .into_iter()
            .map(|p| (p.name, p.media_count))
            .collect();
        assert_eq!(in_trip, vec![("Alice".into(), 2), ("Bob".into(), 1), ("Person 2".into(), 1)]);

        // Merging bob_dup into bob rewrites smart album rules pointing to bob_dup
        let dup_album = s.create_album("Dup Only", "").unwrap();
        s.set_album_rules(
            &dup_album.id,
            &MediaFilter { person_id: Some(bob_dup.id.clone()), ..Default::default() },
        )
        .unwrap();
        s.merge_persons(&bob.id, &[bob_dup.id.clone()]).unwrap();
        let refreshed = s.get_album(&dup_album.id).unwrap();
        assert_eq!(refreshed.rules.as_ref().and_then(|r| r.person_id.as_deref()), Some(bob.id.as_str()));
        assert_eq!(refreshed.item_count, 2);
    }
}
