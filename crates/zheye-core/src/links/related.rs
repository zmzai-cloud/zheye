//! Lightweight recommendations from the same pages already loaded for backlinks.
//! No lookup here reads a file, writes an index, or sends note text elsewhere.

use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::PageData;

const MAX_RELATED: usize = 3;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RelatedPage {
    pub path: String,
    pub title: String,
    pub shared_tag: Option<String>,
    pub shared_target: Option<String>,
    pub title_match: bool,
}

fn is_note(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    !lower.ends_with(".db.md") && !lower.ends_with(".db.markdown")
}

fn title(page: &PageData) -> &str {
    if page.title == "未命名" {
        Path::new(&page.path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
    } else {
        &page.title
    }
}

/// Match whole words or adjacent Han characters. Avoid title boilerplate and
/// bound work on pages that accidentally start with a very long heading.
fn title_terms(title: &str) -> HashSet<String> {
    let mut words = HashSet::new();
    let mut word = String::new();
    let mut previous = None;
    for ch in title.chars().take(96).chain([' ']) {
        let han = matches!(ch as u32, 0x3400..=0x4dbf | 0x4e00..=0x9fff);
        if han {
            if let Some(first) = previous {
                let pair = format!("{first}{ch}");
                if !matches!(
                    pair.as_str(),
                    "笔记" | "记录" | "会议" | "纪要" | "计划" | "总结" | "项目" | "未命" | "命名"
                ) {
                    words.insert(pair);
                }
            }
        }
        previous = han.then_some(ch);
        if !han && ch.is_alphanumeric() {
            word.push(ch);
        } else if !word.is_empty() {
            if word.chars().count() >= 4 && word.chars().any(char::is_alphabetic) {
                let token = word.to_lowercase();
                if !matches!(
                    token.as_str(),
                    "note" | "notes" | "meeting" | "project" | "untitled"
                ) {
                    words.insert(token);
                }
            }
            word.clear();
        }
    }
    words
}

pub(super) struct Ranker<'a> {
    tags: HashSet<&'a str>,
    targets: HashSet<&'a str>,
    terms: HashSet<String>,
    best: Vec<(u8, RelatedPage)>,
}

impl<'a> Ranker<'a> {
    pub(super) fn new(page: &'a PageData, outgoing: &'a [String]) -> Option<Self> {
        if !is_note(&page.path) {
            return None;
        }
        Some(Self {
            tags: page.tags.iter().map(String::as_str).collect(),
            targets: outgoing
                .iter()
                .map(String::as_str)
                .filter(|p| is_note(p))
                .collect(),
            terms: title_terms(title(page)),
            best: Vec::with_capacity(MAX_RELATED + 1),
        })
    }

    pub(super) fn links_to(&self, path: &str) -> bool {
        self.targets.contains(path)
    }

    pub(super) fn consider(&mut self, page: &PageData, shared_target: Option<String>) {
        // Inbound links have already been separated by the caller. Only show
        // new connections, without duplicating either existing direction.
        if !is_note(&page.path) || self.links_to(&page.path) {
            return;
        }
        let tag = page
            .tags
            .iter()
            .find(|tag| self.tags.contains(tag.as_str()) && tag.chars().count() <= 80);
        let title_match =
            !self.terms.is_empty() && !self.terms.is_disjoint(&title_terms(title(page)));
        // Explicit tags outweigh shared destinations; title similarity is
        // weaker on its own. Break ties by path, independent of file mtimes.
        let score = 4 * u8::from(tag.is_some())
            + 3 * u8::from(shared_target.is_some())
            + 2 * u8::from(title_match);
        if score == 0 {
            return;
        }
        let pos = self
            .best
            .partition_point(|(s, item)| *s > score || (*s == score && item.path < page.path));
        if pos >= MAX_RELATED {
            return;
        }
        self.best.insert(
            pos,
            (
                score,
                RelatedPage {
                    path: page.path.clone(),
                    title: title(page).chars().take(160).collect(),
                    shared_tag: tag.cloned(),
                    shared_target,
                    title_match,
                },
            ),
        );
        self.best.truncate(MAX_RELATED);
    }

