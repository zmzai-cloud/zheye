use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{Result, ZheyeError};
use crate::util::{atomic_write, now_ms};
use crate::vault;

pub const TRASH_MAX_AGE_MS: u64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    pub id: String,
    pub original_path: String,
    pub deleted_at_ms: u64,
    pub is_folder: bool,
}

fn meta_path(root: &Path, id: &str) -> std::path::PathBuf {
    root.join(".tome")
        .join("trash")
        .join(format!("{id}.meta.json"))
}

pub fn record_trash_meta(
    root: &Path,
    id: &str,
    original_path: &str,
    is_folder: bool,
) -> Result<()> {
    let entry = TrashEntry {
        id: id.to_string(),
        original_path: original_path.to_string(),
        deleted_at_ms: now_ms(),
        is_folder,
    };
    atomic_write(&meta_path(root, id), &serde_json::to_vec_pretty(&entry)?)?;
    Ok(())
}

fn remove_path(path: &Path) {
    if path.is_dir() {
        let _ = fs::remove_dir_all(path);
    } else {
        let _ = fs::remove_file(path);
    }
}

/// List recoverable trash entries, pruning entries older than 30 days.
pub fn list_trash(root: &Path) -> Result<Vec<TrashEntry>> {
    let dir = root.join(".tome").join("trash");
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let now = now_ms();
    let mut entries = Vec::new();
    for item in fs::read_dir(&dir)? {
        let path = item?.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.ends_with(".meta.json") {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(meta) = serde_json::from_slice::<TrashEntry>(&bytes) else {
            continue;
        };
        let stored = dir.join(&meta.id);
        if !stored.exists() {
            let _ = fs::remove_file(&path);
            continue;
        }
        if now.saturating_sub(meta.deleted_at_ms) > TRASH_MAX_AGE_MS {
            remove_path(&stored);
            let _ = fs::remove_file(&path);
            continue;
        }
        entries.push(TrashEntry {
            id: meta.id,
            original_path: meta.original_path,
            deleted_at_ms: meta.deleted_at_ms,
            is_folder: meta.is_folder,
        });
    }
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.deleted_at_ms));
    Ok(entries)
}

fn unique_restore_name(parent: &Path, name: &str) -> String {
    if !parent.join(name).exists() {
        return name.to_string();
    }
    let path = Path::new(name);
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|value| format!(".{value}"))
        .unwrap_or_default();
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let mut counter = 2u32;
    loop {
        let candidate = format!("{stem} {counter}{ext}");
        if !parent.join(&candidate).exists() {
            return candidate;
        }
        counter += 1;
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains("..")
        && !id.starts_with('.')
}

/// Restore an item back to its original location. If something already exists
/// there, append a counter instead of overwriting. Returns the restored path.
pub fn restore_trash(root: &Path, id: &str) -> Result<String> {
    if !valid_id(id) {
        return Err(ZheyeError::InvalidPath("回收站条目无效".to_string()));
    }
    let dir = root.join(".tome").join("trash");
    let bytes = fs::read(meta_path(root, id))
        .map_err(|_| ZheyeError::NotFound(format!("回收站条目 {id}")))?;
    let meta: TrashEntry = serde_json::from_slice(&bytes)?;
    if meta.id != id {
        return Err(ZheyeError::InvalidPath("回收站条目不一致".to_string()));
    }
    let stored = dir.join(&meta.id);
    if !stored.exists() {
        return Err(ZheyeError::NotFound(format!("回收站文件 {id}")));
    }
    let root = vault::canonical_root(root)?;
    let norm = vault::normalize_rel(&meta.original_path)?;
    let (parent_rel, name) = norm.rsplit_once('/').unwrap_or(("", norm.as_str()));
    let parent = if parent_rel.is_empty() {
        root.clone()
    } else {
        root.join(parent_rel)
    };
    fs::create_dir_all(&parent)?;
    let target_name = unique_restore_name(&parent, name);
    fs::rename(&stored, parent.join(&target_name))?;
    let _ = fs::remove_file(meta_path(&root, id));
    Ok(if parent_rel.is_empty() {
        target_name
    } else {
        format!("{parent_rel}/{target_name}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trash_lists_restores_and_handles_name_collisions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        let page = vault::create_page(&root, None, Some("Note")).unwrap();
        let trashed = vault::trash_entry(&root, &page.path).unwrap();
        assert!(trashed.starts_with(".tome/trash/"));
        assert!(!root.join(&page.path).exists());
        let entries = list_trash(&root).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].original_path, "Note.md");
        assert!(!entries[0].is_folder);

        // Create a new page taking the old name, then restore: gets a counter.
        vault::create_page(&root, None, Some("Note")).unwrap();
        let restored = restore_trash(&root, &entries[0].id).unwrap();
        assert_eq!(restored, "Note 2.md");
        assert!(root.join("Note 2.md").exists());
        assert!(list_trash(&root).unwrap().is_empty());

        // Folders are restorable too.
        let folder = vault::create_folder(&root, None, "Folder").unwrap();
        vault::create_page(&root, Some(&folder), Some("Inner")).unwrap();
        vault::trash_entry(&root, &folder).unwrap();
        let entries = list_trash(&root).unwrap();
        assert!(entries[0].is_folder);
        let restored_folder = restore_trash(&root, &entries[0].id).unwrap();
        assert_eq!(restored_folder, "Folder");
        assert!(root.join("Folder/Inner.md").exists());
    }
}
