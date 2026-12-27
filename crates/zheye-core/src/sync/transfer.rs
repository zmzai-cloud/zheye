//! The local queue can change while Memory processes an immutable upload.
//! Keep the submitted version separately, indexed by the stable document ID.
use super::*;
use crate::memory::OperationStatus;

#[derive(Debug, Clone)]
pub struct Receipt {
    pub space_id: String,
    pub doc_id: String,
    pub request_id: String,
    pub operation_id: Option<String>,
}

fn wrong_owner() -> ZheyeError {
    ZheyeError::Http {
        status: 403,
        message: "此空间已绑定到其他账号或记忆库，请切换回原账号".into(),
    }
}

fn stale() -> ZheyeError {
    ZheyeError::InvalidPath("页面已变化，请刷新后重新选择".into())
}

impl SyncStore {
    /// Unknown owner on older installations requires server authorization
    /// before the first write. The desktop never stores a PAT in this DB.
    pub fn check_owner(&self, space_id: &str, bank_id: &str, user_id: &str) -> Result<()> {
        let conflict: bool = self
            .lock()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sync_owner WHERE
             (space_id=?1 OR bank_id=?2) AND (space_id<>?1 OR bank_id<>?2 OR user_id<>?3))",
                params![space_id, bank_id, user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if conflict {
            Err(wrong_owner())
        } else {
            Ok(())
        }
    }

    /// Reserve an ID before creating the bank. A lost HTTP response must
    /// retry the exact same lec_ id instead of creating orphaned banks.
    pub fn bind_owner(&self, space_id: &str, bank_id: &str, user_id: &str) -> Result<()> {
        self.lock()?
            .execute(
                "INSERT OR IGNORE INTO sync_owner (space_id,bank_id,user_id) VALUES(?1,?2,?3)",
                params![space_id, bank_id, user_id],
            )
            .map_err(db_error)?;
        self.check_owner(space_id, bank_id, user_id)
    }

