use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use base64::Engine as _;

use crate::error::{Result, ZheyeError};
use crate::util::{
    atomic_write, format_timestamp, is_markdown_name, now_ms, sanitize_file_name, sha256_hex,
};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<TreeNode>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageContent {
    pub path: String,
    pub content: String,
    pub hash: String,
    pub modified_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub path: String,
    pub hash: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WordCount {
    pub cjk: u64,
    pub words: u64,
    pub total: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SavedAsset {
    /// Space-relative path of the stored file (e.g. `Notes/assets/a.png`).
    pub path: String,
    /// URL to put into the Markdown image syntax, relative to the page file
    /// (e.g. `assets/a.png`).
    pub src: String,
}

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

pub fn canonical_root(root: &Path) -> Result<PathBuf> {
    let canonical = root
        .canonicalize()
        .map_err(|_| ZheyeError::NotFound(format!("space folder {}", root.display())))?;
    if !canonical.is_dir() {
        return Err(ZheyeError::InvalidPath(format!(
            "not a folder: {}",
            root.display()
        )));
    }
    Ok(canonical)
}

// On Windows a drive prefix can replace the parent in Path::join, and a
// colon inside a file name can select an NTFS alternate data stream.
fn invalid_component(part: &str) -> bool {
    part.contains('\0') || (cfg!(windows) && part.contains(':'))
}

/// Normalize a vault-relative path: NFC, forward slashes, no `..`, no hidden
/// segments, no attachment folders. Returns a canonical relative path.
pub fn normalize_rel(input: &str) -> Result<String> {
    let normalized: String = input.replace('\\', "/").nfc().collect();
    if normalized.starts_with('/') {
        return Err(ZheyeError::InvalidPath(
            "路径必须是 Space 内的相对路径".to_string(),
        ));
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(ZheyeError::InvalidPath("路径不允许包含 ..".to_string()));
        }
        if invalid_component(part) {
            return Err(ZheyeError::InvalidPath("路径包含非法字符".to_string()));
        }
        if part.starts_with('.') {
            return Err(ZheyeError::InvalidPath(
                "不允许访问隐藏文件或目录".to_string(),
            ));
        }
        let lower = part.to_lowercase();
        if lower == "assets" || lower.ends_with(".assets") {
            return Err(ZheyeError::InvalidPath(
                "附件目录不能作为页面路径".to_string(),
            ));
        }
        parts.push(part);
    }
    if parts.is_empty() {
        return Err(ZheyeError::InvalidPath("路径不能为空".to_string()));
    }
    Ok(parts.join("/"))
}

fn validate_single_name(name: &str) -> Result<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(ZheyeError::InvalidName("名称不能为空".to_string()));
    }
    if trimmed == "." || trimmed == ".." {
        return Err(ZheyeError::InvalidName("名称无效".to_string()));
    }
    if trimmed.contains('/') || trimmed.contains('\\') || invalid_component(trimmed) {
        return Err(ZheyeError::InvalidName(
            "名称不能包含路径分隔符或非法字符".to_string(),
        ));
    }
    if trimmed.starts_with('.') {
        return Err(ZheyeError::InvalidName("名称不能以 . 开头".to_string()));
    }
    let lower = trimmed.to_lowercase();
    if lower == "assets" || lower.ends_with(".assets") {
        return Err(ZheyeError::InvalidName("附件目录名称保留".to_string()));
    }
    if trimmed.chars().count() > 80 {
        return Err(ZheyeError::InvalidName("名称过长".to_string()));
    }
    Ok(trimmed.to_string())
}

fn resolve_dir(root: &Path, rel: &str) -> Result<(PathBuf, String)> {
    let norm = normalize_rel(rel)?;
    let mut abs = root.join(&norm);
    let canonical = abs
        .canonicalize()
        .map_err(|_| ZheyeError::NotFound(format!("folder {norm}")))?;
    if !canonical.is_dir() {
        return Err(ZheyeError::NotFound(format!("folder {norm}")));
    }
    if !canonical.starts_with(root) {
        return Err(ZheyeError::InvalidPath("路径越界".to_string()));
    }
    abs = canonical;
    Ok((abs, norm))
}

fn resolve_parent_dir(root: &Path, parent_rel: &str) -> Result<PathBuf> {
    if parent_rel.is_empty() {
        return Ok(root.to_path_buf());
    }
    resolve_dir(root, parent_rel).map(|(abs, _)| abs)
}

fn resolve_page(root: &Path, rel: &str) -> Result<(PathBuf, String)> {
    let norm = normalize_rel(rel)?;
    if !is_markdown_name(&norm) {
        return Err(ZheyeError::InvalidPath(
            "页面必须是 .md 或 .markdown 文件".to_string(),
        ));
    }
    let (parent_rel, file_name) = norm.rsplit_once('/').unwrap_or(("", norm.as_str()));
    let parent = resolve_parent_dir(root, parent_rel)?;
    let abs = parent.join(file_name);
    let meta = fs::symlink_metadata(&abs).map_err(|_| ZheyeError::NotFound(norm.clone()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(ZheyeError::InvalidPath("不是普通页面文件".to_string()));
    }
    Ok((abs, norm))
}

pub fn list_tree(root: &Path) -> Result<Vec<TreeNode>> {
    let root = canonical_root(root)?;
    let mut out = Vec::new();
    scan_tree(&root, &root, "", &mut out)?;
    Ok(out)
}

fn scan_tree(root: &Path, dir: &Path, prefix: &str, out: &mut Vec<TreeNode>) -> Result<()> {
    let mut items: Vec<(bool, String, PathBuf)> = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let lower = name.to_lowercase();
        if file_type.is_dir() {
            if lower == "assets" || lower.ends_with(".assets") {
                continue;
            }
            items.push((true, name, entry.path()));
        } else if file_type.is_file() && is_markdown_name(&name) {
            items.push((false, name, entry.path()));
        }
    }
    items.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
            .then_with(|| a.1.cmp(&b.1))
    });
    for (is_dir, name, abs) in items {
        if !abs.starts_with(root) {
            continue;
        }
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        if is_dir {
            let mut children = Vec::new();
            scan_tree(root, &abs, &rel, &mut children)?;
            out.push(TreeNode {
                name,
                path: rel,
                kind: "folder".to_string(),
                children,
            });
        } else {
            out.push(TreeNode {
                name,
                path: rel,
                kind: "page".to_string(),
                children: Vec::new(),
            });
        }
    }
    Ok(())
}

