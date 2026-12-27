use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use base64::Engine as _;
use notify::Watcher;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(unix)]
use tokio::io::{AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::UnixStream;
use zheye_core::agent_ipc::RpcErrorBody;
#[cfg(unix)]
use zheye_core::agent_ipc::{self, AgentIpcMeta, RpcRequest, RpcResponse};
use zheye_core::auth;
use zheye_core::bookmarks::{self, Bookmark};
use zheye_core::cards::{self, CardInfo, CardReference};
use zheye_core::database::{self, DbConfig, DbData};
use zheye_core::error::ZheyeError;
use zheye_core::export;
use zheye_core::history::{self, HistoryEntry, HistorySnapshot};
use zheye_core::i18n;
use zheye_core::import::{self, ImportedPage};
use zheye_core::links::{self, PageLinks};
use zheye_core::memory::{self, AskHistoryTurn, MemoryClient};
use zheye_core::pins;
use zheye_core::prefs::{self, Prefs};
use zheye_core::readonly;
use zheye_core::search::{SearchHit, SearchIndex};
use zheye_core::space::{self, SpaceEntry, SpaceLayout, SpaceRegistry, SpaceTheme};
use zheye_core::style::{self, StyleConfig};
use zheye_core::sync::{self as sync_core, SyncJob, SyncSpaceStatus, SyncStore};
use zheye_core::templates::{self, TemplateInfo};
use zheye_core::trash::{self, TrashEntry};
use zheye_core::vault::{self, PageContent, SavedAsset, TreeNode, WriteResult};
use zheye_core::whiteboard::{self, WhiteboardData};

mod ai_models;
mod ask;
mod auth_store;
mod local_ai;
mod model_client;
#[cfg(target_os = "macos")]
mod titlebar;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IpcError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict_path: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StylePayload {
    pub style: Option<StyleConfig>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiActionPayload {
    pub request_id: String,
    pub event: String,
    pub data: serde_json::Value,
}

#[cfg(unix)]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentRequestPayload {
    request_id: String,
    method: String,
    params: serde_json::Value,
}

impl IpcError {
    fn internal(message: impl Into<String>) -> Self {
        Self {
            code: "INTERNAL".into(),
            message: message.into(),
            current_hash: None,
            conflict_path: None,
        }
    }
}

impl From<ZheyeError> for IpcError {
    fn from(err: ZheyeError) -> Self {
        match err {
            ZheyeError::Conflict {
                current_hash,
                conflict_path,
            } => Self {
                code: "CONFLICT".into(),
                message: "页面在外部被修改，已把当前编辑内容另存为冲突副本".into(),
                current_hash: Some(current_hash),
                conflict_path: Some(conflict_path),
            },
            ZheyeError::NotFound(message) => Self {
                code: "NOT_FOUND".into(),
                message,
                current_hash: None,
                conflict_path: None,
            },
            ZheyeError::InvalidPath(message) => Self {
                code: "INVALID_PATH".into(),
                message,
                current_hash: None,
                conflict_path: None,
            },
            ZheyeError::InvalidName(message) => Self {
                code: "INVALID_NAME".into(),
                message,
                current_hash: None,
                conflict_path: None,
            },
            ZheyeError::AlreadyExists(message) => Self {
                code: "ALREADY_EXISTS".into(),
                message,
                current_hash: None,
                conflict_path: None,
            },
            ZheyeError::Io(io) => Self {
                code: "IO".into(),
                message: io.to_string(),
                current_hash: None,
                conflict_path: None,
            },
            ZheyeError::Json(json) => Self {
                code: "JSON".into(),
                message: json.to_string(),
                current_hash: None,
                conflict_path: None,
            },
            ZheyeError::Network(message) => Self {
                code: "NETWORK".into(),
                message,
                current_hash: None,
                conflict_path: None,
            },
            ZheyeError::Http { status, message } => Self {
                code: match status {
                    401 => "UNAUTHENTICATED",
                    403 => "FORBIDDEN",
                    404 => "NOT_FOUND",
                    409 => "CONFLICT",
                    429 => "RATE_LIMITED",
                    400 | 413 | 422 => "VALIDATION",
                    _ => "HTTP_ERROR",
                }
                .into(),
                message: if status == 401 {
                    "登录已失效，请重新登录 ZMZAI 账号".into()
                } else {
                    message
                },
                current_hash: None,
                conflict_path: None,
            },
        }
    }
}

type IpcResult<T> = Result<T, IpcError>;

struct AppState {
    config_dir: PathBuf,
    spaces: Mutex<SpaceRegistry>,
    prefs: Mutex<Prefs>,
    indices: Mutex<HashMap<String, SearchIndex>>,
    watchers: Mutex<HashMap<String, notify::RecommendedWatcher>>,
    style_watcher: Mutex<Option<notify::RecommendedWatcher>>,
    pat: Mutex<Option<String>>,
    model_store: ai_models::ModelStore,
    asks: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    ai_actions: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    agent_pending: Mutex<
        HashMap<
            String,
            tokio::sync::oneshot::Sender<std::result::Result<serde_json::Value, RpcErrorBody>>,
        >,
    >,
    sync_store: SyncStore,
    sync_lock: tokio::sync::Mutex<()>,
}

impl AppState {
    fn lock<'a, T>(&'a self, mutex: &'a Mutex<T>) -> IpcResult<MutexGuard<'a, T>> {
        mutex
            .lock()
            .map_err(|_| IpcError::internal("state lock poisoned"))
    }

    fn space_root(&self, space_id: &str) -> IpcResult<PathBuf> {
        let registry = self.lock(&self.spaces)?;
        let entry = space::get_space(&registry, space_id)?;
        Ok(PathBuf::from(&entry.path))
    }

    fn invalidate_index(&self, space_id: &str) {
        if let Ok(mut indices) = self.indices.lock() {
            indices.remove(space_id);
        }
    }

    fn current_pat(&self) -> Option<String> {
        self.pat.lock().ok().and_then(|guard| guard.clone())
    }

    fn space_entry(&self, space_id: &str) -> IpcResult<SpaceEntry> {
        let registry = self.lock(&self.spaces)?;
        Ok(space::get_space(&registry, space_id)?.clone())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Bootstrap {
    config_dir: String,
    registry: SpaceRegistry,
    prefs: Prefs,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultChange {
    space_id: String,
    paths: Vec<String>,
}

fn relevant_rel(rel: &str) -> bool {
    if rel.is_empty() {
        return false;
    }
    let parts: Vec<&str> = rel.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        return false;
    }
    for part in &parts {
        if part.starts_with('.') {
            return false;
        }
        let lower = part.to_lowercase();
        if lower == "assets" || lower.ends_with(".assets") {
            return false;
        }
    }
    let last = parts[parts.len() - 1];
    !last.contains(".tmp-")
}

fn start_watcher(app: &AppHandle, state: &AppState, space_id: &str, root: &Path) -> IpcResult<()> {
    let mut watchers = state.lock(&state.watchers)?;
    if watchers.contains_key(space_id) {
        return Ok(());
    }
    let root_owned = root.to_path_buf();
    let sid = space_id.to_string();
    let app_cb = app.clone();
    let mut watcher = notify::recommended_watcher(
        move |res: std::result::Result<notify::Event, notify::Error>| {
            let Ok(event) = res else { return };
            let mut paths: Vec<String> = Vec::new();
            for path in &event.paths {
                if let Ok(rel) = path.strip_prefix(&root_owned) {
                    let rel_s = rel.to_string_lossy().replace('\\', "/");
                    if relevant_rel(&rel_s) {
                        paths.push(rel_s);
                    }
                }
            }
            paths.sort();
            paths.dedup();
            if !paths.is_empty() {
                let _ = app_cb.emit(
                    "vault://changed",
                    VaultChange {
                        space_id: sid.clone(),
                        paths,
                    },
                );
            }
        },
    )
    .map_err(|err| IpcError::internal(format!("watcher: {err}")))?;
    watcher
        .watch(root, notify::RecursiveMode::Recursive)
        .map_err(|err| IpcError::internal(format!("watch: {err}")))?;
    watchers.insert(space_id.to_string(), watcher);
    Ok(())
}

fn sync_registry(state: &AppState, updated: SpaceRegistry) -> IpcResult<SpaceRegistry> {
    let mut registry = state.lock(&state.spaces)?;
    *registry = updated;
    Ok(registry.clone())
}

#[tauri::command]
fn bootstrap(state: State<'_, AppState>) -> IpcResult<Bootstrap> {
    let registry = state.lock(&state.spaces)?.clone();
    let prefs = state.lock(&state.prefs)?.clone();
    Ok(Bootstrap {
        config_dir: state.config_dir.to_string_lossy().to_string(),
        registry,
        prefs,
    })
}

#[tauri::command]
fn spaces_list(state: State<'_, AppState>) -> IpcResult<SpaceRegistry> {
    Ok(state.lock(&state.spaces)?.clone())
}

#[tauri::command]
fn space_create(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    name: Option<String>,
) -> IpcResult<SpaceEntry> {
    let entry = space::create_space(&state.config_dir, Path::new(&folder), name)?;
    register_open_space(app, state, entry)
}

#[tauri::command]
fn space_add_existing(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    name: Option<String>,
) -> IpcResult<SpaceEntry> {
    let entry = space::add_existing_space(&state.config_dir, Path::new(&folder), name)?;
    register_open_space(app, state, entry)
}

#[tauri::command]
fn create_guide_space(app: AppHandle, state: State<'_, AppState>) -> IpcResult<SpaceEntry> {
    let entry = zheye_core::onboarding::create_sample(&state.config_dir)?;
    register_open_space(app, state, entry)
}

fn register_open_space(
    app: AppHandle,
    state: State<'_, AppState>,
    entry: SpaceEntry,
) -> IpcResult<SpaceEntry> {
    let registry = space::load_registry(&state.config_dir)?;
    sync_registry(&state, registry)?;
    if let Err(err) = start_watcher(&app, &state, &entry.id, Path::new(&entry.path)) {
        eprintln!(
            "[zheye] failed to watch space {}: {}",
            entry.id, err.message
        );
    }
    Ok(entry)
}

#[tauri::command]
fn space_remove(state: State<'_, AppState>, space_id: String) -> IpcResult<SpaceRegistry> {
    let registry = space::remove_space(&state.config_dir, &space_id)?;
    if let Ok(mut watchers) = state.watchers.lock() {
        watchers.remove(&space_id);
    }
    state.invalidate_index(&space_id);
    let _ = state.sync_store.remove_space(&space_id);
    sync_registry(&state, registry)
}

#[tauri::command]
fn space_set_active(state: State<'_, AppState>, space_id: String) -> IpcResult<SpaceRegistry> {
    let registry = space::set_active_space(&state.config_dir, &space_id)?;
    sync_registry(&state, registry)
}

#[tauri::command]
fn space_update(
    state: State<'_, AppState>,
    space_id: String,
    name: Option<String>,
    icon: Option<String>,
    color: Option<String>,
) -> IpcResult<SpaceRegistry> {
    let registry = space::update_space_ui(
        &state.config_dir,
        &space_id,
        name,
        icon.map(Some),
        color.map(Some),
    )?;
    sync_registry(&state, registry)
}

#[tauri::command]
fn space_set_theme(
    state: State<'_, AppState>,
    space_id: String,
    theme: SpaceTheme,
) -> IpcResult<SpaceRegistry> {
    let registry = space::update_space_theme(&state.config_dir, &space_id, theme)?;
    sync_registry(&state, registry)
}

#[tauri::command]
fn space_set_layout(
    state: State<'_, AppState>,
    space_id: String,
    layout: SpaceLayout,
) -> IpcResult<SpaceRegistry> {
    let registry = space::update_space_layout(&state.config_dir, &space_id, layout)?;
    sync_registry(&state, registry)
}

#[tauri::command]
fn space_set_order(
    state: State<'_, AppState>,
    space_id: String,
    order: Vec<String>,
) -> IpcResult<SpaceRegistry> {
    let registry = space::update_space_order(&state.config_dir, &space_id, order)?;
    sync_registry(&state, registry)
}

#[tauri::command]
fn prefs_set(state: State<'_, AppState>, prefs: Prefs) -> IpcResult<Prefs> {
    prefs::save_prefs(&state.config_dir, &prefs)?;
    *state.lock(&state.prefs)? = prefs.clone();
    Ok(prefs)
}

#[tauri::command]
fn vault_tree(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<TreeNode>> {
    let root = state.space_root(&space_id)?;
    Ok(vault::list_tree(&root)?)
}

#[tauri::command]
fn vault_read(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<PageContent> {
    let root = state.space_root(&space_id)?;
    Ok(vault::read_page(&root, &path)?)
}

#[tauri::command]
fn vault_write(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    content: String,
    expected_hash: Option<String>,
) -> IpcResult<WriteResult> {
    let root = state.space_root(&space_id)?;
    let result = vault::write_page(&root, &path, &content, expected_hash.as_deref())?;
    state.invalidate_index(&space_id);
    queue_written_page(
        &state,
        &root,
        &space_id,
        &result.path,
        &content,
        &result.hash,
    );
    emit_sync_state(&app);
    Ok(result)
}

#[tauri::command]
fn vault_create_page(
    state: State<'_, AppState>,
    space_id: String,
    parent_rel: Option<String>,
    title: Option<String>,
) -> IpcResult<PageContent> {
    let root = state.space_root(&space_id)?;
    let page = vault::create_page(&root, parent_rel.as_deref(), title.as_deref())?;
    state.invalidate_index(&space_id);
    Ok(page)
}

#[tauri::command]
fn vault_create_folder(
    state: State<'_, AppState>,
    space_id: String,
    parent_rel: Option<String>,
    name: String,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    let rel = vault::create_folder(&root, parent_rel.as_deref(), &name)?;
    state.invalidate_index(&space_id);
    Ok(rel)
}

#[tauri::command]
fn vault_rename(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    new_name: String,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    let new_rel = vault::rename_entry(&root, &path, &new_name)?;
    state.invalidate_index(&space_id);
    if let Err(err) = state.sync_store.rename_path(&space_id, &path, &new_rel) {
        eprintln!("[zheye] sync rename failed: {err}");
    }
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(new_rel)
}

#[tauri::command]
fn vault_move(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    new_parent_rel: Option<String>,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    let moved = vault::move_entry(&root, &path, new_parent_rel.as_deref())?;
    state.invalidate_index(&space_id);
    if let Err(err) = state.sync_store.rename_path(&space_id, &path, &moved) {
        eprintln!("[zheye] sync move failed: {err}");
    }
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(moved)
}

#[tauri::command]
fn vault_trash(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    let trashed = vault::trash_entry(&root, &path)?;
    state.invalidate_index(&space_id);
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(trashed)
}

#[tauri::command]
fn search_query(
    state: State<'_, AppState>,
    space_id: String,
    query: String,
    limit: Option<usize>,
) -> IpcResult<Vec<SearchHit>> {
    let root = state.space_root(&space_id)?;
    let limit = limit.unwrap_or(8).clamp(1, 50);
    let mut indices = state.lock(&state.indices)?;
    if !indices.contains_key(&space_id) {
        let index = SearchIndex::build(&root)?;
        indices.insert(space_id.clone(), index);
    }
    let index = indices.get(&space_id).expect("index inserted above");
    Ok(index.search(&query, limit))
}

#[tauri::command]
fn search_invalidate(state: State<'_, AppState>, space_id: String) -> IpcResult<()> {
    state.invalidate_index(&space_id);
    Ok(())
}

#[tauri::command]
fn search_replace_preview(
    state: State<'_, AppState>,
    space_id: String,
    query: String,
    case_sensitive: Option<bool>,
) -> IpcResult<zheye_core::search::ReplacePlan> {
    let root = state.space_root(&space_id)?;
    Ok(zheye_core::search::replace_preview(
        &root,
        &query,
        case_sensitive.unwrap_or(true),
    )?)
}

#[tauri::command]
fn search_replace_all(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    query: String,
    replacement: String,
    case_sensitive: Option<bool>,
    expected_hashes: Option<HashMap<String, String>>,
) -> IpcResult<zheye_core::search::ReplaceOutcome> {
    let root = state.space_root(&space_id)?;
    let outcome = zheye_core::search::replace_all(
        &root,
        &query,
        &replacement,
        case_sensitive.unwrap_or(true),
        expected_hashes.as_ref(),
    )?;
    state.invalidate_index(&space_id);
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(outcome)
}

#[tauri::command]
fn page_meta(state: State<'_, AppState>, space_id: String, path: String) -> IpcResult<PageMeta> {
    let root = state.space_root(&space_id)?;
    let page = vault::read_page(&root, &path)?;
    Ok(PageMeta {
        title: vault::page_title(&page.content),
        word_count: vault::count_words(&page.content),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageMeta {
    title: String,
    word_count: vault::WordCount,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AuthStatus {
    logged_in: bool,
    model_session: bool,
    display_name: Option<String>,
    prefix: Option<String>,
    memory_base: String,
}

fn auth_status_for(
    logged_in: bool,
    model_session: bool,
    display_name: Option<String>,
) -> AuthStatus {
    AuthStatus {
        logged_in,
        model_session,
        display_name,
        // Keep the wire format without exposing credential fragments to the webview.
        prefix: None,
        memory_base: memory::default_memory_base(),
    }
}

fn device_id(config_dir: &Path) -> String {
    let path = config_dir.join("device-id");
    if let Ok(text) = std::fs::read_to_string(&path) {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let id = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let _ = zheye_core::util::atomic_write(&path, id.as_bytes());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    id
}

fn unauthenticated() -> IpcError {
    IpcError {
        code: "UNAUTHENTICATED".into(),
        message: "请先登录 ZMZAI 账号".into(),
        current_hash: None,
        conflict_path: None,
    }
}

#[tauri::command]
fn auth_status(state: State<'_, AppState>) -> AuthStatus {
    let pat = state.current_pat();
    let name = pat.as_deref().and_then(auth_store::load_display_name);
    let model_session = pat.as_deref().and_then(auth_store::load_session).is_some();
    auth_status_for(pat.is_some(), model_session, name)
}

#[tauri::command]
async fn auth_login(state: State<'_, AppState>) -> IpcResult<AuthStatus> {
    let device = device_id(&state.config_dir);
    let pat_name = format!("zheye-{device}");
    let auth_base = memory::default_auth_base();
    let memory_base = memory::default_memory_base();
    let result = auth::login_pkce(&auth_base, &memory_base, &pat_name, |url| {
        let _ = tauri_plugin_opener::open_url(url, None::<&str>);
    })
    .await?;
    auth_store::save_login(
        &result.token,
        result.display_name.as_deref(),
        &result.session,
    )
    .map_err(|err| IpcError::internal(format!("无法保存登录凭据到钥匙串: {err}")))?;
    *state.lock(&state.pat)? = Some(result.token);
    Ok(auth_status_for(true, true, result.display_name))
}

#[tauri::command]
fn auth_logout(app: AppHandle, state: State<'_, AppState>) -> IpcResult<AuthStatus> {
    auth_store::delete_pat()
        .map_err(|_| IpcError::internal("无法从钥匙串移除登录凭据".to_string()))?;
    *state.lock(&state.pat)? = None;
    if let Ok(mut asks) = state.asks.lock() {
        for (_, handle) in asks.drain() {
            handle.abort();
        }
    }
    emit_sync_state(&app);
    Ok(auth_status_for(false, false, None))
}

#[tauri::command]
fn space_bank_id(state: State<'_, AppState>, space_id: String) -> IpcResult<Option<String>> {
    let entry = state.space_entry(&space_id)?;
    Ok(space::space_bank_id(Path::new(&entry.path))?)
}

#[tauri::command]
async fn space_ensure_bank(state: State<'_, AppState>, space_id: String) -> IpcResult<String> {
    let entry = state.space_entry(&space_id)?;
    let pat = state.current_pat().ok_or_else(unauthenticated)?;
    ensure_bank_for_space(&entry, &pat)
        .await
        .map_err(sync_error)
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AskHistoryArg {
    role: String,
    content: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AskStreamPayload {
    request_id: String,
    event: String,
    data: serde_json::Value,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn ask_start(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    space_id: String,
    query: String,
    history: Vec<AskHistoryArg>,
    history_scope: String,
    scope: ask::Scope,
) -> IpcResult<()> {
    scope.validate()?;
    if let Some(generator) = ai_models::generator(&state, Some(&history_scope))? {
        let entry = state.space_entry(&space_id)?;
        let root = PathBuf::from(&entry.path);
        let space_name = entry.name;
        let app_handle = app.clone();
        let request_for_task = request_id.clone();
        let mut asks = state.lock(&state.asks)?;
        let handle = tauri::async_runtime::spawn(async move {
            let emit = |event: &str, data: serde_json::Value| {
                let _ = app_handle.emit(
                    "ask://stream",
                    AskStreamPayload {
                        request_id: request_for_task.clone(),
                        event: event.to_string(),
                        data,
                    },
                );
            };
            let result: IpcResult<usize> = async {
                // A slow disk scan must not block cancellation. Dropping this
                // await prevents a stopped request from reaching the model.
                let (sources, prompt, query) =
                    tokio::task::spawn_blocking(move || -> IpcResult<_> {
                        let sources = ask::gather_local_sources(
                            &root,
                            &space_id,
                            &space_name,
                            &query,
                            &scope,
                        )?;
                        let prompt =
                            ask::build_ask_prompt(&space_name, &query, &history, &sources, &scope);
                        Ok((sources, prompt, query))
                    })
                    .await
                    .map_err(|_| IpcError::internal("读取问答资料失败，请重试"))??;
                let total_hits = sources.len();
                emit(
                    "sources",
                    serde_json::json!({
                        "sources": sources,
                        "totalHits": total_hits,
                        "query": query,
                    }),
                );
                generator
                    .run(&prompt, |text| {
                        emit("delta", serde_json::json!({ "text": text }));
                    })
                    .await
                    .map_err(IpcError::internal)?;
                Ok(total_hits)
            }
            .await;
            match result {
                Ok(total_hits) => emit(
                    "done",
                    serde_json::json!({ "llmDisabled": false, "totalHits": total_hits }),
                ),
                Err(err) => emit(
                    "error",
                    serde_json::json!({ "code": err.code, "message": err.message }),
                ),
            }
            {
                let state = app_handle.state::<AppState>();
                let Ok(mut asks) = state.asks.lock() else {
                    return;
                };
                asks.remove(&request_for_task);
            }
        });
        if let Some(previous) = asks.remove(&request_id) {
            previous.abort();
        }
        asks.insert(request_id, handle);
        return Ok(());
    }

    scope.check_memory()?;
    let pat = state.current_pat().ok_or_else(unauthenticated)?;
    let entry = state.space_entry(&space_id)?;
    let root = PathBuf::from(&entry.path);
    let bank_id = space::space_bank_id(&root)?
        .filter(|value| !value.is_empty())
        .ok_or_else(|| IpcError {
            code: "NOT_READY".into(),
            message: "这个空间还没有记忆库，请先登录并同步".into(),
            current_hash: None,
            conflict_path: None,
        })?;
    let history: Vec<AskHistoryTurn> = history
        .into_iter()
        .map(|turn| AskHistoryTurn {
            role: turn.role,
            content: turn.content,
        })
        .collect();
    let client = MemoryClient::new(memory::default_memory_base(), pat).map_err(IpcError::from)?;
    let app_handle = app.clone();
    let request_for_task = request_id.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let result = client
            .ask_stream(&query, std::slice::from_ref(&bank_id), &history, |event| {
                let _ = app_handle.emit(
                    "ask://stream",
                    AskStreamPayload {
                        request_id: request_for_task.clone(),
                        event: event.event,
                        data: event.data,
                    },
                );
            })
            .await;
        if let Err(err) = result {
            let ipc: IpcError = err.into();
            let _ = app_handle.emit(
                "ask://stream",
                AskStreamPayload {
                    request_id: request_for_task.clone(),
                    event: "error".into(),
                    data: serde_json::json!({ "code": ipc.code, "message": ipc.message }),
                },
            );
        }
        {
            let state = app_handle.state::<AppState>();
            let Ok(mut asks) = state.asks.lock() else {
                return;
            };
            asks.remove(&request_for_task);
        }
    });
    let mut asks = state.lock(&state.asks)?;
    if let Some(previous) = asks.remove(&request_id) {
        previous.abort();
    }
    asks.insert(request_id, handle);
    Ok(())
}

#[tauri::command]
fn ask_cancel(state: State<'_, AppState>, request_id: String) -> IpcResult<bool> {
    let mut asks = state.lock(&state.asks)?;
    if let Some(handle) = asks.remove(&request_id) {
        handle.abort();
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn ai_action_start(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    action: String,
    selection: String,
    context: Option<String>,
    instruction: Option<String>,
    target_lang: Option<String>,
) -> IpcResult<()> {
    if selection.trim().is_empty() {
        return Err(IpcError {
            code: "VALIDATION".into(),
            message: "请先选中要处理的文本".into(),
            current_hash: None,
            conflict_path: None,
        });
    }
    if let Some(generator) = ai_models::generator(&state, None)? {
        let prompt = local_ai::build_ai_action_prompt(
            &action,
            &selection,
            context.as_deref(),
            instruction.as_deref(),
            target_lang.as_deref(),
        );
        let app_handle = app.clone();
        let request_for_task = request_id.clone();
        let handle = tauri::async_runtime::spawn(async move {
            let emit = |event: &str, data: serde_json::Value| {
                let _ = app_handle.emit(
                    "ai://stream",
                    AiActionPayload {
                        request_id: request_for_task.clone(),
                        event: event.to_string(),
                        data,
                    },
                );
            };
            let result = generator
                .run(&prompt, |text| {
                    emit("delta", serde_json::json!({ "text": text }));
                })
                .await;
            match result {
                Ok(_) => emit("done", serde_json::json!({ "llmDisabled": false })),
                Err(message) => emit(
                    "error",
                    serde_json::json!({ "code": "LOCAL_AI_ERROR", "message": message }),
                ),
            }
            {
                let state = app_handle.state::<AppState>();
                let Ok(mut actions) = state.ai_actions.lock() else {
                    return;
                };
                actions.remove(&request_for_task);
            }
        });
        let mut actions = state.lock(&state.ai_actions)?;
        if let Some(previous) = actions.remove(&request_id) {
            previous.abort();
        }
        actions.insert(request_id, handle);
        return Ok(());
    }

    let pat = state.current_pat().ok_or_else(unauthenticated)?;
    let client = MemoryClient::new(memory::default_memory_base(), pat).map_err(IpcError::from)?;
    let app_handle = app.clone();
    let request_for_task = request_id.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let result = client
            .ai_action_stream(
                &action,
                &selection,
                context.as_deref(),
                instruction.as_deref(),
                target_lang.as_deref(),
                |event| {
                    let _ = app_handle.emit(
                        "ai://stream",
                        AiActionPayload {
                            request_id: request_for_task.clone(),
                            event: event.event,
                            data: event.data,
                        },
                    );
                },
            )
            .await;
        if let Err(err) = result {
            let ipc: IpcError = err.into();
            let _ = app_handle.emit(
                "ai://stream",
                AiActionPayload {
                    request_id: request_for_task.clone(),
                    event: "error".into(),
                    data: serde_json::json!({ "code": ipc.code, "message": ipc.message }),
                },
            );
        }
        {
            let state = app_handle.state::<AppState>();
            let Ok(mut actions) = state.ai_actions.lock() else {
                return;
            };
            actions.remove(&request_for_task);
        }
    });
    let mut actions = state.lock(&state.ai_actions)?;
    if let Some(previous) = actions.remove(&request_id) {
        previous.abort();
    }
    actions.insert(request_id, handle);
    Ok(())
}

#[tauri::command]
fn ai_action_cancel(state: State<'_, AppState>, request_id: String) -> IpcResult<bool> {
    let mut actions = state.lock(&state.ai_actions)?;
    if let Some(handle) = actions.remove(&request_id) {
        handle.abort();
        Ok(true)
    } else {
        Ok(false)
    }
}

fn organize_sources(root: &Path, paths: &[String]) -> IpcResult<Vec<local_ai::OrganizeSource>> {
    if paths.is_empty() {
        return Err(IpcError {
            code: "VALIDATION".into(),
            message: "请先选择至少一篇页面".into(),
            current_hash: None,
            conflict_path: None,
        });
    }
    let mut seen = std::collections::HashSet::new();
    let mut sources = Vec::new();
    for path in paths {
        if !seen.insert(path.clone()) {
            continue;
        }
        if path.to_ascii_lowercase().ends_with(".db.md") {
            return Err(IpcError {
                code: "VALIDATION".into(),
                message: "数据库页面暂不支持作为整理资料".into(),
                current_hash: None,
                conflict_path: None,
            });
        }
        let page = vault::read_page(root, path)?;
        sources.push(local_ai::OrganizeSource {
            path: page.path.clone(),
            title: vault::page_title(&page.content),
            content: page.content,
        });
        if sources.len() > local_ai::MAX_ORGANIZE_SOURCES {
            return Err(IpcError {
                code: "VALIDATION".into(),
                message: "一次最多整理 12 篇页面".into(),
                current_hash: None,
                conflict_path: None,
            });
        }
    }
    Ok(sources)
}

#[tauri::command]
fn ai_organize_source_path(
    state: State<'_, AppState>,
    space_id: String,
    page_id: String,
) -> IpcResult<Option<String>> {
    let root = state.space_root(&space_id)?;
    resolve_organize_source(&root, &page_id)
}

fn resolve_organize_source(root: &Path, page_id: &str) -> IpcResult<Option<String>> {
    // Only use existing mappings. Rebuilding the index here could assign a
    // deleted page's path-derived ID to an unrelated replacement.
    let ids = zheye_core::pages::load_page_ids(root)?;
    let mut paths = ids.into_iter().filter(|(_, id)| id == page_id);
    let Some((path, _)) = paths.next() else {
        return Ok(None);
    };
    if paths.next().is_some() || vault::page_abs_path(root, &path).is_err() {
        return Ok(None);
    }
    Ok(Some(path))
}

#[test]
fn organize_source_follows_rename_and_rejects_missing_or_ambiguous_ids() {
    use std::fs;
    use zheye_core::pages;

    let root = std::env::temp_dir().join(format!("zheye-organize-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(root.join(".tome")).unwrap();
    fs::write(root.join("原稿.md"), "# 原稿").unwrap();
    let id = pages::ensure_page_id(&root, "测试", "原稿.md").unwrap();
    fs::rename(root.join("原稿.md"), root.join("核对稿.md")).unwrap();
    pages::rename_paths(&root, "原稿.md", "核对稿.md", false).unwrap();
    fs::write(root.join("原稿.md"), "# 新文档").unwrap();
    assert_eq!(
        resolve_organize_source(&root, &id).unwrap().as_deref(),
        Some("核对稿.md")
    );
    fs::remove_file(root.join("核对稿.md")).unwrap();
    assert_eq!(resolve_organize_source(&root, &id).unwrap(), None);
    fs::write(
        root.join(".tome/pages.json"),
        serde_json::json!({"pages": {"原稿.md": id, "核对稿.md": id}}).to_string(),
    )
    .unwrap();
    assert_eq!(resolve_organize_source(&root, &id).unwrap(), None);
    fs::remove_dir_all(root).unwrap();
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn ai_organize_start(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    space_id: String,
    paths: Vec<String>,
    instruction: String,
    mode: String,
    report: Option<ask::ReportScope>,
) -> IpcResult<Vec<local_ai::OrganizeSnapshot>> {
    let instruction = instruction.trim().to_string();
    if instruction.is_empty() {
        return Err(IpcError {
            code: "VALIDATION".into(),
            message: "请先写一句想怎么整理".into(),
            current_hash: None,
            conflict_path: None,
        });
    }
    let mode = if mode == "html" { "html" } else { "doc" };
    let entry = state.space_entry(&space_id)?;
    let root = PathBuf::from(&entry.path);
    let space_name = entry.name.clone();
    let generator =
        ai_models::generator(&state, report.as_ref().map(|r| r.history_scope.as_str()))?;
    if let Some(scope) = &report {
        if generator.is_none() {
            return Err(IpcError::internal("请切换到支持指定页面的模型后生成报告"));
        }
        scope.validate(&root, &paths)?;
    }
    let (selection, mut snapshots) =
        local_ai::build_organize_selection(&organize_sources(&root, &paths)?);
    for (index, snapshot) in snapshots.iter_mut().enumerate() {
        snapshot.page_id = match &report {
            Some(scope) => Some(scope.page_ids[index].clone()),
            None => zheye_core::pages::ensure_page_id(&root, &space_id, &snapshot.path).ok(),
        };
    }
    let app_handle = app.clone();
    let request_for_task = request_id.clone();
    if let Some(generator) = generator {
        let prompt = local_ai::build_organize_prompt(&space_name, &instruction, &selection, mode);
        let handle = tauri::async_runtime::spawn(async move {
            let emit = |event: &str, data: serde_json::Value| {
                let _ = app_handle.emit(
                    "ai-organize://stream",
                    AiActionPayload {
                        request_id: request_for_task.clone(),
                        event: event.to_string(),
                        data,
                    },
                );
            };
            let result = generator
                .run(&prompt, |text| {
                    emit("delta", serde_json::json!({ "text": text }));
                })
                .await;
            match result {
                Ok(_) => emit("done", serde_json::json!({ "llmDisabled": false })),
                Err(message) => emit(
                    "error",
                    serde_json::json!({ "code": "LOCAL_AI_ERROR", "message": message }),
                ),
            }
            {
                let state = app_handle.state::<AppState>();
                let Ok(mut actions) = state.ai_actions.lock() else {
                    return;
                };
                actions.remove(&request_for_task);
            }
        });
        let mut actions = state.lock(&state.ai_actions)?;
        if let Some(previous) = actions.remove(&request_id) {
            previous.abort();
        }
        actions.insert(request_id, handle);
        return Ok(snapshots);
    }

    let pat = state.current_pat().ok_or_else(unauthenticated)?;
    let remote_instruction = local_ai::build_organize_remote_instruction(&instruction, mode);
    let client = MemoryClient::new(memory::default_memory_base(), pat).map_err(IpcError::from)?;
    let handle = tauri::async_runtime::spawn(async move {
        let emit = |event: &str, data: serde_json::Value| {
            let _ = app_handle.emit(
                "ai-organize://stream",
                AiActionPayload {
                    request_id: request_for_task.clone(),
                    event: event.to_string(),
                    data,
                },
            );
        };
        let result = client
            .ai_action_stream(
                "custom",
                &selection,
                Some(&space_name),
                Some(&remote_instruction),
                None,
                |event| {
                    let data = match event.event.as_str() {
                        "error" => serde_json::json!({
                            "code": "AI_ORGANIZE_ERROR",
                            "message": event
                                .data
                                .get("message")
                                .and_then(|value| value.as_str())
                                .unwrap_or("AI 整理失败"),
                        }),
                        _ => event.data,
                    };
                    emit(&event.event, data);
                },
            )
            .await;
        if let Err(err) = result {
            let ipc: IpcError = err.into();
            emit(
                "error",
                serde_json::json!({ "code": ipc.code, "message": ipc.message }),
            );
        }
        {
            let state = app_handle.state::<AppState>();
            let Ok(mut actions) = state.ai_actions.lock() else {
                return;
            };
            actions.remove(&request_for_task);
        }
    });
    let mut actions = state.lock(&state.ai_actions)?;
    if let Some(previous) = actions.remove(&request_id) {
        previous.abort();
    }
    actions.insert(request_id, handle);
    Ok(snapshots)
}

#[tauri::command]
fn ai_organize_cancel(state: State<'_, AppState>, request_id: String) -> IpcResult<bool> {
    let mut actions = state.lock(&state.ai_actions)?;
    if let Some(handle) = actions.remove(&request_id) {
        handle.abort();
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn vault_save_asset(
    state: State<'_, AppState>,
    space_id: String,
    page_path: String,
    file_name: String,
    data_base64: String,
) -> IpcResult<SavedAsset> {
    let root = state.space_root(&space_id)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|_| IpcError {
            code: "VALIDATION".into(),
            message: "附件数据不是合法 base64".into(),
            current_hash: None,
            conflict_path: None,
        })?;
    Ok(vault::save_asset(&root, &page_path, &file_name, &bytes)?)
}

#[tauri::command]
fn vault_read_asset(
    state: State<'_, AppState>,
    space_id: String,
    page_path: String,
    src: String,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    Ok(vault::asset_data_url(&root, &page_path, &src)?)
}

#[tauri::command]
fn vault_reveal(state: State<'_, AppState>, space_id: String, path: String) -> IpcResult<()> {
    let root = state.space_root(&space_id)?;
    let abs = vault::page_abs_path(&root, &path)?;
    tauri_plugin_opener::reveal_item_in_dir(abs)
        .map_err(|err| IpcError::internal(format!("无法显示文件：{err}")))
}

#[tauri::command]
fn vault_export_page(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    destination: String,
) -> IpcResult<()> {
    let root = state.space_root(&space_id)?;
    let page = vault::read_page(&root, &path)?;
    let dest = PathBuf::from(destination);
    if dest.as_os_str().is_empty() {
        return Err(IpcError {
            code: "VALIDATION".into(),
            message: "导出路径为空".into(),
            current_hash: None,
            conflict_path: None,
        });
    }
    let final_path = export::write_markdown(&dest, &page.content)?;
    let _ = final_path;
    Ok(())
}

#[tauri::command]
fn vault_import_image(
    state: State<'_, AppState>,
    space_id: String,
    page_path: String,
    source_path: String,
) -> IpcResult<SavedAsset> {
    let root = state.space_root(&space_id)?;
    let source = PathBuf::from(&source_path);
    let file_name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| IpcError {
            code: "INVALID_NAME".into(),
            message: "无法读取图片文件名".into(),
            current_hash: None,
            conflict_path: None,
        })?;
    let bytes = std::fs::read(&source).map_err(|err| IpcError {
        code: "IO".into(),
        message: err.to_string(),
        current_hash: None,
        conflict_path: None,
    })?;
    Ok(vault::save_asset(&root, &page_path, file_name, &bytes)?)
}

#[tauri::command]
fn vault_import_path(
    state: State<'_, AppState>,
    space_id: String,
    parent_rel: Option<String>,
    path: String,
) -> IpcResult<ImportedPage> {
    let root = state.space_root(&space_id)?;
    let source = PathBuf::from(&path);
    let meta = std::fs::metadata(&source).map_err(|err| IpcError {
        code: "IO".into(),
        message: format!("无法读取文件：{err}"),
        current_hash: None,
        conflict_path: None,
    })?;
    if !meta.is_file() {
        return Err(IpcError {
            code: "VALIDATION".into(),
            message: "请选择普通文件".into(),
            current_hash: None,
            conflict_path: None,
        });
    }
    if meta.len() as usize > import::MAX_IMPORT_BYTES {
        return Err(IpcError {
            code: "VALIDATION".into(),
            message: format!(
                "文件过大（上限 {} MB）",
                import::MAX_IMPORT_BYTES / 1024 / 1024
            ),
            current_hash: None,
            conflict_path: None,
        });
    }
    let file_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| IpcError {
            code: "INVALID_NAME".into(),
            message: "无法读取文件名".into(),
            current_hash: None,
            conflict_path: None,
        })?;
    let bytes = std::fs::read(&source).map_err(|err| IpcError {
        code: "IO".into(),
        message: format!("无法读取文件：{err}"),
        current_hash: None,
        conflict_path: None,
    })?;
    let page = import::import_file(&root, parent_rel.as_deref(), file_name, &bytes)?;
    state.invalidate_index(&space_id);
    Ok(page)
}

#[tauri::command]
fn vault_import_file_data(
    state: State<'_, AppState>,
    space_id: String,
    parent_rel: Option<String>,
    file_name: String,
    data_base64: String,
) -> IpcResult<ImportedPage> {
    let root = state.space_root(&space_id)?;
    let page = import::import_base64(&root, parent_rel.as_deref(), &file_name, &data_base64)?;
    state.invalidate_index(&space_id);
    Ok(page)
}

#[tauri::command]
fn vault_import_link(
    state: State<'_, AppState>,
    space_id: String,
    parent_rel: Option<String>,
    url: String,
) -> IpcResult<ImportedPage> {
    let root = state.space_root(&space_id)?;
    let page = import::import_link(&root, parent_rel.as_deref(), &url)?;
    state.invalidate_index(&space_id);
    Ok(page)
}

#[tauri::command]
fn vault_follow_title(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<Option<String>> {
    let root = state.space_root(&space_id)?;
    let followed = vault::follow_title(&root, &path)?;
    if let Some(new_rel) = &followed {
        state.invalidate_index(&space_id);
        if let Err(err) = state.sync_store.rename_path(&space_id, &path, new_rel) {
            eprintln!("[zheye] sync follow-title failed: {err}");
        }
        reconcile_space_sync(&state, &space_id, &root);
        emit_sync_state(&app);
    }
    Ok(followed)
}

#[tauri::command]
fn history_list(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<Vec<HistoryEntry>> {
    let root = state.space_root(&space_id)?;
    Ok(history::list_history(&root, &path)?)
}

#[tauri::command]
async fn vault_page_links(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<PageLinks> {
    let root = state.space_root(&space_id)?;
    tokio::task::spawn_blocking(move || links::page_links(&root, &path))
        .await
        .map_err(|_| IpcError::internal("读取页面关联失败"))?
        .map_err(IpcError::from)
}

#[tauri::command]
fn vault_page_ids(
    state: State<'_, AppState>,
    space_id: String,
) -> IpcResult<std::collections::BTreeMap<String, String>> {
    let root = state.space_root(&space_id)?;
    Ok(zheye_core::pages::page_document_ids(&root, &space_id)?)
}

#[tauri::command]
fn cards_list(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<CardInfo>> {
    let root = state.space_root(&space_id)?;
    Ok(cards::list_cards(&root)?)
}

#[tauri::command]
fn cards_info(state: State<'_, AppState>, space_id: String, path: String) -> IpcResult<CardInfo> {
    let root = state.space_root(&space_id)?;
    Ok(cards::card_info(&root, &path)?)
}

#[tauri::command]
fn cards_references(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<Vec<CardReference>> {
    let root = state.space_root(&space_id)?;
    Ok(cards::references(&root, &path)?)
}

#[tauri::command]
fn cards_copy(
    app: AppHandle,
    state: State<'_, AppState>,
    target_space_id: String,
    source_space_id: String,
    source_path: String,
) -> IpcResult<PageContent> {
    let source_root = state.space_root(&source_space_id)?;
    let target_root = state.space_root(&target_space_id)?;
    let page = cards::copy_card(&source_root, &target_root, &source_path, None)?;
    state.invalidate_index(&target_space_id);
    reconcile_space_sync(&state, &target_space_id, &target_root);
    emit_sync_state(&app);
    Ok(page)
}

fn mark_space_changed(app: &AppHandle, state: &AppState, space_id: &str) {
    state.invalidate_index(space_id);
    if let Ok(root) = state.space_root(space_id) {
        reconcile_space_sync(state, space_id, &root);
    }
    emit_sync_state(app);
}

#[tauri::command]
fn database_load(state: State<'_, AppState>, space_id: String, path: String) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    Ok(database::load_db(&root, &path)?)
}

#[tauri::command]
fn database_create(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    parent_rel: Option<String>,
    title: Option<String>,
) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    let data = database::create_db(&root, parent_rel.as_deref(), title.as_deref())?;
    mark_space_changed(&app, &state, &space_id);
    Ok(data)
}

#[tauri::command]
fn database_save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    config: DbConfig,
    expected_hash: Option<String>,
) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    let data = database::save_config(&root, &path, &config, expected_hash.as_deref())?;
    mark_space_changed(&app, &state, &space_id);
    Ok(data)
}

#[tauri::command]
fn database_create_row(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    properties: BTreeMap<String, serde_json::Value>,
) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    let data = database::create_row(&root, &path, properties)?;
    mark_space_changed(&app, &state, &space_id);
    Ok(data)
}

#[tauri::command]
fn database_update_row(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    row_id: String,
    patch: BTreeMap<String, serde_json::Value>,
) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    let data = database::update_row(&root, &path, &row_id, patch)?;
    mark_space_changed(&app, &state, &space_id);
    Ok(data)
}

#[tauri::command]
fn database_delete_row(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    row_id: String,
) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    let data = database::delete_row(&root, &path, &row_id)?;
    mark_space_changed(&app, &state, &space_id);
    Ok(data)
}

#[tauri::command]
fn database_csv_export(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    Ok(database::export_csv(&root, &path)?)
}

#[tauri::command]
fn database_csv_import(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    csv: String,
) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    let data = database::import_csv(&root, &path, &csv)?;
    mark_space_changed(&app, &state, &space_id);
    Ok(data)
}

#[tauri::command]
fn database_notion_export(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    Ok(database::export_notion(&root, &path)?)
}

#[tauri::command]
fn database_notion_import(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    json: String,
) -> IpcResult<DbData> {
    let root = state.space_root(&space_id)?;
    let data = database::import_notion(&root, &path, &json)?;
    mark_space_changed(&app, &state, &space_id);
    Ok(data)
}

#[tauri::command]
fn whiteboard_create(
    state: State<'_, AppState>,
    space_id: String,
    page_path: String,
    title: Option<String>,
) -> IpcResult<WhiteboardData> {
    let root = state.space_root(&space_id)?;
    Ok(whiteboard::create_whiteboard(
        &root,
        &page_path,
        title.as_deref(),
        None,
    )?)
}

#[tauri::command]
fn whiteboard_load(
    state: State<'_, AppState>,
    space_id: String,
    space_path: String,
) -> IpcResult<WhiteboardData> {
    let root = state.space_root(&space_id)?;
    Ok(whiteboard::load_whiteboard(&root, &space_path)?)
}

#[tauri::command]
fn whiteboard_save(
    state: State<'_, AppState>,
    space_id: String,
    space_path: String,
    scene: serde_json::Value,
) -> IpcResult<WhiteboardData> {
    let root = state.space_root(&space_id)?;
    Ok(whiteboard::save_whiteboard(&root, &space_path, &scene)?)
}

#[tauri::command]
fn export_html(destination: String, html: String) -> IpcResult<String> {
    let path = export::write_html(Path::new(&destination), &html)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn export_docx(destination: String, model_json: String) -> IpcResult<String> {
    let path = export::write_docx(Path::new(&destination), &model_json)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn print_page(window: tauri::WebviewWindow) -> IpcResult<bool> {
    window.print().map_err(|err| IpcError {
        code: "INTERNAL".into(),
        message: format!("无法打开打印面板：{err}"),
        current_hash: None,
        conflict_path: None,
    })?;
    Ok(true)
}

#[tauri::command]
fn history_read(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    id: String,
) -> IpcResult<HistorySnapshot> {
    let root = state.space_root(&space_id)?;
    Ok(history::read_history(&root, &path, &id)?)
}

#[tauri::command]
fn history_restore(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    id: String,
) -> IpcResult<PageContent> {
    let root = state.space_root(&space_id)?;
    let page = history::restore_history(&root, &path, &id)?;
    state.invalidate_index(&space_id);
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(page)
}

#[tauri::command]
fn history_diff(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    from_id: String,
    to_id: Option<String>,
) -> IpcResult<Vec<history::DiffLine>> {
    let root = state.space_root(&space_id)?;
    let from = history::read_history(&root, &path, &from_id)?;
    let to_content = match to_id.as_deref().filter(|value| !value.is_empty()) {
        Some(id) => history::read_history(&root, &path, id)?.content,
        None => vault::read_page(&root, &path)?.content,
    };
    Ok(history::diff_snapshots(&from.content, &to_content))
}

#[tauri::command]
fn trash_list(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<TrashEntry>> {
    let root = state.space_root(&space_id)?;
    Ok(trash::list_trash(&root)?)
}

#[tauri::command]
fn trash_restore(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    id: String,
) -> IpcResult<String> {
    let root = state.space_root(&space_id)?;
    let restored = trash::restore_trash(&root, &id)?;
    state.invalidate_index(&space_id);
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(restored)
}

#[tauri::command]
fn bookmarks_list(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<Bookmark>> {
    let root = state.space_root(&space_id)?;
    Ok(bookmarks::load_bookmarks(&root)?)
}

#[tauri::command]
fn bookmarks_save(
    state: State<'_, AppState>,
    space_id: String,
    bookmarks: Vec<Bookmark>,
) -> IpcResult<Vec<Bookmark>> {
    let root = state.space_root(&space_id)?;
    Ok(bookmarks::save_bookmarks(&root, &bookmarks)?)
}

#[tauri::command]
fn pins_list(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<String>> {
    let root = state.space_root(&space_id)?;
    Ok(pins::load_pins(&root)?)
}

#[tauri::command]
fn pins_save(
    state: State<'_, AppState>,
    space_id: String,
    paths: Vec<String>,
) -> IpcResult<Vec<String>> {
    let root = state.space_root(&space_id)?;
    Ok(pins::save_pins(&root, &paths)?)
}

#[tauri::command]
fn readonly_list(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<String>> {
    let root = state.space_root(&space_id)?;
    Ok(readonly::load_readonly(&root)?)
}

#[tauri::command]
fn readonly_set(
    state: State<'_, AppState>,
    space_id: String,
    path: String,
    readonly: bool,
) -> IpcResult<Vec<String>> {
    let root = state.space_root(&space_id)?;
    Ok(readonly::set_readonly(&root, &path, readonly)?)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncStatePayload {
    spaces: Vec<SyncSpaceStatus>,
    unauthorized: bool,
}

fn current_sync_state(app: &AppHandle) -> SyncStatePayload {
    let state = app.state::<AppState>();
    let spaces = state.sync_store.status().unwrap_or_default();
    SyncStatePayload {
        spaces,
        unauthorized: false,
    }
}

fn emit_sync_state(app: &AppHandle) {
    let _ = app.emit("sync://state", current_sync_state(app));
}

fn current_style_payload(config_dir: &Path) -> StylePayload {
    match style::load_style(config_dir) {
        Ok(style) => StylePayload { style, error: None },
        Err(err) => StylePayload {
            style: None,
            error: Some(format!("style.json 解析失败：{err}")),
        },
    }
}

fn emit_style_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    let payload = current_style_payload(&state.config_dir);
    let _ = app.emit("style://changed", payload);
}

fn start_style_watcher(app: &AppHandle, state: &AppState, config_dir: &Path) -> IpcResult<()> {
    let app_cb = app.clone();
    let mut watcher = notify::recommended_watcher(
        move |res: std::result::Result<notify::Event, notify::Error>| {
            let Ok(event) = res else { return };
            if matches!(event.kind, notify::EventKind::Access(_)) {
                return;
            }
            let touches_style = event
                .paths
                .iter()
                .any(|path| path.file_name().and_then(|name| name.to_str()) == Some("style.json"));
            if !touches_style {
                return;
            }
            let app_cb = app_cb.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(120)).await;
                emit_style_state(&app_cb);
            });
        },
    )
    .map_err(|err| IpcError::internal(format!("style watcher: {err}")))?;
    watcher
        .watch(config_dir, notify::RecursiveMode::NonRecursive)
        .map_err(|err| IpcError::internal(format!("style watch: {err}")))?;
    *state.lock(&state.style_watcher)? = Some(watcher);
    Ok(())
}

#[tauri::command]
fn style_get(state: State<'_, AppState>) -> IpcResult<StylePayload> {
    Ok(current_style_payload(&state.config_dir))
}

#[tauri::command]
fn templates_list(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<TemplateInfo>> {
    let root = state.space_root(&space_id)?;
    Ok(templates::list_templates(&root)?)
}

#[tauri::command]
fn templates_save(
    state: State<'_, AppState>,
    space_id: String,
    name: String,
    content: String,
) -> IpcResult<TemplateInfo> {
    let root = state.space_root(&space_id)?;
    Ok(templates::save_template(&root, &name, &content)?)
}

#[tauri::command]
fn templates_delete(state: State<'_, AppState>, space_id: String, name: String) -> IpcResult<()> {
    let root = state.space_root(&space_id)?;
    templates::delete_template(&root, &name)?;
    Ok(())
}

fn utc_date_time() -> (String, String) {
    let formatted = zheye_core::util::format_timestamp(zheye_core::util::now_ms());
    let mut parts = formatted.split(' ');
    let date = parts.next().unwrap_or("").to_string();
    let time = parts.next().unwrap_or("").replace('-', ":");
    (date, time)
}

#[tauri::command]
fn menu_labels(language: Option<String>) -> std::collections::BTreeMap<String, String> {
    i18n::menu_labels(language.as_deref().unwrap_or("zh-CN"))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn templates_create_page(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    parent_rel: Option<String>,
    template: String,
    title: Option<String>,
    date: Option<String>,
    time: Option<String>,
) -> IpcResult<PageContent> {
    let root = state.space_root(&space_id)?;
    let (default_date, default_time) = utc_date_time();
    let page = templates::create_from_template(
        &root,
        parent_rel.as_deref(),
        &template,
        title.as_deref(),
        date.as_deref().unwrap_or(&default_date),
        time.as_deref().unwrap_or(&default_time),
    )?;
    state.invalidate_index(&space_id);
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(page)
}

#[tauri::command]
fn vault_today_note(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    date: String,
    time: Option<String>,
) -> IpcResult<PageContent> {
    let root = state.space_root(&space_id)?;
    let (_, default_time) = utc_date_time();
    let page = templates::today_note(&root, &date, time.as_deref().unwrap_or(&default_time))?;
    state.invalidate_index(&space_id);
    reconcile_space_sync(&state, &space_id, &root);
    emit_sync_state(&app);
    Ok(page)
}

#[tauri::command]
fn sync_state(app: AppHandle) -> SyncStatePayload {
    current_sync_state(&app)
}

fn queue_written_page(
    state: &AppState,
    root: &Path,
    space_id: &str,
    path: &str,
    content: &str,
    hash: &str,
) {
    let doc_id = zheye_core::pages::document_id_for_path(root, space_id, path)
        .unwrap_or_else(|_| sync_core::page_document_id(space_id, path));
    let result = if content.trim().is_empty() {
        state.sync_store.enqueue_delete(space_id, path)
    } else if content.len() > sync_core::MAX_SYNC_PAGE_BYTES {
        state.sync_store.enqueue_skipped_with_doc_id(
            space_id,
            path,
            &doc_id,
            hash,
            "页面超过 256KB，未同步到记忆",
        )
    } else {
        state
            .sync_store
            .enqueue_page_with_doc_id(space_id, path, &doc_id, hash)
    };
    if let Err(err) = result {
        eprintln!("[zheye] enqueue sync failed: {err}");
    }
}

fn reconcile_space_sync(state: &AppState, space_id: &str, root: &Path) {
    if let Err(err) = state.sync_store.reconcile(space_id, root) {
        eprintln!("[zheye] reconcile sync failed: {err}");
    }
}

async fn ensure_bank_for_space(
    entry: &SpaceEntry,
    pat: &str,
) -> std::result::Result<String, ZheyeError> {
    let root = Path::new(&entry.path);
    if let Some(existing) = space::space_bank_id(root)? {
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    let client = MemoryClient::new(memory::default_memory_base(), pat.to_string())?;
    let bank_id = space::generate_bank_id();
    client.create_bank(&bank_id, &entry.name).await?;
    space::set_space_bank_id(root, &bank_id)?;
    Ok(bank_id)
}

#[derive(Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SyncItem {
    path: String,
    action: String,
    revision: String,
    failed: bool,
}

impl From<&SyncJob> for SyncItem {
    fn from(job: &SyncJob) -> Self {
        let revision = format!(
            "{}:{}",
            job.doc_id,
            job.local_hash.as_deref().unwrap_or_default()
        );
        Self {
            path: job.path.clone(),
            action: job.action.clone(),
            revision,
            failed: job.state == "failed",
        }
    }
}

#[tauri::command]
async fn sync_preview(state: State<'_, AppState>, space_id: String) -> IpcResult<Vec<SyncItem>> {
    let root = state.space_root(&space_id)?;
    state.sync_store.reconcile(&space_id, &root)?;
    let jobs = state.sync_store.unsynced(&space_id)?;
    Ok(jobs.iter().map(SyncItem::from).collect())
}

fn sync_error(err: ZheyeError) -> IpcError {
    match err {
        ZheyeError::Http { status: 401, .. } => unauthenticated(),
        ZheyeError::Http { status: 403, .. } => {
            IpcError::internal("当前账号没有此记忆库的写入权限")
        }
        ZheyeError::Http { status, .. } => {
            IpcError::internal(format!("Memory 服务请求失败（HTTP {status}），请稍后重试"))
        }
        ZheyeError::Network(_) => IpcError::internal("无法连接 Memory，请检查网络后重试"),
        _ => IpcError::internal("无法完成同步，请检查本地文件和记忆库"),
    }
}

#[tauri::command]
async fn sync_page(
    app: AppHandle,
    state: State<'_, AppState>,
    space_id: String,
    item: SyncItem,
) -> IpcResult<String> {
    let _guard = state
        .sync_lock
        .try_lock()
        .map_err(|_| IpcError::internal("正在同步，请稍后再试"))?;
    let entry = state.space_entry(&space_id)?;
    let root = Path::new(&entry.path);
    let pat = state.current_pat().ok_or_else(unauthenticated)?;
    let changed = || IpcError::internal("页面有变化，请刷新后再同步");
    let job = state
        .sync_store
        .page_state(&space_id, &item.path)?
        .filter(|job| {
            job.state != "synced"
                && job.action == item.action
                && SyncItem::from(job).revision == item.revision
        })
        .ok_or_else(changed)?;
    // Send only the revision shown in the user's preview.
    let page = match vault::read_page(root, &job.path) {
        Ok(page) if job.action == "delete" && page.content.trim().is_empty() => None,
        Err(ZheyeError::NotFound(_)) if job.action == "delete" => None,
        Ok(page) if job.action == "upsert" && job.local_hash.as_ref() == Some(&page.hash) => {
            if page.content.len() > sync_core::MAX_SYNC_PAGE_BYTES {
                return Err(IpcError::internal("页面超过 256 KB，请精简后重试"));
            }
            Some(page)
        }
        _ => return Err(changed()),
    };
    let client =
        MemoryClient::new(memory::default_memory_base(), pat.clone()).map_err(sync_error)?;
    let send = async {
        let bank_id = ensure_bank_for_space(&entry, &pat)
            .await
            .map_err(sync_error)?;
        if state.current_pat().as_ref() != Some(&pat) {
            return Err(unauthenticated());
        }
        if let Some(page) = page {
            let title = vault::page_title(&page.content);
            client
                .upsert_page(&bank_id, &job.doc_id, &job.path, &title, &page.content)
                .await
                .map_err(sync_error)?;
            state.sync_store.complete_upsert(
                &space_id,
                &job.path,
                job.local_hash.as_deref(),
                &page.hash,
            )?;
        } else {
            client
                .delete_document(&bank_id, &job.doc_id)
                .await
                .map_err(sync_error)?;
            state.sync_store.complete_delete(&space_id, &job.path)?;
        }
        Ok(bank_id)
    };
    let result = tokio::time::timeout(Duration::from_secs(30), send)
        .await
        .unwrap_or_else(|_| Err(IpcError::internal("连接 Memory 超时，请稍后重试")));
    if let Err(err) = &result {
        if state.sync_store.page_state(&space_id, &job.path)?.as_ref() == Some(&job) {
            state.sync_store.fail_job(&job, &err.message, false)?;
        }
    }
    emit_sync_state(&app);
    result
}

#[cfg(unix)]
fn agent_rpc_error_from_core(err: ZheyeError) -> RpcErrorBody {
    match err {
        ZheyeError::NotFound(message) => RpcErrorBody {
            code: agent_ipc::ERR_NOT_FOUND,
            message,
            data: Some(serde_json::json!({ "kind": "NOT_FOUND" })),
        },
        ZheyeError::InvalidPath(message) => RpcErrorBody {
            code: agent_ipc::ERR_INVALID_PATH,
            message,
            data: Some(serde_json::json!({ "kind": "INVALID_PATH" })),
        },
        ZheyeError::InvalidName(message) => RpcErrorBody {
            code: agent_ipc::ERR_VALIDATION,
            message,
            data: Some(serde_json::json!({ "kind": "VALIDATION" })),
        },
        ZheyeError::Conflict {
            current_hash,
            conflict_path,
        } => RpcErrorBody {
            code: agent_ipc::ERR_CONFLICT,
            message: "页面已被修改（hash 不一致）".to_string(),
            data: Some(serde_json::json!({
                "kind": "CONFLICT",
                "currentHash": current_hash,
                "path": conflict_path,
            })),
        },
        other => RpcErrorBody {
            code: agent_ipc::ERR_INTERNAL,
            message: other.to_string(),
            data: None,
        },
    }
}

#[cfg(unix)]
fn agent_registry(app: &AppHandle) -> std::result::Result<SpaceRegistry, RpcErrorBody> {
    let state = app.state::<AppState>();
    state
        .spaces
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| RpcErrorBody {
            code: agent_ipc::ERR_INTERNAL,
            message: "Space 注册表不可用".to_string(),
            data: None,
        })
}

#[cfg(unix)]
fn agent_resolve_space(
    app: &AppHandle,
    params: &serde_json::Value,
) -> std::result::Result<(SpaceEntry, PathBuf), RpcErrorBody> {
    let registry = agent_registry(app)?;
    let requested = params.get("spaceId").and_then(serde_json::Value::as_str);
    let entry = agent_ipc::resolve_space(&registry, requested)
        .map_err(agent_rpc_error_from_core)?
        .clone();
    let root = PathBuf::from(&entry.path);
    if !root.is_dir() {
        return Err(RpcErrorBody {
            code: agent_ipc::ERR_NOT_FOUND,
            message: format!("Space 目录不存在：{}", root.display()),
            data: None,
        });
    }
    Ok((entry, root))
}

#[cfg(unix)]
fn agent_handle_local(
    app: &AppHandle,
    method: &str,
    params: &serde_json::Value,
) -> std::result::Result<serde_json::Value, RpcErrorBody> {
    match method {
        "ping" => {
            let registry = agent_registry(app)?;
            Ok(serde_json::json!({
                "version": agent_ipc::PROTOCOL_VERSION,
                "activeSpaceId": registry.active_space_id,
                "spaces": registry.spaces.iter().map(|space| serde_json::json!({
                    "id": space.id,
                    "name": space.name,
                    "path": space.path,
                })).collect::<Vec<_>>(),
                "mode": "gui",
            }))
        }
        "listTree" => {
            let (_, root) = agent_resolve_space(app, params)?;
            let tree = vault::list_tree(&root).map_err(agent_rpc_error_from_core)?;
            serde_json::to_value(tree).map_err(|err| RpcErrorBody {
                code: agent_ipc::ERR_INTERNAL,
                message: err.to_string(),
                data: None,
            })
        }
        "search" => {
            let (_, root) = agent_resolve_space(app, params)?;
            let query = params
                .get("query")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "缺少参数 query".to_string(),
                    data: None,
                })?;
            let limit = params
                .get("limit")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 50) as usize;
            let index = SearchIndex::build(&root).map_err(agent_rpc_error_from_core)?;
            serde_json::to_value(index.search(query, limit)).map_err(|err| RpcErrorBody {
                code: agent_ipc::ERR_INTERNAL,
                message: err.to_string(),
                data: None,
            })
        }
        "outline" => {
            let (_, root) = agent_resolve_space(app, params)?;
            let path = params
                .get("path")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "缺少参数 path".to_string(),
                    data: None,
                })?;
            let path = agent_ipc::validate_page_path(path).map_err(agent_rpc_error_from_core)?;
            let page = vault::read_page(&root, &path).map_err(agent_rpc_error_from_core)?;
            Ok(serde_json::Value::Array(agent_ipc::outline_markdown(
                &page.content,
            )))
        }
        other => Err(RpcErrorBody {
            code: agent_ipc::ERR_METHOD_NOT_FOUND,
            message: format!("未知方法：{other}"),
            data: None,
        }),
    }
}

#[cfg(unix)]
async fn agent_forward(
    app: &AppHandle,
    method: &str,
    params: serde_json::Value,
) -> std::result::Result<serde_json::Value, RpcErrorBody> {
    let request_id = uuid::Uuid::new_v4().simple().to_string();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    {
        let state = app.state::<AppState>();
        let mut pending = state.agent_pending.lock().map_err(|_| RpcErrorBody {
            code: agent_ipc::ERR_INTERNAL,
            message: "agent IPC 状态不可用".to_string(),
            data: None,
        })?;
        pending.insert(request_id.clone(), sender);
    }
    let _ = app.emit(
        "agent://request",
        AgentRequestPayload {
            request_id: request_id.clone(),
            method: method.to_string(),
            params,
        },
    );
    match tokio::time::timeout(Duration::from_secs(10), receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(RpcErrorBody {
            code: agent_ipc::ERR_INTERNAL,
            message: "编辑器未返回结果".to_string(),
            data: None,
        }),
        Err(_) => {
            let state = app.state::<AppState>();
            if let Ok(mut pending) = state.agent_pending.lock() {
                pending.remove(&request_id);
            }
            Err(RpcErrorBody {
                code: agent_ipc::ERR_INTERNAL,
                message: "折页编辑器无响应".to_string(),
                data: None,
            })
        }
    }
}

#[cfg(unix)]
async fn agent_dispatch(
    app: &AppHandle,
    method: &str,
    params: &serde_json::Value,
) -> std::result::Result<serde_json::Value, RpcErrorBody> {
    match method {
        "ping" | "listTree" | "search" | "outline" => agent_handle_local(app, method, params),
        "getOpenPage" => agent_forward(app, "getOpenPage", serde_json::json!({})).await,
        "readPage" => {
            let (entry, _) = agent_resolve_space(app, params)?;
            let path = params
                .get("path")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "缺少参数 path".to_string(),
                    data: None,
                })?;
            let path = agent_ipc::validate_page_path(path).map_err(agent_rpc_error_from_core)?;
            agent_forward(
                app,
                "readPage",
                serde_json::json!({ "spaceId": entry.id, "path": path }),
            )
            .await
        }
        "writePage" => {
            let (entry, _) = agent_resolve_space(app, params)?;
            let path = params
                .get("path")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "缺少参数 path".to_string(),
                    data: None,
                })?;
            let path = agent_ipc::validate_page_path(path).map_err(agent_rpc_error_from_core)?;
            let content = params
                .get("content")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "缺少参数 content".to_string(),
                    data: None,
                })?;
            let mode = params
                .get("mode")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("overwrite");
            if mode != "overwrite" && mode != "append" {
                return Err(RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "mode 只能是 overwrite 或 append".to_string(),
                    data: None,
                });
            }
            let mut forward = serde_json::json!({
                "spaceId": entry.id,
                "path": path,
                "content": content,
                "mode": mode,
            });
            if let Some(expected) = params
                .get("expectedHash")
                .and_then(serde_json::Value::as_str)
            {
                forward["expectedHash"] = serde_json::json!(expected);
            }
            agent_forward(app, "writePage", forward).await
        }
        other => Err(RpcErrorBody {
            code: agent_ipc::ERR_METHOD_NOT_FOUND,
            message: format!("未知方法：{other}"),
            data: None,
        }),
    }
}

#[cfg(unix)]
async fn agent_write_rpc_line<W: AsyncWrite + Unpin>(
    writer: &mut W,
    response: &RpcResponse,
) -> std::io::Result<()> {
    let mut text =
        serde_json::to_string(response).map_err(|err| std::io::Error::other(err.to_string()))?;
    text.push('\n');
    writer.write_all(text.as_bytes()).await?;
    writer.flush().await
}

#[cfg(unix)]
async fn handle_agent_connection(app: AppHandle, stream: UnixStream, token: String) {
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let request: RpcRequest = match serde_json::from_str(trimmed) {
            Ok(request) => request,
            Err(_) => {
                let response = RpcResponse::err(
                    serde_json::Value::Null,
                    agent_ipc::ERR_PARSE,
                    "Parse error",
                    None,
                );
                if agent_write_rpc_line(&mut write_half, &response)
                    .await
                    .is_err()
                {
                    break;
                }
                continue;
            }
        };
        let Some(id) = request.id.clone() else {
            continue;
        };
        if request.token.as_deref() != Some(token.as_str()) {
            let response = RpcResponse::err(
                id,
                agent_ipc::ERR_UNAUTHORIZED,
                "invalid agent IPC token",
                None,
            );
            let _ = agent_write_rpc_line(&mut write_half, &response).await;
            break;
        }
        let params = request.params.unwrap_or(serde_json::Value::Null);
        let response = match agent_dispatch(&app, &request.method, &params).await {
            Ok(result) => RpcResponse::ok(id, result),
            Err(error) => RpcResponse {
                jsonrpc: "2.0".to_string(),
                id,
                result: None,
                error: Some(error),
            },
        };
        if agent_write_rpc_line(&mut write_half, &response)
            .await
            .is_err()
        {
            break;
        }
    }
}

#[cfg(unix)]
fn start_agent_server(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let config_dir = state.config_dir.clone();
        let registry = state
            .spaces
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default();
        let socket = agent_ipc::ipc_socket_path(&config_dir);
        let _ = std::fs::remove_file(&socket);
        let listener = match tokio::net::UnixListener::bind(&socket) {
            Ok(listener) => listener,
            Err(err) => {
                eprintln!("[zheye] agent IPC bind failed: {err}");
                return;
            }
        };
        if let Err(err) = agent_ipc::set_private_permissions(&socket) {
            eprintln!("[zheye] agent IPC socket chmod failed: {err}");
        }
        let token = agent_ipc::generate_token();
        let meta = AgentIpcMeta {
            version: agent_ipc::PROTOCOL_VERSION,
            addr: socket.to_string_lossy().to_string(),
            token: token.clone(),
            pid: Some(std::process::id()),
            active_space_id: registry.active_space_id.clone(),
            started_at_ms: zheye_core::util::now_ms(),
        };
        if let Err(err) = agent_ipc::write_meta(&config_dir, &meta) {
            eprintln!("[zheye] agent IPC meta write failed: {err}");
        }
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let app = app.clone();
                    let token = token.clone();
                    tauri::async_runtime::spawn(async move {
                        handle_agent_connection(app, stream, token).await;
                    });
                }
                Err(err) => {
                    eprintln!("[zheye] agent IPC accept failed: {err}");
                    break;
                }
            }
        }
    });
}

