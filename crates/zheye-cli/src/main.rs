//! `zheye` CLI + MCP stdio server. Unix clients use the running desktop editor
//! over the local socket so reads include unsaved changes and writes join the
//! undo stack. Other platforms use file mode.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::UnixStream;
#[cfg(unix)]
use zheye_core::agent_ipc::RpcRequest;
use zheye_core::agent_ipc::{self, RpcErrorBody, RpcResponse};
use zheye_core::error::ZheyeError;
use zheye_core::memory::{self, MemoryClient};
use zheye_core::search::SearchIndex;
use zheye_core::{pages, space, vault};

const SERVICE: &str = "cloud.zmzai.tome";
const ACCOUNT: &str = "pat";
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug)]
struct CliError {
    message: String,
}

impl CliError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl From<ZheyeError> for CliError {
    fn from(err: ZheyeError) -> Self {
        Self {
            message: err.to_string(),
        }
    }
}

impl From<RpcErrorBody> for CliError {
    fn from(err: RpcErrorBody) -> Self {
        Self {
            message: err.message,
        }
    }
}

fn config_dir() -> Result<PathBuf, CliError> {
    space::default_config_dir().map_err(CliError::from)
}

fn load_pat() -> Option<String> {
    if let Ok(value) = std::env::var("TOME_PAT") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    keyring::Entry::new(SERVICE, ACCOUNT)
        .ok()?
        .get_password()
        .ok()
        .filter(|value| !value.is_empty())
}

