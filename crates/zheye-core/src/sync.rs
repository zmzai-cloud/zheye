use std::fs;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

use crate::error::{Result, ZheyeError};
use crate::vault;

mod transfer;
pub use transfer::Receipt;

/// Pages larger than this are skipped and surfaced as a sync failure.
pub const MAX_SYNC_PAGE_BYTES: usize = 256 * 1024;

/// Stable hindsight document id: `tome-` + first 32 hex of
/// sha256(spaceId + "\0" + NFC(space-relative path)).
/// Must match `pageDocumentId` in `src/lib/docId.ts`.
pub fn page_document_id(space_id: &str, path: &str) -> String {
    let normalized: String = path.nfc().collect::<String>().trim_matches('/').to_string();
    let digest = Sha256::digest(format!("{space_id}\0{normalized}").as_bytes());
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("tome-{}", &hex[..32])
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncJob {
    pub space_id: String,
    pub path: String,
    pub doc_id: String,
    pub action: String,
    pub local_hash: Option<String>,
    pub synced_hash: Option<String>,
    pub state: String,
    pub error: Option<String>,
    pub attempts: i64,
    pub next_attempt_ms: i64,
    /// A new page now occupies the original path. Only doc_id identifies this copy.
    pub detached: bool,
    /// The upload may have reached Memory even though its reply was lost.
    pub uncertain: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncSpaceStatus {
    pub space_id: String,
    pub pending: i64,
    pub uploading: i64,
    pub processing: i64,
    pub failed: i64,
    pub synced: i64,
    pub last_error: Option<String>,
}

pub struct SyncStore {
    conn: Mutex<Connection>,
}

fn db_error(err: rusqlite::Error) -> ZheyeError {
    ZheyeError::Io(std::io::Error::other(err.to_string()))
}

fn now_millis() -> i64 {
    crate::util::now_ms() as i64
}

impl SyncStore {
    pub fn open(db_path: &Path) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(db_path).map_err(db_error)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS page_sync (
               space_id TEXT NOT NULL,
               path TEXT NOT NULL,
               doc_id TEXT NOT NULL,
               action TEXT NOT NULL DEFAULT 'upsert',
               local_hash TEXT,
               synced_hash TEXT,
               state TEXT NOT NULL DEFAULT 'pending',
               error TEXT,
               attempts INTEGER NOT NULL DEFAULT 0,
               next_attempt_ms INTEGER NOT NULL DEFAULT 0,
               updated_at_ms INTEGER NOT NULL DEFAULT 0,
               PRIMARY KEY (space_id, path)
             );
             CREATE TABLE IF NOT EXISTS sync_owner (
               space_id TEXT PRIMARY KEY, bank_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS sync_upload (
               space_id TEXT NOT NULL, doc_id TEXT NOT NULL, source_path TEXT NOT NULL,
               source_hash TEXT NOT NULL, request_id TEXT NOT NULL, operation_id TEXT,
               PRIMARY KEY (space_id, doc_id)
             );
             CREATE TABLE IF NOT EXISTS sync_detached (
               space_id TEXT NOT NULL, doc_id TEXT NOT NULL, path TEXT NOT NULL,
               synced_hash TEXT, PRIMARY KEY (space_id, doc_id)
             );
             CREATE TEMP VIEW sync_jobs AS
                SELECT p.space_id,p.path,p.doc_id,p.action,p.local_hash,p.synced_hash,p.state,
                       p.error,p.attempts,p.next_attempt_ms,0 AS detached,
                       u.request_id IS NOT NULL AND u.operation_id IS NULL AS uncertain,
                       p.updated_at_ms
                FROM page_sync p LEFT JOIN sync_upload u USING (space_id,doc_id)
                UNION ALL
                SELECT d.space_id,d.path,d.doc_id,'delete',NULL,d.synced_hash,
                       CASE WHEN u.operation_id IS NULL THEN 'pending' ELSE 'processing' END,
                       NULL,0,0,1,d.synced_hash IS NULL AND u.operation_id IS NULL,0
                FROM sync_detached d LEFT JOIN sync_upload u USING (space_id,doc_id);
             UPDATE page_sync SET state='failed', error='上次传输中断，请重新确认'
             WHERE state='uploading';",
        )
        .map_err(db_error)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| ZheyeError::Io(std::io::Error::other("sync database lock poisoned")))
    }

    fn find_row(conn: &Connection, space_id: &str, path: &str) -> Result<Option<SyncJob>> {
        conn.query_row(
            "SELECT * FROM sync_jobs WHERE space_id = ?1 AND path = ?2 AND detached=0",
            params![space_id, path],
            row_to_job,
        )
        .optional()
        .map_err(db_error)
    }

    /// Free the local path without forgetting the separate remote object.
    /// Always called in the same transaction as the replacement or move.
    fn detach_path(tx: &rusqlite::Transaction<'_>, space_id: &str, path: &str) -> Result<()> {
        tx.execute(
            "INSERT OR REPLACE INTO sync_detached (space_id,doc_id,path,synced_hash)
             SELECT space_id,doc_id,path,synced_hash FROM sync_jobs
             WHERE space_id=?1 AND path=?2 AND detached=0
               AND (synced_hash IS NOT NULL OR uncertain OR state IN ('uploading','processing'))",
            params![space_id, path],
        )
        .map_err(db_error)?;
        tx.execute(
            "DELETE FROM page_sync WHERE space_id=?1 AND path=?2",
            params![space_id, path],
        )
        .map_err(db_error)?;
        Ok(())
    }

    pub fn detached_item(&self, space_id: &str, doc_id: &str) -> Result<Option<SyncJob>> {
        self.lock()?
            .query_row(
                "SELECT * FROM sync_jobs WHERE space_id=?1 AND doc_id=?2 AND detached=1",
                params![space_id, doc_id],
                row_to_job,
            )
            .optional()
            .map_err(db_error)
    }

    /// Queue an upsert for a page. Skips when the file already matches the
    /// last synced content.
    pub fn enqueue_page(&self, space_id: &str, path: &str, local_hash: &str) -> Result<()> {
        let doc_id = page_document_id(space_id, path);
        self.enqueue_page_with_doc_id(space_id, path, &doc_id, local_hash)
    }

    /// Queue an upsert using the page's stable document id (pages.json).
    pub fn enqueue_page_with_doc_id(
        &self,
        space_id: &str,
        path: &str,
        doc_id: &str,
        local_hash: &str,
    ) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(db_error)?;
        if let Some(row) = Self::find_row(&tx, space_id, path)? {
            if row.action == "upsert"
                && (row.local_hash.as_deref() == Some(local_hash)
                    || row.state == "synced" && row.synced_hash.as_deref() == Some(local_hash))
                && row.doc_id == doc_id
            {
                return Ok(());
            }
            if row.doc_id != doc_id {
                Self::detach_path(&tx, space_id, path)?;
            }
        }
        let now = now_millis();
        tx.execute(
            "INSERT INTO page_sync (space_id, path, doc_id, action, local_hash, state, synced_hash, updated_at_ms)
             VALUES (?1, ?2, ?3, 'upsert', ?4,
                CASE WHEN EXISTS(SELECT 1 FROM sync_upload WHERE space_id=?1 AND doc_id=?3 AND operation_id IS NOT NULL)
                     THEN 'processing' ELSE 'pending' END,
                (SELECT synced_hash FROM sync_detached WHERE space_id=?1 AND doc_id=?3), ?5)
             ON CONFLICT(space_id, path) DO UPDATE SET
               doc_id = excluded.doc_id,
               action = 'upsert',
               local_hash = excluded.local_hash,
               state = CASE WHEN state IN ('uploading', 'processing') THEN state ELSE 'pending' END,
               error = NULL,
               attempts = 0,
               next_attempt_ms = 0,
               updated_at_ms = excluded.updated_at_ms",
            params![space_id, path, doc_id, local_hash, now],
        )
        .map_err(db_error)?;
        tx.execute(
            "DELETE FROM sync_detached WHERE space_id=?1 AND doc_id=?2",
            params![space_id, doc_id],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }

    /// Queue an upsert and immediately mark it as skipped (e.g. >256KB).
    pub fn enqueue_skipped(
        &self,
        space_id: &str,
        path: &str,
        local_hash: &str,
        reason: &str,
    ) -> Result<()> {
        let doc_id = page_document_id(space_id, path);
        self.enqueue_skipped_with_doc_id(space_id, path, &doc_id, local_hash, reason)
    }

    /// Queue an upsert that is immediately marked failed with a reason.
    pub fn enqueue_skipped_with_doc_id(
        &self,
        space_id: &str,
        path: &str,
        doc_id: &str,
        local_hash: &str,
        reason: &str,
    ) -> Result<()> {
        self.enqueue_page_with_doc_id(space_id, path, doc_id, local_hash)?;
        let conn = self.lock()?;
        conn.execute(
            "UPDATE page_sync SET state = 'failed', error = ?3, next_attempt_ms = 0, updated_at_ms = ?4
             WHERE space_id = ?1 AND path = ?2 AND state NOT IN ('uploading','processing')",
            params![space_id, path, reason, now_millis()],
        )
        .map_err(db_error)?;
        Ok(())
    }

    /// Move sync rows when a page or folder is renamed/moved so the stable
    /// document id is neither deleted nor re-uploaded under a second path.
    pub fn rename_path(&self, space_id: &str, old_path: &str, new_path: &str) -> Result<usize> {
        let mut conn = self.lock()?;
        let prefix_old = format!("{old_path}/");
        let rows: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT path FROM page_sync WHERE space_id = ?1 AND (path = ?2 OR substr(path,1,length(?3)) = ?3)",
                )
                .map_err(db_error)?;
            let mapped = stmt
                .query_map(params![space_id, old_path, prefix_old], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(db_error)?;
            mapped.filter_map(|row| row.ok()).collect()
        };
        if rows.is_empty() {
            return Ok(0);
        }
        let tx = conn.transaction().map_err(db_error)?;
        let now = now_millis();
        let mut count = 0usize;
        for path in rows {
            let suffix = if path == old_path {
                ""
            } else {
                path.strip_prefix(&prefix_old).unwrap_or("")
            };
            let target = if suffix.is_empty() {
                new_path.to_string()
            } else {
                format!("{new_path}/{suffix}")
            };
            if target == path {
                continue;
            }
            Self::detach_path(&tx, space_id, &target)?;
            tx.execute(
                "UPDATE page_sync SET path = ?3, updated_at_ms = ?4,
                    state = CASE WHEN state IN ('uploading','processing') THEN state ELSE 'pending' END
                 WHERE space_id = ?1 AND path = ?2",
                params![space_id, &path, &target, now],
            )
            .map_err(db_error)?;
            count += 1;
        }
        tx.commit().map_err(db_error)?;
        Ok(count)
    }

    /// Queue a delete for a previously synced page (or drop an unsynced row).
    pub fn enqueue_delete(&self, space_id: &str, path: &str) -> Result<()> {
        let conn = self.lock()?;
        let Some(row) = Self::find_row(&conn, space_id, path)? else {
            return Ok(());
        };
        if row.synced_hash.is_none()
            && !row.uncertain
            && !matches!(row.state.as_str(), "uploading" | "processing")
        {
            conn.execute(
                "DELETE FROM page_sync WHERE space_id = ?1 AND path = ?2",
                params![space_id, path],
            )
            .map_err(db_error)?;
            return Ok(());
        }
        if row.action == "delete" {
            return Ok(());
        }
        conn.execute(
            "UPDATE page_sync SET action = 'delete', local_hash = NULL,
               state = CASE WHEN state IN ('uploading','processing') THEN state ELSE 'pending' END,
               error = NULL, attempts = 0, next_attempt_ms = 0, updated_at_ms = ?3
             WHERE space_id = ?1 AND path = ?2",
            params![space_id, path, now_millis()],
        )
        .map_err(db_error)?;
        Ok(())
    }

    /// Queue a delete for every synced page under a folder prefix, then drop
    /// rows that were never synced.
    pub fn enqueue_prefix_delete(&self, space_id: &str, prefix: &str) -> Result<()> {
        for job in self.items(space_id)? {
            if !job.detached && job.path.starts_with(prefix) {
                self.enqueue_delete(space_id, &job.path)?;
            }
        }
        Ok(())
    }

    /// Snapshot only this space, including older failures for explicit retry.
    pub fn unsynced(&self, space_id: &str) -> Result<Vec<SyncJob>> {
        let conn = self.lock()?;
        let mut query = conn.prepare(
            "SELECT * FROM sync_jobs WHERE space_id = ?1 AND state IN ('pending','failed') ORDER BY action DESC, path"
        ).map_err(db_error)?;
        let rows = query
            .query_map(params![space_id], row_to_job)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub fn next_job(&self, now: i64) -> Result<Option<SyncJob>> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT * FROM sync_jobs
             WHERE detached=0 AND state = 'pending' AND next_attempt_ms <= ?1
             ORDER BY updated_at_ms ASC LIMIT 1",
            params![now],
            row_to_job,
        )
        .optional()
        .map_err(db_error)
    }

    pub fn complete_upsert(
        &self,
        space_id: &str,
        path: &str,
        expected_local_hash: Option<&str>,
        synced_hash: &str,
    ) -> Result<()> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE page_sync SET state = 'synced', synced_hash = ?4, error = NULL, attempts = 0,
               next_attempt_ms = 0, updated_at_ms = ?5
             WHERE space_id = ?1 AND path = ?2 AND action = 'upsert' AND local_hash IS ?3",
            params![
                space_id,
                path,
                expected_local_hash,
                synced_hash,
                now_millis()
            ],
        )
        .map_err(db_error)?;
        Ok(())
    }

    pub fn complete_delete(&self, space_id: &str, path: &str) -> Result<()> {
        let conn = self.lock()?;
        conn.execute(
            "DELETE FROM page_sync WHERE space_id = ?1 AND path = ?2 AND action = 'delete'",
            params![space_id, path],
        )
        .map_err(db_error)?;
        Ok(())
    }

    /// Record a failed job. Retryable failures back off exponentially; other
    /// failures stay visible as `failed` until the page changes.
    pub fn fail_job(&self, job: &SyncJob, message: &str, retryable: bool) -> Result<()> {
        let conn = self.lock()?;
        let now = now_millis();
        if retryable {
            let attempts = job.attempts + 1;
            let shift = attempts.clamp(1, 8) as u32;
            let delay = (2_000i64 << shift).min(300_000);
            conn.execute(
                "UPDATE page_sync SET state = 'pending', error = ?3, attempts = ?4,
                   next_attempt_ms = ?5, updated_at_ms = ?6
                 WHERE space_id = ?1 AND path = ?2",
                params![job.space_id, job.path, message, attempts, now + delay, now],
            )
            .map_err(db_error)?;
        } else {
            conn.execute(
                "UPDATE page_sync SET state = 'failed', error = ?3, attempts = attempts + 1,
                   next_attempt_ms = 0, updated_at_ms = ?4
                 WHERE space_id = ?1 AND path = ?2",
                params![job.space_id, job.path, message, now],
            )
            .map_err(db_error)?;
        }
        Ok(())
    }

    pub fn page_state(&self, space_id: &str, path: &str) -> Result<Option<SyncJob>> {
        let conn = self.lock()?;
        Self::find_row(&conn, space_id, path)
    }

    pub fn status(&self) -> Result<Vec<SyncSpaceStatus>> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT space_id,
                   SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END),
                   SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END),
                   SUM(CASE WHEN state = 'synced' THEN 1 ELSE 0 END),
                   MAX(error),
                   SUM(CASE WHEN state = 'uploading' THEN 1 ELSE 0 END),
                   SUM(CASE WHEN state = 'processing' THEN 1 ELSE 0 END)
                 FROM sync_jobs GROUP BY space_id ORDER BY space_id",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(SyncSpaceStatus {
                    space_id: row.get(0)?,
                    pending: row.get(1)?,
                    failed: row.get(2)?,
                    synced: row.get(3)?,
                    last_error: row.get(4)?,
                    uploading: row.get(5)?,
                    processing: row.get(6)?,
                })
            })
            .map_err(db_error)?;
        Ok(rows.filter_map(|row| row.ok()).collect())
    }

    pub fn remove_space(&self, space_id: &str) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(db_error)?;
        tx.execute("DELETE FROM page_sync WHERE space_id = ?1", [space_id])
            .map_err(db_error)?;
        tx.execute("DELETE FROM sync_upload WHERE space_id = ?1", [space_id])
            .map_err(db_error)?;
        tx.execute("DELETE FROM sync_detached WHERE space_id = ?1", [space_id])
            .map_err(db_error)?;
        tx.execute("DELETE FROM sync_owner WHERE space_id = ?1", [space_id])
            .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }

    /// Scan the space on disk and queue whatever differs from the sync state:
    /// changed/new pages as upserts, blank pages and vanished pages as deletes.
    pub fn reconcile(&self, space_id: &str, root: &Path) -> Result<usize> {
        // Read pages.json once per scan. A write failure must not silently
        // replace a moved document's stable ID with the current path hash.
        let pages = crate::pages::page_document_ids(root, space_id)?;
        let mut queued = 0usize;
        for (path, doc_id) in &pages {
            let Ok(page) = vault::read_page(root, path) else {
                continue;
            };
            if page.content.trim().is_empty() {
                self.enqueue_delete(space_id, path)?;
                queued += 1;
            } else if page.content.len() > MAX_SYNC_PAGE_BYTES {
                self.enqueue_skipped_with_doc_id(
                    space_id,
                    path,
                    doc_id,
                    &page.hash,
                    "页面超过 256KB，未同步到记忆",
                )?;
                queued += 1;
            } else {
                let before = self.page_state(space_id, path)?;
                let already_queued = before.as_ref().is_some_and(|row| {
                    row.action == "upsert"
                        && row.local_hash.as_deref() == Some(page.hash.as_str())
                        && &row.doc_id == doc_id
                });
                if !already_queued {
                    self.enqueue_page_with_doc_id(space_id, path, doc_id, &page.hash)?;
                    queued += 1;
                }
            }
        }
        let conn = self.lock()?;
        let stored: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT path FROM page_sync WHERE space_id = ?1 AND action = 'upsert'")
                .map_err(db_error)?;
            let rows = stmt
                .query_map(params![space_id], |row| row.get::<_, String>(0))
                .map_err(db_error)?;
            rows.filter_map(|row| row.ok()).collect()
        };
        drop(conn);
        for path in stored {
            if !pages.contains_key(&path) {
                self.enqueue_delete(space_id, &path)?;
                queued += 1;
            }
        }
        Ok(queued)
    }
}