#[tauri::command]
fn agent_ipc_respond(
    state: State<'_, AppState>,
    request_id: String,
    result: Option<serde_json::Value>,
    error: Option<RpcErrorBody>,
) -> IpcResult<bool> {
    let sender = state.lock(&state.agent_pending)?.remove(&request_id);
    let Some(sender) = sender else {
        return Ok(false);
    };
    let payload = match error {
        Some(error) => Err(error),
        None => Ok(result.unwrap_or(serde_json::Value::Null)),
    };
    let _ = sender.send(payload);
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let config_dir =
                space::default_config_dir().map_err(|err| format!("配置目录不可用: {err}"))?;
            std::fs::create_dir_all(&config_dir)?;
            let mut prefs = prefs::load_prefs(&config_dir).map_err(|err| err.to_string())?;
            if let Err(err) = zheye_core::onboarding::first_run(&config_dir, &mut prefs) {
                eprintln!("[zheye] sample space unavailable: {err}");
            }
            let registry = space::load_registry(&config_dir).map_err(|err| err.to_string())?;
            let sync_store =
                SyncStore::open(&config_dir.join("tome.db")).map_err(|err| err.to_string())?;
            let state = AppState {
                config_dir,
                spaces: Mutex::new(registry.clone()),
                prefs: Mutex::new(prefs),
                indices: Mutex::new(HashMap::new()),
                watchers: Mutex::new(HashMap::new()),
                style_watcher: Mutex::new(None),
                pat: Mutex::new(auth_store::load_pat()),
                model_store: ai_models::ModelStore::default(),
                asks: Mutex::new(HashMap::new()),
                ai_actions: Mutex::new(HashMap::new()),
                agent_pending: Mutex::new(HashMap::new()),
                sync_store,
                sync_lock: tokio::sync::Mutex::new(()),
            };
            app.manage(state);

            let state = app.state::<AppState>();
            for entry in &registry.spaces {
                if let Err(err) =
                    start_watcher(app.handle(), &state, &entry.id, Path::new(&entry.path))
                {
                    eprintln!(
                        "[zheye] failed to watch space {}: {}",
                        entry.id, err.message
                    );
                }
            }
            let config_dir = app.state::<AppState>().config_dir.clone();
            if let Err(err) = start_style_watcher(app.handle(), &state, &config_dir) {
                eprintln!("[zheye] style watcher unavailable: {}", err.message);
            }
            #[cfg(unix)]
            start_agent_server(app.handle().clone());

            #[cfg(target_os = "macos")]
            {
                use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
                if let Some(window) = app.get_webview_window("main") {
                    if let Err(err) =
                        apply_vibrancy(&window, NSVisualEffectMaterial::Sidebar, None, Some(12.0))
                    {
                        eprintln!("[zheye] vibrancy unavailable: {err}");
                    }
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            spaces_list,
            space_create,
            create_guide_space,
            space_add_existing,
            space_remove,
            space_set_active,
            space_update,
            space_set_theme,
            space_set_layout,
            space_set_order,
            prefs_set,
            style_get,
            menu_labels,
            templates_list,
            templates_save,
            templates_delete,
            templates_create_page,
            vault_today_note,
            vault_tree,
            vault_read,
            vault_write,
            vault_create_page,
            vault_create_folder,
            vault_rename,
            vault_move,
            vault_trash,
            search_query,
            search_invalidate,
            search_replace_preview,
            search_replace_all,
            page_meta,
            vault_save_asset,
            vault_read_asset,
            vault_reveal,
            vault_export_page,
            vault_import_image,
            vault_import_path,
            vault_import_file_data,
            vault_import_link,
            vault_follow_title,
            auth_status,
            auth_login,
            auth_logout,
            space_bank_id,
            space_ensure_bank,
            ai_models::local_ai_status,
            ai_models::ai_model_config,
            ai_models::ai_list_models,
            ai_models::ai_test_model,
            ai_models::ai_save_model,
            ask_start,
            ask_cancel,
            ai_action_start,
            ai_action_cancel,
            ai_organize_start,
            ai_organize_cancel,
            ai_organize_source_path,
            agent_ipc_respond,
            sync_state,
            sync_preview,
            sync_page,
            history_list,
            vault_page_links,
            vault_page_ids,
            cards_list,
            cards_info,
            cards_references,
            cards_copy,
            database_load,
            database_create,
            database_save_config,
            database_create_row,
            database_update_row,
            database_delete_row,
            database_csv_export,
            database_csv_import,
            database_notion_export,
            database_notion_import,
            whiteboard_create,
            whiteboard_load,
            whiteboard_save,
            export_html,
            export_docx,
            print_page,
            history_read,
            history_restore,
            history_diff,
            trash_list,
            trash_restore,
            bookmarks_list,
            bookmarks_save,
            pins_list,
            pins_save,
            readonly_list,
            readonly_set,
        ])
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // macOS convention: the close button hides the window and keeps the
                // app (watchers, sync, agent IPC) running in the background.
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (window, event);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building 折页");
    #[cfg(target_os = "macos")]
    let mut titlebar_observer = None;
    #[cfg(not(unix))]
    app.run(|_, _| {});
    #[cfg(unix)]
    app.run(move |app_handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Ready => {
            titlebar_observer = app_handle
                .get_webview_window("main")
                .as_ref()
                .and_then(titlebar::observe);
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            // Clicking the Dock icon after closing the window brings 折页 back.
            let _ = has_visible_windows;
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        tauri::RunEvent::Exit => {
            #[cfg(target_os = "macos")]
            drop(titlebar_observer.take());
            if let Some(state) = app_handle.try_state::<AppState>() {
                let config_dir = state.config_dir.clone();
                let _ = std::fs::remove_file(agent_ipc::ipc_socket_path(&config_dir));
                agent_ipc::remove_meta(&config_dir);
            }
        }
        _ => {}
    });
}
