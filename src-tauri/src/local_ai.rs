//! Local ZMZAI Code bridge.
//!
//! 折页 can answer questions and run writing actions through the locally
//! installed ZMZAI Code app's DSH CLI instead of depending on the remote
//! memory service. The bridge is intentionally CLI based: it reuses the
//! installed app's model account configuration and stored credentials, and
//! talks to the headless profile through its NDJSON event stream.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::SystemTime;

use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use zheye_core::vault::{self, TreeNode};

use crate::AskHistoryArg;

const CREDENTIALS_PATCH: &str = "- id: credentials\n  disabled: false\n- id: authorization\n  disabled: false\n- id: deepseek-account\n  disabled: false\n";
const MAX_LOCAL_SOURCES: usize = 6;
const MAX_EXCERPT_CHARS: usize = 700;
const MAX_CONTEXT_CHARS: usize = 8000;

pub const MAX_ORGANIZE_SOURCES: usize = 12;
const MAX_ORGANIZE_PAGE_CHARS: usize = 12_000;
const MAX_ORGANIZE_CONTEXT_CHARS: usize = 48_000;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiStatus {
    pub available: bool,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAskSource {
    pub index: usize,
    pub bank_id: String,
    pub bank_name: String,
    pub title: String,
    pub text: String,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub score: Option<f64>,
    pub link: String,
    pub document_id: Option<String>,
    pub path: String,
}

#[derive(Clone, Debug)]
struct LocalAiConfig {
    launcher: PathBuf,
    bin: PathBuf,
    dsh_home: PathBuf,
    model_patch: PathBuf,
    credentials_patch: PathBuf,
    provider: Option<String>,
    model: Option<String>,
}

fn env_path(key: &str) -> Option<PathBuf> {
    env::var_os(key)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn home_dir() -> Option<PathBuf> {
    env_path("HOME").or_else(|| env_path("USERPROFILE"))
}

fn resolve_app_paths(root: &Path) -> Option<(PathBuf, PathBuf)> {
    if cfg!(windows) {
        return Some((
            root.join("ZMZAI Code.exe"),
            root.join("resources/app/node_modules/@deepseek-ai/dsh/lib/bin.js"),
        ));
    }
    let resources = if root.ends_with("Contents/Resources/app") {
        root.to_path_buf()
    } else {
        root.join("Contents/Resources/app")
    };
    let contents = resources.parent()?.parent()?;
    let launcher = contents.join("MacOS/ZMZAI Code");
    let bin = resources.join("node_modules/@deepseek-ai/dsh/lib/bin.js");
    Some((launcher, bin))
}

fn find_code_app() -> Option<(PathBuf, PathBuf)> {
    if let (Some(launcher), Some(bin)) = (
        env_path("TOME_LOCAL_AI_LAUNCHER"),
        env_path("TOME_LOCAL_AI_BIN"),
    ) {
        return Some((launcher, bin));
    }
    if let Some(root) = env_path("ZMZAI_CODE_APP").or_else(|| env_path("TOME_ZMZAI_CODE_APP")) {
        if let Some((launcher, bin)) = resolve_app_paths(&root) {
            if launcher.is_file() && bin.is_file() {
                return Some((launcher, bin));
            }
        }
    }
    let mut candidates = vec![PathBuf::from("/Applications/ZMZAI Code.app")];
    if let Some(home) = home_dir() {
        candidates.push(home.join("Applications/ZMZAI Code.app"));
    }
    if cfg!(windows) {
        if let Some(dir) = env_path("LOCALAPPDATA") {
            candidates.push(dir.join("Programs/ZMZAI Code"));
        }
        if let Some(dir) = env_path("ProgramFiles") {
            candidates.push(dir.join("ZMZAI Code"));
        }
    }
    for candidate in candidates {
        if let Some((launcher, bin)) = resolve_app_paths(&candidate) {
            if launcher.is_file() && bin.is_file() {
                return Some((launcher, bin));
            }
        }
    }
    if let Some(install_dir) = env_path("DSH_INSTALL_DIR") {
        let bin = install_dir.join("lib/bin.js");
        if let Some(launcher) = env_path("DSH_NODE_EXECUTABLE") {
            if launcher.is_file() && bin.is_file() {
                return Some((launcher, bin));
            }
        }
    }
    None
}

fn find_dsh_home() -> Option<PathBuf> {
    if let Some(home) = env_path("TOME_DSH_HOME") {
        return Some(home);
    }
    if let Some(home) = home_dir() {
        let app_home = env_path("APPDATA")
            .unwrap_or_else(|| home.join("Library/Application Support"))
            .join("zmzai-dsh");
        if app_home.join(".credentials.yaml").is_file() || app_home.join("model-accounts").is_dir()
        {
            return Some(app_home);
        }
    }
    if let Some(home) = env_path("DSH_HOME") {
        return Some(home);
    }
    let home = home_dir()?;
    let legacy = home.join(".dsh");
    if legacy.is_dir() {
        return Some(legacy);
    }
    None
}

fn find_model_patch(dsh_home: &Path) -> Option<PathBuf> {
    if let Some(path) = env_path("TOME_MODEL_PATCH") {
        if path.is_file() {
            return Some(path);
        }
    }
    let accounts = dsh_home.join("model-accounts");
    let mut candidates: Vec<(SystemTime, PathBuf)> = Vec::new();
    if let Ok(entries) = fs::read_dir(&accounts) {
        for entry in entries.flatten() {
            let patch = entry.path().join("cordis.patch.yml");
            if !patch.is_file() {
                continue;
            }
            let modified = patch
                .metadata()
                .and_then(|meta| meta.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            candidates.push((modified, patch));
        }
    }
    candidates.sort_by(|left, right| right.0.cmp(&left.0));
    for (_, patch) in candidates {
        if let Ok(text) = fs::read_to_string(&patch) {
            if text.contains("llm-pi-ai") {
                return Some(patch);
            }
        }
    }
    let root_patch = dsh_home.join("cordis.patch.yml");
    if root_patch.is_file() {
        if let Ok(text) = fs::read_to_string(&root_patch) {
            if text.contains("llm-pi-ai") {
                return Some(root_patch);
            }
        }
    }
    None
}

fn find_key_value(text: &str, key: &str) -> Option<String> {
    let mut from = 0usize;
    while let Some(relative) = text[from..].find(key) {
        let idx = from + relative;
        from = idx + key.len().max(1);
        if idx > 0 {
            if let Some(previous) = text[..idx].chars().next_back() {
                if previous.is_alphanumeric() || previous == '_' {
                    continue;
                }
            }
        }
        let after = &text[idx + key.len()..];
        if after
            .chars()
            .next()
            .is_some_and(|ch| ch.is_alphanumeric() || ch == '_')
        {
            continue;
        }
        let mut rest = after.trim_start();
        if let Some(stripped) = rest.strip_prefix('"') {
            rest = stripped.trim_start();
        }
        let Some(rest) = rest.strip_prefix(':') else {
            continue;
        };
        let value = rest.trim_start();
        let parsed = if let Some(quoted) = value.strip_prefix('"') {
            quoted.split('"').next().map(str::to_string)
        } else {
            let end = value
                .find(|ch: char| ch.is_whitespace() || matches!(ch, ',' | '}' | ']' | '#'))
                .unwrap_or(value.len());
            Some(value[..end].to_string())
        };
        let parsed = parsed.unwrap_or_default();
        let parsed = parsed.trim().trim_matches(',').trim();
        if !parsed.is_empty() && parsed != "null" && parsed != "~" {
            return Some(parsed.to_string());
        }
    }
    None
}

fn local_ai_disabled() -> bool {
    matches!(
        env::var("TOME_LOCAL_AI")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "0" | "off" | "false" | "remote" | "disabled"
    )
}

fn resolve(config_dir: &Path) -> Result<LocalAiConfig, String> {
    if local_ai_disabled() {
        return Err("本地 ZMZAI Code 已在环境变量中关闭".to_string());
    }
    let (launcher, bin) =
        find_code_app().ok_or_else(|| "未找到本地 ZMZAI Code 应用".to_string())?;
    let dsh_home = find_dsh_home().ok_or_else(|| "未找到本地 ZMZAI Code 数据目录".to_string())?;
    if !dsh_home.join(".credentials.yaml").is_file() {
        return Err("本地 ZMZAI Code 尚未保存登录凭据".to_string());
    }
    let model_patch = find_model_patch(&dsh_home)
        .ok_or_else(|| "本地 ZMZAI Code 尚未配置可用模型".to_string())?;
    let patch_text = fs::read_to_string(&model_patch).unwrap_or_default();
    if !patch_text.contains("llm-pi-ai") {
        return Err("本地 ZMZAI Code 的模型配置不可用".to_string());
    }
    let provider = find_key_value(&patch_text, "provider");
    let model = find_key_value(&patch_text, "model");
    if model.as_deref().unwrap_or_default().trim().is_empty() {
        return Err("本地 ZMZAI Code 尚未选择模型".into());
    }
    Ok(LocalAiConfig {
        launcher,
        bin,
        dsh_home,
        model_patch,
        credentials_patch: config_dir.join("local-ai-headless.patch.yml"),
        provider,
        model,
    })
}

pub fn status(config_dir: &Path) -> LocalAiStatus {
    match resolve(config_dir) {
        Ok(config) => LocalAiStatus {
            available: true,
            provider: config.provider,
            model: config.model,
            reason: None,
        },
        Err(reason) => LocalAiStatus {
            available: false,
            provider: None,
            model: None,
            reason: Some(reason),
        },
    }
}

pub fn is_available(config_dir: &Path) -> bool {
    resolve(config_dir).is_ok()
}

fn write_credentials_patch(config: &LocalAiConfig) -> Result<(), String> {
    fs::write(&config.credentials_patch, CREDENTIALS_PATCH)
        .map_err(|err| format!("无法写入本地 AI 启动补丁: {err}"))
}

// CLI diagnostics may include provider responses, headers or configuration.
fn generation_error(detail: &str) -> &'static str {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("401") || lower.contains("403") || lower.contains("unauthorized") {
        "模型授权失败，请在 ZMZAI Code 中检查模型账号"
    } else if lower.contains("429") {
        "模型请求过于频繁，请稍后重试"
    } else if lower.contains("timeout") || lower.contains("timed out") {
        "模型响应超时，请检查网络后重试"
    } else {
        "本地生成失败，请在 ZMZAI Code 中确认模型可用后重试"
    }
}

/// Run one headless task through the local ZMZAI Code CLI. Text events are
/// passed to `on_text` as they are committed; the final answer is returned.
pub async fn run_headless<F>(
    config_dir: &Path,
    task: &str,
    mut on_text: F,
) -> Result<String, String>
where
    F: FnMut(&str),
{
    let config = resolve(config_dir)?;
    write_credentials_patch(&config)?;
    let work_dir = config_dir.join("local-ai-work");
    fs::create_dir_all(&work_dir).map_err(|err| format!("无法创建本地 AI 工作目录: {err}"))?;

    let mut command = Command::new(&config.launcher);
    command
        .arg(&config.bin)
        .arg("--profile")
        .arg("headless")
        .arg("--patch")
        .arg(&config.credentials_patch)
        .arg("--patch")
        .arg(&config.model_patch)
        .arg("--json")
        .current_dir(&work_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env("ELECTRON_RUN_AS_NODE", "1")
        .env("DSH_HOME", &config.dsh_home)
        .env("DSH_TELEMETRY_DISABLED", "1")
        .env_remove("DSH_PROFILE")
        .env_remove("DSH_PROFILE_DIR")
        .env_remove("DSH_SESSION_ID")
        .env_remove("DSH_WEB_URL");
    let mut child = command
        .spawn()
        .map_err(|err| format!("无法启动本地 ZMZAI Code: {err}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "本地 ZMZAI Code 标准输入不可用".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "本地 ZMZAI Code 标准输出不可用".to_string())?;
    let stderr = child.stderr.take();
    let stderr_handle = stderr.map(|stderr| {
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr);
            let mut text = String::new();
            let _ = reader.read_to_string(&mut text).await;
            text
        })
    });

    let write_result = async {
        stdin.write_all(task.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.shutdown().await
    }
    .await;
    if let Err(err) = write_result {
        let _ = child.kill().await;
        return Err(format!("无法发送本地 AI 请求: {err}"));
    }

    let mut lines = BufReader::new(stdout).lines();
    let mut emitted_any = false;
    let mut final_text = String::new();
    let mut error_event: Option<String> = None;
    while let Some(line) = lines
        .next_line()
        .await
        .map_err(|err| format!("读取本地 ZMZAI Code 输出失败: {err}"))?
    {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(text) = value.get("text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        emitted_any = true;
                        on_text(text);
                    }
                }
            }
            Some("final") => {
                if let Some(text) = value.get("text").and_then(Value::as_str) {
                    final_text = text.to_string();
                }
            }
            Some("error") => {
                let message = value
                    .get("message")
                    .and_then(Value::as_str)
                    .or_else(|| value.get("code").and_then(Value::as_str))
                    .unwrap_or("本地 ZMZAI Code 生成失败");
                error_event = Some(generation_error(message).to_string());
            }
            _ => {}
        }
    }
    let exit = child
        .wait()
        .await
        .map_err(|err| format!("等待本地 ZMZAI Code 退出失败: {err}"))?;
    let stderr_text = match stderr_handle {
        Some(handle) => handle.await.unwrap_or_default(),
        None => String::new(),
    };
    if let Some(message) = error_event {
        return Err(message);
    }
    if !emitted_any && !final_text.trim().is_empty() {
        emitted_any = true;
        on_text(&final_text);
    }
    if !emitted_any {
        let suffix = if exit.success() {
            String::new()
        } else {
            format!("（退出码 {}）", exit.code().unwrap_or(-1))
        };
        return Err(format!("{}{}", generation_error(&stderr_text), suffix));
    }
    if !exit.success() {
        return Err(format!(
            "本地 ZMZAI Code 提前退出（退出码 {}）",
            exit.code().unwrap_or(-1)
        ));
    }
    Ok(final_text)
}

