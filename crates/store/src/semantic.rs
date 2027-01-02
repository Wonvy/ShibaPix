//! SQLite storage for offline CLIP semantic image embeddings.

use chrono::Utc;
use rusqlite::{OptionalExtension, params};

use crate::{PetWork, Result, Store, bytes_to_floats, floats_to_bytes};

impl Store {
    pub(crate) fn migrate_semantic(&self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS media_embeddings (
                media_id TEXT PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
                model TEXT NOT NULL,
                embedding BLOB NOT NULL,
                updated_at INTEGER NOT NULL
             );",
        )?;
        Ok(())
    }

    pub fn count_semantic_work(&self) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM media_items m
             JOIN storages s ON s.id = m.storage_id
             WHERE m.deleted = 0 AND m.live_of IS NULL AND m.media_type <> 'audio' AND m.semantic_scanned = 0
               AND s.enabled = 1",
            [],
            |r| r.get(0),
        )?)
    }

    pub fn count_semantic_indexed(&self) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM media_embeddings e
             JOIN media_items m ON m.id = e.media_id
             WHERE m.deleted = 0 AND m.live_of IS NULL",
            [],
            |r| r.get(0),
        )?)
    }

    pub fn list_semantic_work(&self, storage_id: &str, before: (i64, i64), limit: i64) -> Result<Vec<(i64, PetWork)>> {
        self.work_query("semantic_scanned = 0", storage_id, before, limit)
    }

    pub fn save_media_embedding(&self, media_id: &str, model: &str, embedding: Option<&[f32]>) -> Result<()> {
        let now = Utc::now().timestamp();
        let tx = self.conn.unchecked_transaction()?;
        if let Some(vec) = embedding {
            let blob = floats_to_bytes(vec);
            tx.execute(
                "INSERT INTO media_embeddings (media_id, model, embedding, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(media_id) DO UPDATE SET
                    model = excluded.model,
                    embedding = excluded.embedding,
                    updated_at = excluded.updated_at",
                params![media_id, model, blob, now],
            )?;
        }
        tx.execute("UPDATE media_items SET semantic_scanned = 1 WHERE id = ?1", params![media_id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn save_media_embeddings_batch(&self, items: &[(&str, Option<&[f32]>)], model: &str) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        let now = Utc::now().timestamp();
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut ins = tx.prepare_cached(
                "INSERT INTO media_embeddings (media_id, model, embedding, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(media_id) DO UPDATE SET
                    model = excluded.model,
                    embedding = excluded.embedding,
                    updated_at = excluded.updated_at",
            )?;
            let mut mark = tx.prepare_cached("UPDATE media_items SET semantic_scanned = 1 WHERE id = ?1")?;
            for (media_id, emb) in items {
                if let Some(vec) = emb {
                    ins.execute(params![media_id, model, floats_to_bytes(vec), now])?;
                }
                mark.execute(params![media_id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Fast aggregate stamp `(active_count, max_updated_at, sum_rowid)` so in-memory vector caches
    /// can validate freshness in <0.1ms without reading any BLOB columns.
    pub fn semantic_cache_stamp(&self) -> Result<(i64, i64, i64)> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*), COALESCE(MAX(e.updated_at), 0), COALESCE(SUM(m.rowid), 0)
             FROM media_embeddings e
             JOIN media_items m ON m.id = e.media_id
             WHERE m.deleted = 0 AND m.live_of IS NULL",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?)
    }

    pub fn list_media_embeddings(&self) -> Result<Vec<(String, Vec<f32>)>> {
        let mut stmt = self.conn.prepare(
            "SELECT e.media_id, e.embedding FROM media_embeddings e
             JOIN media_items m ON m.id = e.media_id
             WHERE m.deleted = 0 AND m.live_of IS NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            let blob: Vec<u8> = r.get(1)?;
            Ok((r.get(0)?, bytes_to_floats(&blob)))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get_media_embedding(&self, media_id: &str) -> Result<Option<Vec<f32>>> {
        let blob: Option<Vec<u8>> = self
            .conn
            .query_row(
                "SELECT embedding FROM media_embeddings WHERE media_id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(blob.map(|b| bytes_to_floats(&b)))
    }

    pub fn reset_semantic_scanned(&self) -> Result<()> {
        self.conn.execute("UPDATE media_items SET semantic_scanned = 0", [])?;
        Ok(())
    }
}
