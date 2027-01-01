//! Questions other programs ask about the library: how much there is per day, and who is on a photo.

use rusqlite::params;
use serde::Serialize;

use crate::{MediaFilter, Result, Store};

fn is_zero(v: &i64) -> bool {
    *v == 0
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PeriodCount {
    /// `2026-10-03`, or `2026-10` when counted by month.
    pub date: String,
    pub photos: i64,
    pub videos: i64,
    #[serde(skip_serializing_if = "is_zero")]
    pub audios: i64,
    pub favorites: i64,
}

impl Store {
    pub fn count_media(&self, filter: &MediaFilter) -> Result<i64> {
        let (filter, rules) = self.resolve_album(filter)?;
        let filter = MediaFilter { limit: None, offset: None, ..filter };
        let (sql, values) = crate::media_query("COUNT(*)", &filter, rules.as_ref());
        Ok(self.conn.query_row(&sql, rusqlite::params_from_iter(values), |r| r.get(0))?)
    }

    /// Days or months with something in them, oldest first.
    pub fn count_by_period(&self, filter: &MediaFilter, by_month: bool) -> Result<Vec<PeriodCount>> {
        let (filter, rules) = self.resolve_album(filter)?;
        let filter = MediaFilter { limit: None, offset: None, ..filter };
        let (sql, values) = crate::media_query("m.taken_at, m.media_type, m.is_favorite", &filter, rules.as_ref());
        let sql = format!(
            "SELECT strftime('{}', taken_at, 'unixepoch', 'localtime') AS period, SUM(media_type = 'image'),
                    SUM(media_type = 'video'), SUM(media_type = 'audio'), SUM(is_favorite <> 0)
             FROM ({sql}) GROUP BY period ORDER BY period",
            if by_month { "%Y-%m" } else { "%Y-%m-%d" }
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values), |r| {
            Ok(PeriodCount { date: r.get(0)?, photos: r.get(1)?, videos: r.get(2)?, audios: r.get(3)?, favorites: r.get(4)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// When the oldest and the newest one were taken.
    pub fn taken_span(&self) -> Result<Option<(i64, i64)>> {
        let span: (Option<i64>, Option<i64>) = self.conn.query_row(
            "SELECT MIN(taken_at), MAX(taken_at) FROM media_items WHERE deleted = 0 AND live_of IS NULL",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(span.0.zip(span.1))
    }

    /// Names of the people on a photo, without those the user has hidden.
    pub fn people_on(&self, media_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT DISTINCT p.name FROM faces f JOIN persons p ON p.id = f.person_id
             WHERE f.media_id = ?1 AND p.is_hidden = 0 ORDER BY p.name",
        )?;
        let rows = stmt.query_map(params![media_id], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn pets_on(&self, media_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT DISTINCT p.name FROM pet_sightings s JOIN pets p ON p.id = s.pet_id
             WHERE s.media_id = ?1 ORDER BY p.name",
        )?;
        let rows = stmt.query_map(params![media_id], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Fills in what could not be read about a video when it was added.
    pub fn set_video_facts(&self, id: &str, width: i32, height: i32, duration_ms: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE media_items SET duration_ms = ?4,
                width = CASE WHEN width > 0 THEN width ELSE ?2 END,
                height = CASE WHEN height > 0 THEN height ELSE ?3 END
             WHERE id = ?1",
            params![id, width, height, duration_ms],
        )?;
        Ok(())
    }
}