pub fn read_page(root: &Path, rel: &str) -> Result<PageContent> {
    let root = canonical_root(root)?;
    let (abs, norm) = resolve_page(&root, rel)?;
    let bytes = fs::read(&abs)?;
    let modified_ms = fs::metadata(&abs)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let hash = sha256_hex(&bytes);
    let content = String::from_utf8(bytes)
        .map_err(|_| ZheyeError::InvalidPath("页面不是 UTF-8 文本".to_string()))?;
    Ok(PageContent {
        path: norm,
        content,
        hash,
        modified_ms,
    })
}

/// Resolve a normalized space-relative path to its absolute path on disk.
pub fn page_abs_path(root: &Path, rel: &str) -> Result<PathBuf> {
    let root = canonical_root(root)?;
    let (abs, _) = resolve_page(&root, rel)?;
    Ok(abs)
}

fn normalize_asset_rel(input: &str) -> Result<String> {
    let decoded = percent_encoding::percent_decode_str(input)
        .decode_utf8()
        .map_err(|_| ZheyeError::InvalidPath("附件路径不是合法 UTF-8".to_string()))?;
    let normalized: String = decoded.replace('\\', "/").nfc().collect();
    if normalized.starts_with('/') {
        return Err(ZheyeError::InvalidPath(
            "附件路径必须是相对路径".to_string(),
        ));
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            parts
                .pop()
                .ok_or_else(|| ZheyeError::InvalidPath("附件路径越出 Space".to_string()))?;
            continue;
        }
        if invalid_component(part) || part.starts_with('.') {
            return Err(ZheyeError::InvalidPath("附件路径包含非法片段".to_string()));
        }
        parts.push(part);
    }
    if parts.is_empty() {
        return Err(ZheyeError::InvalidPath("附件路径为空".to_string()));
    }
    Ok(parts.join("/"))
}

fn image_extension(file_name: &str) -> Option<String> {
    let (_, ext) = file_name.rsplit_once('.')?;
    let lower = ext.to_lowercase();
    IMAGE_EXTENSIONS.contains(&lower.as_str()).then_some(lower)
}

fn mime_from_image_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

/// Save an image (or other attachment) next to the page's `assets/` folder.
/// The file name is sanitized and de-duplicated; existing files are never
/// overwritten.
pub fn save_asset(
    root: &Path,
    page_path: &str,
    file_name: &str,
    bytes: &[u8],
) -> Result<SavedAsset> {
    let root = canonical_root(root)?;
    let page_norm = normalize_rel(page_path)?;
    if !is_markdown_name(&page_norm) {
        return Err(ZheyeError::InvalidPath(
            "页面必须是 .md 或 .markdown 文件".to_string(),
        ));
    }
    let ext = image_extension(file_name).ok_or_else(|| {
        ZheyeError::InvalidName("只支持图片附件（png/jpg/gif/webp/svg/bmp/avif）".to_string())
    })?;
    let raw_stem = file_name
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(file_name);
    let mut stem = sanitize_file_name(raw_stem);
    if stem == "未命名" && raw_stem.trim().is_empty() {
        stem = format!("image-{}", now_ms());
    }
    let (parent_rel, _) = page_norm
        .rsplit_once('/')
        .unwrap_or(("", page_norm.as_str()));
    let parent = resolve_parent_dir(&root, parent_rel)?;
    let assets_dir = parent.join("assets");
    fs::create_dir_all(&assets_dir)?;
    let mut candidate = format!("{stem}.{ext}");
    let mut counter = 2;
    while assets_dir.join(&candidate).exists() {
        candidate = format!("{stem} {counter}.{ext}");
        counter += 1;
    }
    let abs = assets_dir.join(&candidate);
    atomic_write(&abs, bytes)?;
    let path = if parent_rel.is_empty() {
        format!("assets/{candidate}")
    } else {
        format!("{parent_rel}/assets/{candidate}")
    };
    Ok(SavedAsset {
        path,
        src: format!("assets/{candidate}"),
    })
}