fn rpc_error_from_tome(err: ZheyeError) -> RpcErrorBody {
    match err {
        ZheyeError::NotFound(message) => RpcErrorBody {
            code: agent_ipc::ERR_NOT_FOUND,
            message,
            data: Some(json!({ "kind": "NOT_FOUND" })),
        },
        ZheyeError::InvalidPath(message) => RpcErrorBody {
            code: agent_ipc::ERR_INVALID_PATH,
            message,
            data: Some(json!({ "kind": "INVALID_PATH" })),
        },
        ZheyeError::InvalidName(message) => RpcErrorBody {
            code: agent_ipc::ERR_VALIDATION,
            message,
            data: Some(json!({ "kind": "VALIDATION" })),
        },
        ZheyeError::Conflict {
            current_hash,
            conflict_path,
        } => RpcErrorBody {
            code: agent_ipc::ERR_CONFLICT,
            message: "页面在外部被修改（expectedHash 不匹配）".to_string(),
            data: Some(json!({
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

// ---------------------------------------------------------------------------
// IPC client
// ---------------------------------------------------------------------------

#[cfg(not(unix))]
async fn try_ipc(_: &Path, _: &str, _: Value) -> Option<Result<Value, RpcErrorBody>> {
    None
}

#[cfg(unix)]
async fn try_ipc(
    config: &Path,
    method: &str,
    params: Value,
) -> Option<Result<Value, RpcErrorBody>> {
    let meta = agent_ipc::read_meta(config).ok().flatten()?;
    let socket = PathBuf::from(&meta.addr);
    let stream = match tokio::time::timeout(
        Duration::from_millis(600),
        UnixStream::connect(&socket),
    )
    .await
    {
        Ok(Ok(stream)) => stream,
        _ => return None,
    };
    let request = RpcRequest {
        jsonrpc: Some("2.0".to_string()),
        id: Some(json!(1)),
        token: Some(meta.token),
        method: method.to_string(),
        params: Some(params),
    };
    let mut line = serde_json::to_string(&request).ok()?;
    line.push('\n');
    let (read_half, mut write_half) = stream.into_split();
    if tokio::time::timeout(
        Duration::from_secs(2),
        write_half.write_all(line.as_bytes()),
    )
    .await
    .ok()?
    .is_err()
    {
        return None;
    }
    let mut reader = BufReader::new(read_half);
    let mut response_line = String::new();
    match tokio::time::timeout(
        Duration::from_secs(12),
        reader.read_line(&mut response_line),
    )
    .await
    {
        Ok(Ok(_)) => {}
        _ => return None,
    }
    let response: RpcResponse = serde_json::from_str(response_line.trim()).ok()?;
    if let Some(error) = response.error {
        Some(Err(error))
    } else {
        Some(Ok(response.result.unwrap_or(Value::Null)))
    }
}

async fn call_agent(config: &Path, method: &str, params: Value) -> Result<Value, CliError> {
    if let Some(result) = try_ipc(config, method, params.clone()).await {
        return result.map_err(CliError::from);
    }
    local_call(config, method, &params).map_err(CliError::from)
}

// ---------------------------------------------------------------------------
// Direct-disk fallback when the desktop app is not running
// ---------------------------------------------------------------------------

fn str_param<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params.get(key).and_then(Value::as_str)
}

fn required_str<'a>(params: &'a Value, key: &str) -> Result<&'a str, RpcErrorBody> {
    str_param(params, key)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| RpcErrorBody {
            code: agent_ipc::ERR_INVALID_PARAMS,
            message: format!("缺少参数 {key}"),
            data: None,
        })
}

fn space_and_root(
    config: &Path,
    params: &Value,
) -> Result<(space::SpaceEntry, PathBuf), RpcErrorBody> {
    let registry = space::load_registry(config).map_err(rpc_error_from_tome)?;
    let requested = str_param(params, "spaceId");
    let entry = agent_ipc::resolve_space(&registry, requested)
        .map_err(rpc_error_from_tome)?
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

fn local_call(config: &Path, method: &str, params: &Value) -> Result<Value, RpcErrorBody> {
    match method {
        "ping" => {
            let registry = space::load_registry(config).map_err(rpc_error_from_tome)?;
            Ok(json!({
                "version": agent_ipc::PROTOCOL_VERSION,
                "activeSpaceId": registry.active_space_id,
                "spaces": registry.spaces.iter().map(|s| json!({"id": s.id, "name": s.name, "path": s.path})).collect::<Vec<_>>(),
                "mode": "disk",
            }))
        }
        "getOpenPage" => Ok(Value::Null),
        "listTree" => {
            let (_, root) = space_and_root(config, params)?;
            let tree = vault::list_tree(&root).map_err(rpc_error_from_tome)?;
            serde_json::to_value(tree).map_err(|err| RpcErrorBody {
                code: agent_ipc::ERR_INTERNAL,
                message: err.to_string(),
                data: None,
            })
        }
        "search" => {
            let (_, root) = space_and_root(config, params)?;
            let query = required_str(params, "query")?;
            let limit = params
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 50) as usize;
            let index = SearchIndex::build(&root).map_err(rpc_error_from_tome)?;
            serde_json::to_value(index.search(query, limit)).map_err(|err| RpcErrorBody {
                code: agent_ipc::ERR_INTERNAL,
                message: err.to_string(),
                data: None,
            })
        }
        "outline" => {
            let (_, root) = space_and_root(config, params)?;
            let path = agent_ipc::validate_page_path(required_str(params, "path")?)
                .map_err(rpc_error_from_tome)?;
            let page = vault::read_page(&root, &path).map_err(rpc_error_from_tome)?;
            Ok(Value::Array(agent_ipc::outline_markdown(&page.content)))
        }
        "readPage" => {
            let (entry, root) = space_and_root(config, params)?;
            let path = agent_ipc::validate_page_path(required_str(params, "path")?)
                .map_err(rpc_error_from_tome)?;
            let page = vault::read_page(&root, &path).map_err(rpc_error_from_tome)?;
            let document_id = pages::document_id_for_path(&root, &entry.id, &path)
                .map_err(rpc_error_from_tome)?;
            Ok(json!({
                "path": page.path,
                "content": page.content,
                "hash": page.hash,
                "dirty": false,
                "documentId": document_id,
            }))
        }
        "writePage" => {
            let (_, root) = space_and_root(config, params)?;
            let path = agent_ipc::validate_page_path(required_str(params, "path")?)
                .map_err(rpc_error_from_tome)?;
            let content = params
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "缺少参数 content".to_string(),
                    data: None,
                })?;
            let mode = str_param(params, "mode").unwrap_or("overwrite");
            if mode != "overwrite" && mode != "append" {
                return Err(RpcErrorBody {
                    code: agent_ipc::ERR_INVALID_PARAMS,
                    message: "mode 只能是 overwrite 或 append".to_string(),
                    data: None,
                });
            }
            let expected = str_param(params, "expectedHash").filter(|value| !value.is_empty());
            let existing = match vault::read_page(&root, &path) {
                Ok(page) => Some(page),
                Err(ZheyeError::NotFound(_)) => None,
                Err(err) => return Err(rpc_error_from_tome(err)),
            };
            if let Some(expected) = expected {
                let current_hash = existing.as_ref().map(|page| page.hash.as_str());
                if current_hash != Some(expected) {
                    return Err(RpcErrorBody {
                        code: agent_ipc::ERR_CONFLICT,
                        message: "页面在外部被修改（expectedHash 不匹配）".to_string(),
                        data: Some(json!({
                            "kind": "CONFLICT",
                            "currentHash": current_hash,
                            "path": path,
                        })),
                    });
                }
            }
            if mode == "append" {
                let existing = existing.ok_or_else(|| RpcErrorBody {
                    code: agent_ipc::ERR_NOT_FOUND,
                    message: format!("页面不存在：{path}"),
                    data: None,
                })?;
                let separator = if existing.content.ends_with('\n') {
                    if existing.content.ends_with("\n\n") {
                        ""
                    } else {
                        "\n"
                    }
                } else {
                    "\n\n"
                };
                let next = format!("{}{separator}{content}", existing.content);
                let written = vault::write_page(&root, &path, &next, Some(&existing.hash))
                    .map_err(rpc_error_from_tome)?;
                Ok(json!({
                    "path": written.path,
                    "hash": written.hash,
                    "undoable": false,
                }))
            } else {
                let expected_write = existing.as_ref().map(|page| page.hash.as_str());
                let written = vault::write_page(&root, &path, content, expected_write)
                    .map_err(rpc_error_from_tome)?;
                Ok(json!({
                    "path": written.path,
                    "hash": written.hash,
                    "undoable": false,
                }))
            }
        }
        other => Err(RpcErrorBody {
            code: agent_ipc::ERR_METHOD_NOT_FOUND,
            message: format!("未知方法：{other}"),
            data: None,
        }),
    }
}

