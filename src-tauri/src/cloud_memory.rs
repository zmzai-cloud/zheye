//! Explicitly scoped Memory calls. Queries never accept local file paths.
//! Only a preview of an already-synced page may lead to a cloud copy.
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use zheye_core::error::ZheyeError;
use zheye_core::memory::cloud::{validate_banks, AskFeatures, Bank, CopyReceipt, ScopedAsk};
use zheye_core::memory::{default_memory_base, AskHistoryTurn, AskStreamEvent, MemoryClient};
use zheye_core::{pages, space, util::sha256_hex, vault};

use crate::{unauthenticated, AppState, AskStreamPayload, IpcError, IpcResult};

#[cfg(test)]
mod tests;

fn invalid(message: &str) -> IpcError {
    IpcError {
        code: "VALIDATION".into(),
        message: message.into(),
        current_hash: None,
        conflict_path: None,
    }
}

fn revoked() -> IpcError {
    IpcError {
        code: "FORBIDDEN".into(),
        message: "账号、空间或访问权限已变化，请重新选择记忆库".into(),
        current_hash: None,
        conflict_path: None,
    }
}

fn missing() -> IpcError {
    IpcError {
        code: "NOT_FOUND".into(),
        message: "来源已移除或没有保留原文".into(),
        current_hash: None,
        conflict_path: None,
    }
}

// Do not show proxy HTML, request URLs, or implementation-specific SDK errors.
fn memory_error(error: ZheyeError) -> IpcError {
    let message = match &error {
        ZheyeError::Network(_) => "无法连接 Memory，请检查网络后重试",
        ZheyeError::Http { status, message } => match status {
            401 => "Memory 登录已失效，请重新登录 ZMZAI 账号",
            403 => return revoked(),
            404 => "当前 Memory 服务不支持这项功能，请检查服务版本",
            409 => "页面或共享范围已变化，请重新预览并确认",
            429 => "Memory 请求过于频繁，请稍后重试",
            503 if message.contains("资料库") => {
                "资料库暂不可用，请检查 Memory 是否已启用 Knowledge Banks"
            }
            400 | 413 | 422 => "请检查所选范围和内容长度后重试",
            300..=399 => "Memory 服务发生重定向，请检查服务地址",
            _ => "Memory 暂时无法完成请求，请稍后重试",
        },
        _ => "无法读取 Memory 返回的内容，请稍后重试",
    };
    let mut result = IpcError::from(error);
    result.message = message.into();
    result
}

fn source_error(error: ZheyeError) -> IpcError {
    if matches!(&error, ZheyeError::Http {status:404,message} if !message.contains("HTML"))
        || matches!(&error, ZheyeError::Http {status:409,message} if message=="NO_ORIGINAL" || message.contains("没有保留原文"))
    {
        return missing();
    }
    memory_error(error)
}

#[derive(Eq, PartialEq, Copy, Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Memory,
    Library,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    kind: Kind,
    bank_ids: Vec<String>,
    account_key: String,
    #[serde(default)]
    current: bool,
}

struct Access {
    client: MemoryClient,
    pat: String,
    account_key: String,
    banks: Vec<Bank>,
    space_id: String,
    root: PathBuf,
    current: Option<String>,
}

impl Access {
    async fn open(state: &AppState, space_id: &str, expected: Option<&str>) -> IpcResult<Self> {
        let root = state.space_root(space_id)?;
        let pat = state.current_pat().ok_or_else(unauthenticated)?;
        let client = MemoryClient::new(default_memory_base(), &pat)?;
        let user = client.account_id().await.map_err(memory_error)?;
        let account_key =
            sha256_hex(format!("memory:v1\0{}\0{user}", client.base_url()).as_bytes());
        if expected.is_some_and(|key| key != account_key) {
            return Err(revoked());
        }
        let banks = client.visible_banks().await.map_err(memory_error)?;
        let current = space::read_space_meta(&root)?
            .filter(|meta| meta.id == space_id)
            .and_then(|meta| meta.bank_id)
            .filter(|id| {
                id.starts_with("lec_")
                    && state.sync_store.check_owner(space_id, id, &user).is_ok()
                    && banks
                        .iter()
                        .any(|b| &b.bank_id == id && b.owned.unwrap_or(b.can_manage))
            });
        let access = Self {
            client,
            pat,
            account_key,
            banks,
            space_id: space_id.into(),
            root,
            current,
        };
        access.check(state)?;
        Ok(access)
    }