/// Load an image referenced from `page_path` and return a data URL for the
/// WebView. Relative references (`assets/a.png`, `../assets/a.png`) are
/// resolved against the page's folder; escapes outside the Space are rejected.
pub fn asset_data_url(root: &Path, page_path: &str, src: &str) -> Result<String> {
    let root = canonical_root(root)?;
    let page_norm = normalize_rel(page_path)?;
    if src.starts_with("http://") || src.starts_with("https://") || src.starts_with("data:") {
        return Err(ZheyeError::InvalidPath(
            "不需要本地解析的外部地址".to_string(),
        ));
    }
    // Strip optional query / fragment.
    let clean_src = src.split(['?', '#']).next().unwrap_or(src);
    let (parent_rel, _) = page_norm
        .rsplit_once('/')
        .unwrap_or(("", page_norm.as_str()));
    let joined = if parent_rel.is_empty() {
        clean_src.to_string()
    } else {
        format!("{parent_rel}/{clean_src}")
    };
    let rel = normalize_asset_rel(&joined)?;
    let ext = image_extension(&rel)
        .ok_or_else(|| ZheyeError::InvalidName("不是受支持的图片文件".to_string()))?;
    let abs = root.join(&rel);
    let canonical = abs
        .canonicalize()
        .map_err(|_| ZheyeError::NotFound(rel.clone()))?;
    if !canonical.starts_with(&root) {
        return Err(ZheyeError::InvalidPath("附件路径越出 Space".to_string()));
    }
    let meta = fs::metadata(&canonical)?;
    if !meta.is_file() {
        return Err(ZheyeError::NotFound(rel));
    }
    if meta.len() > 25 * 1024 * 1024 {
        return Err(ZheyeError::InvalidPath(
            "图片过大（上限 25 MB）".to_string(),
        ));
    }
    let bytes = fs::read(&canonical)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!(
        "data:{};base64,{encoded}",
        mime_from_image_ext(&ext)
    ))
}

fn unique_conflict_rel(root: &Path, norm: &str) -> Result<String> {
    let (parent, file_name) = norm.rsplit_once('/').unwrap_or(("", norm));
    let (stem, ext) = file_name
        .rsplit_once('.')
        .map(|(s, e)| (s, format!(".{e}")))
        .unwrap_or((file_name, String::new()));
    let ts = format_timestamp(now_ms());
    for i in 0..1000 {
        let counter = if i == 0 {
            String::new()
        } else {
            format!(" {}", i + 1)
        };
        let candidate = if parent.is_empty() {
            format!("{stem} (冲突 {ts}{counter}){ext}")
        } else {
            format!("{parent}/{stem} (冲突 {ts}{counter}){ext}")
        };
        if !root.join(&candidate).exists() {
            return Ok(candidate);
        }
    }
    Err(ZheyeError::AlreadyExists(
        "无法生成冲突副本文件名".to_string(),
    ))
}

/// Write a page. If the file exists and its hash no longer matches
/// `expected_hash`, the incoming content is preserved as a sibling conflict
/// copy and a `Conflict` error carrying that path is returned. The original
/// external content is never overwritten in that case.
pub fn write_page(
    root: &Path,
    rel: &str,
    content: &str,
    expected_hash: Option<&str>,
) -> Result<WriteResult> {
    let root = canonical_root(root)?;
    let norm = normalize_rel(rel)?;
    if !is_markdown_name(&norm) {
        return Err(ZheyeError::InvalidPath(
            "页面必须是 .md 或 .markdown 文件".to_string(),
        ));
    }
    let (parent_rel, file_name) = norm.rsplit_once('/').unwrap_or(("", norm.as_str()));
    let parent = resolve_parent_dir(&root, parent_rel)?;
    let abs = parent.join(file_name);

    if let Ok(meta) = fs::symlink_metadata(&abs) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(ZheyeError::InvalidPath("不是普通页面文件".to_string()));
        }
        let current_bytes = fs::read(&abs)?;
        let current_hash = sha256_hex(&current_bytes);
        let expected_ok = expected_hash.map(|h| h == current_hash).unwrap_or(false);
        if !expected_ok {
            let conflict_rel = unique_conflict_rel(&root, &norm)?;
            let conflict_abs = root.join(&conflict_rel);
            atomic_write(&conflict_abs, content.as_bytes())?;
            return Err(ZheyeError::Conflict {
                current_hash,
                conflict_path: conflict_rel,
            });
        }
    }
    // If the file vanished while the editor had it open, saving recreates it.
    atomic_write(&abs, content.as_bytes())?;
    let hash = sha256_hex(content.as_bytes());
    // Version history: snapshot on save (coalesced to one per 10 minutes).
    let _ = crate::history::record_snapshot(&root, &norm, content);
    Ok(WriteResult { path: norm, hash })
}

fn unique_page_file_name(dir: &Path, base: &str) -> String {
    let mut candidate = format!("{base}.md");
    let mut i = 2;
    while dir.join(&candidate).exists() {
        candidate = format!("{base} {i}.md");
        i += 1;
    }
    candidate
}

fn managed_path(root: &Path) -> PathBuf {
    root.join(".tome").join("managed.json")
}

fn load_managed(root: &Path) -> Vec<String> {
    let path = managed_path(root);
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    serde_json::from_slice::<Vec<String>>(&bytes).unwrap_or_default()
}

fn save_managed(root: &Path, entries: &[String]) -> Result<()> {
    let mut list = entries.to_vec();
    list.sort();
    list.dedup();
    atomic_write(&managed_path(root), &serde_json::to_vec_pretty(&list)?)?;
    Ok(())
}

fn mark_managed(root: &Path, rel: &str) {
    let mut entries = load_managed(root);
    if !entries.iter().any(|p| p == rel) {
        entries.push(rel.to_string());
        let _ = save_managed(root, &entries);
    }
}