// ---------------------------------------------------------------------------
// ask (direct memory streaming with PAT)
// ---------------------------------------------------------------------------

async fn run_ask(
    config: &Path,
    question: &str,
    bank: Option<&str>,
    space_id: Option<&str>,
) -> Result<Value, CliError> {
    let pat =
        load_pat().ok_or_else(|| CliError::new("未登录：没有找到 ZMZAI PAT（可设置 TOME_PAT）"))?;
    let mut bank_id = bank.map(str::to_string).filter(|value| !value.is_empty());
    if bank_id.is_none() {
        let registry = space::load_registry(config)?;
        let entry = agent_ipc::resolve_space(&registry, space_id)?;
        bank_id = space::space_bank_id(Path::new(&entry.path))?;
    }
    let bank_id =
        bank_id.ok_or_else(|| CliError::new("该 Space 还没有记忆库，请先在 App 中登录并同步"))?;
    let client = MemoryClient::new(memory::default_memory_base(), pat)?;
    let mut answer = String::new();
    let mut sources = Value::Array(Vec::new());
    let mut total_hits = 0usize;
    let mut llm_disabled = false;
    let mut error: Option<String> = None;
    client
        .ask_stream(
            question,
            std::slice::from_ref(&bank_id),
            &[],
            |event| match event.event.as_str() {
                "sources" => {
                    sources = event
                        .data
                        .get("sources")
                        .cloned()
                        .unwrap_or_else(|| json!([]));
                    total_hits = event
                        .data
                        .get("totalHits")
                        .and_then(Value::as_u64)
                        .unwrap_or(0) as usize;
                }
                "delta" => {
                    if let Some(text) = event.data.get("text").and_then(Value::as_str) {
                        answer.push_str(text);
                    }
                }
                "done" => {
                    llm_disabled = event
                        .data
                        .get("llmDisabled")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                }
                "error" => {
                    if let Some(message) = event.data.get("message").and_then(Value::as_str) {
                        error = Some(message.to_string());
                    }
                }
                _ => {}
            },
        )
        .await?;
    if let Some(message) = error {
        return Err(CliError::new(message));
    }
    Ok(json!({
        "answer": answer,
        "sources": sources,
        "totalHits": total_hits,
        "llmDisabled": llm_disabled,
    }))
}