fn collect_page_paths(nodes: &[TreeNode], out: &mut Vec<String>) {
    for node in nodes {
        if node.kind == "page" {
            out.push(node.path.clone());
        }
        if !node.children.is_empty() {
            collect_page_paths(&node.children, out);
        }
    }
}

fn query_terms(query: &str) -> Vec<String> {
    let lower = query.to_lowercase();
    let mut terms: Vec<String> = Vec::new();
    for segment in lower.split(|ch: char| !ch.is_alphanumeric()) {
        let chars: Vec<char> = segment.chars().collect();
        if chars.len() < 2 {
            continue;
        }
        let has_cjk = chars
            .iter()
            .any(|ch| matches!(*ch as u32, 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff));
        if has_cjk {
            if chars.len() <= 8 {
                let whole: String = chars.iter().collect();
                if !terms.contains(&whole) {
                    terms.push(whole);
                }
            }
            for window in chars.windows(2) {
                let term: String = window.iter().collect();
                if !terms.contains(&term) {
                    terms.push(term);
                }
                if terms.len() >= 16 {
                    break;
                }
            }
        } else if !terms.contains(&segment.to_string()) {
            terms.push(segment.to_string());
        }
        if terms.len() >= 16 {
            break;
        }
    }
    terms
}

fn find_char(chars: &[char], from: usize, needle: char) -> Option<usize> {
    (from..chars.len()).find(|index| chars[*index] == needle)
}

