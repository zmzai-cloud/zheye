use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{Result, ZheyeError};
use crate::util::{atomic_write, now_ms, sha256_hex};
use crate::vault::{self, normalize_rel, PageContent};

pub const SNAPSHOT_COALESCE_MS: u64 = 10 * 60 * 1000;
pub const MAX_SNAPSHOTS: usize = 100;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySnapshot {
    pub id: String,
    pub path: String,
    pub saved_at_ms: u64,
    pub content: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub saved_at_ms: u64,
    pub bytes: usize,
}

fn history_dir(root: &Path, rel: &str) -> Result<PathBuf> {
    let norm = normalize_rel(rel)?;
    let key = &sha256_hex(norm.as_bytes())[..16];
    Ok(root.join(".tome").join("history").join(key))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id.chars().all(|ch| ch.is_ascii_digit() || ch == '-')
        && !id.starts_with('-')
        && !id.ends_with('-')
}

fn read_entries(dir: &Path) -> Result<Vec<HistoryEntry>> {
    let mut entries = Vec::new();
    let Ok(read_dir) = fs::read_dir(dir) else {
        return Ok(entries);
    };
    for item in read_dir.flatten() {
        let path = item.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(snapshot) = serde_json::from_slice::<HistorySnapshot>(&bytes) else {
            continue;
        };
        entries.push(HistoryEntry {
            id: snapshot.id,
            saved_at_ms: snapshot.saved_at_ms,
            bytes: snapshot.content.len(),
        });
    }
    entries.sort_by(|a, b| {
        b.saved_at_ms
            .cmp(&a.saved_at_ms)
            .then_with(|| b.id.cmp(&a.id))
    });
    Ok(entries)
}

/// Record the current page content as a version snapshot.
/// Saves within 10 minutes of the latest snapshot are coalesced (skipped);
/// at most 100 snapshots are kept per page.
pub fn record_snapshot(root: &Path, rel: &str, content: &str) -> Result<Option<HistoryEntry>> {
    let dir = history_dir(root, rel)?;
    fs::create_dir_all(&dir)?;
    let mut entries = read_entries(&dir)?;
    let now = now_ms();
    if let Some(latest) = entries.first() {
        if now.saturating_sub(latest.saved_at_ms) < SNAPSHOT_COALESCE_MS {
            return Ok(None);
        }
    }
    let mut id = now.to_string();
    let mut counter = 2u32;
    while dir.join(format!("{id}.json")).exists() {
        id = format!("{now}-{counter}");
        counter += 1;
    }
    let snapshot = HistorySnapshot {
        id: id.clone(),
        path: normalize_rel(rel)?,
        saved_at_ms: now,
        content: content.to_string(),
    };
    atomic_write(
        &dir.join(format!("{id}.json")),
        &serde_json::to_vec(&snapshot)?,
    )?;
    entries.push(HistoryEntry {
        id: id.clone(),
        saved_at_ms: now,
        bytes: content.len(),
    });
    entries.sort_by(|a, b| {
        b.saved_at_ms
            .cmp(&a.saved_at_ms)
            .then_with(|| b.id.cmp(&a.id))
    });
    if entries.len() > MAX_SNAPSHOTS {
        for old in &entries[MAX_SNAPSHOTS..] {
            let _ = fs::remove_file(dir.join(format!("{}.json", old.id)));
        }
        entries.truncate(MAX_SNAPSHOTS);
    }
    Ok(entries.into_iter().find(|entry| entry.id == id))
}

pub fn list_history(root: &Path, rel: &str) -> Result<Vec<HistoryEntry>> {
    let dir = history_dir(root, rel)?;
    read_entries(&dir)
}

pub fn read_history(root: &Path, rel: &str, id: &str) -> Result<HistorySnapshot> {
    if !valid_id(id) {
        return Err(ZheyeError::InvalidPath("版本号无效".to_string()));
    }
    let dir = history_dir(root, rel)?;
    let bytes = fs::read(dir.join(format!("{id}.json")))
        .map_err(|_| ZheyeError::NotFound(format!("版本 {id}")))?;
    Ok(serde_json::from_slice(&bytes)?)
}