fn print_ask_text(result: &Value) {
    let answer = result.get("answer").and_then(Value::as_str).unwrap_or("");
    if answer.is_empty() {
        if result
            .get("llmDisabled")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            println!("（服务端未配置 LLM，仅返回来源）");
        }
    } else {
        println!("{answer}");
    }
    if let Some(sources) = result.get("sources").and_then(Value::as_array) {
        if !sources.is_empty() {
            println!("\n来源：");
            for source in sources {
                let index = source.get("index").and_then(Value::as_u64).unwrap_or(0);
                let text = source.get("text").and_then(Value::as_str).unwrap_or("");
                println!("  [{index}] {text}");
            }
        }
    }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

struct Opts {
    values: HashMap<String, String>,
    flags: Vec<String>,
    positionals: Vec<String>,
}

impl Opts {
    fn flag(&self, name: &str) -> bool {
        self.flags.iter().any(|flag| flag == name)
    }
    fn value(&self, name: &str) -> Option<&str> {
        self.values.get(name).map(String::as_str)
    }
}

fn parse_opts(args: &[String], value_opts: &[&str], flag_opts: &[&str]) -> Result<Opts, CliError> {
    let mut opts = Opts {
        values: HashMap::new(),
        flags: Vec::new(),
        positionals: Vec::new(),
    };
    let mut index = 0usize;
    while index < args.len() {
        let arg = &args[index];
        if let Some(rest) = arg.strip_prefix("--") {
            if let Some((key, value)) = rest.split_once('=') {
                if value_opts.contains(&key) {
                    opts.values.insert(key.to_string(), value.to_string());
                    index += 1;
                    continue;
                }
            }
            if flag_opts.contains(&rest) {
                opts.flags.push(rest.to_string());
                index += 1;
                continue;
            }
            if value_opts.contains(&rest) {
                let Some(value) = args.get(index + 1) else {
                    return Err(CliError::new(format!("选项 --{rest} 缺少值")));
                };
                opts.values.insert(rest.to_string(), value.clone());
                index += 2;
                continue;
            }
            return Err(CliError::new(format!("未知选项 --{rest}")));
        } else {
            opts.positionals.push(arg.clone());
            index += 1;
        }
    }
    Ok(opts)
}

fn print_json(value: &Value) -> Result<(), CliError> {
    println!(
        "{}",
        serde_json::to_string_pretty(value).map_err(|err| CliError::new(err.to_string()))?
    );
    Ok(())
}

fn print_tree(nodes: &[vault::TreeNode], depth: usize) {
    for node in nodes {
        let indent = "  ".repeat(depth);
        if node.kind == "folder" {
            println!("{indent}{}/", node.name);
            print_tree(&node.children, depth + 1);
        } else {
            println!("{indent}{}", node.path);
        }
    }
}

async fn cmd_list(args: &[String]) -> Result<(), CliError> {
    let opts = parse_opts(args, &["space"], &["json"])?;
    let config = config_dir()?;
    let mut params = json!({});
    if let Some(space) = opts.value("space") {
        params["spaceId"] = json!(space);
    }
    let result = call_agent(&config, "listTree", params).await?;
    if opts.flag("json") {
        print_json(&result)?;
    } else if let Ok(tree) = serde_json::from_value::<Vec<vault::TreeNode>>(result) {
        if tree.is_empty() {
            println!("（空 Space）");
        } else {
            print_tree(&tree, 0);
        }
    }
    Ok(())
}

async fn cmd_search(args: &[String]) -> Result<(), CliError> {
    let opts = parse_opts(args, &["space", "limit"], &["json"])?;
    if opts.positionals.is_empty() {
        return Err(CliError::new("用法：zheye search <query>"));
    }
    let query = opts.positionals.join(" ");
    let config = config_dir()?;
    let mut params = json!({ "query": query });
    if let Some(space) = opts.value("space") {
        params["spaceId"] = json!(space);
    }
    if let Some(limit) = opts.value("limit") {
        let parsed: usize = limit
            .parse()
            .map_err(|_| CliError::new("--limit 必须是数字"))?;
        params["limit"] = json!(parsed);
    }
    let result = call_agent(&config, "search", params).await?;
    if opts.flag("json") {
        print_json(&result)?;
    } else if let Some(hits) = result.as_array() {
        if hits.is_empty() {
            println!("没有匹配结果");
        } else {
            for hit in hits {
                println!(
                    "{} — {}",
                    hit.get("path").and_then(Value::as_str).unwrap_or(""),
                    hit.get("snippet").and_then(Value::as_str).unwrap_or("")
                );
            }
        }
    }
    Ok(())
}