fn row_to_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<SyncJob> {
    Ok(SyncJob {
        space_id: row.get(0)?,
        path: row.get(1)?,
        doc_id: row.get(2)?,
        action: row.get(3)?,
        local_hash: row.get(4)?,
        synced_hash: row.get(5)?,
        state: row.get(6)?,
        error: row.get(7)?,
        attempts: row.get(8)?,
        next_attempt_ms: row.get(9)?,
        detached: row.get(10)?,
        uncertain: row.get(11)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, SyncStore, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let store = SyncStore::open(&dir.path().join("tome.db")).unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        (dir, store, root)
    }

    #[test]
    fn manual_preview_is_scoped_and_keeps_failed_jobs_for_retry() {
        let dir = tempfile::tempdir().unwrap();
        let store = SyncStore::open(&dir.path().join("test.db")).unwrap();
        store.enqueue_page("other", "private.md", "x").unwrap();
        store.enqueue_page("sample", "a.md", "a").unwrap();
        store.enqueue_page("sample", "b.md", "b").unwrap();
        store
            .complete_upsert("sample", "b.md", Some("b"), "b")
            .unwrap();
        let jobs = store.unsynced("sample").unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].path, "a.md");
        store.fail_job(&jobs[0], "offline", false).unwrap();
        assert_eq!(store.unsynced("sample").unwrap()[0].state, "failed");
        store.enqueue_delete("sample", "b.md").unwrap();
        assert_eq!(store.unsynced("sample").unwrap()[1].action, "delete");
    }

    #[test]
    fn document_id_is_stable_and_normalized() {
        let id = page_document_id("sp_1", "Notes/Hello.md");
        assert!(id.starts_with("tome-"));
        assert_eq!(id.len(), 37);
        assert_eq!(id, page_document_id("sp_1", "/Notes/Hello.md"));
        assert_ne!(id, page_document_id("sp_2", "Notes/Hello.md"));
        assert_ne!(id, page_document_id("sp_1", "Notes/Other.md"));
    }

    #[test]
    fn queues_upserts_deletes_retries_and_reconciles() {
        let (_dir, store, root) = setup();
        let _ = vault::create_page(&root, None, Some("Hello")).unwrap();
        store.reconcile("sp_1", &root).unwrap();
        let job = store.next_job(now_millis()).unwrap().unwrap();
        assert_eq!(job.action, "upsert");
        assert_eq!(job.path, "Hello.md");
        store
            .complete_upsert("sp_1", "Hello.md", job.local_hash.as_deref(), "hash-1")
            .unwrap();
        let status = store.status().unwrap();
        assert_eq!(
            (status[0].pending, status[0].synced, status[0].failed),
            (0, 1, 0)
        );

        // Same content again is a no-op; a change queues a new upsert.
        store.enqueue_page("sp_1", "Hello.md", "hash-1").unwrap();
        assert!(store.next_job(now_millis()).unwrap().is_none());
        store.enqueue_page("sp_1", "Hello.md", "hash-2").unwrap();
        let job = store.next_job(now_millis()).unwrap().unwrap();
        assert_eq!(job.local_hash.as_deref(), Some("hash-2"));

        // Retryable failures back off; permanent failures stop retrying.
        store.fail_job(&job, "network down", true).unwrap();
        assert!(store.next_job(now_millis()).unwrap().is_none());
        let later = store.next_job(now_millis() + 10_000).unwrap().unwrap();
        assert_eq!(later.attempts, 1);
        store.fail_job(&later, "too large", false).unwrap();
        assert!(store.next_job(now_millis() + 1_000_000).unwrap().is_none());
        assert_eq!(store.status().unwrap()[0].failed, 1);

        // Reconcile sees the blank/removed page and queues a delete.
        fs::remove_file(root.join("Hello.md")).unwrap();
        store.reconcile("sp_1", &root).unwrap();
        let del = store.next_job(now_millis() + 1_000_000).unwrap().unwrap();
        assert_eq!(del.action, "delete");
        store.complete_delete("sp_1", "Hello.md").unwrap();
        assert!(store.next_job(now_millis() + 1_000_000).unwrap().is_none());
    }

    #[test]
    fn prefix_delete_keeps_only_previously_synced_rows() {
        let (_dir, store, _root) = setup();
        store.enqueue_page("sp_1", "Notes/A.md", "a").unwrap();
        store.enqueue_page("sp_1", "Notes/B.md", "b").unwrap();
        let job = store.next_job(now_millis()).unwrap().unwrap();
        store
            .complete_upsert("sp_1", &job.path, job.local_hash.as_deref(), "a")
            .unwrap();
        store.enqueue_prefix_delete("sp_1", "Notes/").unwrap();
        let del = store.next_job(now_millis()).unwrap().unwrap();
        assert_eq!(del.action, "delete");
        assert_eq!(del.path, "Notes/A.md");
        store.complete_delete("sp_1", "Notes/A.md").unwrap();
        assert!(store.next_job(now_millis()).unwrap().is_none());
    }

    #[test]
    fn stable_page_ids_survive_rename_and_sync_rows_follow() {
        let (_dir, store, root) = setup();
        fs::write(root.join("A.md"), "# A\n").unwrap();
        store.reconcile("sp_1", &root).unwrap();
        let job = store.next_job(now_millis()).unwrap().unwrap();
        assert_eq!(job.action, "upsert");
        assert_eq!(job.path, "A.md");
        let before_id = crate::pages::load_page_ids(&root)
            .unwrap()
            .get("A.md")
            .cloned()
            .unwrap();
        assert_eq!(job.doc_id, format!("tome-{before_id}"));

        fs::rename(root.join("A.md"), root.join("B.md")).unwrap();
        crate::pages::rename_paths(&root, "A.md", "B.md", false).unwrap();
        store.rename_path("sp_1", "A.md", "B.md").unwrap();
        store.reconcile("sp_1", &root).unwrap();

        assert!(store.page_state("sp_1", "A.md").unwrap().is_none());
        let moved = store.page_state("sp_1", "B.md").unwrap().unwrap();
        assert_eq!(moved.doc_id, job.doc_id);
        assert_eq!(moved.action, "upsert");
        let after_id = crate::pages::load_page_ids(&root)
            .unwrap()
            .get("B.md")
            .cloned()
            .unwrap();
        assert_eq!(after_id, before_id);
    }
}
