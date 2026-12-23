//! `.excalidraw.svg` whiteboards: Excalidraw scene JSON embedded in SVG
//! `<metadata>` with a static vector rendering of the scene.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{Result, ZheyeError};
use crate::util::{atomic_write, is_markdown_name, now_ms};
use crate::vault;

pub const WHITEBOARD_SUFFIX: &str = ".excalidraw.svg";
const META_ID: &str = "tome-excalidraw-scene";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhiteboardData {
    pub src: String,
    pub space_path: String,
    pub scene: Value,
    pub svg: String,
}

fn invalid(message: impl Into<String>) -> ZheyeError {
    ZheyeError::InvalidName(message.into())
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn xml_unescape(value: &str) -> String {
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn resolve_whiteboard_path(root: &Path, rel: &str) -> Result<(PathBuf, String)> {
    let root_canonical = vault::canonical_root(root)?;
    let normalized = rel.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(ZheyeError::InvalidPath(
            "白板路径必须是 Space 内相对路径".to_string(),
        ));
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.starts_with('.') {
            return Err(ZheyeError::InvalidPath(
                "白板路径不能包含 .. 或隐藏目录".to_string(),
            ));
        }
        parts.push(part);
    }
    if parts.is_empty() || !normalized.to_ascii_lowercase().ends_with(WHITEBOARD_SUFFIX) {
        return Err(ZheyeError::InvalidPath(format!(
            "白板必须是 {WHITEBOARD_SUFFIX} 文件"
        )));
    }
    if !parts.contains(&"assets") {
        return Err(ZheyeError::InvalidPath(
            "白板文件必须位于 assets 目录".to_string(),
        ));
    }
    let rel_norm = parts.join("/");
    let target = root_canonical.join(&rel_norm);
    let canonical = target
        .canonicalize()
        .map_err(|_| ZheyeError::NotFound(rel_norm.clone()))?;
    if !canonical.starts_with(&root_canonical) || !canonical.is_file() {
        return Err(ZheyeError::InvalidPath("白板路径逃出 Space".to_string()));
    }
    Ok((canonical, rel_norm))
}

fn find_metadata(svg: &str) -> Result<String> {
    let Some(marker) = svg.find(META_ID) else {
        return Err(invalid("SVG 缺少 tome-excalidraw-scene 元数据"));
    };
    let Some(open_start) = svg[..marker].rfind("<metadata") else {
        return Err(invalid("SVG 元数据标签不完整"));
    };
    let Some(open_end_rel) = svg[open_start..].find('>') else {
        return Err(invalid("SVG 元数据标签未闭合"));
    };
    let content_start = open_start + open_end_rel + 1;
    let Some(close_rel) = svg[content_start..].find("</metadata>") else {
        return Err(invalid("SVG 元数据缺少结束标签"));
    };
    Ok(xml_unescape(
        svg[content_start..content_start + close_rel].trim(),
    ))
}

fn validate_scene(scene: &Value) -> Result<()> {
    let Some(object) = scene.as_object() else {
        return Err(invalid("白板场景必须是 JSON 对象"));
    };
    let kind = object.get("type").and_then(Value::as_str);
    if kind != Some("excalidraw") {
        return Err(invalid("白板场景 type 必须是 excalidraw"));
    }
    if !object.get("elements").map(Value::is_array).unwrap_or(false) {
        return Err(invalid("白板场景缺少 elements 数组"));
    }
    Ok(())
}

pub fn parse_whiteboard_svg(svg: &str) -> Result<Value> {
    let json_text = find_metadata(svg)?;
    let scene: Value = serde_json::from_str(&json_text)
        .map_err(|err| invalid(format!("白板元数据损坏：{err}")))?;
    validate_scene(&scene)?;
    Ok(scene)
}

fn number_attr(element: &Value, key: &str, fallback: f64) -> f64 {
    element.get(key).and_then(Value::as_f64).unwrap_or(fallback)
}

fn string_attr<'a>(element: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    element.get(key).and_then(Value::as_str).unwrap_or(fallback)
}

fn color_value(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed == "transparent" || trimmed == "none" {
        "none".to_string()
    } else {
        trimmed.to_string()
    }
}