async fn cmd_read(args: &[String]) -> Result<(), CliError> {
    let opts = parse_opts(args, &["space"], &["json"])?;
    let Some(path) = opts.positionals.first() else {
        return Err(CliError::new("用法：zheye read <path>"));
    };
    let config = config_dir()?;
    let mut params = json!({ "path": path });
    if let Some(space) = opts.value("space") {
        params["spaceId"] = json!(space);
    }
    let result = call_agent(&config, "readPage", params).await?;
    if opts.flag("json") {
        print_json(&result)?;
    } else {
        print!(
            "{}",
            result.get("content").and_then(Value::as_str).unwrap_or("")
        );
    }
    Ok(())
}

async fn cmd_write(args: &[String]) -> Result<(), CliError> {
    let opts = parse_opts(
        args,
        &["space", "content", "expected-hash"],
        &["stdin", "append", "json"],
    )?;
    let Some(path) = opts.positionals.first() else {
        return Err(CliError::new(
            "用法：zheye write <path> (--content TEXT | --stdin)",
        ));
    };
    let content = if opts.flag("stdin") {
        let mut input = String::new();
        tokio::io::stdin()
            .read_to_string(&mut input)
            .await
            .map_err(|err| CliError::new(err.to_string()))?;
        input
    } else if let Some(content) = opts.value("content") {
        content.to_string()
    } else {
        return Err(CliError::new("需要 --content <text> 或 --stdin"));
    };
    let mut params = json!({
        "path": path,
        "content": content,
        "mode": if opts.flag("append") { "append" } else { "overwrite" },
    });
    if let Some(space) = opts.value("space") {
        params["spaceId"] = json!(space);
    }
    if let Some(expected) = opts.value("expected-hash") {
        params["expectedHash"] = json!(expected);
    }
    let config = config_dir()?;
    let result = call_agent(&config, "writePage", params).await?;
    if opts.flag("json") {
        print_json(&result)?;
    } else {
        println!(
            "已写入 {}（hash: {}）",
            result.get("path").and_then(Value::as_str).unwrap_or(path),
            result.get("hash").and_then(Value::as_str).unwrap_or("")
        );
    }
    Ok(())
}

async fn cmd_ask(args: &[String]) -> Result<(), CliError> {
    let opts = parse_opts(args, &["bank", "space"], &["json"])?;
    if opts.positionals.is_empty() {
        return Err(CliError::new("用法：zheye ask <question>"));
    }
    let question = opts.positionals.join(" ");
    let config = config_dir()?;
    let result = run_ask(&config, &question, opts.value("bank"), opts.value("space")).await?;
    if opts.flag("json") {
        print_json(&result)?;
    } else {
        print_ask_text(&result);
    }
    Ok(())
}

fn print_help() {
    println!(
        "zheye {VERSION} — 折页 CLI / MCP\n\n用法：\n  zheye mcp                                    stdio MCP 服务器\n  zheye list [--space ID] [--json]\n  zheye search <query> [--space ID] [--limit N] [--json]\n  zheye read <path> [--space ID] [--json]\n  zheye write <path> (--content TEXT | --stdin) [--append] [--expected-hash HASH] [--space ID] [--json]\n  zheye ask <question> [--bank ID] [--space ID] [--json]\n\nmacOS 版在桌面应用运行时连接编辑器，关闭后直接读写文件。Windows 版使用文件模式。"
    );
}

// ---------------------------------------------------------------------------
// MCP stdio server
// ---------------------------------------------------------------------------