/// Restore a snapshot through the normal save path (atomic write + expected
/// hash check). The returned page content is ready to load into the editor.
pub fn restore_history(root: &Path, rel: &str, id: &str) -> Result<PageContent> {
    let norm = normalize_rel(rel)?;
    let snapshot = read_history(root, &norm, id)?;
    let current = vault::read_page(root, &norm)?;
    let written = vault::write_page(root, &norm, &snapshot.content, Some(&current.hash))?;
    Ok(PageContent {
        path: written.path,
        content: snapshot.content,
        hash: written.hash,
        modified_ms: now_ms(),
    })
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

/// Migrate snapshot directories and their stored paths after a move or rename.
pub fn move_history(root: &Path, old: &str, new: &str, is_dir: bool) -> Result<usize> {
    let history_root = root.join(".tome").join("history");
    if !history_root.exists() {
        return Ok(0);
    }
    let mut moved = 0usize;
    for entry in fs::read_dir(&history_root)? {
        let dir = entry?.path();
        if !dir.is_dir() {
            continue;
        }
        let mut snapshots: Vec<(PathBuf, HistorySnapshot)> = Vec::new();
        for file in fs::read_dir(&dir)? {
            let path = file?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            if let Ok(snapshot) = serde_json::from_slice::<HistorySnapshot>(&bytes) {
                snapshots.push((path, snapshot));
            }
        }
        let Some((_, first)) = snapshots.first() else {
            continue;
        };
        let rewritten = rewrite_path(&first.path, old, new, is_dir);
        if rewritten == first.path {
            continue;
        }
        for (path, snapshot) in &mut snapshots {
            snapshot.path = rewrite_path(&snapshot.path, old, new, is_dir);
            let _ = atomic_write(path, &serde_json::to_vec(snapshot)?);
        }
        let new_key = &sha256_hex(rewritten.as_bytes())[..16];
        let target = history_root.join(new_key);
        if target != dir && !target.exists() {
            fs::rename(&dir, &target)?;
            moved += 1;
        }
    }
    Ok(moved)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSegment {
    pub kind: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub segments: Vec<DiffSegment>,
}

fn push_segment(segments: &mut Vec<DiffSegment>, kind: &str, text: &str) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = segments.last_mut() {
        if last.kind == kind {
            last.text.push_str(text);
            return;
        }
    }
    segments.push(DiffSegment {
        kind: kind.to_string(),
        text: text.to_string(),
    });
}

fn char_diff(old: &str, new: &str) -> (Vec<DiffSegment>, Vec<DiffSegment>) {
    let a: Vec<char> = old.chars().collect();
    let b: Vec<char> = new.chars().collect();
    if a.len().saturating_mul(b.len()) > 2_000_000 {
        return (
            vec![DiffSegment {
                kind: "delete".into(),
                text: old.to_string(),
            }],
            vec![DiffSegment {
                kind: "insert".into(),
                text: new.to_string(),
            }],
        );
    }
    let n = a.len();
    let m = b.len();
    let mut dp = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if a[i] == b[j] {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let mut old_segments = Vec::new();
    let mut new_segments = Vec::new();
    let mut old_buffer = String::new();
    let mut new_buffer = String::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < n || j < m {
        if i < n && j < m && a[i] == b[j] {
            push_segment(&mut old_segments, "delete", &old_buffer);
            push_segment(&mut new_segments, "insert", &new_buffer);
            old_buffer.clear();
            new_buffer.clear();
            let mut equal = String::new();
            equal.push(a[i]);
            push_segment(&mut old_segments, "equal", &equal);
            push_segment(&mut new_segments, "equal", &equal);
            i += 1;
            j += 1;
        } else if i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1]) {
            old_buffer.push(a[i]);
            i += 1;
        } else {
            new_buffer.push(b[j]);
            j += 1;
        }
    }
    push_segment(&mut old_segments, "delete", &old_buffer);
    push_segment(&mut new_segments, "insert", &new_buffer);
    (old_segments, new_segments)
}

fn flush_change_block(
    out: &mut Vec<DiffLine>,
    old_lines: &[&str],
    new_lines: &[&str],
    deletes: &[usize],
    inserts: &[usize],
) {
    let pairs = deletes.len().min(inserts.len());
    for index in 0..pairs {
        let old_index = deletes[index];
        let new_index = inserts[index];
        let (old_segments, new_segments) = char_diff(old_lines[old_index], new_lines[new_index]);
        out.push(DiffLine {
            kind: "delete".into(),
            old_line: Some(old_index as u32 + 1),
            new_line: None,
            segments: old_segments,
        });
        out.push(DiffLine {
            kind: "insert".into(),
            old_line: None,
            new_line: Some(new_index as u32 + 1),
            segments: new_segments,
        });
    }
    for &old_index in deletes.iter().skip(pairs) {
        out.push(DiffLine {
            kind: "delete".into(),
            old_line: Some(old_index as u32 + 1),
            new_line: None,
            segments: vec![DiffSegment {
                kind: "delete".into(),
                text: old_lines[old_index].to_string(),
            }],
        });
    }
    for &new_index in inserts.iter().skip(pairs) {
        out.push(DiffLine {
            kind: "insert".into(),
            old_line: None,
            new_line: Some(new_index as u32 + 1),
            segments: vec![DiffSegment {
                kind: "insert".into(),
                text: new_lines[new_index].to_string(),
            }],
        });
    }
}