    fn check(&self, state: &AppState) -> IpcResult<()> {
        if state.current_pat().as_ref() != Some(&self.pat)
            || state.space_root(&self.space_id)? != self.root
        {
            return Err(revoked());
        }
        Ok(())
    }

    fn bank(&self, id: &str) -> IpcResult<&Bank> {
        self.banks
            .iter()
            .find(|b| b.bank_id == id)
            .ok_or_else(revoked)
    }

    async fn current_bank(&self, state: &AppState) -> IpcResult<&str> {
        let id = self
            .current
            .as_deref()
            .ok_or_else(|| invalid("请先将页面同步到本人拥有的空间记忆库"))?;
        if self.bank(id)?.owned.is_none() {
            // Older bank lists expose canDelete even to administrators.
            self.client
                .verify_owned_bank(id)
                .await
                .map_err(memory_error)?;
        }
        self.check(state)?;
        let meta = space::read_space_meta(&self.root)?.filter(|meta| meta.id == self.space_id);
        if meta.and_then(|meta| meta.bank_id).as_deref() != Some(id) {
            return Err(revoked());
        }
        Ok(id)
    }

    async fn verify(&self, state: &AppState, scope: &Scope) -> IpcResult<()> {
        validate_banks(&scope.bank_ids)?;
        for id in &scope.bank_ids {
            self.bank(id)?;
        }
        if scope.current
            && (scope.kind != Kind::Memory
                || scope.bank_ids.len() != 1
                || scope.bank_ids[0] != self.current_bank(state).await?)
        {
            return Err(revoked());
        }
        self.check(state)
    }
}

#[tauri::command]
pub(crate) async fn memory_directory(
    state: State<'_, AppState>,
    space_id: String,
) -> IpcResult<Value> {
    let access = Access::open(&state, &space_id, None).await?;
    let features = access.client.ask_features().await.map_err(memory_error)?;
    access.check(&state)?;
    Ok(
        json!({"banks":access.banks,"currentBankId":access.current,"accountKey":access.account_key,
        "strict":features.strict,"libraryAsk":features.strict && features.library,
        "report":features.strict && features.report}),
    )
}

