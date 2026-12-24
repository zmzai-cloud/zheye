use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{Result, ZheyeError};
use crate::util::{atomic_write, now_ms};

const REGISTRY_VERSION: u32 = 1;
const SPACE_SCHEMA_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpaceMeta {
    pub schema_version: u32,
    pub id: String,
    #[serde(default)]
    pub bank_id: Option<String>,
    pub created_at_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpaceEntry {
    pub id: String,
    /// Absolute, canonical folder path.
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<SpaceTheme>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<SpaceLayout>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
    pub created_at_ms: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PaneLayout {
    pub id: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default = "default_pane_size")]
    pub size: f64,
}

fn default_pane_size() -> f64 {
    1.0
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SpaceLayout {
    #[serde(default)]
    pub panes: Vec<PaneLayout>,
    #[serde(default)]
    pub active_pane_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpaceTheme {
    #[serde(default)]
    pub colors: Vec<String>,
    #[serde(default = "default_theme_intensity")]
    pub intensity: f64,
    #[serde(default = "default_theme_grain")]
    pub grain: f64,
    #[serde(default = "default_theme_mode")]
    pub mode: String,
}

fn default_theme_intensity() -> f64 {
    0.5
}
fn default_theme_grain() -> f64 {
    0.25
}
fn default_theme_mode() -> String {
    "auto".to_string()
}

impl Default for SpaceTheme {
    fn default() -> Self {
        Self {
            colors: Vec::new(),
            intensity: default_theme_intensity(),
            grain: default_theme_grain(),
            mode: default_theme_mode(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpaceRegistry {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub active_space_id: Option<String>,
    #[serde(default)]
    pub spaces: Vec<SpaceEntry>,
}

fn default_version() -> u32 {
    REGISTRY_VERSION
}

impl Default for SpaceRegistry {
    fn default() -> Self {
        Self {
            version: REGISTRY_VERSION,
            active_space_id: None,
            spaces: Vec::new(),
        }
    }
}

pub fn default_config_dir() -> Result<PathBuf> {
    if let Some(home) = std::env::var_os("ZHEYE_HOME").or_else(|| std::env::var_os("TOME_HOME")) {
        return Ok(PathBuf::from(home));
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .ok_or_else(|| ZheyeError::InvalidPath("HOME is not set".to_string()))?;
    Ok(resolve_config_dir(Path::new(&home)))
}

fn config_has_data(dir: &Path) -> bool {
    [
        "spaces.json",
        "prefs.json",
        "tome.db",
        "style.json",
        "device-id",
    ]
    .iter()
    .any(|name| dir.join(name).is_file())
}

/// Pick the config directory. Existing data always wins over a newly created
/// `.zheye` directory, so upgrading from the former `.tome` layout never looks
/// like a fresh install. When both directories contain data, the current
/// `.zheye` location is used.
pub fn resolve_config_dir(home: &Path) -> PathBuf {
    let legacy = home.join(".tome");
    let current = home.join(".zheye");
    if config_has_data(&current) {
        current
    } else if config_has_data(&legacy) || (legacy.is_dir() && !current.exists()) {
        legacy
    } else {
        current
    }
}

pub fn registry_path(config_dir: &Path) -> PathBuf {
    config_dir.join("spaces.json")
}

pub fn load_registry(config_dir: &Path) -> Result<SpaceRegistry> {
    let path = registry_path(config_dir);
    if !path.exists() {
        return Ok(SpaceRegistry::default());
    }
    let bytes = fs::read(&path)?;
    let mut registry: SpaceRegistry = serde_json::from_slice(&bytes)?;
    if registry.version == 0 {
        registry.version = REGISTRY_VERSION;
    }
    Ok(registry)
}

pub fn save_registry(config_dir: &Path, registry: &SpaceRegistry) -> Result<()> {
    atomic_write(
        &registry_path(config_dir),
        &serde_json::to_vec_pretty(registry)?,
    )?;
    Ok(())
}

pub fn read_space_meta(folder: &Path) -> Result<Option<SpaceMeta>> {
    let path = folder.join(".tome").join("space.json");
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&path)?;
    let meta: SpaceMeta = serde_json::from_slice(&bytes)?;
    Ok(Some(meta))
}

pub fn generate_bank_id() -> String {
    // `lec_` is the existing idempotent desktop-bank prefix in zmzai-memory.
    format!("lec_{}", &Uuid::new_v4().simple().to_string()[..12])
}

pub fn space_bank_id(folder: &Path) -> Result<Option<String>> {
    Ok(read_space_meta(folder)?.and_then(|meta| meta.bank_id))
}

pub fn set_space_bank_id(folder: &Path, bank_id: &str) -> Result<SpaceMeta> {
    let mut meta = read_space_meta(folder)?
        .ok_or_else(|| ZheyeError::NotFound(format!("space meta in {}", folder.display())))?;
    meta.bank_id = Some(bank_id.to_string());
    atomic_write(
        &folder.join(".tome").join("space.json"),
        &serde_json::to_vec_pretty(&meta)?,
    )?;
    Ok(meta)
}

fn init_space_folder(folder: &Path) -> Result<SpaceMeta> {
    if let Some(meta) = read_space_meta(folder)? {
        return Ok(meta);
    }
    let tome_dir = folder.join(".tome");
    fs::create_dir_all(tome_dir.join("history"))?;
    fs::create_dir_all(tome_dir.join("templates"))?;
    let meta = SpaceMeta {
        schema_version: SPACE_SCHEMA_VERSION,
        id: format!("sp_{}", Uuid::new_v4().simple()),
        bank_id: None,
        created_at_ms: now_ms(),
    };
    atomic_write(
        &tome_dir.join("space.json"),
        &serde_json::to_vec_pretty(&meta)?,
    )?;
    Ok(meta)
}

fn register(
    config_dir: &Path,
    folder: &Path,
    name: Option<String>,
    require_empty: bool,
) -> Result<SpaceEntry> {
    if require_empty {
        if folder.exists() {
            if !folder.is_dir() {
                return Err(ZheyeError::AlreadyExists(folder.display().to_string()));
            }
            // Finder/Spotlight may have dropped a .DS_Store into an otherwise
            // new empty folder; hidden entries do not count as user content.
            let has_entries = fs::read_dir(folder)?
                .filter_map(|e| e.ok())
                .any(|entry| !entry.file_name().to_string_lossy().starts_with('.'));
            if has_entries {
                return Err(ZheyeError::AlreadyExists(
                    "目标文件夹不是空文件夹，请改用「选用已有文件夹」".to_string(),
                ));
            }
        } else {
            fs::create_dir_all(folder)?;
        }
    } else if !folder.is_dir() {
        return Err(ZheyeError::NotFound(folder.display().to_string()));
    }

    let folder = folder.canonicalize()?;
    let folder_str = folder
        .to_str()
        .ok_or_else(|| ZheyeError::InvalidPath("folder path is not UTF-8".to_string()))?
        .to_string();
    let mut registry = load_registry(config_dir)?;
    if let Some(existing) = registry.spaces.iter().find(|s| s.path == folder_str) {
        return Ok(existing.clone());
    }

    let meta = init_space_folder(&folder)?;
    if let Some(existing) = registry.spaces.iter().find(|s| s.id == meta.id) {
        return Err(ZheyeError::AlreadyExists(format!(
            "space {} is already registered at {}",
            existing.id, existing.path
        )));
    }

    let fallback_name = folder
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Space")
        .to_string();
    let final_name = name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_name);
    if final_name.chars().count() > 100 {
        return Err(ZheyeError::InvalidName("空间名称过长".to_string()));
    }

    let entry = SpaceEntry {
        id: meta.id,
        path: folder_str,
        name: final_name,
        icon: None,
        color: None,
        theme: None,
        layout: None,
        order: Vec::new(),
        created_at_ms: meta.created_at_ms,
    };
    registry.spaces.push(entry.clone());
    if registry.active_space_id.is_none() {
        registry.active_space_id = Some(entry.id.clone());
    }
    save_registry(config_dir, &registry)?;
    Ok(entry)
}

/// Create a brand-new space folder. The folder must not exist or must be empty.
pub fn create_space(config_dir: &Path, folder: &Path, name: Option<String>) -> Result<SpaceEntry> {
    register(config_dir, folder, name, true)
}

/// Adopt an existing folder (its files are left untouched).
pub fn add_existing_space(
    config_dir: &Path,
    folder: &Path,
    name: Option<String>,
) -> Result<SpaceEntry> {
    register(config_dir, folder, name, false)
}

pub fn remove_space(config_dir: &Path, space_id: &str) -> Result<SpaceRegistry> {
    let mut registry = load_registry(config_dir)?;
    let before = registry.spaces.len();
    registry.spaces.retain(|s| s.id != space_id);
    if registry.spaces.len() == before {
        return Err(ZheyeError::NotFound(format!("space {space_id}")));
    }
    if registry.active_space_id.as_deref() == Some(space_id) {
        registry.active_space_id = registry.spaces.first().map(|s| s.id.clone());
    }
    save_registry(config_dir, &registry)?;
    Ok(registry)
}

pub fn set_active_space(config_dir: &Path, space_id: &str) -> Result<SpaceRegistry> {
    let mut registry = load_registry(config_dir)?;
    if !registry.spaces.iter().any(|s| s.id == space_id) {
        return Err(ZheyeError::NotFound(format!("space {space_id}")));
    }
    registry.active_space_id = Some(space_id.to_string());
    save_registry(config_dir, &registry)?;
    Ok(registry)
}

pub fn update_space_ui(
    config_dir: &Path,
    space_id: &str,
    name: Option<String>,
    icon: Option<Option<String>>,
    color: Option<Option<String>>,
) -> Result<SpaceRegistry> {
    let mut registry = load_registry(config_dir)?;
    let entry = registry
        .spaces
        .iter_mut()
        .find(|s| s.id == space_id)
        .ok_or_else(|| ZheyeError::NotFound(format!("space {space_id}")))?;
    if let Some(name) = name {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() || trimmed.chars().count() > 100 {
            return Err(ZheyeError::InvalidName(
                "空间名称需为 1-100 个字符".to_string(),
            ));
        }
        entry.name = trimmed;
    }
    if let Some(icon) = icon {
        entry.icon = icon;
    }
    if let Some(color) = color {
        entry.color = color;
    }
    save_registry(config_dir, &registry)?;
    Ok(registry)
}

/// Persist a space's 1–3 color theme (validated and normalized).
pub fn update_space_theme(
    config_dir: &Path,
    space_id: &str,
    theme: SpaceTheme,
) -> Result<SpaceRegistry> {
    if theme.colors.len() > 3 {
        return Err(ZheyeError::InvalidName("空间主题最多 3 个颜色".to_string()));
    }
    let mut colors = Vec::new();
    for color in &theme.colors {
        let trimmed = color.trim();
        let valid = (trimmed.len() == 4 || trimmed.len() == 7)
            && trimmed.starts_with('#')
            && trimmed[1..].chars().all(|ch| ch.is_ascii_hexdigit());
        if !valid {
            return Err(ZheyeError::InvalidName(format!("颜色格式不合法: {color}")));
        }
        colors.push(trimmed.to_lowercase());
    }
    if !matches!(theme.mode.as_str(), "auto" | "light" | "dark") {
        return Err(ZheyeError::InvalidName("主题明暗模式不合法".to_string()));
    }
    let mut registry = load_registry(config_dir)?;
    let entry = registry
        .spaces
        .iter_mut()
        .find(|space| space.id == space_id)
        .ok_or_else(|| ZheyeError::NotFound(format!("space {space_id}")))?;
    entry.theme = Some(SpaceTheme {
        colors,
        intensity: theme.intensity.clamp(0.0, 1.0),
        grain: theme.grain.clamp(0.0, 1.0),
        mode: theme.mode,
    });
    save_registry(config_dir, &registry)?;
    Ok(registry)
}

/// Persist split-pane layout (max 4 panes, normalized sizes, valid button paths).
pub fn update_space_layout(
    config_dir: &Path,
    space_id: &str,
    layout: SpaceLayout,
) -> Result<SpaceRegistry> {
    if layout.panes.is_empty() || layout.panes.len() > 4 {
        return Err(ZheyeError::InvalidName(
            "分屏面板数量必须为 1 到 4".to_string(),
        ));
    }
    let mut seen_ids = std::collections::HashSet::new();
    let mut panes = Vec::with_capacity(layout.panes.len());
    let mut total = 0.0f64;
    for pane in layout.panes {
        let id = pane.id.trim().to_string();
        if id.is_empty() || !seen_ids.insert(id.clone()) {
            return Err(ZheyeError::InvalidName("面板 ID 非法或重复".to_string()));
        }
        let path = pane
            .path
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(crate::vault::normalize_rel)
            .transpose()?;
        let size = if pane.size.is_finite() && pane.size > 0.0 {
            pane.size
        } else {
            1.0
        };
        total += size;
        panes.push(PaneLayout { id, path, size });
    }
    if total <= 0.0 {
        return Err(ZheyeError::InvalidName("面板尺寸非法".to_string()));
    }
    for pane in &mut panes {
        pane.size = (pane.size / total).clamp(0.05, 0.95);
    }
    let sum: f64 = panes.iter().map(|pane| pane.size).sum();
    for pane in &mut panes {
        pane.size /= sum;
    }
    let active = layout
        .active_pane_id
        .filter(|id| panes.iter().any(|pane| &pane.id == id))
        .or_else(|| panes.first().map(|pane| pane.id.clone()));
    let mut registry = load_registry(config_dir)?;
    let entry = registry
        .spaces
        .iter_mut()
        .find(|space| space.id == space_id)
        .ok_or_else(|| ZheyeError::NotFound(format!("space {space_id}")))?;
    entry.layout = Some(SpaceLayout {
        panes,
        active_pane_id: active,
    });
    save_registry(config_dir, &registry)?;
    Ok(registry)
}

/// Persist manual sidebar ordering (space-relative paths, deduplicated).
pub fn update_space_order(
    config_dir: &Path,
    space_id: &str,
    order: Vec<String>,
) -> Result<SpaceRegistry> {
    let mut seen = std::collections::HashSet::new();
    let mut next = Vec::new();
    for raw in order {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let norm = crate::vault::normalize_rel(trimmed)?;
        if seen.insert(norm.clone()) {
            next.push(norm);
        }
        if next.len() >= 5000 {
            break;
        }
    }
    let mut registry = load_registry(config_dir)?;
    let entry = registry
        .spaces
        .iter_mut()
        .find(|space| space.id == space_id)
        .ok_or_else(|| ZheyeError::NotFound(format!("space {space_id}")))?;
    entry.order = next;
    save_registry(config_dir, &registry)?;
    Ok(registry)
}

pub fn get_space<'a>(registry: &'a SpaceRegistry, space_id: &str) -> Result<&'a SpaceEntry> {
    registry
        .spaces
        .iter()
        .find(|s| s.id == space_id)
        .ok_or_else(|| ZheyeError::NotFound(format!("space {space_id}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_registers_and_reopens_space() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        let folder = dir.path().join("MySpace");
        let entry = create_space(&config, &folder, None).unwrap();
        assert_eq!(entry.name, "MySpace");
        assert!(folder.join(".tome/space.json").exists());
        let meta = read_space_meta(&folder).unwrap().unwrap();
        assert_eq!(meta.schema_version, 1);
        assert_eq!(meta.id, entry.id);

        let registry = load_registry(&config).unwrap();
        assert_eq!(registry.spaces.len(), 1);
        assert_eq!(registry.active_space_id.as_deref(), Some(entry.id.as_str()));

        // Adding the same folder is idempotent.
        let again = add_existing_space(&config, &folder, None).unwrap();
        assert_eq!(again.id, entry.id);
        assert_eq!(load_registry(&config).unwrap().spaces.len(), 1);
    }

    #[test]
    fn refuses_non_empty_new_space_folder() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        let folder = dir.path().join("Existing");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("note.md"), "hello").unwrap();
        assert!(create_space(&config, &folder, None).is_err());
        // But adopting it is fine and leaves the file alone.
        let entry = add_existing_space(&config, &folder, Some("旧笔记".into())).unwrap();
        assert_eq!(entry.name, "旧笔记");
        assert_eq!(fs::read_to_string(folder.join("note.md")).unwrap(), "hello");
    }

    #[test]
    fn remove_and_switch_spaces() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        let a = create_space(&config, &dir.path().join("A"), None).unwrap();
        let b = create_space(&config, &dir.path().join("B"), None).unwrap();
        let reg = set_active_space(&config, &b.id).unwrap();
        assert_eq!(reg.active_space_id.as_deref(), Some(b.id.as_str()));
        let reg = remove_space(&config, &b.id).unwrap();
        assert_eq!(reg.spaces.len(), 1);
        assert_eq!(reg.active_space_id.as_deref(), Some(a.id.as_str()));
        assert!(
            dir.path().join("B").exists(),
            "removing never deletes files"
        );
    }

    #[test]
    fn space_theme_validates_colors_and_persists() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        let entry = create_space(&config, &dir.path().join("ThemeSpace"), None).unwrap();
        let registry = update_space_theme(
            &config,
            &entry.id,
            SpaceTheme {
                colors: vec!["#D66A4A".into(), "#7C9A92".into()],
                intensity: 1.4,
                grain: -0.2,
                mode: "auto".into(),
            },
        )
        .unwrap();
        let theme = registry.spaces[0].theme.clone().unwrap();
        assert_eq!(theme.colors, vec!["#d66a4a", "#7c9a92"]);
        assert_eq!(theme.intensity, 1.0);
        assert_eq!(theme.grain, 0.0);
        assert!(load_registry(&config).unwrap().spaces[0].theme.is_some());

        let bad_color = update_space_theme(
            &config,
            &entry.id,
            SpaceTheme {
                colors: vec!["red".into()],
                ..SpaceTheme::default()
            },
        );
        assert!(bad_color.is_err());
        let too_many = update_space_theme(
            &config,
            &entry.id,
            SpaceTheme {
                colors: vec![
                    "#111111".into(),
                    "#222222".into(),
                    "#333333".into(),
                    "#444444".into(),
                ],
                ..SpaceTheme::default()
            },
        );
        assert!(too_many.is_err());
        let bad_mode = update_space_theme(
            &config,
            &entry.id,
            SpaceTheme {
                mode: "neon".into(),
                ..SpaceTheme::default()
            },
        );
        assert!(bad_mode.is_err());
    }

    #[test]
    fn space_layout_normalizes_sizes_and_validates() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        let entry = create_space(&config, &dir.path().join("SplitSpace"), None).unwrap();
        let registry = update_space_layout(
            &config,
            &entry.id,
            SpaceLayout {
                panes: vec![
                    PaneLayout {
                        id: "p1".into(),
                        path: Some("Notes/a.md".into()),
                        size: 2.0,
                    },
                    PaneLayout {
                        id: "p2".into(),
                        path: None,
                        size: 1.0,
                    },
                ],
                active_pane_id: Some("missing".into()),
            },
        )
        .unwrap();
        let layout = registry.spaces[0].layout.clone().unwrap();
        assert_eq!(layout.panes.len(), 2);
        assert!((layout.panes[0].size - 2.0 / 3.0).abs() < 1e-6);
        assert_eq!(layout.active_pane_id.as_deref(), Some("p1"));

        let too_many = update_space_layout(
            &config,
            &entry.id,
            SpaceLayout {
                panes: (0..5)
                    .map(|index| PaneLayout {
                        id: format!("p{index}"),
                        path: None,
                        size: 1.0,
                    })
                    .collect(),
                active_pane_id: None,
            },
        );
        assert!(too_many.is_err());
        let duplicate = update_space_layout(
            &config,
            &entry.id,
            SpaceLayout {
                panes: vec![
                    PaneLayout {
                        id: "same".into(),
                        path: None,
                        size: 1.0,
                    },
                    PaneLayout {
                        id: "same".into(),
                        path: None,
                        size: 1.0,
                    },
                ],
                active_pane_id: None,
            },
        );
        assert!(duplicate.is_err());
    }

    #[test]
    fn space_order_dedupes_and_persists() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        let entry = create_space(&config, &dir.path().join("OrderSpace"), None).unwrap();
        let registry = update_space_order(
            &config,
            &entry.id,
            vec!["b.md".into(), "a.md".into(), "b.md".into(), "  ".into()],
        )
        .unwrap();
        assert_eq!(registry.spaces[0].order, vec!["b.md", "a.md"]);
        assert_eq!(
            load_registry(&config).unwrap().spaces[0].order,
            vec!["b.md", "a.md"]
        );
        assert!(update_space_order(&config, &entry.id, vec!["../escape".into()]).is_err());
    }

    #[test]
    fn config_dir_keeps_existing_legacy_data() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();

        // Fresh install: the brand-new directory is used.
        assert_eq!(resolve_config_dir(home), home.join(".zheye"));

        // An old install keeps its `.tome` data even if an empty `.zheye`
        // directory appears later.
        fs::create_dir_all(home.join(".tome")).unwrap();
        fs::write(home.join(".tome/spaces.json"), "{}").unwrap();
        assert_eq!(resolve_config_dir(home), home.join(".tome"));
        fs::create_dir_all(home.join(".zheye")).unwrap();
        assert_eq!(resolve_config_dir(home), home.join(".tome"));

        // Once `.zheye` has its own data it becomes the active config.
        fs::write(home.join(".zheye/spaces.json"), "{}").unwrap();
        assert_eq!(resolve_config_dir(home), home.join(".zheye"));
    }

    #[test]
    fn config_dir_uses_legacy_populated_directory_without_current() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        fs::create_dir_all(home.join(".tome")).unwrap();
        fs::write(home.join(".tome/prefs.json"), "{}").unwrap();
        assert_eq!(resolve_config_dir(home), home.join(".tome"));
    }
}
