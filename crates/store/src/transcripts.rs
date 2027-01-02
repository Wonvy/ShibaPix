//! SQLite storage for offline audio speech-to-text transcripts.

use chrono::Utc;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{Result, Store};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TranscriptCue {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaTranscript {
    pub media_id: String,
    pub model: String,
    pub full_text: String,
    pub cues: Vec<TranscriptCue>,
    pub duration_secs: Option<f64>,
    pub updated_at: i64,
}

impl Store {
    pub(crate) fn migrate_transcripts(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS media_transcripts (
                media_id TEXT PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
                model TEXT NOT NULL,
                full_text TEXT NOT NULL DEFAULT '',
                cues_json TEXT NOT NULL DEFAULT '[]',
                duration_secs REAL,
                updated_at INTEGER NOT NULL
            );",
        )?;
        Ok(())
    }

    pub fn save_transcript(
        &self,
        media_id: &str,
        model: &str,
        full_text: &str,
        cues: &[TranscriptCue],
        duration_secs: Option<f64>,
    ) -> Result<MediaTranscript> {
        let now = Utc::now().timestamp();
        let cues_json = serde_json::to_string(cues)?;
        self.conn.execute(
            "INSERT INTO media_transcripts (media_id, model, full_text, cues_json, duration_secs, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(media_id) DO UPDATE SET
                model = excluded.model,
                full_text = excluded.full_text,
                cues_json = excluded.cues_json,
                duration_secs = excluded.duration_secs,
                updated_at = excluded.updated_at",
            params![media_id, model, full_text, cues_json, duration_secs, now],
        )?;
        Ok(MediaTranscript {
            media_id: media_id.to_string(),
            model: model.to_string(),
            full_text: full_text.to_string(),
            cues: cues.to_vec(),
            duration_secs,
            updated_at: now,
        })
    }

    pub fn get_transcript(&self, media_id: &str) -> Result<Option<MediaTranscript>> {
        self.conn
            .query_row(
                "SELECT media_id, model, full_text, cues_json, duration_secs, updated_at
                 FROM media_transcripts WHERE media_id = ?1",
                params![media_id],
                row_to_transcript,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn list_transcripts(&self, media_ids: Option<&[String]>) -> Result<Vec<MediaTranscript>> {
        match media_ids {
            Some(ids) if ids.is_empty() => Ok(Vec::new()),
            Some(ids) => {
                let ids_json = serde_json::to_string(ids)?;
                let mut stmt = self.conn.prepare(
                    "SELECT mt.media_id, mt.model, mt.full_text, mt.cues_json, mt.duration_secs, mt.updated_at
                     FROM media_transcripts mt
                     JOIN media_items m ON m.id = mt.media_id AND m.deleted = 0
                     WHERE mt.media_id IN (SELECT value FROM json_each(?1))",
                )?;
                let rows = stmt.query_map(params![ids_json], row_to_transcript)?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
            None => {
                let mut stmt = self.conn.prepare(
                    "SELECT mt.media_id, mt.model, mt.full_text, mt.cues_json, mt.duration_secs, mt.updated_at
                     FROM media_transcripts mt
                     JOIN media_items m ON m.id = mt.media_id AND m.deleted = 0
                     ORDER BY mt.updated_at DESC",
                )?;
                let rows = stmt.query_map([], row_to_transcript)?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            }
        }
    }

    pub fn delete_transcript(&self, media_id: &str) -> Result<bool> {
        let n = self.conn.execute(
            "DELETE FROM media_transcripts WHERE media_id = ?1",
            params![media_id],
        )?;
        Ok(n > 0)
    }

    pub fn list_untranscribed_audio_ids(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT m.id FROM media_items m
             WHERE m.deleted = 0 AND m.media_type = 'audio'
               AND NOT EXISTS (SELECT 1 FROM media_transcripts mt WHERE mt.media_id = m.id)
             ORDER BY m.taken_at DESC, m.created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}

fn row_to_transcript(r: &rusqlite::Row<'_>) -> rusqlite::Result<MediaTranscript> {
    let cues_raw: String = r.get(3)?;
    let cues = serde_json::from_str(&cues_raw).unwrap_or_default();
    Ok(MediaTranscript {
        media_id: r.get(0)?,
        model: r.get(1)?,
        full_text: r.get(2)?,
        cues,
        duration_secs: r.get(4)?,
        updated_at: r.get(5)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FoundFile, MediaFilter, NewStorage, StorageKind};

    #[test]
    fn saves_searches_and_deletes_audio_transcripts() {
        let store = Store::open_in_memory().unwrap();
        let st = store
            .add_storage(NewStorage {
                name: "local".into(),
                kind: StorageKind::Local,
                root_path: "/tmp".into(),
                config: serde_json::json!({}),
            })
            .unwrap();
        let audio = FoundFile {
            id: "a1".into(),
            rel_path: "voice/memo.m4a".into(),
            abs_path: "/tmp/voice/memo.m4a".into(),
            file_name: "memo.m4a".into(),
            media_type: "audio",
            format: "m4a",
            mime_type: "audio/mp4",
            size_bytes: 1234,
            modified_at: 100,
        };
        let photo = FoundFile {
            id: "p1".into(),
            rel_path: "DCIM/p1.jpg".into(),
            abs_path: "/tmp/DCIM/p1.jpg".into(),
            file_name: "p1.jpg".into(),
            media_type: "image",
            format: "jpeg",
            mime_type: "image/jpeg",
            size_bytes: 4567,
            modified_at: 101,
        };
        store.index_files(&st.id, &[audio, photo], 100).unwrap();

        // Visual filter excludes audio; audio filter returns only audio.
        let visual = store
            .list_media(&MediaFilter {
                media_type: Some("visual".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(visual.len(), 1);
        assert_eq!(visual[0].id, "p1");

        assert_eq!(store.list_untranscribed_audio_ids().unwrap(), vec!["a1"]);

        let cues = vec![TranscriptCue {
            start: 0.5,
            end: 3.2,
            text: "明天上午十点开项目复盘会。".into(),
        }];
        let saved = store
            .save_transcript("a1", "sense-voice-small", "明天上午十点开项目复盘会。", &cues, Some(4.0))
            .unwrap();
        assert_eq!(saved.cues.len(), 1);
        assert!(store.list_untranscribed_audio_ids().unwrap().is_empty());

        // Searching by recognized speech text finds the audio item.
        let found = store
            .list_media(&MediaFilter {
                media_type: Some("audio".into()),
                query: Some("复盘会".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "a1");

        assert_eq!(store.list_transcripts(None).unwrap().len(), 1);
        assert!(store.delete_transcript("a1").unwrap());
        assert!(store.get_transcript("a1").unwrap().is_none());
    }
}
