//! Local saves only update the local queue. The only mutation commands below
//! require the exact revision shown in the user's sync preview.
use super::*;
use zheye_core::memory::OperationStatus;

fn sync_error(err: ZheyeError) -> IpcError {
    match err {
        ZheyeError::Http { status: 401, .. } => unauthenticated(),
        ZheyeError::Http {
            status: 403 | 409, ..
        } => IpcError {
            code: "FORBIDDEN".into(),
            ..IpcError::internal("记忆库不属于当前账号或权限已撤销，请切换回原账号")
        },
        ZheyeError::Http { status, .. } => IpcError::internal(format!(
            "Memory 暂时无法确认任务（HTTP {status}），请稍后重试"
        )),
        ZheyeError::Network(_) => IpcError::internal("无法连接 Memory，请检查网络后重试"),
        _ => IpcError::internal("无法完成同步，请检查本地文件和记忆库"),
    }
}

fn changed() -> IpcError {
    IpcError::internal("页面或空间已变化，请刷新后重新选择")
}

struct Session<'a> {
    state: &'a AppState,
    entry: SpaceEntry,
    pat: String,
    client: MemoryClient,
}

impl<'a> Session<'a> {
    fn new(state: &'a AppState, space_id: &str) -> IpcResult<Self> {
        let entry = state.space_entry(space_id)?;
        let pat = state.current_pat().ok_or_else(unauthenticated)?;
        let client =
            MemoryClient::new(memory::default_memory_base(), pat.clone()).map_err(sync_error)?;
        Ok(Self {
            state,
            entry,
            pat,
            client,
        })
    }

    fn current(&self) -> IpcResult<()> {
        if self.state.current_pat().as_ref() != Some(&self.pat) {
            return Err(unauthenticated());
        }
        if self.state.space_entry(&self.entry.id)?.path != self.entry.path {
            return Err(changed());
        }
        Ok(())
    }

    fn metadata(&self) -> IpcResult<Option<String>> {
        self.current()?;
        let meta = space::read_space_meta(Path::new(&self.entry.path))?
            .filter(|meta| meta.id == self.entry.id)
            .ok_or_else(changed)?;
        Ok(meta.bank_id.filter(|id| !id.is_empty()))
    }

    // Polling only follows a receipt accepted for this account and bank.
    // Never run legacy registration, bank creation or page POSTs on a timer.
    async fn poll_bank(&self) -> IpcResult<String> {
        let owner = self.client.account_id().await.map_err(sync_error)?;
        let bank = self.metadata()?.ok_or_else(changed)?;
        let store = &self.state.sync_store;
        if store.reserved_bank(&self.entry.id)?.as_ref() != Some(&bank) {
            return Err(changed());
        }
        store
            .check_owner(&self.entry.id, &bank, &owner)
            .map_err(sync_error)?;
        Ok(bank)
    }

    async fn bank(&self, allow_create: bool) -> IpcResult<String> {
        let owner = self.client.account_id().await.map_err(sync_error)?;
        let existing = self.metadata()?;
        let store = &self.state.sync_store;
        let id = &self.entry.id;
        let bank = if let Some(bank) = existing.as_ref() {
            store.check_owner(id, bank, &owner).map_err(sync_error)?;
            self.client
                .verify_owned_bank(bank)
                .await
                .map_err(sync_error)?;
            if self.metadata()? != existing {
                return Err(changed());
            }
            store.bind_owner(id, bank, &owner).map_err(sync_error)?;
            bank.clone()
        } else {
            if !allow_create {
                return Err(changed());
            }
            let bank = store
                .reserved_bank(id)?
                .unwrap_or_else(space::generate_bank_id);
            store.bind_owner(id, &bank, &owner).map_err(sync_error)?;
            let name = self.entry.name.chars().take(95).collect::<String>();
            self.client
                .create_bank(&bank, &name)
                .await
                .map_err(sync_error)?;
            if self.metadata()?.is_some() {
                return Err(changed());
            }
            space::set_space_bank_id(Path::new(&self.entry.path), &bank)?;
            bank
        };
        Ok(bank)
    }
}

#[tauri::command]
pub(super) async fn space_ensure_bank(
    state: State<'_, AppState>,
    space_id: String,
) -> IpcResult<String> {
    let session = Session::new(&state, &space_id)?;
    let _guard = state.sync_lock.lock().await;
    session.current()?;
    session.bank(true).await
}

#[derive(Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SyncItem {
    document_id: String,
    detached: bool,
    uncertain: bool,
    path: String,
    action: String,
    revision: String,
    state: String,
    remote: bool,
    error: Option<String>,
    failed: bool,
}

impl From<&SyncJob> for SyncItem {
    fn from(job: &SyncJob) -> Self {
        Self {
            document_id: job.doc_id.clone(),
            detached: job.detached,
            uncertain: job.uncertain,
            path: job.path.clone(),
            action: job.action.clone(),
            revision: format!(
                "{}:{}:{}:{}",
                job.doc_id,
                job.local_hash.as_deref().unwrap_or_default(),
                job.synced_hash.as_deref().unwrap_or_default(),
                job.state
            ),
            state: job.state.clone(),
            remote: job.synced_hash.is_some() || job.uncertain || job.detached,
            error: job.error.clone(),
            failed: job.state == "failed",
        }
    }
}

