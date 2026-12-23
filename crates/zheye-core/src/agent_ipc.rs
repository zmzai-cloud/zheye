//! Agent IPC protocol shared by the desktop app (`~/.tome/ipc.sock` server) and
//! the `tome` CLI / MCP binary (client). Requests are single-line JSON-RPC 2.0
//! objects carrying a per-launch `token` in addition to the method/params.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Result, ZheyeError};
use crate::space::{SpaceEntry, SpaceRegistry};
use crate::util::{atomic_write, is_markdown_name, now_ms};
use crate::vault;

pub const PROTOCOL_VERSION: u32 = 1;

pub const ERR_PARSE: i32 = -32700;
pub const ERR_INVALID_REQUEST: i32 = -32600;
pub const ERR_METHOD_NOT_FOUND: i32 = -32601;
pub const ERR_INVALID_PARAMS: i32 = -32602;
pub const ERR_UNAUTHORIZED: i32 = -32001;
pub const ERR_UNAUTHENTICATED: i32 = -32002;
pub const ERR_CONFLICT: i32 = -32010;
pub const ERR_NOT_FOUND: i32 = -32011;
pub const ERR_INVALID_PATH: i32 = -32012;
pub const ERR_VALIDATION: i32 = -32013;
pub const ERR_INTERNAL: i32 = -32015;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RpcRequest {
    #[serde(default)]
    pub jsonrpc: Option<String>,
    #[serde(default)]
    pub id: Option<Value>,
    #[serde(default)]
    pub token: Option<String>,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RpcErrorBody {
    pub code: i32,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RpcResponse {
    pub jsonrpc: String,
    pub id: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcErrorBody>,
}

impl RpcResponse {
    pub fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: Value, code: i32, message: impl Into<String>, data: Option<Value>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: None,
            error: Some(RpcErrorBody {
                code,
                message: message.into(),
                data,
            }),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentIpcMeta {
    pub version: u32,
    pub addr: String,
    pub token: String,
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub active_space_id: Option<String>,
    #[serde(default)]
    pub started_at_ms: u64,
}

pub fn ipc_socket_path(config_dir: &Path) -> PathBuf {
    config_dir.join("ipc.sock")
}

pub fn ipc_meta_path(config_dir: &Path) -> PathBuf {
    config_dir.join("agent-ipc.json")
}

pub fn generate_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

#[cfg(unix)]
pub fn set_private_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
pub fn set_private_permissions(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

pub fn write_meta(config_dir: &Path, meta: &AgentIpcMeta) -> Result<()> {
    let path = ipc_meta_path(config_dir);
    atomic_write(&path, &serde_json::to_vec_pretty(meta)?)?;
    set_private_permissions(&path)?;
    Ok(())
}

pub fn read_meta(config_dir: &Path) -> Result<Option<AgentIpcMeta>> {
    let path = ipc_meta_path(config_dir);
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&path)?;
    let meta: AgentIpcMeta = serde_json::from_slice(&bytes)?;
    Ok(Some(meta))
}

pub fn remove_meta(config_dir: &Path) {
    let _ = fs::remove_file(ipc_meta_path(config_dir));
}

/// Resolve a space by explicit id, otherwise the registry's active/first space.
pub fn resolve_space<'a>(
    registry: &'a SpaceRegistry,
    space_id: Option<&str>,
) -> Result<&'a SpaceEntry> {
    if let Some(id) = space_id.map(str::trim).filter(|value| !value.is_empty()) {
        return registry
            .spaces
            .iter()
            .find(|space| space.id == id)
            .ok_or_else(|| ZheyeError::NotFound(format!("space {id}")));
    }
    if let Some(active) = registry.active_space_id.as_deref() {
        if let Some(found) = registry.spaces.iter().find(|space| space.id == active) {
            return Ok(found);
        }
    }
    registry
        .spaces
        .first()
        .ok_or_else(|| ZheyeError::NotFound("还没有已注册的 Space".to_string()))
}

/// Validate an agent-supplied page path: normalized inside the space and a
/// Markdown page (never `.tome`, `assets`, hidden or traversal paths).
pub fn validate_page_path(path: &str) -> Result<String> {
    let normalized = vault::normalize_rel(path)?;
    if !is_markdown_name(&normalized) {
        return Err(ZheyeError::InvalidPath(
            "只能访问 Markdown 页面路径".to_string(),
        ));
    }
    Ok(normalized)
}

/// Extract ATX headings with byte offsets for the `outline` method.
pub fn outline_markdown(content: &str) -> Vec<Value> {
    let stripped = vault::strip_frontmatter(content);
    let prefix_bytes = content.len().saturating_sub(stripped.len());
    let mut out = Vec::new();
    let mut offset = prefix_bytes;
    let mut in_fence = false;
    for line in stripped.split_inclusive('\n') {
        let trimmed = line.trim_start().trim_end_matches(['\r', '\n']);
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
        } else if !in_fence {
            let hashes = trimmed.chars().take_while(|ch| *ch == '#').count();
            if (1..=6).contains(&hashes) {
                let rest = &trimmed[hashes..];
                if rest.starts_with(' ') || rest.starts_with('\t') {
                    let text = rest.trim().trim_end_matches('#').trim();
                    if !text.is_empty() {
                        out.push(serde_json::json!({
                            "level": hashes,
                            "text": text,
                            "pos": offset,
                        }));
                    }
                }
            }
        }
        offset += line.len();
    }
    out
}