fn unmark_managed(root: &Path, rel: &str) {
    let entries = load_managed(root);
    if entries.iter().any(|p| p == rel) {
        let remaining: Vec<String> = entries.into_iter().filter(|p| p != rel).collect();
        let _ = save_managed(root, &remaining);
    }
}

pub fn create_page(
    root: &Path,
    parent_rel: Option<&str>,
    title: Option<&str>,
) -> Result<PageContent> {
    create_page_with_content(root, parent_rel, title, None)
}

/// Publish the complete page in one step. Another process may create a file
/// between choosing its name and publishing it, so never replace a target.
pub fn create_page_with_content(
    root: &Path,
    parent_rel: Option<&str>,
    title: Option<&str>,
    initial_content: Option<String>,
) -> Result<PageContent> {
    use std::io::Write;

    let root = canonical_root(root)?;
    let parent_norm = parent_rel
        .filter(|path| !path.is_empty())
        .map(normalize_rel)
        .transpose()?
        .unwrap_or_default();
    let parent = resolve_parent_dir(&root, &parent_norm)?;
    let raw_title = title.map(str::trim).filter(|s| !s.is_empty());
    let title_text = raw_title
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "未命名".to_string());
    let base = sanitize_file_name(&title_text);
    let content = initial_content.unwrap_or_else(|| format!("# {title_text}\n\n"));
    let mut temp = tempfile::NamedTempFile::new_in(&parent)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    let mut file_name = format!("{base}.md");
    let mut suffix = 2;
    loop {
        match temp.persist_noclobber(parent.join(&file_name)) {
            Ok(_) => break,
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = err.file;
                file_name = format!("{base} {suffix}.md");
                suffix += 1;
            }
            Err(err) => return Err(err.error.into()),
        }
    }

    let rel = if parent_norm.is_empty() {
        file_name
    } else {
        format!("{parent_norm}/{file_name}")
    };
    if title.is_none() {
        // Only pages 折页 itself creates start out "未命名" and follow their
        // first H1 on subsequent saves. Existing files are never renamed.
        mark_managed(&root, &rel);
    }
    Ok(PageContent {
        path: rel,
        hash: sha256_hex(content.as_bytes()),
        content,
        modified_ms: now_ms(),
    })
}

pub fn create_folder(root: &Path, parent_rel: Option<&str>, name: &str) -> Result<String> {
    let root = canonical_root(root)?;
    let parent_norm = parent_rel
        .filter(|path| !path.is_empty())
        .map(normalize_rel)
        .transpose()?
        .unwrap_or_default();
    let parent = resolve_parent_dir(&root, &parent_norm)?;
    let clean = validate_single_name(name)?;
    let target = parent.join(&clean);
    if target.exists() {
        return Err(ZheyeError::AlreadyExists(clean));
    }
    fs::create_dir(&target)?;
    Ok(if parent_norm.is_empty() {
        clean
    } else {
        format!("{parent_norm}/{clean}")
    })
}

pub fn rename_entry(root: &Path, rel: &str, new_name: &str) -> Result<String> {
    let root = canonical_root(root)?;
    let norm = normalize_rel(rel)?;
    let (parent_rel, old_name) = norm.rsplit_once('/').unwrap_or(("", norm.as_str()));
    let parent = resolve_parent_dir(&root, parent_rel)?;
    let old_abs = parent.join(old_name);
    let meta = fs::symlink_metadata(&old_abs).map_err(|_| ZheyeError::NotFound(norm.clone()))?;
    if meta.file_type().is_symlink() {
        return Err(ZheyeError::InvalidPath("不能重命名符号链接".to_string()));
    }
    let is_page = meta.is_file();
    let trimmed = new_name.trim();
    let mut clean = sanitize_file_name(trimmed);
    if is_page && !is_markdown_name(&clean) {
        clean = format!("{clean}.md");
    }
    validate_single_name(&clean)?;
    let target = parent.join(&clean);
    if target == old_abs {
        return Ok(norm);
    }
    if target.exists() {
        return Err(ZheyeError::AlreadyExists(clean));
    }
    fs::rename(&old_abs, &target)?;
    let new_rel = if parent_rel.is_empty() {
        clean
    } else {
        format!("{parent_rel}/{clean}")
    };
    let _ = crate::pages::rename_paths(&root, &norm, &new_rel, !is_page);
    // A manual rename stops title-following for pages. A folder rename keeps
    // managed entries (with the new prefix) so their pages still follow titles.
    if is_page {
        unmark_managed(&root, &norm);
    } else {
        let prefix = format!("{norm}/");
        let managed = load_managed(&root);
        if managed.iter().any(|p| p.starts_with(&prefix)) {
            let updated: Vec<String> = managed
                .into_iter()
                .map(|p| {
                    if let Some(rest) = p.strip_prefix(&prefix) {
                        format!("{new_rel}/{rest}")
                    } else {
                        p
                    }
                })
                .collect();
            let _ = save_managed(&root, &updated);
        }
    }
    Ok(new_rel)
}

fn rewrite_moved_path(path: &str, old: &str, new: &str, is_dir: bool) -> String {
    if path == old {
        return new.to_string();
    }
    if is_dir {
        if let Some(rest) = path.strip_prefix(&format!("{old}/")) {
            return format!("{new}/{rest}");
        }
    }
    path.to_string()
}

