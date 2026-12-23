use std::fs;
use std::path::Path;

use crate::error::Result;
use crate::util::atomic_write;
use crate::vault::normalize_rel;

fn readonly_path(root: &Path) -> std::path::PathBuf {
    root.join(".tome").join("readonly.json")
}

pub fn load_readonly(root: &Path) -> Result<Vec<String>> {
    let path = readonly_path(root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(&path)?;
    let mut list: Vec<String> = serde_json::from_slice(&bytes)?;
    list.sort();
    list.dedup();
    Ok(list)
}

/// Toggle read-only for a page. Returns the normalized sorted list.
pub fn set_readonly(root: &Path, rel: &str, readonly: bool) -> Result<Vec<String>> {
    let norm = normalize_rel(rel)?;
    let mut list = load_readonly(root)?;
    if readonly {
        if !list.iter().any(|path| path == &norm) {
            list.push(norm);
        }
    } else {
        list.retain(|path| path != &norm);
    }
    list.sort();
    atomic_write(&readonly_path(root), &serde_json::to_vec_pretty(&list)?)?;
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

/// Update stored read-only paths after a page or folder move.
pub fn rewrite_paths(root: &Path, old: &str, new: &str, is_dir: bool) -> Result<()> {
    let list = load_readonly(root)?;
    let changed = list
        .iter()
        .any(|path| rewrite_path(path, old, new, is_dir) != *path);
    if !changed {
        return Ok(());
    }
    let mut next: Vec<String> = list
        .into_iter()
        .map(|path| rewrite_path(&path, old, new, is_dir))
        .collect();
    next.sort();
    next.dedup();
    atomic_write(&readonly_path(root), &serde_json::to_vec_pretty(&next)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readonly_list_toggles() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        assert!(load_readonly(&root).unwrap().is_empty());
        let list = set_readonly(&root, "Note.md", true).unwrap();
        assert_eq!(list, vec!["Note.md"]);
        let list = set_readonly(&root, "Note.md", true).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(load_readonly(&root).unwrap(), list);
        let list = set_readonly(&root, "Note.md", false).unwrap();
        assert!(list.is_empty());
    }
}
