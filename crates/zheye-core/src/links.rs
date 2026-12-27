use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::vault::{self, normalize_rel};

mod related;
pub use related::RelatedPage;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backlink {
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub link_text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PageLinks {
    pub backlinks: Vec<Backlink>,
    pub tags: Vec<String>,
    pub outgoing: Vec<String>,
    #[serde(default)]
    pub related: Vec<RelatedPage>,
}

fn normalize_target(inner: &str) -> String {
    let without_alias = inner.split('|').next().unwrap_or(inner);
    let without_anchor = without_alias.split('#').next().unwrap_or(without_alias);
    without_anchor.trim().to_string()
}

/// Wiki link targets (`[[target|alias]]`, `[[target#heading]]`), ignoring
/// fenced code blocks and inline code spans.
pub fn extract_wiki_links(content: &str) -> Vec<String> {
    let mut links = Vec::new();
    let mut in_fence = false;
    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        for (index, segment) in line.split('`').enumerate() {
            if index % 2 == 1 {
                continue;
            }
            let mut rest = segment;
            while let Some(start) = rest.find("[[") {
                let after = &rest[start + 2..];
                let Some(end) = after.find("]]") else {
                    break;
                };
                let target = normalize_target(&after[..end]);
                if !target.is_empty() && !links.contains(&target) {
                    links.push(target);
                }
                rest = &after[end + 2..];
            }
        }
    }
    links
}

fn is_tag_char(ch: char) -> bool {
    ch.is_alphanumeric() || matches!(ch, '_' | '-' | '/')
}

/// `#tag` tokens outside code spans/blocks. `# Heading` is not a tag because
/// a space follows `#`.
pub fn extract_tags(content: &str) -> Vec<String> {
    let mut tags = HashSet::new();
    let mut in_fence = false;
    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        for (index, segment) in line.split('`').enumerate() {
            if index % 2 == 1 {
                continue;
            }
            let chars: Vec<char> = segment.chars().collect();
            for i in 0..chars.len() {
                if chars[i] != '#' {
                    continue;
                }
                let prev = if i == 0 { None } else { Some(chars[i - 1]) };
                if let Some(prev_char) = prev {
                    if !prev_char.is_whitespace()
                        && !matches!(prev_char, '(' | '[' | '（' | '「' | ',' | '，' | '。')
                    {
                        continue;
                    }
                }
                let mut j = i + 1;
                while j < chars.len() && is_tag_char(chars[j]) {
                    j += 1;
                }
                if j == i + 1 {
                    continue;
                }
                let tag: String = chars[i + 1..j].iter().collect();
                let tag = tag.trim_matches('/').to_string();
                if tag.chars().next().is_some_and(|ch| ch.is_alphanumeric()) {
                    tags.insert(tag);
                }
            }
        }
    }
    let mut list: Vec<String> = tags.into_iter().collect();
    list.sort_by_key(|tag| tag.to_lowercase());
    list
}

struct PageData {
    path: String,
    title: String,
    content: String,
    outgoing_targets: Vec<String>,
    tags: Vec<String>,
}

fn load_pages(root: &Path) -> Result<Vec<PageData>> {
    let mut pages = Vec::new();
    let tree = vault::list_tree(root)?;
    let mut paths = Vec::new();
    fn collect(nodes: &[vault::TreeNode], out: &mut Vec<String>) {
        for node in nodes {
            if node.kind == "page" {
                out.push(node.path.clone());
            }
            if !node.children.is_empty() {
                collect(&node.children, out);
            }
        }
    }
    collect(&tree, &mut paths);
    for path in paths {
        let Ok(page) = vault::read_page(root, &path) else {
            continue;
        };
        pages.push(PageData {
            title: vault::page_title(&page.content),
            outgoing_targets: extract_wiki_links(&page.content),
            tags: extract_tags(&page.content),
            content: page.content,
            path,
        });
    }
    Ok(pages)
}