fn mcp_tools() -> Value {
    json!([
        {
            "name": "list_tree",
            "description": "List Markdown pages and folders in a 折页 space.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "spaceId": { "type": "string", "description": "Space id; defaults to the active space" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "search_pages",
            "description": "Full-text search pages in a 折页 space.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "spaceId": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "required": ["query"],
                "additionalProperties": false
            }
        },
        {
            "name": "read_page",
            "description": "Read a Markdown page. When the desktop app is open, returns unsaved editor content and its live hash.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "spaceId": { "type": "string" }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        },
        {
            "name": "outline",
            "description": "Extract headings (level/text/pos) from a Markdown page.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "spaceId": { "type": "string" }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        },
        {
            "name": "write_page",
            "description": "Write or append to a Markdown page. Pass expectedHash (from read_page) to avoid overwriting concurrent external changes; open pages are updated in the editor as one undoable transaction.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "content": { "type": "string" },
                    "mode": { "type": "string", "enum": ["overwrite", "append"], "default": "overwrite" },
                    "expectedHash": { "type": "string" },
                    "spaceId": { "type": "string" }
                },
                "required": ["path", "content"],
                "additionalProperties": false
            }
        },
        {
            "name": "ask",
            "description": "Ask the space's memory bank using the server-side LLM (requires a logged-in memory PAT).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "question": { "type": "string" },
                    "bankId": { "type": "string" },
                    "spaceId": { "type": "string" }
                },
                "required": ["question"],
                "additionalProperties": false
            }
        }
    ])
}

fn mcp_tool_result(text: String, is_error: bool) -> Value {
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error,
    })
}

async fn handle_tool_call(config: &Path, params: &Value) -> Value {
    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let outcome: Result<Value, CliError> = match name {
        "list_tree" => call_agent(config, "listTree", arguments).await,
        "search_pages" => call_agent(config, "search", arguments).await,
        "read_page" => call_agent(config, "readPage", arguments).await,
        "outline" => call_agent(config, "outline", arguments).await,
        "write_page" => call_agent(config, "writePage", arguments).await,
        "ask" => {
            let Some(question) = arguments
                .get("question")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
            else {
                return mcp_tool_result("缺少参数 question".to_string(), true);
            };
            run_ask(
                config,
                question,
                arguments.get("bankId").and_then(Value::as_str),
                arguments.get("spaceId").and_then(Value::as_str),
            )
            .await
        }
        other => Err(CliError::new(format!("未知工具：{other}"))),
    };
    match outcome {
        Ok(value) => {
            let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string());
            mcp_tool_result(text, false)
        }
        Err(err) => mcp_tool_result(err.message, true),
    }
}

async fn run_mcp() -> Result<(), CliError> {
    let config = config_dir()?;
    let stdin = tokio::io::stdin();
    let mut reader = BufReader::new(stdin);
    let mut stdout = tokio::io::stdout();
    let mut line = String::new();
    loop {
        line.clear();
        let read = reader
            .read_line(&mut line)
            .await
            .map_err(|err| CliError::new(err.to_string()))?;
        if read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(_) => {
                let response =
                    RpcResponse::err(Value::Null, agent_ipc::ERR_PARSE, "Parse error", None);
                let _ = write_mcp_line(&mut stdout, &response).await;
                continue;
            }
        };
        let Some(id) = request.get("id").cloned() else {
            // Notification (e.g. notifications/initialized): no response.
            continue;
        };
        let method = request.get("method").and_then(Value::as_str).unwrap_or("");
        let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
        let response = match method {
            "initialize" => {
                let protocol = params
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .unwrap_or("2025-06-18");
                RpcResponse::ok(
                    id,
                    json!({
                        "protocolVersion": protocol,
                        "capabilities": { "tools": { "listChanged": false } },
                        "serverInfo": { "name": "zheye", "version": VERSION },
                    }),
                )
            }
            "ping" => RpcResponse::ok(id, json!({})),
            "tools/list" => RpcResponse::ok(id, json!({ "tools": mcp_tools() })),
            "tools/call" => RpcResponse::ok(id, handle_tool_call(&config, &params).await),
            other => RpcResponse::err(
                id,
                agent_ipc::ERR_METHOD_NOT_FOUND,
                format!("Method not found: {other}"),
                None,
            ),
        };
        write_mcp_line(&mut stdout, &response).await?;
    }
    Ok(())
}

async fn write_mcp_line(
    stdout: &mut tokio::io::Stdout,
    response: &RpcResponse,
) -> Result<(), CliError> {
    let mut text = serde_json::to_string(response).map_err(|err| CliError::new(err.to_string()))?;
    text.push('\n');
    stdout
        .write_all(text.as_bytes())
        .await
        .map_err(|err| CliError::new(err.to_string()))?;
    stdout
        .flush()
        .await
        .map_err(|err| CliError::new(err.to_string()))?;
    Ok(())
}