fn items(store: &SyncStore, space_id: &str) -> IpcResult<Vec<SyncItem>> {
    Ok(store.items(space_id)?.iter().map(SyncItem::from).collect())
}

#[tauri::command]
pub(super) async fn sync_preview(
    state: State<'_, AppState>,
    space_id: String,
) -> IpcResult<Vec<SyncItem>> {
    let root = state.space_root(&space_id)?;
    state.sync_store.reconcile(&space_id, &root)?;
    items(&state.sync_store, &space_id)
}

fn selected(store: &SyncStore, space_id: &str, item: &SyncItem) -> IpcResult<SyncJob> {
    let row = if item.detached {
        store.detached_item(space_id, &item.document_id)?
    } else {
        store.page_state(space_id, &item.path)?
    };
    row.filter(|job| {
        !matches!(job.state.as_str(), "uploading" | "processing")
            && job.path == item.path
            && job.doc_id == item.document_id
            && job.uncertain == item.uncertain
            && job.action == item.action
            && SyncItem::from(job).revision == item.revision
    })
    .ok_or_else(changed)
}

#[tauri::command]
pub(super) async fn sync_page(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    item: SyncItem,
) -> IpcResult<String> {
    let session = Session::new(&state, &space_id)?;
    let _guard = state.sync_lock.lock().await;
    session.current()?;
    let store = &state.sync_store;
    let job = selected(store, &space_id, &item)?;
    if job.action != "upsert" || job.state == "synced" {
        return Err(changed());
    }
    let root = Path::new(&session.entry.path);
    let page = vault::read_page(root, &job.path)?;
    if page.content.len() > sync_core::MAX_SYNC_PAGE_BYTES {
        return Err(IpcError::internal("页面超过 256 KB，请精简后重试"));
    }
    if job.local_hash.as_ref() != Some(&page.hash) || page.content.trim().is_empty() {
        return Err(changed());
    }
    let bank = match session.bank(true).await {
        Ok(id) => id,
        Err(err) => {
            if session.current().is_ok()
                && store.page_state(&space_id, &job.path)?.as_ref() == Some(&job)
            {
                store.fail_job(&job, &err.message, false)?;
            }
            emit_sync_state(&app);
            return Err(err);
        }
    };
    // A long preflight can outlive a local edit, a move, or a logout.
    session.current()?;
    if vault::read_page(root, &job.path)?.hash != page.hash {
        return Err(changed());
    }
    let receipt = store.start_upload(&job)?;
    emit_sync_state(&app);
    let response = session
        .client
        .submit_page(
            &bank,
            &job.doc_id,
            &job.path,
            &vault::page_title(&page.content),
            &page.content,
            Some(&receipt.request_id),
        )
        .await;
    let result = match response {
        Ok(res) => {
            if let Some(op) = res.operation_id {
                store.accepted(&receipt, &op)?;
            } else {
                // Only a validated synchronous success from a legacy server.
                store.finish(&receipt, OperationStatus::Completed)?;
            }
            Ok(bank)
        }
        Err(err) => {
            let issue = sync_error(err);
            store.interrupted(&receipt, &issue.message)?;
            Err(issue)
        }
    };
    emit_sync_state(&app);
    session.current()?;
    result
}

#[tauri::command]
pub(super) async fn sync_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    item: SyncItem,
) -> IpcResult<()> {
    let session = Session::new(&state, &space_id)?;
    let _guard = state.sync_lock.lock().await;
    session.current()?;
    let store = &state.sync_store;
    let before = selected(store, &space_id, &item)?;
    if !SyncItem::from(&before).remote {
        return Err(changed());
    }
    let bank = session.bank(false).await?;
    let job = selected(store, &space_id, &item)?;
    if job.action == "delete" && !job.detached {
        match vault::read_page(Path::new(&session.entry.path), &job.path) {
            Ok(page) if page.content.trim().is_empty() => (),
            Err(ZheyeError::NotFound(_)) => (),
            _ => return Err(changed()),
        }
    }
    session.current()?;
    session
        .client
        .delete_document(&bank, &job.doc_id)
        .await
        .map_err(sync_error)?;
    store.cloud_removed(&job)?;
    emit_sync_state(&app);
    session.current()
}

/// Check only already accepted uploads. A disconnect never triggers a new
/// upload or a deletion. Closed panels resume from SQLite on the next visit.
#[tauri::command]
pub(super) async fn sync_poll(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
) -> IpcResult<Vec<SyncItem>> {
    let store = &state.sync_store;
    let receipts = store.processing(&space_id)?;
    if !receipts.is_empty() {
        let session = Session::new(&state, &space_id)?;
        let bank = session.poll_bank().await?;
        for receipt in receipts {
            session.current()?;
            let op = receipt.operation_id.as_deref().ok_or_else(changed)?;
            let status = session
                .client
                .operation_status(&bank, op)
                .await
                .map_err(sync_error)?;
            if session.metadata()?.as_ref() != Some(&bank) {
                return Err(changed());
            }
            store.finish(&receipt, status)?;
        }
        emit_sync_state(&app);
    }
    items(store, &space_id)
}
