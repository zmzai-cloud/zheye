use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::util::atomic_write;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecentPage {
    pub space_id: String,
    pub path: String,
    pub title: String,
    pub opened_at_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FavoritePage {
    pub space_id: String,
    pub path: String,
    #[serde(default)]
    pub title: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Guide {
    pub space_id: String,
    pub step: u8,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guide: Option<Guide>,
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: f64,
    #[serde(default = "default_page_width")]
    pub page_width: String,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default)]
    pub recent_pages: Vec<RecentPage>,
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    #[serde(default = "default_sidebar_density")]
    pub sidebar_density: String,
    #[serde(default = "default_paper_preset")]
    pub paper_preset: String,
    #[serde(default = "default_assistant_font_size")]
    pub assistant_font_size: f64,
    #[serde(default)]
    pub favorites: Vec<FavoritePage>,
    #[serde(default)]
    pub shortcuts: BTreeMap<String, String>,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub minimap: bool,
}

fn default_version() -> u32 {
    1
}
fn default_sidebar_width() -> f64 {
    230.0
}
fn default_page_width() -> String {
    "standard".to_string()
}
fn default_font_size() -> f64 {
    16.0
}
fn default_line_height() -> f64 {
    1.62
}
fn default_sidebar_density() -> String {
    "comfortable".to_string()
}
fn default_paper_preset() -> String {
    "snow".to_string()
}
fn default_assistant_font_size() -> f64 {
    12.8
}
fn default_language() -> String {
    "zh-CN".to_string()
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            version: default_version(),
            sidebar_width: default_sidebar_width(),
            page_width: default_page_width(),
            guide: None,
            sidebar_collapsed: false,
            recent_pages: Vec::new(),
            font_size: default_font_size(),
            line_height: default_line_height(),
            sidebar_density: default_sidebar_density(),
            paper_preset: default_paper_preset(),
            assistant_font_size: default_assistant_font_size(),
            favorites: Vec::new(),
            shortcuts: BTreeMap::new(),
            language: default_language(),
            minimap: false,
        }
    }
}

pub fn load_prefs(config_dir: &Path) -> Result<Prefs> {
    let path = config_dir.join("prefs.json");
    if !path.exists() {
        return Ok(Prefs::default());
    }
    let bytes = std::fs::read(&path)?;
    let mut prefs: Prefs = serde_json::from_slice(&bytes)?;
    prefs.sidebar_width = prefs.sidebar_width.clamp(180.0, 480.0);
    prefs.recent_pages.truncate(30);
    prefs
        .favorites
        .retain(|favorite| !favorite.space_id.is_empty() && !favorite.path.is_empty());
    prefs.favorites.truncate(80);
    prefs.font_size = prefs.font_size.clamp(13.0, 22.0);
    prefs.line_height = prefs.line_height.clamp(1.3, 2.0);
    prefs.assistant_font_size = prefs.assistant_font_size.clamp(11.0, 17.0);
    if !matches!(prefs.sidebar_density.as_str(), "comfortable" | "compact") {
        prefs.sidebar_density = default_sidebar_density();
    }
    if !matches!(
        prefs.paper_preset.as_str(),
        "snow" | "ivory" | "sepia" | "sage" | "slate"
    ) {
        prefs.paper_preset = default_paper_preset();
    }
    if !matches!(prefs.language.as_str(), "zh-CN" | "zh-TW" | "en") {
        prefs.language = default_language();
    }
    prefs.shortcuts.retain(|action, binding| {
        !action.is_empty()
            && action.len() <= 48
            && !binding.is_empty()
            && binding.len() <= 48
            && binding.chars().all(|ch| {
                ch.is_ascii_alphanumeric()
                    || matches!(
                        ch,
                        '+' | '=' | '-' | ',' | '.' | '/' | '\\' | '[' | ']' | '`' | ';' | '\''
                    )
            })
    });
    Ok(prefs)
}

pub fn save_prefs(config_dir: &Path, prefs: &Prefs) -> Result<()> {
    let path = config_dir.join("prefs.json");
    atomic_write(&path, &serde_json::to_vec_pretty(prefs)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_prefs_get_appearance_defaults_and_clamps() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("prefs.json"),
            r#"{"version":1,"sidebarWidth":5,"pageWidth":"standard","sidebarCollapsed":false,"recentPages":[]}"#,
        )
        .unwrap();
        let prefs = load_prefs(dir.path()).unwrap();
        assert_eq!(prefs.font_size, 16.0);
        assert_eq!(prefs.line_height, 1.62);
        assert_eq!(prefs.sidebar_density, "comfortable");
        assert_eq!(prefs.paper_preset, "snow");
        assert_eq!(prefs.sidebar_width, 180.0);
        assert_eq!(prefs.language, "zh-CN");
        assert!(prefs.shortcuts.is_empty());
        assert!(!prefs.minimap);

        let bad = Prefs {
            font_size: 100.0,
            line_height: 0.1,
            assistant_font_size: 1.0,
            sidebar_density: "weird".into(),
            paper_preset: "neon".into(),
            ..Prefs::default()
        };
        save_prefs(dir.path(), &bad).unwrap();
        let loaded = load_prefs(dir.path()).unwrap();
        assert_eq!(loaded.font_size, 22.0);
        assert_eq!(loaded.line_height, 1.3);
        assert_eq!(loaded.assistant_font_size, 11.0);
        assert_eq!(loaded.sidebar_density, "comfortable");
        assert_eq!(loaded.paper_preset, "snow");

        let custom = Prefs {
            language: "en".into(),
            minimap: true,
            shortcuts: [
                ("palette".to_string(), "Mod+Shift+K".to_string()),
                ("bad".to_string(), "Mod+; drop table".to_string()),
            ]
            .into_iter()
            .collect(),
            ..Prefs::default()
        };
        save_prefs(dir.path(), &custom).unwrap();
        let loaded = load_prefs(dir.path()).unwrap();
        assert_eq!(loaded.language, "en");
        assert!(loaded.minimap);
        assert_eq!(
            loaded.shortcuts.get("palette").map(String::as_str),
            Some("Mod+Shift+K")
        );
        assert!(!loaded.shortcuts.contains_key("bad"));

        let invalid_lang = Prefs {
            language: "fr".into(),
            ..Prefs::default()
        };
        save_prefs(dir.path(), &invalid_lang).unwrap();
        assert_eq!(load_prefs(dir.path()).unwrap().language, "zh-CN");
    }
}