// Only projected metadata reaches the renderer. Never pass through a storage
// URL, an arbitrary path or page ID supplied by a remote document.
fn source(bank: &Bank, kind: Kind, account: &str, row: &Value, index: usize) -> IpcResult<Value> {
    let text = row["text"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(missing)?;
    let mut result = json!({"index":index,"bankId":bank.bank_id,"bankName":bank.name,
        "text":text,"type":row["type"].as_str().or_else(||row["mediaType"].as_str()),
        "score":row["score"].as_f64().or_else(||row["scores"]["final"].as_f64()),
        "link":"","accountKey":account,"kind":kind,
        "documentId":row["documentId"].as_str().or_else(||row["document_id"].as_str())});
    if kind == Kind::Library {
        result["filename"] = json!(row["filename"].as_str().ok_or_else(missing)?);
        result["page"] = json!(row["page"].as_u64());
        result["passageIndex"] = json!(row["passageIndex"]
            .as_u64()
            .or_else(|| row["index"].as_u64()));
        if result["documentId"].is_null() {
            return Err(missing());
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn memory_search(
    state: State<'_, AppState>,
    space_id: String,
    scope: Scope,
    query: String,
) -> IpcResult<Vec<Value>> {
    if query.trim().is_empty() || query.encode_utf16().count() > 4000 {
        return Err(invalid("请输入 1 到 4000 个字符"));
    }
    let access = Access::open(&state, &space_id, Some(&scope.account_key)).await?;
    access.verify(&state, &scope).await?;
    let mut results = Vec::new();
    for id in &scope.bank_ids {
        access.check(&state)?;
        let hits = access
            .client
            .search_bank(id, scope.kind == Kind::Library, &query)
            .await
            .map_err(memory_error)?;
        for row in hits
            .iter()
            .filter(|row| row["text"].as_str().is_some_and(|s| !s.trim().is_empty()))
            .take(40)
        {
            results.push(source(
                access.bank(id)?,
                scope.kind,
                &access.account_key,
                row,
                results.len() + 1,
            )?);
        }
    }
    access.check(&state)?;
    Ok(results)
}

#[tauri::command]
pub(crate) async fn memory_library(
    state: State<'_, AppState>,
    space_id: String,
    account_key: String,
    bank_id: String,
    offset: u32,
) -> IpcResult<Value> {
    let access = Access::open(&state, &space_id, Some(&account_key)).await?;
    access.bank(&bank_id)?;
    let mut list = access
        .client
        .library(&bank_id, offset)
        .await
        .map_err(memory_error)?;
    access.check(&state)?;
    for row in list["documents"].as_array_mut().ok_or_else(missing)? {
        row.as_object_mut().ok_or_else(missing)?.remove("fileUrl");
    }
    Ok(list)
}

#[tauri::command]
pub(crate) async fn memory_source(
    state: State<'_, AppState>,
    space_id: String,
    account_key: String,
    bank_id: String,
    document_id: Option<String>,
    kind: Kind,
    passage_index: Option<u64>,
) -> IpcResult<Value> {
    let id = document_id.as_deref().ok_or_else(missing)?;
    let access = Access::open(&state, &space_id, Some(&account_key)).await?;
    let bank = access.bank(&bank_id)?;
    // A stale result never opens a local page without rechecking remote access.
    let mut doc = access
        .client
        .original(&bank_id, id, kind == Kind::Library)
        .await
        .map_err(source_error)?;
    access.check(&state)?;
    if kind == Kind::Library {
        let mut passages = doc["passages"].take();
        let rows = passages.as_array_mut().ok_or_else(missing)?;
        if let Some(index) = passage_index {
            if !rows.iter().any(|p| p["index"] == index) {
                return Err(missing());
            }
        }
        for row in rows.iter_mut() {
            row.as_object_mut().ok_or_else(missing)?.remove("mediaUrl");
        }
        let text = rows
            .iter()
            .filter_map(|r| r["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        return Ok(json!({"title":doc["filename"],"text":text,"passages":passages}));
    }
    let text = doc["original_text"].as_str().unwrap_or_default();
    let mut result = json!({"title": doc["retain_params"]["context"].as_str().unwrap_or(&bank.name),"text":text});
    if id.starts_with("tome-") && access.current.as_deref() == Some(&bank_id) {
        access.current_bank(&state).await?;
        if let Some(path) = local_original(&state, &access, id, text)? {
            result["path"] = json!(path);
        }
    }
    if text.is_empty() && result["path"].is_null() {
        return Err(missing());
    }
    Ok(result)
}

fn local_original(
    state: &AppState,
    access: &Access,
    doc_id: &str,
    text: &str,
) -> IpcResult<Option<String>> {
    let Some(page_id) = doc_id.strip_prefix("tome-") else {
        return Ok(None);
    };
    if access.root.join(".tome/pages.json").exists() {
        return crate::resolve_organize_source(&access.root, page_id);
    }
    // On pre-index installs the sync DB may be the only mapping. Never
    // create an ID during a read or trust the legacy path after reuse.
    let path = state.sync_store.path_for_doc(&access.space_id, doc_id)?;
    Ok(path.filter(|path| {
        !text.trim().is_empty()
            && vault::read_page(&access.root, path).is_ok_and(|page| page.content == text)
    }))
}

#[derive(Default)]
pub(crate) struct Previews(Mutex<Option<PendingCopy>>);

impl Previews {
    fn consume(&self, space_id: &str, token: &str) -> IpcResult<PendingCopy> {
        self.0
            .lock()
            .map_err(|_| IpcError::internal("无法读取预览"))?
            .take()
            .filter(|p| {
                p.token == token
                    && p.space_id == space_id
                    && p.created.elapsed() < Duration::from_secs(300)
            })
            .ok_or_else(|| invalid("预览已失效，请重新预览并确认"))
    }

    pub fn clear(&self) {
        if let Ok(mut pending) = self.0.lock() {
            pending.take();
        }
    }
}

struct PendingCopy {
    token: String,
    created: Instant,
    space_id: String,
    account_key: String,
    target: Bank,
    source: String,
    document_id: String,
    path: String,
    hash: String,
    revision: String,
    audience: Option<String>,
}

fn synced_id(state: &AppState, access: &Access, path: &str) -> IpcResult<(String, String)> {
    let changed = || invalid("请先同步当前版本，等待记忆处理完成后再预览");
    let page = vault::read_page(&access.root, path)?;
    let job = state
        .sync_store
        .page_state(&access.space_id, path)?
        .ok_or_else(changed)?;
    if job.action != "upsert"
        || job.state != "synced"
        || job.synced_hash.as_ref() != Some(&page.hash)
        || job.doc_id != pages::document_id_for_path(&access.root, &access.space_id, path)?
    {
        return Err(changed());
    }
    Ok((job.doc_id, page.hash))
}

#[tauri::command]
pub(crate) async fn memory_preview(
    state: State<'_, AppState>,
    space_id: String,
    account_key: String,
    target_bank_id: String,
    path: String,
) -> IpcResult<Value> {
    let access = Access::open(&state, &space_id, Some(&account_key)).await?;
    let target = access.bank(&target_bank_id)?;
    if !target.can_manage {
        return Err(revoked());
    }
    let source = access.current_bank(&state).await?;
    let (id, hash) = synced_id(&state, &access, &path)?;
    let page = access
        .client
        .preview_tome(&target_bank_id, source, &id)
        .await
        .map_err(source_error)?;
    access.check(&state)?;
    if sha256_hex(page.text.as_bytes()) != hash {
        return Err(invalid("云端原文与本地版本不同，请重新同步后再预览"));
    }
    let token = uuid::Uuid::new_v4().to_string();
    let result = json!({"token":token,"filename":page.filename,"text":page.text,
        "targetName":target.name,"shared":page.shared.or(target.shared)});
    *state.lock(&state.import_previews.0)? = Some(PendingCopy {
        token,
        created: Instant::now(),
        space_id,
        account_key,
        target: target.clone(),
        source: source.into(),
        document_id: id,
        path,
        hash,
        revision: page.revision,
        audience: page.audience_revision,
    });
    Ok(result)
}

#[tauri::command]
pub(crate) async fn memory_confirm(
    state: State<'_, AppState>,
    space_id: String,
    token: String,
) -> IpcResult<CopyReceipt> {
    let pending = state.import_previews.consume(&space_id, &token)?;
    let access = Access::open(&state, &space_id, Some(&pending.account_key)).await?;
    let target = access.bank(&pending.target.bank_id)?;
    if !target.can_manage
        || target.name != pending.target.name
        || target.shared != pending.target.shared
        || target.owned != pending.target.owned
        || access.current_bank(&state).await? != pending.source
    {
        return Err(revoked());
    }
    let (id, hash) = synced_id(&state, &access, &pending.path)?;
    if id != pending.document_id || hash != pending.hash {
        return Err(invalid("原文已变化，请重新预览"));
    }
    access.check(&state)?;
    let result = access
        .client
        .confirm_tome(
            &target.bank_id,
            &pending.source,
            &id,
            &pending.revision,
            pending.audience.as_deref(),
        )
        .await
        .map_err(source_error)?;
    access.check(&state)?;
    Ok(result)
}

fn check_features(scope: &Scope, features: AskFeatures, report: Option<&str>) -> IpcResult<()> {
    if !features.strict && scope.bank_ids.len() != 1
        || scope.kind == Kind::Library && !(features.strict && features.library)
        || report.is_some() && !(features.strict && features.report)
    {
        return Err(invalid("当前 Memory 版本不支持此范围或报告，请重新选择"));
    }
    Ok(())
}

fn check_event(
    event: &mut AskStreamEvent,
    scope: &Scope,
    banks: &[Bank],
    source_count: &mut Option<usize>,
) -> IpcResult<()> {
    match event.event.as_str() {
        "error" => Ok(()),
        "sources" if source_count.is_none() => {
            let rows = event.data["sources"].as_array_mut().ok_or_else(missing)?;
            for (index, row) in rows.iter_mut().enumerate() {
                let id = row["bankId"].as_str().ok_or_else(revoked)?;
                let bank = banks.iter().find(|b| b.bank_id == id).ok_or_else(revoked)?;
                let kind = match row["kind"].as_str() {
                    Some("library") => Kind::Library,
                    Some("memory") | None => Kind::Memory,
                    _ => return Err(revoked()),
                };
                if !scope.bank_ids.contains(&bank.bank_id)
                    || kind != scope.kind
                    || row["index"] != index + 1
                {
                    return Err(revoked());
                }
                *row = source(bank, kind, &scope.account_key, row, index + 1)?;
            }
            *source_count = Some(rows.len());
            Ok(())
        }
        "done" if source_count.is_some() => Ok(()),
        "delta" if source_count.is_some_and(|count| count > 0) => Ok(()),
        _ => Err(invalid("Memory 未返回符合当前范围的来源，请重试")),
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn memory_ask_start(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    space_id: String,
    query: String,
    history: Vec<AskHistoryTurn>,
    scope: Scope,
    report: Option<String>,
) -> IpcResult<()> {
    validate_banks(&scope.bank_ids)?;
    let pat = state.current_pat().ok_or_else(unauthenticated)?;
    let mut asks = state.lock(&state.asks)?;
    if asks.contains_key(&request_id) {
        return Err(invalid("问答正在进行，请勿重复提交"));
    }
    let key = request_id.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let emit = |event: &str, data: Value| {
            if state.current_pat().as_ref() == Some(&pat) {
                let _ = app.emit(
                    "ask://stream",
                    AskStreamPayload {
                        request_id: key.clone(),
                        event: event.into(),
                        data,
                    },
                );
            }
        };
        let result: IpcResult<()> = async {
            let access = Access::open(&state, &space_id, Some(&scope.account_key)).await?;
            if pat != access.pat {
                return Err(revoked());
            }
            let features = access.client.ask_features().await.map_err(memory_error)?;
            check_features(&scope, features, report.as_deref())?;
            access.verify(&state, &scope).await?;
            let ask = ScopedAsk {
                query: &query,
                banks: &scope.bank_ids,
                history: &history,
                library: scope.kind == Kind::Library,
                strict: features.strict,
                report: report.as_deref(),
            };
            let mut source_count = None;
            let mut error = None;
            access
                .client
                .ask_scoped(ask, |mut event| {
                    if error.is_some() {
                        return;
                    }
                    match check_event(&mut event, &scope, &access.banks, &mut source_count) {
                        Ok(()) => emit(&event.event, event.data),
                        Err(err) => error = Some(err),
                    }
                })
                .await
                .map_err(memory_error)?;
            error.map_or(Ok(()), Err)
        }
        .await;
        if let Err(err) = result {
            emit("error", json!({"code":err.code,"message":err.message}));
        }
        if let Ok(mut asks) = state.asks.lock() {
            asks.remove(&key);
        };
    });
    asks.insert(request_id, handle);
    Ok(())
}