/// Line-level diff with character-level inline highlighting for changed line pairs.
pub fn diff_snapshots(old: &str, new: &str) -> Vec<DiffLine> {
    let old_norm = old.replace("\r\n", "\n");
    let new_norm = new.replace("\r\n", "\n");
    let a: Vec<&str> = old_norm.split('\n').collect();
    let b: Vec<&str> = new_norm.split('\n').collect();
    let n = a.len();
    let m = b.len();
    if n.saturating_mul(m) > 4_000_000 {
        let mut out = Vec::new();
        for (index, line) in a.iter().enumerate() {
            out.push(DiffLine {
                kind: "delete".into(),
                old_line: Some(index as u32 + 1),
                new_line: None,
                segments: vec![DiffSegment {
                    kind: "delete".into(),
                    text: line.to_string(),
                }],
            });
        }
        for (index, line) in b.iter().enumerate() {
            out.push(DiffLine {
                kind: "insert".into(),
                old_line: None,
                new_line: Some(index as u32 + 1),
                segments: vec![DiffSegment {
                    kind: "insert".into(),
                    text: line.to_string(),
                }],
            });
        }
        return out;
    }
    let mut dp = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if a[i] == b[j] {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let mut out = Vec::new();
    let mut deletes: Vec<usize> = Vec::new();
    let mut inserts: Vec<usize> = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < n && j < m {
        if a[i] == b[j] {
            if !deletes.is_empty() || !inserts.is_empty() {
                flush_change_block(&mut out, &a, &b, &deletes, &inserts);
                deletes.clear();
                inserts.clear();
            }
            out.push(DiffLine {
                kind: "equal".into(),
                old_line: Some(i as u32 + 1),
                new_line: Some(j as u32 + 1),
                segments: vec![DiffSegment {
                    kind: "equal".into(),
                    text: a[i].to_string(),
                }],
            });
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            deletes.push(i);
            i += 1;
        } else {
            inserts.push(j);
            j += 1;
        }
    }
    while i < n {
        deletes.push(i);
        i += 1;
    }
    while j < m {
        inserts.push(j);
        j += 1;
    }
    if !deletes.is_empty() || !inserts.is_empty() {
        flush_change_block(&mut out, &a, &b, &deletes, &inserts);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_coalesce_list_and_restore() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(&root).unwrap();
        let page = vault::create_page(&root, None, Some("Note")).unwrap();
        let v1 = "# Note\n\nversion one\n";
        let v2 = "# Note\n\nversion two\n";
        let w1 = vault::write_page(&root, &page.path, v1, Some(&page.hash)).unwrap();
        let w2 = vault::write_page(&root, &page.path, v2, Some(&w1.hash)).unwrap();
        assert_eq!(w2.hash, sha256_hex(v2.as_bytes()));

        let entries = list_history(&root, &page.path).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].bytes, v1.len());
        let snap = read_history(&root, &page.path, &entries[0].id).unwrap();
        assert_eq!(snap.content, v1);

        // A second, older snapshot is listed after the first and can be restored.
        let old = HistorySnapshot {
            id: "1".into(),
            path: page.path.clone(),
            saved_at_ms: 1,
            content: "# Note\n\nancient\n".into(),
        };
        let history_root = root.join(".tome").join("history");
        let subdir = fs::read_dir(&history_root)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        atomic_write(&subdir.join("1.json"), &serde_json::to_vec(&old).unwrap()).unwrap();
        assert_eq!(list_history(&root, &page.path).unwrap().len(), 2);
        let restored = restore_history(&root, &page.path, "1").unwrap();
        assert_eq!(restored.content, "# Note\n\nancient\n");
        assert_eq!(
            fs::read_to_string(root.join(&page.path)).unwrap(),
            "# Note\n\nancient\n"
        );
        assert!(read_history(&root, &page.path, "../x").is_err());
    }

    #[test]
    fn diffs_lines_and_inline_characters() {
        let unchanged = diff_snapshots("# A\n\nbody", "# A\n\nbody");
        assert!(unchanged.iter().all(|line| line.kind == "equal"));
        assert_eq!(unchanged.len(), 3);

        let lines = diff_snapshots(
            "# Title\n\n今天天气很好\n\n删除的行",
            "# Title\n\n今天天气真好\n\n新增的行",
        );
        let kinds: Vec<&str> = lines.iter().map(|line| line.kind.as_str()).collect();
        assert!(kinds.contains(&"equal"));
        assert!(kinds.contains(&"delete"));
        assert!(kinds.contains(&"insert"));
        let delete_line = lines
            .iter()
            .find(|line| line.kind == "delete" && line.segments.len() > 1)
            .unwrap();
        let insert_line = lines
            .iter()
            .find(|line| line.kind == "insert" && line.segments.len() > 1)
            .unwrap();
        assert!(delete_line.segments.iter().any(|seg| seg.kind == "delete"));
        assert!(insert_line.segments.iter().any(|seg| seg.kind == "insert"));
        assert!(delete_line
            .segments
            .iter()
            .any(|seg| seg.kind == "equal" && seg.text.contains("今天天气")));
        assert_eq!(delete_line.old_line, Some(3));
        assert_eq!(insert_line.new_line, Some(3));
        // Inserted-only block.
        let inserted = diff_snapshots("a", "a\nb");
        assert!(inserted
            .iter()
            .any(|line| line.kind == "insert" && line.new_line == Some(2)));
    }
}
