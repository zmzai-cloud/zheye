//! Knowledge cards: Markdown pages under `卡片/` with cover metadata in
//! frontmatter, reference scanning, and cross-space copying with attachments.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{Result, ZheyeError};
use crate::util::{is_markdown_name, now_ms};
use crate::vault::{self, PageContent, TreeNode};

pub const CARDS_DIR: &str = "卡片";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardInfo {
    pub path: String,
    pub title: String,
    pub cover: Option<String>,
    pub cover_fit: String,
    pub cover_x: f64,
    pub cover_y: f64,
    pub excerpt: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardReference {
    pub path: String,
    pub title: String,
    pub count: usize,
}

pub fn is_card_path(path: &str) -> bool {
    let norm = path.replace('\\', "/");
    let norm = norm.trim_start_matches('/');
    norm.starts_with(&format!("{CARDS_DIR}/")) && is_markdown_name(norm)
}

fn parse_frontmatter(content: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let trimmed = content
        .strip_prefix('\u{feff}')
        .unwrap_or(content)
        .replace("\r\n", "\n");
    if !trimmed.starts_with("---\n") {
        return map;
    }
    let rest = &trimmed[4..];
    let Some(end) = rest.find("\n---") else {
        return map;
    };
    for line in rest[..end].lines() {
        if let Some((key, value)) = line.split_once(':') {
            let value = value
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_string();
            map.insert(key.trim().to_string(), value);
        }
    }
    map
}

fn card_title(content: &str) -> String {
    vault::page_title(content)
}

fn card_excerpt(content: &str) -> String {
    let body = vault::strip_frontmatter(content);
    let mut out = String::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(trimmed.trim_start_matches(['-', '*', '>']).trim());
        if out.chars().count() >= 140 {
            break;
        }
    }
    out.chars().take(160).collect()
}

fn parse_number(value: Option<&String>, fallback: f64) -> f64 {
    value
        .and_then(|raw| raw.trim_end_matches('%').parse::<f64>().ok())
        .map(|value| value.clamp(0.0, 100.0))
        .unwrap_or(fallback)
}

fn info_from_page(path: &str, content: &str) -> CardInfo {
    let meta = parse_frontmatter(content);
    let cover = meta
        .get("cover")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let cover_fit = match meta.get("cover-fit").map(String::as_str) {
        Some("contain") => "contain".to_string(),
        _ => "cover".to_string(),
    };
    CardInfo {
        path: path.to_string(),
        title: card_title(content),
        cover,
        cover_fit,
        cover_x: parse_number(meta.get("cover-x"), 50.0),
        cover_y: parse_number(meta.get("cover-y"), 50.0),
        excerpt: card_excerpt(content),
    }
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

pub fn list_cards(root: &Path) -> Result<Vec<CardInfo>> {
    let mut paths = Vec::new();
    collect_page_paths(&vault::list_tree(root)?, &mut paths);
    let mut cards = Vec::new();
    for path in paths {
        if !is_card_path(&path) {
            continue;
        }
        let Ok(norm) = vault::normalize_rel(&path) else {
            continue;
        };
        let Ok(page) = vault::read_page(root, &norm) else {
            continue;
        };
        cards.push(info_from_page(&page.path, &page.content));
    }
    cards.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(cards)
}

pub fn card_info(root: &Path, path: &str) -> Result<CardInfo> {
    let norm = vault::normalize_rel(path)?;
    if !is_card_path(&norm) {
        return Err(ZheyeError::InvalidPath(format!(
            "不是卡片路径（需位于 {CARDS_DIR}/ 下）：{path}"
        )));
    }
    let page = vault::read_page(root, &norm)?;
    Ok(info_from_page(&page.path, &page.content))
}

/// Remove fenced code blocks so references inside code examples don't count.
fn strip_fenced_code(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    let mut in_fence = false;
    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if !in_fence {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

fn count_occurrences(haystack: &str, needle: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    haystack.matches(needle).count()
}

fn file_stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name)
}

/// Find pages referencing a card by Markdown link or `[[wikilink]]`.
pub fn references(root: &Path, target_path: &str) -> Result<Vec<CardReference>> {
    let target_norm = vault::normalize_rel(target_path)?;
    let target_page = vault::read_page(root, &target_norm)?;
    let target_title = vault::page_title(&target_page.content);
    let stem = file_stem(&target_norm).to_string();
    let mut paths = Vec::new();
    collect_page_paths(&vault::list_tree(root)?, &mut paths);
    let mut refs = Vec::new();
    for path in paths {
        if path == target_norm {
            continue;
        }
        let Ok(page) = vault::read_page(root, &path) else {
            continue;
        };
        let text = strip_fenced_code(vault::strip_frontmatter(&page.content));
        let link_plain = format!("]({}", target_norm);
        let link_pair = format!("]({}?pair=1", target_norm);
        let mut count = count_occurrences(&text, &link_pair);
        let plain = count_occurrences(&text, &link_plain);
        count += plain.saturating_sub(count);
        // Wikilinks by title or file stem, e.g. [[Alpha]] / [[Alpha|alias]].
        for name in [target_title.as_str(), stem.as_str()] {
            let marker = format!("[[{name}");
            for (index, _) in text.match_indices(&marker) {
                let rest = &text[index + marker.len()..];
                if rest.starts_with(']') || rest.starts_with('|') || rest.starts_with('#') {
                    count += 1;
                }
            }
        }
        if count > 0 {
            refs.push(CardReference {
                title: vault::page_title(&page.content),
                path,
                count,
            });
        }
    }
    refs.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(refs)
}

fn resolve_asset_file(root: &Path, page_path: &str, src: &str) -> Option<PathBuf> {
    let page_parent = page_path
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("");
    let mut parts: Vec<String> = page_parent
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(String::from)
        .collect();
    for segment in src.split(['/', '\\']) {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other.to_string()),
        }
    }
    if !parts.iter().any(|part| part == "assets") {
        return None;
    }
    Some(root.join(parts.join("/")))
}

