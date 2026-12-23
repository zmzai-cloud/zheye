use std::fs;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

use crate::error::{Result, ZheyeError};
use crate::vault;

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
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncSpaceStatus {
    pub space_id: String,
    pub pending: i64,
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
             );",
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
            "SELECT space_id, path, doc_id, action, local_hash, synced_hash, state, error, attempts, next_attempt_ms
             FROM page_sync WHERE space_id = ?1 AND path = ?2",
            params![space_id, path],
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
        let conn = self.lock()?;
        if let Some(row) = Self::find_row(&conn, space_id, path)? {
            if row.action == "upsert"
                && row.state == "synced"
                && row.synced_hash.as_deref() == Some(local_hash)
                && row.doc_id == doc_id
            {
                return Ok(());
            }
        }
        let now = now_millis();
        conn.execute(
            "INSERT INTO page_sync (space_id, path, doc_id, action, local_hash, state, error, attempts, next_attempt_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, 'upsert', ?4, 'pending', NULL, 0, 0, ?5)
             ON CONFLICT(space_id, path) DO UPDATE SET
               doc_id = excluded.doc_id,
               action = 'upsert',
               local_hash = excluded.local_hash,
               state = 'pending',
               error = NULL,
               attempts = 0,
               next_attempt_ms = 0,
               updated_at_ms = excluded.updated_at_ms",
            params![space_id, path, doc_id, local_hash, now],
        )
        .map_err(db_error)?;
        Ok(())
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
             WHERE space_id = ?1 AND path = ?2",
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
        let prefix_like = format!("{old_path}/%");
        let rows: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT path FROM page_sync WHERE space_id = ?1 AND (path = ?2 OR path LIKE ?3)",
                )
                .map_err(db_error)?;
            let mapped = stmt
                .query_map(params![space_id, old_path, prefix_like], |row| {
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
            tx.execute(
                "DELETE FROM page_sync WHERE space_id = ?1 AND path = ?2",
                params![space_id, &target],
            )
            .map_err(db_error)?;
            tx.execute(
                "UPDATE page_sync SET path = ?3, updated_at_ms = ?4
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
        if row.synced_hash.is_none() {
            conn.execute(
                "DELETE FROM page_sync WHERE space_id = ?1 AND path = ?2",
                params![space_id, path],
            )
            .map_err(db_error)?;
            return Ok(());
        }
        if row.action == "delete" && row.state == "pending" {
            return Ok(());
        }
        conn.execute(
            "UPDATE page_sync SET action = 'delete', local_hash = NULL, state = 'pending',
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
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare("SELECT space_id, path, doc_id, action, local_hash, synced_hash, state, error, attempts, next_attempt_ms
                      FROM page_sync WHERE space_id = ?1 AND path LIKE ?2")
            .map_err(db_error)?;
        let rows: Vec<SyncJob> = stmt
            .query_map(params![space_id, format!("{prefix}%")], row_to_job)
            .map_err(db_error)?
            .filter_map(|row| row.ok())
            .collect();
        drop(stmt);
        for row in rows {
            if row.synced_hash.is_none() {
                conn.execute(
                    "DELETE FROM page_sync WHERE space_id = ?1 AND path = ?2",
                    params![space_id, &row.path],
                )
                .map_err(db_error)?;
            } else if !(row.action == "delete" && row.state == "pending") {
                conn.execute(
                    "UPDATE page_sync SET action = 'delete', local_hash = NULL, state = 'pending',
                       error = NULL, attempts = 0, next_attempt_ms = 0, updated_at_ms = ?3
                     WHERE space_id = ?1 AND path = ?2",
                    params![space_id, &row.path, now_millis()],
                )
                .map_err(db_error)?;
            }
        }
        Ok(())
    }

    /// Snapshot only this space, including older failures for explicit retry.
    pub fn unsynced(&self, space_id: &str) -> Result<Vec<SyncJob>> {
        let conn = self.lock()?;
        let mut query = conn.prepare(
            "SELECT space_id, path, doc_id, action, local_hash, synced_hash, state, error, attempts, next_attempt_ms
             FROM page_sync WHERE space_id = ?1 AND state IN ('pending','failed') ORDER BY action DESC, path"
        ).map_err(db_error)?;
        let rows = query
            .query_map(params![space_id], row_to_job)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub fn next_job(&self, now: i64) -> Result<Option<SyncJob>> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT space_id, path, doc_id, action, local_hash, synced_hash, state, error, attempts, next_attempt_ms
             FROM page_sync
             WHERE state = 'pending' AND next_attempt_ms <= ?1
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
                   MAX(error)
                 FROM page_sync GROUP BY space_id ORDER BY space_id",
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
                })
            })
            .map_err(db_error)?;
        Ok(rows.filter_map(|row| row.ok()).collect())
    }

    pub fn remove_space(&self, space_id: &str) -> Result<()> {
        let conn = self.lock()?;
        conn.execute(
            "DELETE FROM page_sync WHERE space_id = ?1",
            params![space_id],
        )
        .map_err(db_error)?;
        Ok(())
    }

    /// Scan the space on disk and queue whatever differs from the sync state:
    /// changed/new pages as upserts, blank pages and vanished pages as deletes.
    pub fn reconcile(&self, space_id: &str, root: &Path) -> Result<usize> {
        let tree = vault::list_tree(root)?;
        let mut pages = Vec::new();
        collect_pages(&tree, &mut pages);
        let mut seen = std::collections::HashSet::new();
        let mut queued = 0usize;
        for path in &pages {
            seen.insert(path.clone());
            let Ok(page) = vault::read_page(root, path) else {
                continue;
            };
            let doc_id = crate::pages::document_id_for_path(root, space_id, path)
                .unwrap_or_else(|_| page_document_id(space_id, path));
            if page.content.trim().is_empty() {
                self.enqueue_delete(space_id, path)?;
                queued += 1;
            } else if page.content.len() > MAX_SYNC_PAGE_BYTES {
                self.enqueue_skipped_with_doc_id(
                    space_id,
                    path,
                    &doc_id,
                    &page.hash,
                    "页面超过 256KB，未同步到记忆",
                )?;
                queued += 1;
            } else {
                let before = self.page_state(space_id, path)?;
                let already_queued = before.as_ref().is_some_and(|row| {
                    row.action == "upsert"
                        && row.local_hash.as_deref() == Some(page.hash.as_str())
                        && row.doc_id == doc_id
                        && (row.state == "synced"
                            || row.state == "pending"
                            || row.state == "failed")
                });
                if !already_queued {
                    self.enqueue_page_with_doc_id(space_id, path, &doc_id, &page.hash)?;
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
            if !seen.contains(&path) {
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
    })
}

fn collect_pages(nodes: &[vault::TreeNode], out: &mut Vec<String>) {
    for node in nodes {
        if node.kind == "page" {
            out.push(node.path.clone());
        }
        if !node.children.is_empty() {
            collect_pages(&node.children, out);
        }
    }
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
