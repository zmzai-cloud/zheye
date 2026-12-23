use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::util::atomic_write;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub created_at_ms: u64,
}

fn bookmarks_path(root: &Path) -> std::path::PathBuf {
    root.join(".tome").join("bookmarks.json")
}

pub fn load_bookmarks(root: &Path) -> Result<Vec<Bookmark>> {
    let path = bookmarks_path(root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(&path)?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn save_bookmarks(root: &Path, bookmarks: &[Bookmark]) -> Result<Vec<Bookmark>> {
    let mut list = bookmarks.to_vec();
    list.retain(|bookmark| !bookmark.path.trim().is_empty() && !bookmark.snippet.trim().is_empty());
    list.truncate(500);
    atomic_write(&bookmarks_path(root), &serde_json::to_vec_pretty(&list)?)?;
    Ok(list)
}

fn rewrite_path(path: &str, old: &str, new: &str, is_dir: bool) -> String {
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

/// Update bookmark paths after a page or folder move.
pub fn rewrite_paths(root: &Path, old: &str, new: &str, is_dir: bool) -> Result<()> {
    let list = load_bookmarks(root)?;
    let changed = list
        .iter()
        .any(|bookmark| rewrite_path(&bookmark.path, old, new, is_dir) != bookmark.path);
    if !changed {
        return Ok(());
    }
    let next: Vec<Bookmark> = list
        .into_iter()
        .map(|mut bookmark| {
            bookmark.path = rewrite_path(&bookmark.path, old, new, is_dir);
            bookmark
        })
        .collect();
    save_bookmarks(root, &next)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bookmarks_round_trip_and_drop_invalid_rows() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        assert!(load_bookmarks(&root).unwrap().is_empty());
        let saved = save_bookmarks(
            &root,
            &[
                Bookmark {
                    id: "b1".into(),
                    path: "Note.md".into(),
                    title: "Note".into(),
                    snippet: "important sentence".into(),
                    created_at_ms: 10,
                },
                Bookmark {
                    id: "b2".into(),
                    path: "Note.md".into(),
                    title: "Note".into(),
                    snippet: "  ".into(),
                    created_at_ms: 11,
                },
            ],
        )
        .unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(load_bookmarks(&root).unwrap(), saved);
    }
}