    pub(super) fn finish(self) -> Vec<RelatedPage> {
        self.best.into_iter().map(|(_, page)| page).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::super::page_links;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn ranks_unlinked_notes_and_preserves_backlinks() {
        let root = tempdir().unwrap();
        for (path, content) in [
            ("地图.md", "# 城市地图"),
            ("路线.md", "# 西湖路线\n\n#杭州 [[地图|导览]] [[去过]]"),
            ("去过.md", "# 西湖旧事\n\n#杭州 [[地图]]"),
            (
                "回链.md",
                "# 西湖回顾\n\n#杭州 [[路线#计划|见路线]] [[地图]]",
            ),
            ("甲.md", "# 西湖游记\n\n#杭州 [[地图#景点]]\n\n不回传的正文"),
            ("乙.md", "# 门票\n\n#杭州"),
            ("丙.md", "# 车站\n\n[[地图]]"),
            ("丁.md", "# 西湖散步"),
            ("无关.md", "# 不相关\n\n`#杭州`"),
        ] {
            fs::write(root.path().join(path), content).unwrap();
        }
        let result = page_links(root.path(), "路线.md").unwrap();
        assert_eq!(result.backlinks.len(), 1);
        assert_eq!(result.backlinks[0].path, "回链.md");
        assert_eq!(result.outgoing, ["地图.md", "去过.md"]);
        assert_eq!(result.related.len(), 3);
        let first = &result.related[0];
        assert_eq!(first.path, "甲.md");
        assert_eq!(first.shared_tag.as_deref(), Some("杭州"));
        assert_eq!(first.shared_target.as_deref(), Some("地图.md"));
        assert!(first.title_match);
        assert_eq!(result.related[1].path, "乙.md");
        assert_eq!(result.related[2].path, "丙.md");
        assert!(!serde_json::to_string(&result.related)
            .unwrap()
            .contains("不回传的正文"));
        fs::write(root.path().join("路线.md"), "# 西湖路线\n\n[[甲.md]]").unwrap();
        let refreshed = page_links(root.path(), "路线.md").unwrap();
        assert_eq!(refreshed.related[0].path, "丁.md");
        assert!(refreshed.related.iter().any(|item| item.path == "去过.md"));
        assert!(!refreshed.related.iter().any(|item| item.path == "甲.md"));
    }

    #[test]
    fn excludes_non_notes_unresolved_targets_and_files_outside_the_space() {
        let root = tempdir().unwrap();
        let space = root.path().join("space");
        fs::create_dir_all(space.join("assets")).unwrap();
        fs::create_dir_all(space.join("photo.assets")).unwrap();
        for path in [
            "A.md",
            "data.DB.MD",
            ".hidden.md",
            "assets/one.md",
            "photo.assets/two.md",
            "other.txt",
            "../external.md",
        ] {
            fs::write(space.join(path), "#tag [[missing]] [[data.DB.MD]]").unwrap();
        }
        fs::write(space.join("B.md"), "[[missing]] [[data.DB.MD]]").unwrap();
        fs::write(space.join("C.md"), "```text\n#tag\n```").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.path().join("external.md"), space.join("link.md")).unwrap();
        assert!(page_links(&space, "A.md").unwrap().related.is_empty());
        assert!(page_links(&space, "data.DB.MD").unwrap().related.is_empty());
        assert!(page_links(&space, "removed.md").unwrap().related.is_empty());
        assert!(page_links(&space, "../external.md").is_err());
    }

    #[test]
    fn full_paths_disambiguate_copied_links_and_ranking_is_stable() {
        let root = tempdir().unwrap();
        for dir in ["a", "b", "c", "d", "e"] {
            fs::create_dir(root.path().join(dir)).unwrap();
            fs::write(root.path().join(dir).join("Note.md"), "# Research plan").unwrap();
        }
        fs::write(
            root.path().join("a/Start.md"),
            "# Research notes\n\n[[c/Note.md]]",
        )
        .unwrap();
        let links = page_links(root.path(), "a/Start.md").unwrap();
        assert_eq!(links.outgoing, ["c/Note.md"]);
        let order: Vec<_> = links
            .related
            .iter()
            .map(|note| note.path.as_str())
            .collect();
        assert_eq!(order, ["a/Note.md", "b/Note.md", "d/Note.md"]);
        assert_eq!(
            links.related,
            page_links(root.path(), "a/Start.md").unwrap().related
        );
        assert!(links.related.iter().all(|note| note.title_match));
    }
}