/// Move a page or folder into another folder of the same space (or the root
/// when `new_parent_rel` is `None`/empty). Managed pages stay managed; stored
/// read-only flags, bookmarks, pins, and history follow the moved item.
pub fn move_entry(root: &Path, rel: &str, new_parent_rel: Option<&str>) -> Result<String> {
    let root = canonical_root(root)?;
    let norm = normalize_rel(rel)?;
    let new_parent_norm = new_parent_rel
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(normalize_rel)
        .transpose()?
        .unwrap_or_default();
    let (old_parent_rel, name) = norm.rsplit_once('/').unwrap_or(("", norm.as_str()));
    if old_parent_rel == new_parent_norm {
        return Ok(norm);
    }
    let old_parent = resolve_parent_dir(&root, old_parent_rel)?;
    let old_abs = old_parent.join(name);
    let meta = fs::symlink_metadata(&old_abs).map_err(|_| ZheyeError::NotFound(norm.clone()))?;
    if meta.file_type().is_symlink() {
        return Err(ZheyeError::InvalidPath("不能移动符号链接".to_string()));
    }
    let is_dir = meta.is_dir();
    if is_dir && (new_parent_norm == norm || new_parent_norm.starts_with(&format!("{norm}/"))) {
        return Err(ZheyeError::InvalidPath(
            "不能把文件夹移动到自身内部".to_string(),
        ));
    }
    let target_parent = resolve_parent_dir(&root, &new_parent_norm)?;
    let target = target_parent.join(name);
    if target.exists() {
        return Err(ZheyeError::AlreadyExists(format!(
            "{}/{}",
            new_parent_norm, name
        )));
    }
    fs::rename(&old_abs, &target)?;
    let new_rel = if new_parent_norm.is_empty() {
        name.to_string()
    } else {
        format!("{new_parent_norm}/{name}")
    };
    let _ = crate::pages::rename_paths(&root, &norm, &new_rel, is_dir);

    let managed = load_managed(&root);
    if managed
        .iter()
        .any(|path| rewrite_moved_path(path, &norm, &new_rel, is_dir) != *path)
    {
        let updated: Vec<String> = managed
            .into_iter()
            .map(|path| rewrite_moved_path(&path, &norm, &new_rel, is_dir))
            .collect();
        let _ = save_managed(&root, &updated);
    }
    let _ = crate::readonly::rewrite_paths(&root, &norm, &new_rel, is_dir);
    let _ = crate::bookmarks::rewrite_paths(&root, &norm, &new_rel, is_dir);
    let _ = crate::pins::rewrite_paths(&root, &norm, &new_rel, is_dir);
    let _ = crate::history::move_history(&root, &norm, &new_rel, is_dir);
    Ok(new_rel)
}

pub fn trash_entry(root: &Path, rel: &str) -> Result<String> {
    let root = canonical_root(root)?;
    let norm = normalize_rel(rel)?;
    let (parent_rel, file_name) = norm.rsplit_once('/').unwrap_or(("", norm.as_str()));
    let parent = resolve_parent_dir(&root, parent_rel)?;
    let abs = parent.join(file_name);
    let meta = fs::symlink_metadata(&abs).map_err(|_| ZheyeError::NotFound(norm.clone()))?;
    if meta.file_type().is_symlink() {
        return Err(ZheyeError::InvalidPath("不能删除符号链接".to_string()));
    }
    let trash_dir = root.join(".tome").join("trash");
    fs::create_dir_all(&trash_dir)?;
    let dest_name = format!("{}-{}", now_ms(), sanitize_file_name(file_name));
    let dest = trash_dir.join(&dest_name);
    fs::rename(&abs, &dest)?;
    let _ = crate::trash::record_trash_meta(&root, &dest_name, &norm, meta.is_dir());
    let _ = crate::pages::remove_paths(&root, &norm, meta.is_dir());
    let managed = load_managed(&root);
    let prefix = format!("{norm}/");
    if managed.iter().any(|p| p == &norm || p.starts_with(&prefix)) {
        let remaining: Vec<String> = managed
            .into_iter()
            .filter(|p| p != &norm && !p.starts_with(&prefix))
            .collect();
        let _ = save_managed(&root, &remaining);
    }
    Ok(format!(".tome/trash/{dest_name}"))
}