fn element_bounds(element: &Value) -> Option<(f64, f64, f64, f64)> {
    let kind = element.get("type").and_then(Value::as_str)?;
    let x = number_attr(element, "x", 0.0);
    let y = number_attr(element, "y", 0.0);
    let mut width = number_attr(element, "width", 0.0);
    let mut height = number_attr(element, "height", 0.0);
    if kind == "arrow" || kind == "line" || kind == "freedraw" {
        if let Some(points) = element.get("points").and_then(Value::as_array) {
            let mut max_x: f64 = f64::NEG_INFINITY;
            let mut max_y: f64 = f64::NEG_INFINITY;
            let mut min_x: f64 = f64::INFINITY;
            let mut min_y: f64 = f64::INFINITY;
            for point in points {
                let px = point.get(0).and_then(Value::as_f64).unwrap_or(0.0);
                let py = point.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                min_x = min_x.min(px);
                max_x = max_x.max(px);
                min_y = min_y.min(py);
                max_y = max_y.max(py);
            }
            if max_x >= min_x {
                width = width.max(max_x - min_x);
                height = height.max(max_y - min_y);
            }
        }
    }
    if kind == "text" && width <= 0.0 {
        let text = string_attr(element, "text", "");
        width = text.chars().count() as f64 * number_attr(element, "fontSize", 20.0) * 0.62;
    }
    Some((x, y, width.max(0.0), height.max(0.0)))
}

fn render_element(element: &Value) -> String {
    let kind = element.get("type").and_then(Value::as_str).unwrap_or("");
    let x = number_attr(element, "x", 0.0);
    let y = number_attr(element, "y", 0.0);
    let width = number_attr(element, "width", 0.0);
    let height = number_attr(element, "height", 0.0);
    let stroke = element
        .get("strokeColor")
        .and_then(Value::as_str)
        .unwrap_or("#1e1e1e");
    let fill = element
        .get("backgroundColor")
        .and_then(Value::as_str)
        .map(color_value)
        .unwrap_or_else(|| "none".to_string());
    let stroke_width = number_attr(element, "strokeWidth", 2.0);
    let opacity = number_attr(element, "opacity", 1.0);
    let angle = number_attr(element, "angle", 0.0).to_degrees();
    let rotate = if angle.abs() > 0.0001 {
        format!(
            " transform=\"rotate({angle:.2} {:.2} {:.2})\"",
            x + width / 2.0,
            y + height / 2.0
        )
    } else {
        String::new()
    };
    match kind {
        "rectangle" => format!(
            "<rect x=\"{x:.2}\" y=\"{y:.2}\" width=\"{:.2}\" height=\"{:.2}\" rx=\"8\" fill=\"{}\" stroke=\"{}\" stroke-width=\"{stroke_width:.2}\" opacity=\"{opacity:.2}\"{rotate}/>",
            width.max(1.0),
            height.max(1.0),
            fill,
            xml_escape(stroke),
        ),
        "ellipse" => format!(
            "<ellipse cx=\"{:.2}\" cy=\"{:.2}\" rx=\"{:.2}\" ry=\"{:.2}\" fill=\"{}\" stroke=\"{}\" stroke-width=\"{stroke_width:.2}\" opacity=\"{opacity:.2}\"{rotate}/>",
            x + width / 2.0,
            y + height / 2.0,
            (width / 2.0).max(1.0),
            (height / 2.0).max(1.0),
            fill,
            xml_escape(stroke),
        ),
        "diamond" => {
            let mid_x = x + width / 2.0;
            let mid_y = y + height / 2.0;
            format!(
                "<polygon points=\"{mid_x:.2},{y:.2} {:.2},{mid_y:.2} {mid_x:.2},{:.2} {x:.2},{mid_y:.2}\" fill=\"{}\" stroke=\"{}\" stroke-width=\"{stroke_width:.2}\" opacity=\"{opacity:.2}\"{rotate}/>",
                x + width,
                y + height,
                fill,
                xml_escape(stroke),
            )
        }
        "text" => {
            let text = string_attr(element, "text", "");
            let font_size = number_attr(element, "fontSize", 20.0);
            let text_color = if stroke.is_empty() { "#1e1e1e" } else { stroke };
            format!(
                "<text x=\"{x:.2}\" y=\"{:.2}\" fill=\"{}\" font-size=\"{font_size:.2}\" font-family=\"-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', sans-serif\" opacity=\"{opacity:.2}\"{rotate}>{}</text>",
                y + font_size * 0.86,
                xml_escape(text_color),
                xml_escape(text),
            )
        }
        "arrow" | "line" | "freedraw" => {
            let points: Vec<(f64, f64)> = element
                .get("points")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .map(|point| {
                            (
                                point.get(0).and_then(Value::as_f64).unwrap_or(0.0),
                                point.get(1).and_then(Value::as_f64).unwrap_or(0.0),
                            )
                        })
                        .collect()
                })
                .unwrap_or_else(|| vec![(0.0, 0.0), (width, height)]);
            let points_attr = points
                .iter()
                .map(|(px, py)| format!("{px:.2},{py:.2}"))
                .collect::<Vec<_>>()
                .join(" ");
            let marker = if kind == "arrow" { " marker-end=\"url(#tome-arrow)\"" } else { "" };
            format!(
                "<polyline points=\"{points_attr}\" transform=\"translate({x:.2} {y:.2})\" fill=\"none\" stroke=\"{}\" stroke-width=\"{stroke_width:.2}\" stroke-linecap=\"round\" stroke-linejoin=\"round\" opacity=\"{opacity:.2}\"{marker}/>",
                xml_escape(stroke),
            )
        }
        _ => String::new(),
    }
}