fn find_double(chars: &[char], from: usize, needle: char) -> Option<usize> {
    let mut index = from;
    while index + 1 < chars.len() {
        if chars[index] == needle && chars[index + 1] == needle {
            return Some(index);
        }
        index += 1;
    }
    None
}

fn clean_inline(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::new();
    let mut index = 0usize;
    while index < chars.len() {
        if chars[index] == '!' && index + 1 < chars.len() && chars[index + 1] == '[' {
            if let Some(close) = find_char(&chars, index + 2, ']') {
                if close + 1 < chars.len() && chars[close + 1] == '(' {
                    if let Some(end) = find_char(&chars, close + 2, ')') {
                        out.extend(chars[index + 2..close].iter());
                        index = end + 1;
                        continue;
                    }
                }
            }
        }
        if chars[index] == '[' {
            if index + 1 < chars.len() && chars[index + 1] == '[' {
                if let Some(close) = find_double(&chars, index + 2, ']') {
                    let inner = &chars[index + 2..close];
                    if let Some(bar) = inner.iter().position(|ch| *ch == '|') {
                        out.extend(inner[bar + 1..].iter());
                    } else {
                        out.extend(inner.iter());
                    }
                    index = close + 2;
                    continue;
                }
            }
            if let Some(close) = find_char(&chars, index + 1, ']') {
                if close + 1 < chars.len() && chars[close + 1] == '(' {
                    if let Some(end) = find_char(&chars, close + 2, ')') {
                        out.extend(chars[index + 1..close].iter());
                        index = end + 1;
                        continue;
                    }
                }
            }
        }
        if matches!(chars[index], '*' | '_' | '`' | '~') {
            index += 1;
            continue;
        }
        out.push(chars[index]);
        index += 1;
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn excerpt_from_content(content: &str, terms: &[String], max_chars: usize) -> String {
    let body = vault::strip_frontmatter(content);
    let mut plain = String::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("```")
            || trimmed.starts_with("<!--")
            || trimmed.starts_with('|')
        {
            continue;
        }
        let mut stripped = trimmed;
        loop {
            let next = stripped
                .strip_prefix('#')
                .or_else(|| stripped.strip_prefix('>'))
                .or_else(|| stripped.strip_prefix("- "))
                .or_else(|| stripped.strip_prefix("* "))
                .or_else(|| stripped.strip_prefix("+ "));
            if let Some(next) = next {
                stripped = next.trim_start();
            } else {
                break;
            }
        }
        let cleaned = clean_inline(stripped);
        if !cleaned.is_empty() {
            plain.push_str(&cleaned);
            plain.push(' ');
        }
    }
    let plain = plain.trim();
    if plain.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = plain.chars().collect();
    let lower_chars: Vec<char> = plain.to_lowercase().chars().collect();
    let lower: String = lower_chars.iter().collect();
    let match_char = terms
        .iter()
        .filter_map(|term| lower.find(term))
        .min()
        .map(|byte_idx| lower[..byte_idx].chars().count());
    let start = match_char
        .map(|idx| idx.saturating_sub(180))
        .unwrap_or(0)
        .min(chars.len());
    let end = (start + max_chars).min(chars.len());
    let mut excerpt: String = chars[start..end].iter().collect();
    if start > 0 {
        excerpt.insert(0, '…');
    }
    if end < chars.len() {
        excerpt.push('…');
    }
    excerpt
}

pub fn gather_local_sources(
    root: &Path,
    space_id: &str,
    space_name: &str,
    query: &str,
) -> Vec<LocalAskSource> {
    let terms = query_terms(query);
    let mut paths = Vec::new();
    if let Ok(tree) = vault::list_tree(root) {
        collect_page_paths(&tree, &mut paths);
    }
    let document_ids = zheye_core::pages::page_document_ids(root, space_id).unwrap_or_default();
    struct Candidate {
        path: String,
        title: String,
        excerpt: String,
        score: f64,
        modified_ms: u64,
    }
    let mut candidates = Vec::new();
    for path in paths {
        if path.ends_with(".db.md") {
            continue;
        }
        let Ok(page) = vault::read_page(root, &path) else {
            continue;
        };
        let title = vault::page_title(&page.content);
        let title_lower = title.to_lowercase();
        let path_lower = path.to_lowercase();
        let content_lower = page.content.to_lowercase();
        let mut score = 0.0f64;
        for term in &terms {
            if title_lower.contains(term) {
                score += 8.0;
            }
            if path_lower.contains(term) {
                score += 3.0;
            }
            score += content_lower.matches(term).count().min(3) as f64;
        }
        let excerpt = excerpt_from_content(&page.content, &terms, MAX_EXCERPT_CHARS);
        if excerpt.is_empty() && score == 0.0 {
            continue;
        }
        candidates.push(Candidate {
            path,
            title,
            excerpt,
            score,
            modified_ms: page.modified_ms,
        });
    }
    candidates.sort_by(|left, right| {
        right
            .score
            .partial_cmp(&left.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| right.modified_ms.cmp(&left.modified_ms))
            .then_with(|| left.path.cmp(&right.path))
    });
    candidates.truncate(MAX_LOCAL_SOURCES);
    candidates
        .into_iter()
        .enumerate()
        .map(|(offset, candidate)| LocalAskSource {
            index: offset + 1,
            bank_id: "local".to_string(),
            bank_name: space_name.to_string(),
            title: candidate.title,
            text: candidate.excerpt,
            kind: Some("page".to_string()),
            score: Some((candidate.score * 100.0).round() / 100.0),
            link: format!("/local/{}", candidate.path),
            document_id: document_ids.get(&candidate.path).cloned(),
            path: candidate.path,
        })
        .collect()
}

pub fn build_ask_prompt(
    space_name: &str,
    query: &str,
    history: &[AskHistoryArg],
    sources: &[LocalAskSource],
) -> String {
    let mut prompt = String::new();
    prompt.push_str(
        "你是折页的本地知识问答助手。请只依据下面「资料」中来自用户当前空间页面的内容回答，不要编造资料之外的信息。\n\
         要求：\n\
         - 使用与用户问题相同的语言作答，表达简洁清晰。\n\
         - 在相关句末使用 [编号] 标注引用来源，可连续引用多个，例如 [1][2]。\n\
         - 资料不足以回答时请直接说明「这个空间里没有足够的信息」。\n\
         - 不要调用任何工具，不要修改文件，只输出最终回答。\n\n",
    );
    prompt.push_str(&format!("空间：{space_name}\n\n"));
    if sources.is_empty() {
        prompt.push_str("资料：（这个空间还没有可用的 Markdown 页面）\n\n");
    } else {
        prompt.push_str("资料：\n");
        let mut used = 0usize;
        for source in sources {
            let block = format!(
                "[{}] 《{}》（{}）\n{}\n\n",
                source.index, source.title, source.path, source.text
            );
            if used + block.chars().count() > MAX_CONTEXT_CHARS && used > 0 {
                break;
            }
            used += block.chars().count();
            prompt.push_str(&block);
        }
    }
    if !history.is_empty() {
        prompt.push_str("对话历史：\n");
        for turn in history.iter().rev().take(6).rev() {
            let role = if turn.role == "user" {
                "用户"
            } else {
                "助手"
            };
            let content: String = turn.content.chars().take(1600).collect();
            prompt.push_str(&format!("{role}：{content}\n"));
        }
        prompt.push('\n');
    }
    prompt.push_str(&format!("最新问题：{query}\n"));
    prompt
}

#[derive(Clone, Debug)]
pub struct OrganizeSource {
    pub path: String,
    pub title: String,
    pub content: String,
}

/// Cap one source page and the combined context so local CLI prompts stay
/// predictable even when the user selects large notes.
fn bounded_organize_sources(sources: &[OrganizeSource]) -> Vec<(usize, &OrganizeSource, String)> {
    let mut out = Vec::new();
    // Reserve space for every numbered source, even after several long pages.
    let sources = &sources[..sources.len().min(MAX_ORGANIZE_SOURCES)];
    let overhead: usize = sources
        .iter()
        .map(|s| s.title.chars().count() + s.path.chars().count() + 16)
        .sum();
    let mut remaining = MAX_ORGANIZE_CONTEXT_CHARS.saturating_sub(overhead);
    for (index, source) in sources.iter().enumerate() {
        let body = vault::strip_frontmatter(&source.content).trim();
        let limit = MAX_ORGANIZE_PAGE_CHARS.min(remaining / (sources.len() - index));
        let mut chars = body.chars();
        let mut text: String = chars.by_ref().take(limit).collect();
        if chars.next().is_some() {
            let marker = "\n…（本页内容已截断）";
            text = text
                .chars()
                .take(limit.saturating_sub(marker.chars().count()))
                .chain(marker.chars())
                .take(limit)
                .collect();
        }
        remaining -= text.chars().count();
        out.push((index + 1, source, text));
    }
    out
}

pub fn build_organize_prompt(
    space_name: &str,
    instruction: &str,
    sources: &[OrganizeSource],
    mode: &str,
) -> String {
    let mut prompt = String::new();
    prompt.push_str(
        "你是折页的本地知识整理助手。请只依据下面带编号的页面内容整理，不要编造资料之外的事实。\n\
         输出要求：\n\
         - 只输出最终 Markdown 文档，不要用代码围栏包住全文，不要解释过程，不要调用任何工具或修改文件。\n\
         - 第一行用一级标题 `# 标题` 写出文档标题，再按内容组织小标题、段落、列表或引用。\n\
         - 在相关句末使用 [编号] 标注出处，编号对应下方「资料」，可连续引用如 [1][2]。\n\
         - 资料不足、缺失或互相矛盾时请直接说明，不要自行补全。\n",
    );
    if mode == "html" {
        prompt.push_str("\n- 这份文档还会用于生成可直接打开的 HTML 页面，请使用清晰的标题层级、短段落和要点列表。\n");
    }
    prompt.push_str(&format!("\n空间：{space_name}\n"));
    prompt.push_str(&format!("用户要求：{}\n\n资料：\n", instruction.trim()));
    let bounded = bounded_organize_sources(sources);
    if bounded.is_empty() {
        prompt.push_str("（没有可用的页面内容）\n");
    } else {
        for (index, source, text) in bounded {
            prompt.push_str(&format!(
                "[{index}] 《{}》（{}）\n{}\n\n",
                source.title, source.path, text
            ));
        }
    }
    prompt
}

/// Text sent as the `selection` for the remote Memory AI fallback. It includes
/// only the pages the user explicitly selected.
pub fn build_organize_selection(sources: &[OrganizeSource]) -> String {
    let mut out = String::new();
    for (index, source, text) in bounded_organize_sources(sources) {
        out.push_str(&format!(
            "[{index}] 《{}》（{}）\n{}\n\n",
            source.title, source.path, text
        ));
    }
    out
}

pub fn build_organize_remote_instruction(instruction: &str, mode: &str) -> String {
    let mut text = format!(
        "请只依据我提供的编号页面内容，按照以下要求整理成一篇 Markdown 文档：{}。\n\
         第一行用一级标题 `# 标题` 写出文档标题，相关句末用 [编号] 标注来源，资料不足时直接说明；\n\
         不要解释过程，不要调用工具，不要用代码围栏包住全文，只输出 Markdown 正文。",
        instruction.trim()
    );
    if mode == "html" {
        text.push_str(
            "\n这份文档会用于生成可分享的 HTML 页面，请使用清晰的标题层级、短段落和要点列表。",
        );
    }
    text.push_str("\n\n以下是编号资料：\n");
    text
}

pub fn build_ai_action_prompt(
    action: &str,
    selection: &str,
    context: Option<&str>,
    instruction: Option<&str>,
    target_lang: Option<&str>,
) -> String {
    let directive = match action {
        "continue" => "请从下面选区的末尾自然续写，保持语言与风格一致；不要重复原文，不要解释，只输岀续写内容。".to_string(),
        "rewrite" => "请改写下面选区，使表达更清晰、流畅并保持原意；不要解释，只输出改写后的文本。".to_string(),
        "translate" => format!(
            "请把下面选区翻译成 {}；不要解释，只输出译文。",
            target_lang.filter(|value| !value.trim().is_empty()).unwrap_or("English")
        ),
        "summarize" => "请总结下面选区的关键信息与结论，简洁表达；不要解释，只输出摘要。".to_string(),
        "expand" => "请扩写下面选区，补充细节、例子与解释，保持原意；不要解释，只输出扩写后的文本。".to_string(),
        "custom" => format!(
            "请按照以下指令处理选区：{}。不要解释，只输出处理后的文本。",
            instruction.unwrap_or("").trim()
        ),
        other => format!("请处理下面选区（动作：{other}），只输出处理后的文本。"),
    };
    let mut prompt = String::new();
    prompt.push_str("你是折页的本地写作助手。\n");
    prompt.push_str(&format!("{directive}\n"));
    prompt.push_str("不要调用任何工具，不要修改文件，只输出最终结果文本。\n\n");
    if let Some(context) = context.filter(|value| !value.trim().is_empty()) {
        let context: String = context.chars().take(3000).collect();
        prompt.push_str(&format!("上下文（仅供参考）：\n{context}\n\n"));
    }
    prompt.push_str("选区：\n");
    prompt.push_str(selection);
    prompt.push('\n');
    prompt
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_echoes_cli_diagnostics() {
        assert!(!generation_error("<html>unexpected</html>").contains('<'));
        assert!(generation_error("401 unauthorized").contains("授权"));
    }

    #[test]
    fn parses_provider_and_model_from_profile_patch() {
        let sample = r#"
- {
    "id": "agent-default-model",
    "config": { provider: yd2, model: deepseek-v4.1-flash-1214 }
  }
- {
    "id": "llm-pi-ai",
    "config": { "providers": { "yd2": { "apiKeyEnv": "YD2_API_KEY" } } }
  }
"#;
        assert_eq!(find_key_value(sample, "provider").as_deref(), Some("yd2"));
        assert_eq!(
            find_key_value(sample, "model").as_deref(),
            Some("deepseek-v4.1-flash-1214")
        );
    }

    #[test]
    fn ask_prompt_contains_sources_and_history() {
        let sources = vec![LocalAskSource {
            index: 1,
            bank_id: "local".into(),
            bank_name: "Personal".into(),
            title: "欢迎".into(),
            text: "折页是本地优先 wiki".into(),
            kind: Some("page".into()),
            score: Some(1.0),
            link: "/local/欢迎.md".into(),
            document_id: None,
            path: "欢迎.md".into(),
        }];
        let history = vec![AskHistoryArg {
            role: "user".into(),
            content: "之前问过".into(),
        }];
        let prompt = build_ask_prompt("Personal", "这里写了什么？", &history, &sources);
        assert!(prompt.contains("《欢迎》（欢迎.md）"));
        assert!(prompt.contains("折页是本地优先 wiki"));
        assert!(prompt.contains("之前问过"));
        assert!(prompt.contains("最新问题：这里写了什么？"));
    }

    #[test]
    fn ai_action_prompt_respects_translate_and_custom() {
        let translate = build_ai_action_prompt("translate", "你好", None, None, Some("English"));
        assert!(translate.contains("翻译成 English"));
        let custom = build_ai_action_prompt("custom", "原文", Some("上下文"), Some("更正式"), None);
        assert!(custom.contains("更正式"));
        assert!(custom.contains("上下文"));
        assert!(custom.contains("原文"));
    }

    #[test]
    fn query_terms_extracts_cjk_bigrams_and_ascii_words() {
        let terms = query_terms("这个空间主要写了什么？ Markdown wiki");
        assert!(terms.contains(&"空间".to_string()));
        assert!(terms.contains(&"markdown".to_string()));
        assert!(terms.contains(&"wiki".to_string()));
    }

    #[tokio::test]
    #[ignore = "requires the local ZMZAI Code app with a configured model account"]
    async fn live_headless_smoke() {
        let config_dir = std::env::temp_dir().join("zheye-local-ai-live-test");
        let _ = fs::create_dir_all(&config_dir);
        let status = status(&config_dir);
        assert!(
            status.available,
            "local AI unavailable: {:?}",
            status.reason
        );
        let mut chunks = Vec::new();
        let answer = run_headless(
            &config_dir,
            "只回复四个字：连通成功。不要调用任何工具。",
            |text| {
                chunks.push(text.to_string());
            },
        )
        .await
        .expect("headless run should succeed");
        assert!(!answer.trim().is_empty() || !chunks.is_empty());
        let _ = fs::remove_dir_all(&config_dir);
    }

    #[test]
    fn gathers_local_pages_as_sources() {
        let root = env::temp_dir().join(format!(
            "zheye-local-ai-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(root.join("项目")).unwrap();
        fs::write(
            root.join("欢迎.md"),
            "# 欢迎\n\n折页是一个本地优先的 wiki。\n",
        )
        .unwrap();
        fs::write(
            root.join("项目/计划.md"),
            "# 计划\n\n- [ ] 接入本地问答\n- [x] 完成界面\n",
        )
        .unwrap();
        let sources = gather_local_sources(&root, "sp_test", "测试空间", "这个空间主要写了什么？");
        assert_eq!(sources.len(), 2);
        assert!(sources.iter().any(|source| source.path == "欢迎.md"));
        assert!(sources.iter().all(|source| source.document_id.is_some()));
        let welcome = sources
            .iter()
            .find(|source| source.path == "欢迎.md")
            .unwrap();
        assert!(welcome.text.contains("本地优先的 wiki"));
        assert!(!welcome.text.contains("# "));
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn long_pages_do_not_drop_later_citations() {
        let pages: Vec<_> = (1..=12)
            .map(|i| OrganizeSource {
                path: format!("{i}.md"),
                title: format!("资料{i}"),
                content: "长".repeat(13000),
            })
            .collect();
        let selection = build_organize_selection(&pages);
        assert!(selection.contains("[12] 《资料12》（12.md）\n长"));
        assert!(selection.chars().count() <= MAX_ORGANIZE_CONTEXT_CHARS);
    }

    #[test]
    fn organize_prompt_contains_numbered_sources_instruction_and_bounds() {
        let sources = vec![
            OrganizeSource {
                path: "资料/一.md".into(),
                title: "一".into(),
                content: "---\ntags: [x]\n---\n# 一\n\n第一页正文".into(),
            },
            OrganizeSource {
                path: "资料/二.md".into(),
                title: "二".into(),
                content: format!("# 二\n\n{}", "很长的内容".repeat(4000)),
            },
        ];
        let prompt =
            build_organize_prompt("产品研究", "帮我整理一下「测试」的思路", &sources, "html");
        assert!(prompt.contains("帮我整理一下「测试」的思路"));
        assert!(prompt.contains("[1] 《一》（资料/一.md）"));
        assert!(prompt.contains("第一页正文"));
        assert!(prompt.contains("[2] 《二》（资料/二.md）"));
        assert!(prompt.contains("本页内容已截断"));
        assert!(prompt.contains("HTML 页面"));
        assert!(!prompt.contains("tags: [x]"));
        let selection = build_organize_selection(&sources);
        assert!(selection.starts_with("[1] 《一》（资料/一.md）"));
        assert!(selection.contains("[2] 《二》"));
        let remote = build_organize_remote_instruction("整理思路", "html");
        assert!(remote.contains("整理思路"));
        assert!(remote.contains("HTML 页面"));
        assert!(remote.contains("[编号]"));
    }
}