fn extract_asset_srcs(content: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let bytes = content.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        let rest = &content[index..];
        let Some(pos) = rest.find("assets/") else {
            break;
        };
        let start = index + pos;
        // Include a leading ../ if present.
        let mut prefix_start = start;
        if content[..start].ends_with("../") {
            prefix_start = start - 3;
        }
        let tail = &content[start..];
        let end_rel = tail
            .find(|ch: char| [')', '"', '\'', ' ', '\n', '\t', '>', '|'].contains(&ch))
            .unwrap_or(tail.len());
        if end_rel > 0 {
            let rel = &content[prefix_start..start + end_rel];
            if seen.insert(rel.to_string()) {
                found.push(rel.to_string());
            }
        }
        index = start + "assets/".len();
    }
    found
}

/// Copy a card into another Space's `卡片/` folder (same Space allowed too),
/// copying referenced image assets and rewriting links if names changed.
pub fn copy_card(
    source_root: &Path,
    target_root: &Path,
    source_path: &str,
    target_parent: Option<&str>,
) -> Result<PageContent> {
    let source_norm = vault::normalize_rel(source_path)?;
    if !is_card_path(&source_norm) {
        return Err(ZheyeError::InvalidPath(format!(
            "只能复制 {CARDS_DIR}/ 下的卡片：{source_path}"
        )));
    }
    let page = vault::read_page(source_root, &source_norm)?;
    let parent = target_parent
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(CARDS_DIR);
    if parent == CARDS_DIR && !target_root.join(CARDS_DIR).exists() {
        vault::create_folder(target_root, None, CARDS_DIR)?;
    }
    let title = vault::page_title(&page.content);
    let page_title = if title == "未命名" {
        file_stem(&source_norm).to_string()
    } else {
        title
    };
    let created = vault::create_page(target_root, Some(parent), Some(&page_title))?;
    let mut content = page.content.clone();
    let sources = extract_asset_srcs(&content);
    for src in sources {
        let Some(asset_abs) = resolve_asset_file(source_root, &source_norm, &src) else {
            continue;
        };
        let Ok(bytes) = fs::read(&asset_abs) else {
            continue;
        };
        let file_name = asset_abs
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("image.png");
        if let Ok(saved) = vault::save_asset(target_root, &created.path, file_name, &bytes) {
            if saved.src != src {
                content = content.replace(&src, &saved.src);
            }
        }
    }
    let written = vault::write_page(target_root, &created.path, &content, Some(&created.hash))?;
    Ok(PageContent {
        path: written.path,
        content,
        hash: written.hash,
        modified_ms: now_ms(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(root.join(".tome")).unwrap();
        fs::create_dir_all(root.join("卡片/assets")).unwrap();
        fs::create_dir_all(root.join("Notes")).unwrap();
        fs::write(
            root.join("卡片/Alpha.md"),
            "---\ncover: assets/pic.svg\ncover-fit: contain\ncover-x: 30\ncover-y: 70\n---\n# Alpha\n\n第一张卡片正文。\n\n![pic](assets/pic.svg)\n",
        )
        .unwrap();
        fs::write(root.join("卡片/assets/pic.svg"), "<svg/>").unwrap();
        fs::write(root.join("卡片/Beta.md"), "# Beta\n\n第二张。\n").unwrap();
        fs::write(
            root.join("Notes/Ref.md"),
            "# Ref\n\n参考 [Alpha](卡片/Alpha.md) 和 [[Beta]]。\n\n```\n[Alpha](卡片/Alpha.md)\n```\n",
        )
        .unwrap();
        fs::write(
            root.join("卡片/Alpha2.md"),
            "# Alpha2\n\n并排 [Alpha](卡片/Alpha.md?pair=1)。\n",
        )
        .unwrap();
        (dir, root)
    }

    #[test]
    fn lists_cards_with_cover_metadata_and_excerpt() {
        let (_dir, root) = setup();
        let cards = list_cards(&root).unwrap();
        assert_eq!(cards.len(), 3);
        let alpha = cards
            .iter()
            .find(|card| card.path == "卡片/Alpha.md")
            .unwrap();
        assert_eq!(alpha.title, "Alpha");
        assert_eq!(alpha.cover.as_deref(), Some("assets/pic.svg"));
        assert_eq!(alpha.cover_fit, "contain");
        assert_eq!(alpha.cover_x, 30.0);
        assert_eq!(alpha.cover_y, 70.0);
        assert!(alpha.excerpt.contains("第一张卡片正文"));
        assert!(is_card_path("卡片/Sub/A.md"));
        assert!(!is_card_path("Notes/A.md"));
        assert!(card_info(&root, "Notes/Ref.md").is_err());
    }

    #[test]
    fn finds_references_by_link_pair_and_wikilink_ignoring_code() {
        let (_dir, root) = setup();
        let refs = references(&root, "卡片/Alpha.md").unwrap();
        let paths: Vec<&str> = refs.iter().map(|r| r.path.as_str()).collect();
        assert!(paths.contains(&"Notes/Ref.md"));
        assert!(paths.contains(&"卡片/Alpha2.md"));
        assert!(!paths.contains(&"卡片/Alpha.md"));
        // The fenced code example must not count as a second Ref reference.
        let note = refs.iter().find(|r| r.path == "Notes/Ref.md").unwrap();
        assert_eq!(note.count, 1);
        let beta_refs = references(&root, "卡片/Beta.md").unwrap();
        assert_eq!(beta_refs.len(), 1);
        assert_eq!(beta_refs[0].path, "Notes/Ref.md");
    }

    #[test]
    fn copies_card_and_assets_across_spaces() {
        let (_dir, root) = setup();
        let target = _dir.path().join("Other");
        fs::create_dir_all(target.join(".tome")).unwrap();
        let copied = copy_card(&root, &target, "卡片/Alpha.md", None).unwrap();
        assert_eq!(copied.path, "卡片/Alpha.md");
        assert!(copied.content.contains("第一张卡片正文"));
        assert!(target.join("卡片/assets/pic.svg").exists());
        assert!(copied.content.contains("assets/pic.svg"));
        assert!(target.join("卡片/Alpha.md").exists());
        // A second copy gets a numbered filename, never overwriting.
        let second = copy_card(&root, &target, "卡片/Alpha.md", None).unwrap();
        assert_eq!(second.path, "卡片/Alpha 2.md");
        assert!(copy_card(&root, &target, "Notes/Ref.md", None).is_err());
    }
}