pub fn render_whiteboard_svg(scene: &Value) -> Result<String> {
    validate_scene(scene)?;
    let elements = scene
        .get("elements")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut min_x = 0.0f64;
    let mut min_y = 0.0f64;
    let mut max_x = 800.0f64;
    let mut max_y = 600.0f64;
    let mut first = true;
    for element in &elements {
        let Some((x, y, width, height)) = element_bounds(element) else {
            continue;
        };
        if first {
            min_x = x;
            min_y = y;
            max_x = x + width;
            max_y = y + height;
            first = false;
        } else {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x + width);
            max_y = max_y.max(y + height);
        }
    }
    let margin = 40.0;
    min_x -= margin;
    min_y -= margin;
    max_x += margin;
    max_y += margin;
    let width = (max_x - min_x).max(200.0);
    let height = (max_y - min_y).max(120.0);
    let scene_json = serde_json::to_string(scene)?;
    let mut body = String::new();
    for element in &elements {
        body.push_str(&render_element(element));
        body.push('\n');
    }
    let svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"{min_x:.2} {min_y:.2} {width:.2} {height:.2}\" width=\"{width:.0}\" height=\"{height:.0}\" data-tome-whiteboard=\"1\">\n<metadata id=\"{META_ID}\">{}</metadata>\n<defs><marker id=\"tome-arrow\" viewBox=\"0 0 10 10\" refX=\"9\" refY=\"5\" markerWidth=\"7\" markerHeight=\"7\" orient=\"auto-start-reverse\"><path d=\"M 0 0 L 10 5 L 0 10 z\" fill=\"context-stroke\"/></marker></defs>\n<rect x=\"{min_x:.2}\" y=\"{min_y:.2}\" width=\"{width:.2}\" height=\"{height:.2}\" fill=\"#ffffff\"/>\n{body}</svg>\n",
        xml_escape(&scene_json),
    );
    Ok(svg)
}

pub fn empty_scene() -> Value {
    json!({
        "type": "excalidraw",
        "version": 2,
        "elements": [],
        "appState": { "viewBackgroundColor": "#ffffff", "gridSize": 20 },
        "files": {},
    })
}