fn rewrite_wikilinks(content: &str, old_stem: &str, new_stem: &str) -> String {
    if old_stem.is_empty() || old_stem == new_stem {
        return content.to_string();
    }
    let mut out = String::with_capacity(content.len());
    let mut rest = content;
    while let Some(start) = rest.find("[[") {
        out.push_str(&rest[..start + 2]);
        let after = &rest[start + 2..];
        if let Some(inner) = after.strip_prefix(old_stem) {
            match inner.chars().next() {
                Some(']') | Some('|') | Some('#') => {
                    out.push_str(new_stem);
                    rest = inner;
                    continue;
                }
                _ => {}
            }
        }
        rest = after;
    }
    out.push_str(rest);
    out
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

/// If the page was created by 折页 and is still managed, rename its file to
/// match the first H1 (de-duplicating against siblings) and rewrite wiki links
/// that pointed at the old name. Returns the new relative path when renamed.
pub fn follow_title(root: &Path, rel: &str) -> Result<Option<String>> {
    let root = canonical_root(root)?;
    let norm = normalize_rel(rel)?;
    if !is_markdown_name(&norm) {
        return Ok(None);
    }
    if !load_managed(&root).iter().any(|p| p == &norm) {
        return Ok(None);
    }
    let page = read_page(&root, &norm)?;
    let title = page_title(&page.content);
    if title == "未命名" || title.trim().is_empty() {
        return Ok(None);
    }
    let (parent_rel, old_name) = norm.rsplit_once('/').unwrap_or(("", norm.as_str()));
    let old_stem = old_name
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(old_name);
    let desired = sanitize_file_name(&title);
    if desired == old_stem {
        return Ok(None);
    }
    let parent = resolve_parent_dir(&root, parent_rel)?;
    let new_name = unique_page_file_name(&parent, &desired);
    if new_name == old_name {
        return Ok(None);
    }
    let new_rel = if parent_rel.is_empty() {
        new_name.clone()
    } else {
        format!("{parent_rel}/{new_name}")
    };
    fs::rename(parent.join(old_name), parent.join(&new_name))?;
    let _ = crate::pages::rename_paths(&root, &norm, &new_rel, false);
    let managed = load_managed(&root);
    let updated: Vec<String> = managed
        .into_iter()
        .map(|p| if p == norm { new_rel.clone() } else { p })
        .collect();
    let _ = save_managed(&root, &updated);

    let new_stem = new_name
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(&new_name);
    if new_stem != old_stem {
        let mut paths = Vec::new();
        if let Ok(tree) = list_tree(&root) {
            collect_page_paths(&tree, &mut paths);
        }
        for other in paths {
            if other == new_rel {
                continue;
            }
            let Ok(other_page) = read_page(&root, &other) else {
                continue;
            };
            let rewritten = rewrite_wikilinks(&other_page.content, old_stem, new_stem);
            if rewritten != other_page.content {
                let _ = write_page(&root, &other, &rewritten, Some(&other_page.hash));
            }
        }
    }
    Ok(Some(new_rel))
}

pub fn strip_frontmatter(content: &str) -> &str {
    let trimmed = content.strip_prefix('\u{feff}').unwrap_or(content);
    if !(trimmed.starts_with("---\n") || trimmed.starts_with("---\r\n")) {
        return trimmed;
    }
    let rest = &trimmed[3..];
    let rest = rest.strip_prefix('\r').unwrap_or(rest);
    let rest = rest.strip_prefix('\n').unwrap_or(rest);
    let mut offset = 0usize;
    for line in rest.split_inclusive('\n') {
        if line.trim() == "---" {
            return &rest[offset + line.len()..];
        }
        offset += line.len();
    }
    trimmed
}

/// First ATX H1 in the document (after optional frontmatter). Plain text only.
pub fn page_title(content: &str) -> String {
    for line in strip_frontmatter(content).lines() {
        let line = line.trim_start().trim_end_matches('\r');
        let rest = line.strip_prefix("# ").or_else(|| line.strip_prefix("#\t"));
        if let Some(rest) = rest {
            let mut title = rest.trim().to_string();
            for mark in ["**", "__", "~~", "`", "*", "_"] {
                title = title.replace(mark, "");
            }
            let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
            if !title.is_empty() {
                return title;
            }
        }
    }
    "未命名".to_string()
}

/// Count CJK characters as 字 and contiguous Latin/digit runs as words.
pub fn count_words(text: &str) -> WordCount {
    let mut cjk = 0u64;
    let mut words = 0u64;
    let mut in_word = false;
    for ch in text.chars() {
        let is_cjk = matches!(
            ch as u32,
            0x3400..=0x4DBF
                | 0x4E00..=0x9FFF
                | 0xF900..=0xFAFF
                | 0x20000..=0x2A6DF
                | 0x2A700..=0x2EBEF
                | 0x3040..=0x30FF
                | 0xAC00..=0xD7AF
        );
        if is_cjk {
            cjk += 1;
            in_word = false;
        } else if ch.is_alphanumeric() {
            if !in_word {
                words += 1;
                in_word = true;
            }
        } else {
            in_word = false;
        }
    }
    WordCount {
        cjk,
        words,
        total: cjk + words,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        (dir, root)
    }

    #[test]
    fn simultaneous_reports_are_complete_and_never_replace_an_existing_page() {
        let (_dir, root) = setup();
        fs::write(root.join("进度.md"), "# 原文").unwrap();
        std::thread::scope(|threads| {
            let root = &root;
            let workers: Vec<_> = (0..4)
                .map(|i| {
                    threads.spawn(move || {
                        let content = format!("# 进度\n\n记录 {i} [1]");
                        create_page_with_content(root, None, Some("进度"), Some(content)).unwrap()
                    })
                })
                .collect();
            for worker in workers {
                let page = worker.join().unwrap();
                let actual = read_page(root, &page.path).unwrap();
                assert_eq!(actual.content, page.content);
                assert_eq!(actual.hash, page.hash);
            }
        });
        assert_eq!(read_page(&root, "进度.md").unwrap().content, "# 原文");
        assert_eq!(list_tree(&root).unwrap().len(), 5);
    }

    #[test]
    fn creates_reads_and_writes_pages() {
        let (_dir, root) = setup();
        let created = create_page(&root, None, Some("Hello 折页")).unwrap();
        assert_eq!(created.path, "Hello 折页.md");
        assert_eq!(created.content, "# Hello 折页\n\n");
        let page = read_page(&root, &created.path).unwrap();
        assert_eq!(page.hash, created.hash);
        let written = write_page(
            &root,
            &created.path,
            "# Hello 折页\n\nbody",
            Some(&page.hash),
        )
        .unwrap();
        assert_ne!(written.hash, page.hash);
        assert_eq!(
            fs::read_to_string(root.join("Hello 折页.md")).unwrap(),
            "# Hello 折页\n\nbody"
        );
    }

    #[test]
    fn conflict_preserves_both_versions() {
        let (_dir, root) = setup();
        let created = create_page(&root, None, Some("Note")).unwrap();
        // External edit.
        fs::write(root.join("Note.md"), "# Note\n\nexternal").unwrap();
        let err = write_page(&root, "Note.md", "# Note\n\nmine", Some(&created.hash)).unwrap_err();
        match err {
            ZheyeError::Conflict {
                conflict_path,
                current_hash,
            } => {
                assert_ne!(current_hash, created.hash);
                assert!(conflict_path.contains("冲突"));
                assert_eq!(
                    fs::read_to_string(root.join(&conflict_path)).unwrap(),
                    "# Note\n\nmine"
                );
                assert_eq!(
                    fs::read_to_string(root.join("Note.md")).unwrap(),
                    "# Note\n\nexternal"
                );
            }
            other => panic!("unexpected error: {other}"),
        }
    }

    #[test]
    fn rejects_traversal_and_hidden_paths() {
        let (_dir, root) = setup();
        for bad in [
            "../outside.md",
            "/etc/passwd.md",
            ".tome/space.json",
            "assets/a.md",
            "a/../b.md",
        ] {
            assert!(normalize_rel(bad).is_err(), "{bad} should be rejected");
        }
        assert!(write_page(&root, "../x.md", "x", None).is_err());
        assert!(!root.parent().unwrap().join("x.md").exists());
    }

    #[test]
    fn windows_drive_prefixes_and_streams_cannot_replace_page_paths() {
        assert_eq!(normalize_rel(r"笔记\记录.md").unwrap(), "笔记/记录.md");
        for name in ["C:记录.md", "记录.md:隐藏.md"] {
            assert_eq!(normalize_rel(name).is_err(), cfg!(windows));
            assert_eq!(
                normalize_rel(&format!("笔记/{name}")).is_err(),
                cfg!(windows)
            );
            assert_eq!(validate_single_name(name).is_err(), cfg!(windows));
        }
        assert_eq!(normalize_asset_rel("C%3Aimage.png").is_err(), cfg!(windows));
    }

    #[test]
    fn folders_rename_and_trash() {
        let (_dir, root) = setup();
        let folder = create_folder(&root, None, "Notes").unwrap();
        let page = create_page(&root, Some(&folder), Some("A")).unwrap();
        assert_eq!(page.path, "Notes/A.md");
        let renamed = rename_entry(&root, &page.path, "B").unwrap();
        assert_eq!(renamed, "Notes/B.md");
        assert!(root.join("Notes/B.md").exists());
        let trashed = trash_entry(&root, &renamed).unwrap();
        assert!(trashed.starts_with(".tome/trash/"));
        assert!(!root.join("Notes/B.md").exists());
    }

    #[test]
    fn tree_skips_internal_and_attachment_folders() {
        let (_dir, root) = setup();
        fs::create_dir_all(root.join(".tome/history")).unwrap();
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::create_dir_all(root.join("Sub")).unwrap();
        fs::write(root.join("a.md"), "# A").unwrap();
        fs::write(root.join("Sub/b.md"), "# B").unwrap();
        fs::write(root.join("Sub/ignore.txt"), "x").unwrap();
        fs::write(root.join("assets/x.png"), "x").unwrap();
        let tree = list_tree(&root).unwrap();
        let flat = format!("{tree:?}");
        assert!(flat.contains("a.md"));
        assert!(flat.contains("Sub/b.md") || flat.contains("b.md"));
        assert!(!flat.contains("assets"));
        assert!(!flat.contains(".tome"));
        assert!(!flat.contains("ignore.txt"));
    }

    #[test]
    fn title_and_word_count() {
        assert_eq!(
            page_title("---\nicon: x\n---\n\n# **Hello** `世界`\n"),
            "Hello 世界"
        );
        assert_eq!(page_title("no heading"), "未命名");
        let count = count_words("Hello world 你好，世界 123");
        assert_eq!(count.cjk, 4);
        assert_eq!(count.words, 3);
        assert_eq!(count.total, 7);
    }

    #[test]
    fn saves_assets_next_to_the_page_and_loads_data_urls() {
        let (_dir, root) = setup();
        let folder = create_folder(&root, None, "Notes").unwrap();
        let page = create_page(&root, Some(&folder), Some("A")).unwrap();
        let bytes = b"\x89PNG\r\n\x1a\nhello";
        let saved = save_asset(&root, &page.path, "photo.png", bytes).unwrap();
        assert_eq!(saved.src, "assets/photo.png");
        assert_eq!(saved.path, "Notes/assets/photo.png");
        assert!(root.join("Notes/assets/photo.png").exists());
        // Never overwrite an existing attachment.
        let saved_again = save_asset(&root, &page.path, "photo.png", bytes).unwrap();
        assert_eq!(saved_again.src, "assets/photo 2.png");
        let data_url = asset_data_url(&root, &page.path, &saved.src).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));
        // `../assets/...` resolution from a nested page works; escaping does not.
        let nested = create_folder(&root, Some("Notes"), "Deep").unwrap();
        let nested_page = create_page(&root, Some(&nested), Some("B")).unwrap();
        assert!(asset_data_url(&root, &nested_page.path, "../assets/photo.png").is_ok());
        assert!(asset_data_url(&root, &page.path, "../../../outside.png").is_err());
        assert!(save_asset(&root, &page.path, "script.exe", bytes).is_err());
        let abs = page_abs_path(&root, &page.path).unwrap();
        assert!(abs.ends_with("Notes/A.md"));
    }

    #[test]
    fn follows_title_only_for_managed_pages_and_rewrites_wikilinks() {
        let (_dir, root) = setup();
        let created = create_page(&root, None, None).unwrap();
        assert_eq!(created.path, "未命名.md");
        let index = create_page(&root, None, Some("Index")).unwrap();
        write_page(
            &root,
            &index.path,
            "# Index\n\n见 [[未命名]] 和 [[未命名|别名]] 与 `未命名`。\n",
            Some(&index.hash),
        )
        .unwrap();

        let written = write_page(
            &root,
            &created.path,
            "# Hello World\n\n正文\n",
            Some(&created.hash),
        )
        .unwrap();
        let renamed = follow_title(&root, &written.path).unwrap();
        assert_eq!(renamed.as_deref(), Some("Hello World.md"));
        assert!(root.join("Hello World.md").exists());
        assert!(!root.join("未命名.md").exists());
        let index_after = read_page(&root, "Index.md").unwrap();
        assert!(index_after.content.contains("[[Hello World]]"));
        assert!(index_after.content.contains("[[Hello World|别名]]"));
        // A code span is not a wiki link; it stays untouched.
        assert!(index_after.content.contains("`未命名`"));
        // Same title again is a no-op.
        assert!(follow_title(&root, "Hello World.md").unwrap().is_none());

        // Changing the H1 renames again (sibling conflict gets a counter).
        let blocker = create_page(&root, None, Some("Next Title")).unwrap();
        let renamed2 = create_page(&root, None, None).unwrap();
        let w2 = write_page(
            &root,
            &renamed2.path,
            "# Next Title\n\n",
            Some(&renamed2.hash),
        )
        .unwrap();
        assert_eq!(
            follow_title(&root, &w2.path).unwrap().as_deref(),
            Some("Next Title 2.md")
        );
        assert!(blocker.path == "Next Title.md");

        // Manual rename opts the page out of title-following.
        let page = read_page(&root, "Hello World.md").unwrap();
        let w = write_page(&root, "Hello World.md", "# New Title\n\n", Some(&page.hash)).unwrap();
        assert_eq!(
            follow_title(&root, &w.path).unwrap().as_deref(),
            Some("New Title.md")
        );
        let manual = rename_entry(&root, "New Title.md", "Manual").unwrap();
        assert_eq!(manual, "Manual.md");
        let p = read_page(&root, &manual).unwrap();
        let w = write_page(&root, &manual, "# Should Not Follow\n\n", Some(&p.hash)).unwrap();
        assert!(follow_title(&root, &w.path).unwrap().is_none());
        assert!(root.join("Manual.md").exists());
    }

    #[test]
    fn moves_pages_and_folders_and_updates_stored_metadata() {
        let (_dir, root) = setup();
        let notes = create_folder(&root, None, "Notes").unwrap();
        create_folder(&root, Some("Notes"), "Archive").unwrap();
        let created = create_page(&root, None, None).unwrap();
        assert_eq!(created.path, "未命名.md");
        crate::readonly::set_readonly(&root, &created.path, true).unwrap();
        crate::bookmarks::save_bookmarks(
            &root,
            &[crate::bookmarks::Bookmark {
                id: "b1".into(),
                path: created.path.clone(),
                title: "Note".into(),
                snippet: "body".into(),
                created_at_ms: 1,
            }],
        )
        .unwrap();
        crate::pins::save_pins(&root, std::slice::from_ref(&created.path)).unwrap();
        let moved = move_entry(&root, &created.path, Some(&notes)).unwrap();
        assert_eq!(moved, "Notes/未命名.md");
        assert!(root.join("Notes/未命名.md").exists());
        assert!(!root.join("未命名.md").exists());
        assert_eq!(
            crate::readonly::load_readonly(&root).unwrap(),
            vec![moved.clone()]
        );
        assert_eq!(
            crate::bookmarks::load_bookmarks(&root).unwrap()[0].path,
            moved
        );
        assert_eq!(crate::pins::load_pins(&root).unwrap(), vec![moved.clone()]);
        // Still managed: title following continues after a move.
        let page = read_page(&root, &moved).unwrap();
        let written = write_page(&root, &moved, "# Moved Title\n\n", Some(&page.hash)).unwrap();
        assert_eq!(
            follow_title(&root, &written.path).unwrap().as_deref(),
            Some("Notes/Moved Title.md")
        );

        // Folder move rewrites metadata prefixes; collision / self-move rejected.
        create_folder(&root, Some(&notes), "Drafts").unwrap();
        let draft = create_page(&root, Some("Notes/Drafts"), Some("Draft")).unwrap();
        crate::readonly::set_readonly(&root, &draft.path, true).unwrap();
        let moved_folder = move_entry(&root, "Notes/Drafts", None).unwrap();
        assert_eq!(moved_folder, "Drafts");
        assert!(root.join("Drafts/Draft.md").exists());
        assert_eq!(
            crate::readonly::load_readonly(&root).unwrap(),
            vec!["Drafts/Draft.md".to_string(), moved]
        );
        create_folder(&root, Some("Drafts"), "Sub").unwrap();
        assert!(move_entry(&root, "Drafts", Some("Drafts/Sub")).is_err());

        // Collision with an existing name in the destination is rejected.
        let other = create_page(&root, None, Some("Moved Title")).unwrap();
        assert!(move_entry(&root, &other.path, Some(&notes)).is_err());
    }
}
