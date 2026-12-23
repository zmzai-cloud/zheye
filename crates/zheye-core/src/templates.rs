//! Page templates stored under `<space>/.tome/templates/*.md` and today's
//! daily note helper.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::error::{Result, ZheyeError};
use crate::util::{atomic_write, now_ms, sanitize_file_name};
use crate::vault::{self, PageContent};

pub const DAILY_FOLDER: &str = "日记";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateInfo {
    pub name: String,
    pub preview: String,
    pub bytes: usize,
    pub modified_ms: u64,
}

fn templates_dir(root: &Path) -> PathBuf {
    root.join(".tome").join("templates")
}

fn clean_template_name(name: &str) -> Result<String> {
    let raw = name.trim().trim_end_matches(".md").trim();
    if raw.is_empty() {
        return Err(ZheyeError::InvalidName("模板名称不能为空".to_string()));
    }
    if raw.contains('/') || raw.contains('\\') || raw == "." || raw == ".." {
        return Err(ZheyeError::InvalidPath("模板名称不能包含路径".to_string()));
    }
    let safe = sanitize_file_name(raw);
    if safe.is_empty() || safe == "未命名" && raw != "未命名" {
        return Err(ZheyeError::InvalidName("模板名称无效".to_string()));
    }
    Ok(safe)
}

fn template_file(root: &Path, name: &str) -> Result<PathBuf> {
    Ok(templates_dir(root).join(format!("{}.md", clean_template_name(name)?)))
}

fn preview_of(content: &str) -> String {
    content.chars().take(320).collect()
}

pub fn list_templates(root: &Path) -> Result<Vec<TemplateInfo>> {
    let dir = templates_dir(root);
    let read_dir = match fs::read_dir(&dir) {
        Ok(read_dir) => read_dir,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(ZheyeError::Io(err)),
    };
    let mut out = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        if stem.starts_with('.') {
            continue;
        }
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let modified_ms = fs::metadata(&path)
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|dur| dur.as_millis() as u64)
            .unwrap_or(0);
        out.push(TemplateInfo {
            name: stem.to_string(),
            preview: preview_of(&content),
            bytes: content.len(),
            modified_ms,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn read_template(root: &Path, name: &str) -> Result<String> {
    let path = template_file(root, name)?;
    fs::read_to_string(&path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            ZheyeError::NotFound(name.to_string())
        } else {
            ZheyeError::Io(err)
        }
    })
}

pub fn save_template(root: &Path, name: &str, content: &str) -> Result<TemplateInfo> {
    let safe = clean_template_name(name)?;
    let path = templates_dir(root).join(format!("{safe}.md"));
    atomic_write(&path, content.as_bytes())?;
    Ok(TemplateInfo {
        name: safe,
        preview: preview_of(content),
        bytes: content.len(),
        modified_ms: crate::util::now_ms(),
    })
}

pub fn delete_template(root: &Path, name: &str) -> Result<()> {
    let path = template_file(root, name)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(ZheyeError::Io(err)),
    }
}

fn apply_placeholders(content: &str, title: &str, date: &str, time: &str) -> String {
    content
        .replace("{{title}}", title)
        .replace("{{date}}", date)
        .replace("{{time}}", time)
}

fn valid_date(date: &str) -> bool {
    date.len() == 10
        && date.chars().enumerate().all(|(index, ch)| {
            if index == 4 || index == 7 {
                ch == '-'
            } else {
                ch.is_ascii_digit()
            }
        })
}

/// Create a managed page from a template and substitute `{{title}}`,
/// `{{date}}`, `{{time}}`.
pub fn create_from_template(
    root: &Path,
    parent_rel: Option<&str>,
    template: &str,
    title: Option<&str>,
    date: &str,
    time: &str,
) -> Result<PageContent> {
    let template_content = read_template(root, template)?;
    let page = vault::create_page(root, parent_rel, title)?;
    if template_content.trim().is_empty() {
        return Ok(page);
    }
    let title_text = title
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("未命名");
    let content = apply_placeholders(&template_content, title_text, date, time);
    let written = vault::write_page(root, &page.path, &content, Some(&page.hash))?;
    Ok(PageContent {
        path: written.path,
        content,
        hash: written.hash,
        modified_ms: now_ms(),
    })
}