pub fn write_marker(bytes: &[u8]) -> std::io::Result<()> {
    let mut stdout = std::io::stdout().lock();
    stdout.write_all(bytes)?;
    stdout.flush()
}

pub fn now() -> u64 {
    now_ms()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn metadata_is_0600_and_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_meta(dir.path()).unwrap().is_none());
        let meta = AgentIpcMeta {
            version: PROTOCOL_VERSION,
            addr: ipc_socket_path(dir.path()).to_string_lossy().to_string(),
            token: generate_token(),
            pid: Some(123),
            active_space_id: Some("sp_1".into()),
            started_at_ms: now_ms(),
        };
        assert_eq!(meta.token.len(), 64);
        write_meta(dir.path(), &meta).unwrap();
        let loaded = read_meta(dir.path()).unwrap().unwrap();
        assert_eq!(loaded.token, meta.token);
        assert_eq!(loaded.active_space_id.as_deref(), Some("sp_1"));
        let mode = fs::metadata(ipc_meta_path(dir.path()))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
        remove_meta(dir.path());
        assert!(read_meta(dir.path()).unwrap().is_none());
    }

    #[test]
    fn validates_page_paths_and_outline() {
        assert_eq!(validate_page_path("Notes/A.md").unwrap(), "Notes/A.md");
        assert!(validate_page_path("../escape.md").is_err());
        assert!(validate_page_path(".tome/x.md").is_err());
        assert!(validate_page_path("assets/x.md").is_err());
        assert!(validate_page_path("Notes/A.txt").is_err());
        let content =
            "---\ntitle: x\n---\n# 一级\n\ntext\n\n```\n# not heading\n```\n## 二级\n### 三级\n";
        let outline = outline_markdown(content);
        assert_eq!(outline.len(), 3);
        assert_eq!(outline[0]["level"], 1);
        assert_eq!(outline[0]["text"], "一级");
        assert_eq!(outline[1]["text"], "二级");
        assert_eq!(outline[2]["level"], 3);
        assert!(outline[0]["pos"].as_u64().unwrap() > 0);
    }

    #[test]
    fn resolves_active_and_explicit_spaces() {
        let registry = SpaceRegistry {
            version: 1,
            active_space_id: Some("sp_b".into()),
            spaces: vec![
                SpaceEntry {
                    id: "sp_a".into(),
                    path: "/tmp/a".into(),
                    name: "A".into(),
                    icon: None,
                    color: None,
                    theme: None,
                    layout: None,
                    order: Vec::new(),
                    created_at_ms: 1,
                },
                SpaceEntry {
                    id: "sp_b".into(),
                    path: "/tmp/b".into(),
                    name: "B".into(),
                    icon: None,
                    color: None,
                    theme: None,
                    layout: None,
                    order: Vec::new(),
                    created_at_ms: 1,
                },
            ],
        };
        assert_eq!(resolve_space(&registry, None).unwrap().id, "sp_b");
        assert_eq!(resolve_space(&registry, Some("sp_a")).unwrap().id, "sp_a");
        assert!(resolve_space(&registry, Some("missing")).is_err());
        let empty = SpaceRegistry::default();
        assert!(resolve_space(&empty, None).is_err());
    }
}