    pub fn reserved_bank(&self, space_id: &str) -> Result<Option<String>> {
        self.lock()?
            .query_row(
                "SELECT bank_id FROM sync_owner WHERE space_id=?1",
                [space_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn path_for_doc(&self, space_id: &str, doc_id: &str) -> Result<Option<String>> {
        self.lock()?
            .query_row(
                "SELECT path FROM page_sync WHERE space_id=?1 AND doc_id=?2 AND action='upsert'",
                params![space_id, doc_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn items(&self, space_id: &str) -> Result<Vec<SyncJob>> {
        let conn = self.lock()?;
        let mut stmt=conn.prepare(
            "SELECT * FROM sync_jobs WHERE space_id=?1 ORDER BY state='synced',path,detached,doc_id"
        ).map_err(db_error)?;
        let rows = stmt.query_map([space_id], row_to_job).map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub fn processing(&self, space_id: &str) -> Result<Vec<Receipt>> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT space_id,doc_id,request_id,operation_id FROM sync_upload
             WHERE space_id=?1 AND operation_id IS NOT NULL",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([space_id], |row| {
                Ok(Receipt {
                    space_id: row.get(0)?,
                    doc_id: row.get(1)?,
                    request_id: row.get(2)?,
                    operation_id: row.get(3)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub fn start_upload(&self, job: &SyncJob) -> Result<Receipt> {
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(db_error)?;
        if !matches!(job.state.as_str(), "pending" | "failed")
            || job.action != "upsert"
            || Self::find_row(&tx, &job.space_id, &job.path)?.as_ref() != Some(job)
        {
            return Err(stale());
        }
        let hash = job.local_hash.as_deref().ok_or_else(stale)?;
        // A transport failure leaves this request ID in place. Only an
        // explicit retry of the exact version reuses it.
        let request_id = tx
            .query_row(
                "INSERT INTO sync_upload(space_id,doc_id,source_path,source_hash,request_id)
             VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(space_id,doc_id) DO UPDATE SET
                request_id=CASE WHEN source_hash=?4 AND source_path=?3 THEN request_id ELSE ?5 END,
                source_path=?3, source_hash=?4
             WHERE operation_id IS NULL RETURNING request_id",
                params![
                    job.space_id,
                    job.doc_id,
                    job.path,
                    hash,
                    uuid::Uuid::new_v4().to_string()
                ],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(stale)?;
        tx.execute(
            "UPDATE page_sync SET state='uploading',error=NULL,updated_at_ms=?3
             WHERE space_id=?1 AND path=?2",
            params![job.space_id, job.path, now_millis()],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(Receipt {
            space_id: job.space_id.clone(),
            doc_id: job.doc_id.clone(),
            request_id,
            operation_id: None,
        })
    }

    pub fn accepted(&self, receipt: &Receipt, operation_id: &str) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(db_error)?;
        let n = tx
            .execute(
                "UPDATE sync_upload SET operation_id=?4
            WHERE space_id=?1 AND doc_id=?2 AND request_id=?3 AND operation_id IS NULL",
                params![
                    receipt.space_id,
                    receipt.doc_id,
                    receipt.request_id,
                    operation_id
                ],
            )
            .map_err(db_error)?;
        if n != 1 {
            return Err(stale());
        }
        tx.execute(
            "UPDATE page_sync SET state='processing',error=NULL,updated_at_ms=?3
             WHERE space_id=?1 AND doc_id=?2",
            params![receipt.space_id, receipt.doc_id, now_millis()],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }

    /// Lost upload response. Keep the retry key, but never schedule a POST
    /// without renewed consent. Failed status GETs leave the receipt intact.
    pub fn interrupted(&self, receipt: &Receipt, reason: &str) -> Result<()> {
        self.lock()?
            .execute(
                "UPDATE page_sync SET state='failed',error=?4,updated_at_ms=?5
                WHERE space_id=?1 AND doc_id=?2 AND state='uploading'
                AND EXISTS (SELECT 1 FROM sync_upload WHERE space_id=?1 AND doc_id=?2
                  AND request_id=?3 AND operation_id IS NULL)",
                params![
                    receipt.space_id,
                    receipt.doc_id,
                    receipt.request_id,
                    reason,
                    now_millis()
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn finish(&self, receipt: &Receipt, status: OperationStatus) -> Result<()> {
        let reason = match status {
            OperationStatus::Processing => return Ok(()),
            OperationStatus::Completed => None,
            OperationStatus::Failed => Some("云端处理失败，请重新同步"),
            OperationStatus::Cancelled => Some("云端已取消任务，请重新同步"),
            OperationStatus::Expired => Some("云端任务已失效，请重新同步"),
        };
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(db_error)?;
        let submitted = tx
            .query_row(
                "DELETE FROM sync_upload WHERE space_id=?1 AND doc_id=?2 AND request_id=?3
                AND operation_id IS ?4 RETURNING source_path,source_hash",
                params![
                    receipt.space_id,
                    receipt.doc_id,
                    receipt.request_id,
                    receipt.operation_id
                ],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((path, hash)) = submitted else {
            return Ok(());
        };
        tx.execute(
            "UPDATE page_sync SET
            state=CASE WHEN path<>?3 OR local_hash IS NOT ?4 OR action='delete' THEN 'pending'
                       WHEN ?5 IS NULL THEN 'synced' ELSE 'failed' END,
            synced_hash=CASE WHEN ?5 IS NULL THEN ?4 ELSE synced_hash END,
            error=?5, attempts=0, next_attempt_ms=0,updated_at_ms=?6
            WHERE space_id=?1 AND doc_id=?2",
            params![
                receipt.space_id,
                receipt.doc_id,
                path,
                hash,
                reason,
                now_millis()
            ],
        )
        .map_err(db_error)?;
        if status == OperationStatus::Completed {
            tx.execute(
                "UPDATE sync_detached SET synced_hash=?3 WHERE space_id=?1 AND doc_id=?2",
                params![receipt.space_id, receipt.doc_id, hash],
            )
            .map_err(db_error)?;
        }
        // A local deletion while an initial upload failed leaves no cloud copy.
        tx.execute(
            "DELETE FROM page_sync WHERE space_id=?1 AND doc_id=?2
                AND action='delete' AND synced_hash IS NULL",
            params![receipt.space_id, receipt.doc_id],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }

    /// Explicit deletion never removes local Markdown. Edits and moves made
    /// during the request stay pending and are not automatically uploaded.
    pub fn cloud_removed(&self, job: &SyncJob) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(db_error)?;
        tx.execute(
            "DELETE FROM sync_detached WHERE space_id=?1 AND doc_id=?2",
            params![job.space_id, job.doc_id],
        )
        .map_err(db_error)?;
        tx.execute(
            "DELETE FROM page_sync WHERE space_id=?1 AND doc_id=?2 AND action='delete'",
            params![job.space_id, job.doc_id],
        )
        .map_err(db_error)?;
        tx.execute(
            "UPDATE page_sync SET synced_hash=NULL,state='pending',error=NULL,attempts=0,
                next_attempt_ms=0,updated_at_ms=?3 WHERE space_id=?1 AND doc_id=?2",
            params![job.space_id, job.doc_id, now_millis()],
        )
        .map_err(db_error)?;
        tx.execute(
            "DELETE FROM sync_upload WHERE space_id=?1 AND doc_id=?2",
            params![job.space_id, job.doc_id],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queued(store: &SyncStore) -> SyncJob {
        store.enqueue_page("s", "A.md", "a").unwrap();
        store.page_state("s", "A.md").unwrap().unwrap()
    }

    fn started(store: &SyncStore) -> Receipt {
        let job = queued(store);
        let upload = store.start_upload(&job).unwrap();
        assert!(store.start_upload(&job).is_err());
        let counts = store.status().unwrap().remove(0);
        assert_eq!(
            (counts.uploading, counts.processing, counts.synced),
            (1, 0, 0)
        );
        store.accepted(&upload, "op").unwrap();
        store.processing("s").unwrap().remove(0)
    }

    #[test]
    fn queued_receipt_survives_restart_and_only_completed_counts_as_synced() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("tome.db");
        {
            let store = SyncStore::open(&db).unwrap();
            let receipt = started(&store);
            store.finish(&receipt, OperationStatus::Processing).unwrap();
            assert!(store.items("s").unwrap()[0].synced_hash.is_none());
        }
        let store = SyncStore::open(&db).unwrap();
        let receipt = store.processing("s").unwrap().remove(0);
        assert_eq!(receipt.operation_id.as_deref(), Some("op"));
        assert!(store.processing("other").unwrap().is_empty());
        assert_eq!(store.status().unwrap()[0].processing, 1);
        store.finish(&receipt, OperationStatus::Completed).unwrap();
        store.enqueue_page("s", "A.md", "a").unwrap();
        let done = store.items("s").unwrap().remove(0);
        assert_eq!(done.state, "synced");
        assert!(store.processing("s").unwrap().is_empty());
        assert!(store.start_upload(&done).is_err());
        store.cloud_removed(&done).unwrap();
        let local = store.items("s").unwrap().remove(0);
        assert_eq!(local.state, "pending");
        assert!(local.synced_hash.is_none());
        assert_eq!(local.local_hash.as_deref(), Some("a"));
    }

    #[test]
    fn rename_and_edits_during_processing_leave_an_incremental_update() {
        let store = SyncStore::open(Path::new(":memory:")).unwrap();
        let receipt = started(&store);
        store.rename_path("s", "A.md", "B.md").unwrap();
        store
            .enqueue_page_with_doc_id("s", "B.md", &receipt.doc_id, "b")
            .unwrap();
        assert_eq!(store.items("s").unwrap()[0].state, "processing");
        store.finish(&receipt, OperationStatus::Completed).unwrap();
        let job = store.items("s").unwrap().remove(0);
        assert_eq!((&*job.path, &*job.state), ("B.md", "pending"));
        assert_eq!(job.synced_hash.as_deref(), Some("a"));
        assert_eq!(job.local_hash.as_deref(), Some("b"));
        assert_eq!(
            store.path_for_doc("s", &receipt.doc_id).unwrap().as_deref(),
            Some("B.md")
        );
        let next = store.start_upload(&job).unwrap();
        assert_ne!(next.request_id, receipt.request_id);
        store.finish(&receipt, OperationStatus::Completed).unwrap();
        assert_eq!(store.items("s").unwrap()[0].state, "uploading");
    }

    #[test]
    fn confirmed_moves_resync_unchanged_bytes_and_like_metacharacters_are_literal() {
        let store = SyncStore::open(Path::new(":memory:")).unwrap();
        for path in ["a%_/Note.md", "abc/Note.md"] {
            store.enqueue_page("s", path, "body").unwrap();
            store
                .complete_upsert("s", path, Some("body"), "body")
                .unwrap();
        }
        assert_eq!(store.rename_path("s", "a%_", "b").unwrap(), 1);
        assert_eq!(
            store.page_state("s", "b/Note.md").unwrap().unwrap().state,
            "pending"
        );
        assert_eq!(
            store.page_state("s", "abc/Note.md").unwrap().unwrap().state,
            "synced"
        );
    }

    #[test]
    fn lost_responses_reuse_keys_but_failed_and_cancelled_jobs_start_fresh() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("db");
        let store = SyncStore::open(&db).unwrap();
        let original = store.start_upload(&queued(&store)).unwrap();
        drop(store);
        let store = SyncStore::open(&db).unwrap();
        assert_eq!(store.items("s").unwrap()[0].state, "failed");
        let retry = store.start_upload(&queued(&store)).unwrap();
        assert_eq!(retry.request_id, original.request_id);
        store.interrupted(&retry, "offline").unwrap();
        let mut last = retry;
        for failure in [OperationStatus::Failed, OperationStatus::Cancelled] {
            let job = queued(&store);
            assert_eq!(job.state, "failed");
            let retry = store.start_upload(&job).unwrap();
            assert_eq!(retry.request_id, last.request_id);
            store.accepted(&retry, "op").unwrap();
            let receipt = store.processing("s").unwrap().remove(0);
            store.finish(&receipt, failure).unwrap();
            assert!(store.processing("s").unwrap().is_empty());
            let next = store.start_upload(&queued(&store)).unwrap();
            assert_ne!(next.request_id, retry.request_id);
            store.interrupted(&next, "offline").unwrap();
            last = next;
        }
    }

    #[test]
    fn deletion_during_processing_is_never_sent_without_confirmation() {
        let store = SyncStore::open(Path::new(":memory:")).unwrap();
        let receipt = started(&store);
        store.enqueue_delete("s", "A.md").unwrap();
        assert!(store.unsynced("s").unwrap().is_empty());
        store.finish(&receipt, OperationStatus::Completed).unwrap();
        let job = store.unsynced("s").unwrap().remove(0);
        assert_eq!(job.action, "delete");
        assert!(store.start_upload(&job).is_err());
        store.cloud_removed(&job).unwrap();
        assert!(store.items("s").unwrap().is_empty());
        store.enqueue_page("s", "private.md", "local").unwrap();
        store.enqueue_delete("s", "private.md").unwrap();
        assert!(store.items("s").unwrap().is_empty());
    }

    #[test]
    fn interrupted_first_upload_can_still_be_removed_after_local_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("tome.db");
        let store = SyncStore::open(&db).unwrap();
        let upload = store.start_upload(&queued(&store)).unwrap();
        store.interrupted(&upload, "offline").unwrap();
        assert!(store.items("s").unwrap()[0].uncertain);
        store.enqueue_delete("s", "A.md").unwrap();
        drop(store);
        let store = SyncStore::open(&db).unwrap();
        let item = store.items("s").unwrap().remove(0);
        assert_eq!(item.doc_id, upload.doc_id);
        assert_eq!(item.action, "delete");
        assert!(item.uncertain && item.synced_hash.is_none());
        assert!(store.start_upload(&item).is_err());
        store.cloud_removed(&item).unwrap();
        assert!(store.items("s").unwrap().is_empty());
        assert!(!queued(&store).uncertain);
    }

    #[test]
    fn moving_to_a_pending_deletion_keeps_the_old_doc_independently_removable() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("tome.db");
        let store = SyncStore::open(&db).unwrap();
        let previous = started(&store);
        store.finish(&previous, OperationStatus::Completed).unwrap();
        store.enqueue_delete("s", "A.md").unwrap();
        store.enqueue_page("s", "B.md", "other").unwrap();
        store.rename_path("s", "B.md", "A.md").unwrap();
        drop(store);
        let store = SyncStore::open(&db).unwrap();
        assert_eq!(store.items("s").unwrap().len(), 2);
        let old = store.detached_item("s", &previous.doc_id).unwrap().unwrap();
        let current = store.page_state("s", "A.md").unwrap().unwrap();
        assert!(old.detached && !current.detached);
        assert_eq!(old.path, current.path);
        assert_eq!(old.action, "delete");
        assert_eq!(old.synced_hash.as_deref(), Some("a"));
        assert_eq!(current.doc_id, page_document_id("s", "B.md"));
        assert!(current.synced_hash.is_none());
        assert!(store.start_upload(&old).is_err());
        store.cloud_removed(&old).unwrap();
        assert_eq!(store.items("s").unwrap(), vec![current]);
    }

    #[test]
    fn late_receipt_follows_displaced_doc_instead_of_the_replacement() {
        let store = SyncStore::open(Path::new(":memory:")).unwrap();
        let receipt = started(&store);
        let new_id = page_document_id("s", "new.md");
        store
            .enqueue_page_with_doc_id("s", "A.md", &new_id, "new")
            .unwrap();
        assert_eq!(store.status().unwrap()[0].processing, 1);
        store.finish(&receipt, OperationStatus::Completed).unwrap();
        let old = store.detached_item("s", &receipt.doc_id).unwrap().unwrap();
        assert_eq!(old.synced_hash.as_deref(), Some("a"));
        assert_eq!(old.state, "pending");
        let new = store.page_state("s", "A.md").unwrap().unwrap();
        assert_eq!(new.doc_id, new_id);
        assert_eq!(new.state, "pending");
        assert!(new.synced_hash.is_none());
        store.cloud_removed(&old).unwrap();
        assert_eq!(store.items("s").unwrap(), vec![new]);
    }

    #[test]
    fn legacy_schema_is_preserved_and_owner_binding_is_exclusive() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("db");
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch("CREATE TABLE page_sync (
              space_id TEXT NOT NULL,path TEXT NOT NULL,doc_id TEXT NOT NULL,action TEXT NOT NULL DEFAULT 'upsert',
              local_hash TEXT,synced_hash TEXT,state TEXT NOT NULL DEFAULT 'pending',error TEXT,
              attempts INTEGER NOT NULL DEFAULT 0,next_attempt_ms INTEGER NOT NULL DEFAULT 0,
              updated_at_ms INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(space_id,path));
              INSERT INTO page_sync(space_id,path,doc_id,state,local_hash,synced_hash) VALUES('s','旧.md','tome-old','synced','a','a');").unwrap();
        }
        let store = SyncStore::open(&db).unwrap();
        assert_eq!(
            store.path_for_doc("s", "tome-old").unwrap().as_deref(),
            Some("旧.md")
        );
        assert!(store.unsynced("s").unwrap().is_empty());
        store.bind_owner("s", "lec_1", "alice").unwrap();
        drop(store);
        let store = SyncStore::open(&db).unwrap();
        assert_eq!(store.reserved_bank("s").unwrap().as_deref(), Some("lec_1"));
        store.bind_owner("s", "lec_1", "alice").unwrap();
        assert!(store.check_owner("s", "lec_1", "bob").is_err());
        assert!(store.bind_owner("s", "lec_2", "alice").is_err());
        assert!(store.bind_owner("other", "lec_1", "alice").is_err());
        assert!(store.bind_owner("other", "lec_2", "bob").is_ok());
    }
}