async fn run(args: Vec<String>) -> Result<(), CliError> {
    let Some(command) = args.first().map(String::as_str) else {
        print_help();
        return Ok(());
    };
    let rest = &args[1..];
    match command {
        "mcp" => run_mcp().await,
        "help" | "--help" | "-h" => {
            print_help();
            Ok(())
        }
        "list" => cmd_list(rest).await,
        "search" => cmd_search(rest).await,
        "read" => cmd_read(rest).await,
        "write" => cmd_write(rest).await,
        "ask" => cmd_ask(rest).await,
        other => Err(CliError::new(format!(
            "未知命令：{other}\n运行 zheye --help 查看用法"
        ))),
    }
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(err) = run(args).await {
        eprintln!("{}", err.message);
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use zheye_core::space::{self, SpaceEntry, SpaceRegistry};

    fn setup_home() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().to_path_buf();
        let root = home.join("Space");
        fs::create_dir_all(root.join(".tome")).unwrap();
        fs::write(root.join("A.md"), "# Alpha\n\nhello world\n").unwrap();
        let registry = SpaceRegistry {
            version: 1,
            active_space_id: Some("sp_test".into()),
            spaces: vec![SpaceEntry {
                id: "sp_test".into(),
                path: root.to_string_lossy().to_string(),
                name: "Test".into(),
                icon: None,
                color: None,
                theme: None,
                layout: None,
                order: Vec::new(),
                created_at_ms: 1,
            }],
        };
        space::save_registry(&home, &registry).unwrap();
        (dir, home, root)
    }

    #[test]
    fn local_fallback_lists_searches_reads_and_writes_with_conflicts() {
        let (_dir, home, root) = setup_home();
        let tree = local_call(&home, "listTree", &json!({})).unwrap();
        assert_eq!(tree.as_array().unwrap().len(), 1);
        let search = local_call(&home, "search", &json!({"query": "hello"})).unwrap();
        assert_eq!(search.as_array().unwrap().len(), 1);
        let read = local_call(&home, "readPage", &json!({"path": "A.md"})).unwrap();
        let hash = read["hash"].as_str().unwrap().to_string();
        assert!(read["documentId"].as_str().unwrap().starts_with("tome-"));
        assert!(read["content"].as_str().unwrap().contains("hello world"));
        let outline = local_call(&home, "outline", &json!({"path": "A.md"})).unwrap();
        assert_eq!(outline[0]["text"], "Alpha");

        // Write with matching expectedHash succeeds and updates the hash.
        let written = local_call(
            &home,
            "writePage",
            &json!({"path": "A.md", "content": "# Alpha\n\nchanged\n", "expectedHash": hash}),
        )
        .unwrap();
        assert_ne!(written["hash"].as_str().unwrap(), hash);
        assert_eq!(
            fs::read_to_string(root.join("A.md")).unwrap(),
            "# Alpha\n\nchanged\n"
        );

        // Stale expectedHash conflicts and leaves the file untouched.
        let conflict = local_call(
            &home,
            "writePage",
            &json!({"path": "A.md", "content": "lost", "expectedHash": hash}),
        )
        .unwrap_err();
        assert_eq!(conflict.code, agent_ipc::ERR_CONFLICT);
        assert_eq!(
            fs::read_to_string(root.join("A.md")).unwrap(),
            "# Alpha\n\nchanged\n"
        );

        // Append preserves existing content.
        let current = local_call(&home, "readPage", &json!({"path": "A.md"})).unwrap();
        let current_hash = current["hash"].as_str().unwrap().to_string();
        local_call(
            &home,
            "writePage",
            &json!({"path": "A.md", "mode": "append", "content": "more", "expectedHash": current_hash}),
        )
        .unwrap();
        let content = fs::read_to_string(root.join("A.md")).unwrap();
        assert!(content.contains("changed"));
        assert!(content.contains("more"));

        // Path traversal and non-page writes are rejected.
        let bad = local_call(
            &home,
            "writePage",
            &json!({"path": "../x.md", "content": "x"}),
        )
        .unwrap_err();
        assert_eq!(bad.code, agent_ipc::ERR_INVALID_PATH);
        let non_md = local_call(
            &home,
            "writePage",
            &json!({"path": "x.txt", "content": "x"}),
        )
        .unwrap_err();
        assert_eq!(non_md.code, agent_ipc::ERR_INVALID_PATH);
    }
}
