//! Optional `~/.tome/style.json` appearance overrides, watched by the Tauri
//! host and hot-reloaded into the web view.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::Result;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StyleConfig {
    #[serde(default)]
    pub accent: Option<String>,
    #[serde(default)]
    pub font_size: Option<f64>,
    #[serde(default)]
    pub line_height: Option<f64>,
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub paper: Option<String>,
    #[serde(default)]
    pub vars: BTreeMap<String, String>,
}

pub fn style_path(config_dir: &Path) -> PathBuf {
    config_dir.join("style.json")
}

fn valid_hex_color(value: &str) -> bool {
    matches!(value.len(), 4 | 7)
        && value.starts_with('#')
        && value[1..].chars().all(|ch| ch.is_ascii_hexdigit())
}

/// Load and sanitize style overrides. Returns `Ok(None)` when no file exists and
/// an error when the file is not valid JSON (the watcher reports it without
/// touching the current applied style).
pub fn load_style(config_dir: &Path) -> Result<Option<StyleConfig>> {
    let path = style_path(config_dir);
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path)?;
    let mut style: StyleConfig = serde_json::from_slice(&bytes)?;
    style.accent = style.accent.and_then(|value| {
        let trimmed = value.trim();
        valid_hex_color(trimmed).then(|| trimmed.to_lowercase())
    });
    style.font_size = style.font_size.map(|value| value.clamp(12.0, 24.0));
    style.line_height = style.line_height.map(|value| value.clamp(1.2, 2.4));
    style.font_family = style.font_family.and_then(|value| {
        let trimmed = value.trim().to_string();
        if !trimmed.is_empty()
            && trimmed.len() <= 120
            && !trimmed.contains([';', '{', '}', '<', '>'])
        {
            Some(trimmed)
        } else {
            None
        }
    });
    style.paper = style.paper.and_then(|value| {
        matches!(
            value.as_str(),
            "snow" | "ivory" | "sepia" | "sage" | "slate"
        )
        .then_some(value)
    });
    style.vars.retain(|key, value| {
        key.starts_with("--tome-")
            && key.len() <= 64
            && key
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
            && value.len() <= 160
            && !value.contains([';', '{', '}', '<', '>'])
    });
    Ok(Some(style))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn loads_sanitizes_and_clamps_style_json() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load_style(dir.path()).unwrap().is_none());
        fs::write(
            dir.path().join("style.json"),
            r##"{
              "accent": "#D66A4A",
              "fontSize": 99,
              "lineHeight": 0.1,
              "fontFamily": "Georgia, serif",
              "paper": "sepia",
              "vars": {
                "--tome-radius": "12px",
                "--bad": "red",
                "--tome-inject": "red; } body { display:none"
              }
            }"##,
        )
        .unwrap();
        let style = load_style(dir.path()).unwrap().unwrap();
        assert_eq!(style.accent.as_deref(), Some("#d66a4a"));
        assert_eq!(style.font_size, Some(24.0));
        assert_eq!(style.line_height, Some(1.2));
        assert_eq!(style.font_family.as_deref(), Some("Georgia, serif"));
        assert_eq!(style.paper.as_deref(), Some("sepia"));
        assert_eq!(
            style.vars.get("--tome-radius").map(String::as_str),
            Some("12px")
        );
        assert!(!style.vars.contains_key("--bad"));
        assert!(!style.vars.contains_key("--tome-inject"));
    }

    #[test]
    fn invalid_json_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("style.json"), "{nope").unwrap();
        assert!(load_style(dir.path()).is_err());
    }
}
