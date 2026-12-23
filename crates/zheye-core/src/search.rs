use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::util::sha256_hex;
use crate::vault::{list_tree, page_title, read_page, TreeNode};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageDoc {
    pub path: String,
    pub title: String,
    pub content: String,
    pub hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub score: f64,
    /// "title" | "path" | "content"
    pub match_kind: String,
}

#[derive(Clone, Debug, Default)]
pub struct SearchIndex {
    docs: Vec<PageDoc>,
}

impl SearchIndex {
    pub fn build(root: &Path) -> Result<Self> {
        let mut docs = Vec::new();
        collect_docs(root, &list_tree(root)?, &mut docs)?;
        Ok(Self { docs })
    }

    pub fn len(&self) -> usize {
        self.docs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.docs.is_empty()
    }

    /// Refresh one page after a local write; removes it if it no longer exists.
    pub fn refresh_path(&mut self, root: &Path, rel: &str) -> Result<()> {
        self.docs.retain(|d| d.path != rel);
        match read_page(root, rel) {
            Ok(page) => {
                let title = page_title(&page.content);
                self.docs.push(PageDoc {
                    path: page.path,
                    title,
                    content: page.content,
                    hash: page.hash,
                });
                Ok(())
            }
            Err(crate::error::ZheyeError::NotFound(_)) => Ok(()),
            Err(err) => Err(err),
        }
    }

    pub fn remove_path(&mut self, rel: &str) {
        self.docs.retain(|d| d.path != rel);
    }

    /// Rebuild from disk when the watcher saw changes we cannot attribute.
    pub fn rebuild(&mut self, root: &Path) -> Result<()> {
        *self = SearchIndex::build(root)?;
        Ok(())
    }

    pub fn search(&self, query: &str, limit: usize) -> Vec<SearchHit> {
        let query = query.trim();
        if query.is_empty() || limit == 0 {
            return Vec::new();
        }
        let q_lower = query.to_lowercase();
        let terms: Vec<String> = q_lower
            .split_whitespace()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect();
        let mut hits: Vec<SearchHit> = Vec::new();
        for doc in &self.docs {
            let title_l = doc.title.to_lowercase();
            let path_l = doc.path.to_lowercase();
            let content_l = doc.content.to_lowercase();

            let mut score = 0.0f64;
            let mut match_kind = "content";
            if title_l.contains(&q_lower) {
                score += 60.0;
                match_kind = "title";
            }
            if path_l.contains(&q_lower) {
                score += 30.0;
                if match_kind == "content" {
                    match_kind = "path";
                }
            }
            if content_l.contains(&q_lower) {
                score += 20.0;
            }
            let mut all_terms = true;
            for term in &terms {
                let mut hit = false;
                if title_l.contains(term) {
                    score += 12.0;
                    hit = true;
                    if match_kind == "content" {
                        match_kind = "title";
                    }
                }
                if path_l.contains(term) {
                    score += 6.0;
                    hit = true;
                }
                if content_l.contains(term) {
                    let count = content_l.matches(term).count().min(8) as f64;
                    score += 3.0 * count;
                    hit = true;
                }
                if !hit {
                    all_terms = false;
                    break;
                }
            }
            if !all_terms || score == 0.0 {
                continue;
            }
            let snippet = make_snippet(&content_l, &q_lower, &terms, &doc.title);
            hits.push(SearchHit {
                path: doc.path.clone(),
                title: doc.title.clone(),
                snippet,
                score,
                match_kind: match_kind.to_string(),
            });
        }
        hits.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.path.cmp(&b.path))
        });
        hits.truncate(limit);
        hits
    }
}

fn collect_docs(root: &Path, nodes: &[TreeNode], out: &mut Vec<PageDoc>) -> Result<()> {
    for node in nodes {
        if node.kind == "folder" {
            collect_docs(root, &node.children, out)?;
        } else {
            let page = read_page(root, &node.path)?;
            let title = page_title(&page.content);
            let hash = if page.hash.is_empty() {
                sha256_hex(page.content.as_bytes())
            } else {
                page.hash
            };
            out.push(PageDoc {
                path: page.path,
                title,
                content: page.content,
                hash,
            });
        }
    }
    Ok(())
}

