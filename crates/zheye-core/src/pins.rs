use std::fs;
use std::path::Path;

use crate::error::Result;
use crate::util::atomic_write;
use crate::vault::normalize_rel;

fn pins_path(root: &Path) -> std::path::PathBuf {
    root.join(".tome").join("pins.json")
}

pub fn load_pins(root: &Path) -> Result<Vec<String>> {
    let path = pins_path(root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(&path)?;
    let list: Vec<String> = serde_json::from_slice(&bytes)?;
    Ok(list)
}

/// Deduplicate, validate and persist pinned page paths for one space.
pub fn save_pins(root: &Path, paths: &[String]) -> Result<Vec<String>> {
    let mut list: Vec<String> = Vec::new();
    for raw in paths {
        let Ok(norm) = normalize_rel(raw) else {
            continue;
        };
        if !list.contains(&norm) {
            list.push(norm);
        }
        if list.len() >= 50 {
            break;
        }
    }
    atomic_write(&pins_path(root), &serde_json::to_vec_pretty(&list)?)?;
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

/// Update pinned paths after a page or folder move.
pub fn rewrite_paths(root: &Path, old: &str, new: &str, is_dir: bool) -> Result<()> {
    let list = load_pins(root)?;
    let changed = list
        .iter()
        .any(|path| rewrite_path(path, old, new, is_dir) != *path);
    if !changed {
        return Ok(());
    }
    let next: Vec<String> = list
        .into_iter()
        .map(|path| rewrite_path(&path, old, new, is_dir))
        .collect();
    save_pins(root, &next)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_round_trip_and_validate_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        assert!(load_pins(&root).unwrap().is_empty());
        let saved = save_pins(
            &root,
            &[
                "Note.md".into(),
                "../outside.md".into(),
                "Note.md".into(),
                "Folder/Inner.md".into(),
            ],
        )
        .unwrap();
        assert_eq!(saved, vec!["Note.md", "Folder/Inner.md"]);
        assert_eq!(load_pins(&root).unwrap(), saved);
    }
}