fn sanitize_title(title: &str) -> String {
    let cleaned: String = title
        .trim()
        .chars()
        .map(|ch| {
            if matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let joined = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.is_empty() {
        "白板".to_string()
    } else {
        joined
    }
}

pub fn create_whiteboard(
    root: &Path,
    page_path: &str,
    title: Option<&str>,
    scene: Option<Value>,
) -> Result<WhiteboardData> {
    let root_canonical = vault::canonical_root(root)?;
    let page_norm = vault::normalize_rel(page_path)?;
    if !is_markdown_name(&page_norm) {
        return Err(ZheyeError::InvalidPath(
            "白板必须从 Markdown 页面创建".to_string(),
        ));
    }
    let parent_rel = page_norm
        .rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("");
    let assets_dir = if parent_rel.is_empty() {
        root_canonical.join("assets")
    } else {
        root_canonical.join(parent_rel).join("assets")
    };
    fs::create_dir_all(&assets_dir)?;
    let base = sanitize_title(title.unwrap_or("白板"));
    let mut file_name = format!("{base}{WHITEBOARD_SUFFIX}");
    let mut counter = 2;
    while assets_dir.join(&file_name).exists() {
        file_name = format!("{base} {counter}{WHITEBOARD_SUFFIX}");
        counter += 1;
    }
    let scene = scene.unwrap_or_else(empty_scene);
    let svg = render_whiteboard_svg(&scene)?;
    let abs = assets_dir.join(&file_name);
    atomic_write(&abs, svg.as_bytes())?;
    let space_path = if parent_rel.is_empty() {
        format!("assets/{file_name}")
    } else {
        format!("{parent_rel}/assets/{file_name}")
    };
    Ok(WhiteboardData {
        src: format!("assets/{file_name}"),
        space_path,
        scene,
        svg,
    })
}

pub fn load_whiteboard(root: &Path, space_path: &str) -> Result<WhiteboardData> {
    let (canonical, rel_norm) = resolve_whiteboard_path(root, space_path)?;
    let svg = fs::read_to_string(&canonical)?;
    let scene = parse_whiteboard_svg(&svg)?;
    Ok(WhiteboardData {
        src: rel_norm
            .rsplit_once("/assets/")
            .map(|(_, tail)| format!("assets/{tail}"))
            .unwrap_or_else(|| rel_norm.clone()),
        space_path: rel_norm,
        scene,
        svg,
    })
}

pub fn save_whiteboard(root: &Path, space_path: &str, scene: &Value) -> Result<WhiteboardData> {
    let (canonical, rel_norm) = resolve_whiteboard_path(root, space_path)?;
    let svg = render_whiteboard_svg(scene)?;
    atomic_write(&canonical, svg.as_bytes())?;
    let _ = now_ms();
    Ok(WhiteboardData {
        src: rel_norm
            .rsplit_once("/assets/")
            .map(|(_, tail)| format!("assets/{tail}"))
            .unwrap_or_else(|| rel_norm.clone()),
        space_path: rel_norm,
        scene: scene.clone(),
        svg,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_scene() -> Value {
        json!({
            "type": "excalidraw",
            "version": 2,
            "elements": [
                { "id": "r1", "type": "rectangle", "x": 100, "y": 80, "width": 160, "height": 80, "strokeColor": "#1e1e1e", "backgroundColor": "#fff3bf", "strokeWidth": 2 },
                { "id": "t1", "type": "text", "x": 120, "y": 105, "width": 120, "height": 28, "text": "流程 <A> & B", "fontSize": 20, "strokeColor": "#1e1e1e" },
                { "id": "a1", "type": "arrow", "x": 260, "y": 120, "width": 140, "height": 0, "points": [[0, 0], [140, 0]], "strokeColor": "#e03131" },
                { "id": "e1", "type": "ellipse", "x": 420, "y": 80, "width": 100, "height": 80, "strokeColor": "#1971c2", "backgroundColor": "transparent" }
            ],
            "appState": { "viewBackgroundColor": "#ffffff" },
            "files": {}
        })
    }

    #[test]
    fn renders_svg_with_metadata_and_roundtrips_scene() {
        let scene = sample_scene();
        let svg = render_whiteboard_svg(&scene).unwrap();
        assert!(svg.starts_with("<svg "));
        assert!(svg.contains("id=\"tome-excalidraw-scene\""));
        assert!(svg.contains("<rect "));
        assert!(svg.contains("<ellipse "));
        assert!(svg.contains("<polyline "));
        assert!(svg.contains("marker-end=\"url(#tome-arrow)\""));
        assert!(svg.contains("流程 &lt;A&gt; &amp; B"));
        // Metadata JSON is XML-escaped and parsed back identically.
        let parsed = parse_whiteboard_svg(&svg).unwrap();
        assert_eq!(parsed, scene);
        assert!(parse_whiteboard_svg("<svg></svg>").is_err());
        assert!(parse_whiteboard_svg(
            "<svg><metadata id=\"tome-excalidraw-scene\">{bad</metadata></svg>"
        )
        .is_err());
        assert!(render_whiteboard_svg(&json!({"type":"other","elements":[]})).is_err());
    }

    #[test]
    fn creates_loads_saves_and_rejects_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(root.join(".tome")).unwrap();
        fs::write(root.join("Note.md"), "# Note\n").unwrap();
        let created = create_whiteboard(&root, "Note.md", Some("架构图"), None).unwrap();
        assert_eq!(created.src, "assets/架构图.excalidraw.svg");
        assert_eq!(created.space_path, "assets/架构图.excalidraw.svg");
        assert!(root.join(&created.space_path).exists());
        let second = create_whiteboard(&root, "Note.md", Some("架构图"), None).unwrap();
        assert_eq!(second.space_path, "assets/架构图 2.excalidraw.svg");

        let saved = save_whiteboard(&root, &created.space_path, &sample_scene()).unwrap();
        let disk = fs::read_to_string(root.join(&saved.space_path)).unwrap();
        assert_eq!(parse_whiteboard_svg(&disk).unwrap(), sample_scene());
        let loaded = load_whiteboard(&root, &created.space_path).unwrap();
        assert_eq!(loaded.scene, sample_scene());
        assert!(load_whiteboard(&root, "assets/../secret.excalidraw.svg").is_err());
        assert!(load_whiteboard(&root, "Note.md").is_err());
        assert!(load_whiteboard(&root, "assets/missing.excalidraw.svg").is_err());
    }
}