/// Open or create `日记/YYYY-MM-DD.md`, preferring `.tome/templates/日记.md`
/// (then `daily.md`) when creating a new note.
pub fn today_note(root: &Path, date: &str, time: &str) -> Result<PageContent> {
    if !valid_date(date) {
        return Err(ZheyeError::InvalidName(
            "日期格式应为 YYYY-MM-DD".to_string(),
        ));
    }
    let rel = format!("{DAILY_FOLDER}/{date}.md");
    if root.join(DAILY_FOLDER).join(format!("{date}.md")).exists() {
        return vault::read_page(root, &rel);
    }
    let folder = root.join(DAILY_FOLDER);
    if !folder.exists() {
        vault::create_folder(root, None, DAILY_FOLDER)?;
    } else if !folder.is_dir() {
        return Err(ZheyeError::InvalidPath(format!(
            "{DAILY_FOLDER} 不是文件夹"
        )));
    }
    let template = read_template(root, DAILY_FOLDER)
        .or_else(|_| read_template(root, "daily"))
        .unwrap_or_else(|_| "# {{title}}\n\n".to_string());
    let content = apply_placeholders(&template, date, date, time);
    let page = vault::create_page(root, Some(DAILY_FOLDER), Some(date))?;
    let written = vault::write_page(root, &page.path, &content, Some(&page.hash))?;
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

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(root.join(".tome")).unwrap();
        (dir, root)
    }

    #[test]
    fn saves_lists_reads_and_deletes_templates() {
        let (_dir, root) = setup();
        assert!(list_templates(&root).unwrap().is_empty());
        save_template(&root, "会议记录", "# {{title}}\n\n日期：{{date}}\n").unwrap();
        save_template(&root, "weekly.md", "# Weekly\n").unwrap();
        let list = list_templates(&root).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "weekly");
        assert!(list[0].preview.contains("Weekly"));
        assert!(read_template(&root, "会议记录")
            .unwrap()
            .contains("{{date}}"));
        assert!(delete_template(&root, "weekly").is_ok());
        assert!(read_template(&root, "weekly").is_err());
        assert!(delete_template(&root, "missing").is_ok());
        assert!(save_template(&root, "../escape", "x").is_err());
    }

    #[test]
    fn creates_page_from_template_with_placeholders() {
        let (_dir, root) = setup();
        save_template(
            &root,
            "会议记录",
            "# {{title}}\n\n日期：{{date}} {{time}}\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("Notes")).unwrap();
        let page = create_from_template(
            &root,
            Some("Notes"),
            "会议记录",
            Some("周会"),
            "2026-12-23",
            "10:30",
        )
        .unwrap();
        assert_eq!(page.path, "Notes/周会.md");
        assert!(page.content.contains("# 周会"));
        assert!(page.content.contains("2026-12-23 10:30"));
        assert_eq!(
            fs::read_to_string(root.join("Notes/周会.md")).unwrap(),
            page.content
        );
        assert!(create_from_template(&root, None, "missing", None, "2026-12-23", "10:30").is_err());
    }

    #[test]
    fn today_note_uses_daily_template_and_does_not_overwrite() {
        let (_dir, root) = setup();
        save_template(&root, "日记", "# {{title}}\n\n- {{date}} {{time}}\n").unwrap();
        let page = today_note(&root, "2026-12-23", "09:00").unwrap();
        assert_eq!(page.path, "日记/2026-12-23.md");
        assert!(page.content.contains("# 2026-12-23"));
        assert!(page.content.contains("- 2026-12-23 09:00"));
        // Editing the existing note and reopening must not recreate it.
        let edited = "# 2026-12-23\n\n今天写了很多\n";
        vault::write_page(&root, &page.path, edited, Some(&page.hash)).unwrap();
        let reopened = today_note(&root, "2026-12-23", "23:59").unwrap();
        assert_eq!(reopened.content, edited);
        assert!(today_note(&root, "bad-date", "09:00").is_err());
    }
}
