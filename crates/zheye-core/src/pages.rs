//! Stable page identity persisted in `.tome/pages.json`.
//!
//! Each space-relative path maps to a 32-hex page id. Document ids sent to the
//! memory service are derived as `tome-<pageId>` so renaming or moving a page
//! keeps its document identity. Existing pages without a mapping receive the
//! legacy path-derived id, which matches the previous `tome-<sha256>` formula
//! and therefore needs no migration for already-synced documents.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

use crate::error::{Result, ZheyeError};
use crate::util::atomic_write;
use crate::vault;

static PAGES_LOCK: Mutex<()> = Mutex::new(());
const PAGES_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug)]
struct PagesIndex {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    pages: BTreeMap<String, String>,
}

fn default_version() -> u32 {
    PAGES_VERSION
}

impl Default for PagesIndex {
    fn default() -> Self {
        Self {
            version: PAGES_VERSION,
            pages: BTreeMap::new(),
        }
    }
}

fn index_path(root: &Path) -> PathBuf {
    root.join(".tome").join("pages.json")
}

fn load_index(root: &Path) -> Result<PagesIndex> {
    let path = index_path(root);
    match std::fs::read(&path) {
        Ok(bytes) => match serde_json::from_slice::<PagesIndex>(&bytes) {
            Ok(mut index) => {
                if index.version == 0 {
                    index.version = PAGES_VERSION;
                }
                Ok(index)
            }
            // A damaged index must not make every page unreadable; rebuild lazily.
            Err(_) => Ok(PagesIndex::default()),
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(PagesIndex::default()),
        Err(err) => Err(ZheyeError::Io(err)),
    }
}

fn save_index(root: &Path, index: &PagesIndex) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(index)
        .map_err(|err| ZheyeError::Io(std::io::Error::other(err.to_string())))?;
    atomic_write(&index_path(root), &bytes)?;
    Ok(())
}

fn is_valid_page_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn legacy_page_id(space_id: &str, normalized_path: &str) -> String {
    let nfc: String = normalized_path.nfc().collect();
    let digest = Sha256::digest(format!("{space_id}\0{nfc}").as_bytes());
    let hex = hex::encode(digest);
    hex[..32].to_string()
}

// A moved page may still own the ID derived from a newly reused path.
fn available_id(space_id: &str, path: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut candidate = legacy_page_id(space_id, path);
    let mut salt = 1u32;
    while taken(&candidate) {
        candidate = legacy_page_id(&format!("{space_id}#{salt}"), path);
        salt += 1;
    }
    candidate
}

/// Return the stable page id for a path, creating (and persisting) a mapping
/// when the page has never been seen before.
pub fn ensure_page_id(root: &Path, space_id: &str, path: &str) -> Result<String> {
    let normalized = vault::normalize_rel(path)?;
    let _guard = PAGES_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let mut index = load_index(root)?;
    if let Some(existing) = index.pages.get(&normalized) {
        if is_valid_page_id(existing) {
            return Ok(existing.clone());
        }
    }
    let candidate = available_id(space_id, &normalized, |candidate| {
        index.pages.values().any(|id| id == candidate)
    });
    index.pages.insert(normalized.clone(), candidate.clone());
    save_index(root, &index)?;
    Ok(candidate)
}

/// Stable document id for the memory service: `tome-<pageId>`.
pub fn document_id_for_path(root: &Path, space_id: &str, path: &str) -> Result<String> {
    ensure_page_id(root, space_id, path).map(|id| format!("tome-{id}"))
}

/// Reconcile the index with the current page tree and return path → documentId.
/// Stale mappings for deleted pages are pruned.
pub fn page_document_ids(root: &Path, space_id: &str) -> Result<BTreeMap<String, String>> {
    let tree = vault::list_tree(root)?;
    let mut raw_paths = Vec::new();
    collect_pages(&tree, &mut raw_paths);
    let paths: Vec<String> = raw_paths
        .into_iter()
        .filter_map(|path| vault::normalize_rel(&path).ok())
        .collect();
    let _guard = PAGES_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let mut index = load_index(root)?;
    let present: HashSet<&str> = paths.iter().map(String::as_str).collect();
    let before = index.pages.len();
    index
        .pages
        .retain(|path, _| present.contains(path.as_str()));
    let mut changed = before != index.pages.len();
    let mut assigned: HashSet<String> = index.pages.values().cloned().collect();
    for path in &paths {
        if !index.pages.get(path).is_some_and(|id| is_valid_page_id(id)) {
            let id = available_id(space_id, path, |candidate| assigned.contains(candidate));
            assigned.insert(id.clone());
            index.pages.insert(path.clone(), id);
            changed = true;
        }
    }
    if changed {
        save_index(root, &index)?;
    }
    Ok(paths
        .into_iter()
        .filter_map(|path| {
            index
                .pages
                .get(&path)
                .map(|id| (path, format!("tome-{id}")))
        })
        .collect())
}

/// Expose the raw mapping for diagnostics/tests.
pub fn load_page_ids(root: &Path) -> Result<BTreeMap<String, String>> {
    Ok(load_index(root)?.pages)
}

fn collect_pages(nodes: &[vault::TreeNode], out: &mut Vec<String>) {
    for node in nodes {
        if node.kind == "page" {
            out.push(node.path.clone());
        }
        if !node.children.is_empty() {
            collect_pages(&node.children, out);
        }
    }
}