fn build_index(pages: &[PageData]) -> (HashMap<String, String>, HashMap<String, Vec<String>>) {
    let mut paths: HashMap<String, String> = HashMap::new();
    let mut basenames: HashMap<String, Vec<String>> = HashMap::new();
    for page in pages {
        let lower = page.path.to_lowercase();
        paths.insert(lower.clone(), page.path.clone());
        let without_ext = lower
            .strip_suffix(".markdown")
            .or_else(|| lower.strip_suffix(".md"))
            .unwrap_or(&lower)
            .to_string();
        paths.insert(without_ext, page.path.clone());
        let basename = page
            .path
            .rsplit('/')
            .next()
            .unwrap_or(&page.path)
            .to_lowercase();
        let base_no_ext = basename
            .strip_suffix(".markdown")
            .or_else(|| basename.strip_suffix(".md"))
            .unwrap_or(&basename)
            .to_string();
        basenames
            .entry(base_no_ext)
            .or_default()
            .push(page.path.clone());
    }
    (paths, basenames)
}

fn join_relative(parent: &str, target: &str) -> String {
    let mut parts: Vec<&str> = if parent.is_empty() {
        Vec::new()
    } else {
        parent.split('/').collect()
    };
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn resolve_target(
    target: &str,
    from_path: &str,
    paths: &HashMap<String, String>,
    basenames: &HashMap<String, Vec<String>>,
) -> Option<String> {
    let raw = target.trim().trim_start_matches("./").to_lowercase();
    if raw.is_empty() {
        return None;
    }
    // Pasted links use the full space-relative Markdown path. Prefer that
    // exact file over a similarly named file in the referring folder.
    if crate::util::is_markdown_name(&raw) {
        if let Some(found) = paths.get(&raw) {
            return Some(found.clone());
        }
    }
    let raw_no_ext = raw
        .strip_suffix(".markdown")
        .or_else(|| raw.strip_suffix(".md"))
        .unwrap_or(&raw)
        .to_string();
    let parent = from_path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
    let mut candidates = Vec::new();
    if raw.contains('/') || raw.starts_with('.') {
        let joined = join_relative(parent, &raw_no_ext);
        candidates.push(joined);
    } else {
        let joined = join_relative(parent, &raw_no_ext);
        candidates.push(joined);
        candidates.push(raw_no_ext.clone());
    }
    for candidate in &candidates {
        if let Some(found) = paths.get(candidate) {
            return Some(found.clone());
        }
    }
    let base = raw_no_ext.rsplit('/').next().unwrap_or(&raw_no_ext);
    if let Some(list) = basenames.get(base) {
        let preferred = candidates
            .iter()
            .find_map(|candidate| list.iter().find(|path| path.to_lowercase() == *candidate));
        if let Some(found) = preferred {
            return Some(found.clone());
        }
        if let Some(first) = list.first() {
            return Some(first.clone());
        }
    }
    None
}

fn backlink_snippet(content: &str, target_path: &str) -> Option<(String, String)> {
    let mut in_fence = false;
    for line in content.lines() {
        let trimmed_line = line.trim_start();
        if trimmed_line.starts_with("```") || trimmed_line.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let mut rest = line;
        while let Some(start) = rest.find("[[") {
            let after = &rest[start + 2..];
            let Some(end) = after.find("]]") else {
                break;
            };
            let inner = &after[..end];
            let target = normalize_target(inner);
            let link_text = format!("[[{inner}]]");
            let target_path_norm = target_path.to_lowercase();
            let raw = target.trim().to_lowercase();
            let raw_no_ext = raw
                .strip_suffix(".markdown")
                .or_else(|| raw.strip_suffix(".md"))
                .unwrap_or(&raw);
            if target_path_norm.contains(raw_no_ext)
                || target_path_norm.rsplit('/').next().is_some_and(|name| {
                    let stem = name
                        .strip_suffix(".markdown")
                        .or_else(|| name.strip_suffix(".md"))
                        .unwrap_or(name);
                    stem == raw_no_ext
                })
            {
                let snippet: String = line.trim().chars().take(160).collect();
                return Some((snippet, link_text));
            }
            rest = &after[end + 2..];
        }
    }
    None
}

/// Backlinks, tags, and resolved outgoing links for a single page.
pub fn page_links(root: &Path, rel: &str) -> Result<PageLinks> {
    let norm = normalize_rel(rel)?;
    let pages = load_pages(root)?;
    let (paths, basenames) = build_index(&pages);
    let page = pages.iter().find(|page| page.path == norm);
    let mut outgoing = Vec::new();
    if let Some(page) = page {
        for target in &page.outgoing_targets {
            if let Some(resolved) = resolve_target(target, &page.path, &paths, &basenames) {
                if !outgoing.contains(&resolved) {
                    outgoing.push(resolved);
                }
            }
        }
    }
    let mut backlinks = Vec::new();
    let mut recommendations = page.and_then(|page| related::Ranker::new(page, &outgoing));
    for source in &pages {
        if source.path == norm {
            continue;
        }
        let mut shared_target = None;
        let mut points_here = false;
        for resolved in source
            .outgoing_targets
            .iter()
            .filter_map(|target| resolve_target(target, &source.path, &paths, &basenames))
        {
            if resolved == norm {
                points_here = true;
                break;
            }
            if shared_target.is_none()
                && recommendations
                    .as_ref()
                    .is_some_and(|r| r.links_to(&resolved))
            {
                shared_target = Some(resolved);
            }
        }
        if !points_here {
            if let Some(ranker) = recommendations.as_mut() {
                ranker.consider(source, shared_target);
            }
            continue;
        }
        if let Some((snippet, link_text)) = backlink_snippet(&source.content, &norm) {
            backlinks.push(Backlink {
                path: source.path.clone(),
                title: source.title.clone(),
                snippet,
                link_text,
            });
        }
    }
    let related = recommendations
        .map(related::Ranker::finish)
        .unwrap_or_default();
    Ok(PageLinks {
        backlinks,
        tags: page.map(|page| page.tags.clone()).unwrap_or_default(),
        outgoing,
        related,
    })
}

/// All distinct tags in the space with their page counts.
pub fn all_tags(root: &Path) -> Result<Vec<(String, usize)>> {
    let pages = load_pages(root)?;
    let mut counts: HashMap<String, usize> = HashMap::new();
    for page in pages {
        let mut seen = HashSet::new();
        for tag in page.tags {
            if seen.insert(tag.clone()) {
                *counts.entry(tag).or_default() += 1;
            }
        }
    }
    let mut list: Vec<(String, usize)> = counts.into_iter().collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn extracts_wiki_links_and_tags_ignoring_code_and_headings() {
        let content = "# Heading\n\nSee [[Note]], [[Folder/Other|alias]] and [[Note#Part]].\n`[[CodeLink]]` and #project-alpha plus #中文标签.\n\n```\n[[FenceLink]] #fence\n```\n\n#not-heading? #ok_tag2\n";
        let links = extract_wiki_links(content);
        assert_eq!(links, vec!["Note", "Folder/Other"]);
        let tags = extract_tags(content);
        assert!(tags.contains(&"project-alpha".to_string()));
        assert!(tags.contains(&"中文标签".to_string()));
        assert!(tags.contains(&"ok_tag2".to_string()));
        assert!(!tags.iter().any(|tag| tag == "fence" || tag == "Heading"));
    }

    #[test]
    fn page_links_resolves_backlinks_outgoing_and_tags() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        let note = vault::create_page(&root, None, Some("Note")).unwrap();
        let folder = vault::create_folder(&root, None, "Folder").unwrap();
        let other = vault::create_page(&root, Some(&folder), Some("Other")).unwrap();
        let hub = vault::create_page(&root, None, Some("Hub")).unwrap();
        vault::write_page(
            &root,
            &note.path,
            "# Note\n\nLink to [[Other]] and #alpha.\n",
            Some(&note.hash),
        )
        .unwrap();
        vault::write_page(
            &root,
            &other.path,
            "# Other\n\nBack to [[Note|the note]] in Folder.\n",
            Some(&other.hash),
        )
        .unwrap();
        vault::write_page(
            &root,
            &hub.path,
            "# Hub\n\nSee [[Folder/Other]] and [[Missing]].\n",
            Some(&hub.hash),
        )
        .unwrap();
        let links = page_links(&root, &other.path).unwrap();
        assert!(links.outgoing.contains(&note.path));
        assert!(links.tags.is_empty());
        assert_eq!(links.backlinks.len(), 2);
        assert!(links
            .backlinks
            .iter()
            .any(|backlink| backlink.path == note.path));
        assert!(links
            .backlinks
            .iter()
            .any(|backlink| backlink.path == hub.path));
        let note_links = page_links(&root, &note.path).unwrap();
        assert_eq!(note_links.outgoing, vec![other.path.clone()]);
        assert_eq!(note_links.tags, vec!["alpha"]);
        assert_eq!(note_links.backlinks.len(), 1);
        assert!(note_links.backlinks[0].link_text.contains("the note"));
        let tags = all_tags(&root).unwrap();
        assert_eq!(tags, vec![("alpha".to_string(), 1)]);
    }
}