fn make_snippet(content_lower: &str, q_lower: &str, terms: &[String], title: &str) -> String {
    let needles: Vec<&str> = std::iter::once(q_lower)
        .chain(terms.iter().map(|s| s.as_str()))
        .filter(|s| !s.is_empty())
        .collect();
    for needle in needles {
        if let Some(pos) = content_lower.find(needle) {
            let chars: Vec<char> = content_lower.chars().collect();
            // Convert byte position to a char index without assuming ASCII.
            let char_pos = content_lower[..pos].chars().count();
            let start = char_pos.saturating_sub(28);
            let end = (char_pos + needle.chars().count() + 60).min(chars.len());
            let slice: String = chars[start..end].iter().collect();
            let collapsed = slice.split_whitespace().collect::<Vec<_>>().join(" ");
            let prefix = if start > 0 { "…" } else { "" };
            let suffix = if end < chars.len() { "…" } else { "" };
            return format!("{prefix}{collapsed}{suffix}");
        }
    }
    format!("{title} · 标题匹配")
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceMatch {
    pub path: String,
    pub title: String,
    pub count: usize,
    pub snippet: String,
    pub hash: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplacePlan {
    pub matches: Vec<ReplaceMatch>,
    pub total: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceConflict {
    pub path: String,
    pub expected_hash: String,
    pub actual_hash: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceOutcome {
    pub replaced_files: usize,
    pub replaced_count: usize,
    pub files: Vec<String>,
    pub conflicts: Vec<ReplaceConflict>,
}

fn find_ranges(haystack: &str, needle: &str, case_sensitive: bool) -> Vec<(usize, usize)> {
    if needle.is_empty() || haystack.is_empty() {
        return Vec::new();
    }
    let (search_text, search_needle) = if case_sensitive {
        (haystack.to_string(), needle.to_string())
    } else {
        (haystack.to_lowercase(), needle.to_lowercase())
    };
    if search_text.len() != haystack.len() || search_needle.len() != needle.len() {
        // Case folding changed byte lengths (rare); fall back to exact matching
        // so positions remain valid for slicing the original content.
        if !case_sensitive {
            return find_ranges(haystack, needle, true);
        }
    }
    let mut ranges = Vec::new();
    let mut from = 0usize;
    while let Some(index) = search_text[from..].find(&search_needle) {
        let start = from + index;
        let end = start + search_needle.len();
        ranges.push((start, end));
        from = end.max(start + 1);
    }
    ranges
}

fn apply_replacements(content: &str, ranges: &[(usize, usize)], replacement: &str) -> String {
    let mut out = String::with_capacity(content.len());
    let mut last = 0usize;
    for &(start, end) in ranges {
        if start < last || end > content.len() {
            continue;
        }
        out.push_str(&content[last..start]);
        out.push_str(replacement);
        last = end;
    }
    out.push_str(&content[last..]);
    out
}

fn replace_snippet(content: &str, start: usize) -> String {
    let prefix_start = content[..start]
        .char_indices()
        .rev()
        .nth(22)
        .map(|(index, _)| index)
        .unwrap_or(0);
    let tail_end = content[start..]
        .char_indices()
        .nth(64)
        .map(|(index, _)| start + index)
        .unwrap_or(content.len());
    let mut snippet = content[prefix_start..tail_end]
        .replace(['\r', '\n', '\t'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if prefix_start > 0 {
        snippet = format!("…{snippet}");
    }
    if tail_end < content.len() {
        snippet.push('…');
    }
    snippet
}

fn collect_page_paths(nodes: &[TreeNode], out: &mut Vec<String>) {
    for node in nodes {
        if node.kind == "folder" {
            collect_page_paths(&node.children, out);
        } else {
            out.push(node.path.clone());
        }
    }
}

/// Preview cross-page literal replacement (no writes).
pub fn replace_preview(root: &Path, query: &str, case_sensitive: bool) -> Result<ReplacePlan> {
    let mut plan = ReplacePlan::default();
    if query.is_empty() {
        return Ok(plan);
    }
    let mut paths = Vec::new();
    collect_page_paths(&list_tree(root)?, &mut paths);
    for path in paths {
        let page = read_page(root, &path)?;
        let ranges = find_ranges(&page.content, query, case_sensitive);
        if ranges.is_empty() {
            continue;
        }
        plan.total += ranges.len();
        plan.matches.push(ReplaceMatch {
            path: page.path.clone(),
            title: page_title(&page.content),
            count: ranges.len(),
            snippet: replace_snippet(&page.content, ranges[0].0),
            hash: page.hash,
        });
    }
    Ok(plan)
}

/// Replace across all pages in a space. Each file is protected by a hash check
/// against external modifications; conflicting files are skipped and reported.
/// Writes go through `vault::write_page`, which records history snapshots.
pub fn replace_all(
    root: &Path,
    query: &str,
    replacement: &str,
    case_sensitive: bool,
    expected_hashes: Option<&HashMap<String, String>>,
) -> Result<ReplaceOutcome> {
    if query.is_empty() {
        return Err(crate::error::ZheyeError::InvalidName(
            "搜索内容不能为空".to_string(),
        ));
    }
    let mut outcome = ReplaceOutcome::default();
    let mut paths = Vec::new();
    collect_page_paths(&list_tree(root)?, &mut paths);
    for path in paths {
        let page = read_page(root, &path)?;
        let ranges = find_ranges(&page.content, query, case_sensitive);
        if ranges.is_empty() {
            continue;
        }
        if let Some(expected) = expected_hashes {
            let expected_hash = expected.get(&page.path).cloned().unwrap_or_default();
            if expected_hash != page.hash {
                outcome.conflicts.push(ReplaceConflict {
                    path: page.path,
                    expected_hash,
                    actual_hash: page.hash,
                });
                continue;
            }
        }
        let count = ranges.len();
        let next = apply_replacements(&page.content, &ranges, replacement);
        match crate::vault::write_page(root, &page.path, &next, Some(&page.hash)) {
            Ok(written) => {
                outcome.replaced_files += 1;
                outcome.replaced_count += count;
                outcome.files.push(written.path);
            }
            Err(crate::error::ZheyeError::Conflict {
                current_hash,
                conflict_path,
            }) => outcome.conflicts.push(ReplaceConflict {
                path: conflict_path,
                expected_hash: page.hash,
                actual_hash: current_hash,
            }),
            Err(err) => return Err(err),
        }
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write(root: &Path, rel: &str, content: &str) {
        let abs = root.join(rel);
        fs::create_dir_all(abs.parent().unwrap()).unwrap();
        fs::write(abs, content).unwrap();
    }

    #[test]
    fn builds_and_searches_titles_and_content() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(
            root,
            "alpha.md",
            "# Alpha Project\n\nWe decided to use Rust for 折页.\n",
        );
        write(root, "notes/beta.md", "# Beta\n\nDeadline is 2026-12-31.\n");
        write(root, "assets/skip.md", "# skip\n\nhidden");
        let index = SearchIndex::build(root).unwrap();
        assert_eq!(index.len(), 2);
        let hits = index.search("rust", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "alpha.md");
        assert!(hits[0].snippet.to_lowercase().contains("rust"));
        let hits = index.search("Beta", 10);
        assert_eq!(hits[0].path, "notes/beta.md");
        assert_eq!(hits[0].match_kind, "title");
        let hits = index.search("deadline 2026", 10);
        assert_eq!(hits.len(), 1);
        let hits = index.search("not-in-notes", 10);
        assert!(hits.is_empty());
        // Multi-term requires all terms.
        assert!(index.search("rust beta", 10).is_empty());
    }

    #[test]
    fn refresh_and_remove() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "a.md", "# A\n\nfirst");
        let mut index = SearchIndex::build(root).unwrap();
        write(root, "a.md", "# A\n\nsecond");
        index.refresh_path(root, "a.md").unwrap();
        assert!(index.search("first", 5).is_empty());
        assert_eq!(index.search("second", 5).len(), 1);
        fs::remove_file(root.join("a.md")).unwrap();
        index.refresh_path(root, "a.md").unwrap();
        assert!(index.is_empty());
    }

    #[test]
    fn previews_and_replaces_across_pages_with_conflict_check() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "a.md", "# A\n\n旧词 和 旧词");
        write(root, "notes/b.md", "# B\n\n旧词");
        let plan = replace_preview(root, "旧词", true).unwrap();
        assert_eq!(plan.total, 3);
        assert_eq!(plan.matches.len(), 2);
        let expected: HashMap<String, String> = plan
            .matches
            .iter()
            .map(|item| (item.path.clone(), item.hash.clone()))
            .collect();

        // External modification after preview must be skipped, not overwritten.
        write(root, "notes/b.md", "# B\n\n旧词 被外部修改");
        let outcome = replace_all(root, "旧词", "新词", true, Some(&expected)).unwrap();
        assert_eq!(outcome.replaced_files, 1);
        assert_eq!(outcome.replaced_count, 2);
        assert_eq!(outcome.conflicts.len(), 1);
        assert_eq!(outcome.conflicts[0].path, "notes/b.md");
        assert!(fs::read_to_string(root.join("a.md"))
            .unwrap()
            .contains("新词 和 新词"));
        assert!(fs::read_to_string(root.join("notes/b.md"))
            .unwrap()
            .contains("旧词 被外部修改"));
        assert!(!crate::history::list_history(root, "a.md")
            .unwrap()
            .is_empty());

        assert!(replace_all(root, "", "x", true, None).is_err());
        write(root, "c.md", "# C\n\nABC");
        let plan = replace_preview(root, "abc", false).unwrap();
        assert_eq!(plan.total, 1);
        let outcome = replace_all(root, "abc", "xyz", false, None).unwrap();
        assert_eq!(outcome.replaced_count, 1);
        assert!(fs::read_to_string(root.join("c.md"))
            .unwrap()
            .contains("xyz"));
    }
}