/// Preserve page ids across rename/move (including folder prefixes).
pub fn rename_paths(root: &Path, old: &str, new: &str, is_dir: bool) -> Result<usize> {
    let old_norm = vault::normalize_rel(old)?;
    let new_norm = vault::normalize_rel(new)?;
    if old_norm == new_norm {
        return Ok(0);
    }
    let _guard = PAGES_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let mut index = load_index(root)?;
    let prefix = format!("{old_norm}/");
    let keys: Vec<String> = index.pages.keys().cloned().collect();
    let mut moved: Vec<(String, String)> = Vec::new();
    for key in keys {
        if key == old_norm {
            if let Some(id) = index.pages.remove(&key) {
                moved.push((new_norm.clone(), id));
            }
        } else if let (true, Some(rest)) = (is_dir, key.strip_prefix(&prefix)) {
            if let Some(id) = index.pages.remove(&key) {
                moved.push((format!("{new_norm}/{rest}"), id));
            }
        }
    }
    let count = moved.len();
    for (path, id) in moved {
        index.pages.insert(path, id);
    }
    if count > 0 {
        save_index(root, &index)?;
    }
    Ok(count)
}

/// Drop mappings for a page/folder removed from the active tree (e.g. trash).
pub fn remove_paths(root: &Path, old: &str, is_dir: bool) -> Result<usize> {
    let old_norm = vault::normalize_rel(old)?;
    let _guard = PAGES_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let mut index = load_index(root)?;
    let prefix = format!("{old_norm}/");
    let keys: Vec<String> = index.pages.keys().cloned().collect();
    let mut removed = 0usize;
    for key in keys {
        if (key == old_norm || (is_dir && key.starts_with(&prefix)))
            && index.pages.remove(&key).is_some()
        {
            removed += 1;
        }
    }
    if removed > 0 {
        save_index(root, &index)?;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(root.join(".tome")).unwrap();
        fs::write(root.join("A.md"), "# A\n").unwrap();
        fs::create_dir_all(root.join("Notes")).unwrap();
        fs::write(root.join("Notes/B.md"), "# B\n").unwrap();
        (dir, root)
    }

    #[test]
    fn assigns_legacy_ids_and_persists_index() {
        let (_dir, root) = setup();
        let id = ensure_page_id(&root, "sp_1", "A.md").unwrap();
        assert_eq!(id.len(), 32);
        assert!(is_valid_page_id(&id));
        assert_eq!(ensure_page_id(&root, "sp_1", "A.md").unwrap(), id);
        let doc_id = document_id_for_path(&root, "sp_1", "A.md").unwrap();
        assert_eq!(doc_id, format!("tome-{id}"));
        // Legacy formula equality: existing synced documents keep their ids.
        let legacy = crate::sync::page_document_id("sp_1", "A.md");
        assert_eq!(doc_id, legacy);
        let index = load_page_ids(&root).unwrap();
        assert_eq!(index.get("A.md"), Some(&id));
        assert!(root.join(".tome/pages.json").exists());
    }

    #[test]
    fn rename_and_move_preserve_ids_for_pages_and_folders() {
        let (_dir, root) = setup();
        let a_id = ensure_page_id(&root, "sp_1", "A.md").unwrap();
        let b_id = ensure_page_id(&root, "sp_1", "Notes/B.md").unwrap();
        assert_eq!(rename_paths(&root, "A.md", "Renamed.md", false).unwrap(), 1);
        let ids = load_page_ids(&root).unwrap();
        assert_eq!(ids.get("Renamed.md"), Some(&a_id));
        assert!(!ids.contains_key("A.md"));
        assert_eq!(rename_paths(&root, "Notes", "Archive", true).unwrap(), 1);
        let ids = load_page_ids(&root).unwrap();
        assert_eq!(ids.get("Archive/B.md"), Some(&b_id));
        assert!(!ids.contains_key("Notes/B.md"));
        assert_eq!(remove_paths(&root, "Archive", true).unwrap(), 1);
        let remaining = load_page_ids(&root).unwrap();
        assert_eq!(remaining.get("Renamed.md"), Some(&a_id));
        assert!(!remaining.contains_key("Archive/B.md"));
    }

    #[test]
    fn page_document_ids_reconciles_and_prunes() {
        let (_dir, root) = setup();
        ensure_page_id(&root, "sp_1", "Gone.md").unwrap();
        let map = page_document_ids(&root, "sp_1").unwrap();
        assert_eq!(map.len(), 2);
        assert!(map.contains_key("A.md"));
        assert!(map.contains_key("Notes/B.md"));
        assert!(!map.contains_key("Gone.md"));
        let ids = load_page_ids(&root).unwrap();
        assert!(!ids.contains_key("Gone.md"));
        assert!(map["A.md"].starts_with("tome-"));
    }

    #[test]
    fn reusing_a_moved_path_does_not_overwrite_the_original_document() {
        let (_dir, root) = setup();
        let old = document_id_for_path(&root, "s", "A.md").unwrap();
        fs::rename(root.join("A.md"), root.join("Moved.md")).unwrap();
        rename_paths(&root, "A.md", "Moved.md", false).unwrap();
        fs::write(root.join("A.md"), "unrelated").unwrap();
        let ids = page_document_ids(&root, "s").unwrap();
        assert_eq!(ids["Moved.md"], old);
        assert_ne!(ids["A.md"], old);
        assert_eq!(
            document_id_for_path(&root, "s", "A.md").unwrap(),
            ids["A.md"]
        );
    }

    #[test]
    fn corrupt_index_recovers_by_rebuilding() {
        let (_dir, root) = setup();
        fs::write(root.join(".tome/pages.json"), "{not json").unwrap();
        let map = page_document_ids(&root, "sp_1").unwrap();
        assert_eq!(map.len(), 2);
        let ids = load_page_ids(&root).unwrap();
        assert_eq!(ids.len(), 2);
    }
}
