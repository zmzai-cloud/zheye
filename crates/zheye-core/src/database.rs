//! `.db.md` dual-form databases: schema/views live in a JSON HTML comment,
//! rows are external Markdown pages with frontmatter (or inline rows).

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use serde::de::{MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Map, Value};

use crate::error::{Result, ZheyeError};
use crate::util::{now_ms, sha256_hex};
use crate::vault;

pub const DB_SUFFIX: &str = ".db.md";

const PROPERTY_TYPES: [&str; 11] = [
    "title",
    "text",
    "number",
    "select",
    "multi-select",
    "date",
    "checkbox",
    "url",
    "relation",
    "rollup",
    "formula",
];

pub const VIEW_TYPES: [&str; 9] = [
    "table", "board", "calendar", "gantt", "list", "gallery", "chart", "activity", "form",
];

fn default_version() -> u32 {
    1
}

fn default_row_dir() -> String {
    ".".to_string()
}

/// Ordered map of property name → property definition, preserving schema order
/// through Rust round-trips.
#[derive(Clone, Debug, Default)]
pub struct DbProperties(pub Vec<(String, Value)>);

impl Serialize for DbProperties {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (key, value) in &self.0 {
            map.serialize_entry(key, value)?;
        }
        map.end()
    }
}

impl<'de> Deserialize<'de> for DbProperties {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct PropsVisitor;
        impl<'de> Visitor<'de> for PropsVisitor {
            type Value = DbProperties;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("a properties object")
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut items = Vec::new();
                while let Some((key, value)) = map.next_entry::<String, Value>()? {
                    items.push((key, value));
                }
                Ok(DbProperties(items))
            }
        }
        deserializer.deserialize_map(PropsVisitor)
    }
}

impl DbProperties {
    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    }
    pub fn contains_key(&self, name: &str) -> bool {
        self.get(name).is_some()
    }
    pub fn insert(&mut self, name: String, value: Value) {
        if let Some(existing) = self.0.iter_mut().find(|(key, _)| *key == name) {
            existing.1 = value;
        } else {
            self.0.push((name, value));
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InlineRow {
    pub id: String,
    #[serde(default)]
    pub properties: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConfig {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default = "default_row_dir")]
    pub row_dir: String,
    #[serde(default)]
    pub properties: DbProperties,
    #[serde(default)]
    pub views: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<InlineRow>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for DbConfig {
    fn default() -> Self {
        Self {
            version: 1,
            row_dir: default_row_dir(),
            properties: DbProperties(Vec::new()),
            views: Vec::new(),
            rows: Vec::new(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbRow {
    pub id: String,
    pub path: Option<String>,
    pub inline: bool,
    pub properties: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbData {
    pub path: String,
    pub title: String,
    pub body: String,
    pub config: DbConfig,
    pub rows: Vec<DbRow>,
}

pub fn is_db_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    normalized.to_ascii_lowercase().ends_with(DB_SUFFIX)
}

fn invalid(message: impl Into<String>) -> ZheyeError {
    ZheyeError::InvalidName(message.into())
}

// ---------------------------------------------------------------------------
// Frontmatter (minimal YAML subset: scalar, bool, number, inline list)
// ---------------------------------------------------------------------------

pub fn split_frontmatter(content: &str) -> (Option<Vec<String>>, String) {
    let normalized = content
        .strip_prefix('\u{feff}')
        .unwrap_or(content)
        .replace("\r\n", "\n");
    if !normalized.starts_with("---\n") {
        return (None, normalized);
    }
    let rest = &normalized[4..];
    let Some(end) = rest.find("\n---") else {
        return (None, normalized);
    };
    let block = &rest[..end];
    let after = &rest[end + 4..];
    let body = after.strip_prefix('\n').unwrap_or(after).to_string();
    let lines = if block.is_empty() {
        Vec::new()
    } else {
        block.split('\n').map(String::from).collect()
    };
    (Some(lines), body)
}

fn join_frontmatter(lines: &[String], body: &str) -> String {
    if lines.is_empty() {
        return body.to_string();
    }
    format!("---\n{}\n---\n{}", lines.join("\n"), body)
}

fn parse_yaml_scalar(raw: &str) -> Value {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Value::String(String::new());
    }
    if trimmed == "true" {
        return Value::Bool(true);
    }
    if trimmed == "false" {
        return Value::Bool(false);
    }
    if trimmed == "null" || trimmed == "~" {
        return Value::Null;
    }
    if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        return serde_json::from_str::<String>(trimmed)
            .map(Value::String)
            .unwrap_or_else(|_| Value::String(trimmed.trim_matches('"').to_string()));
    }
    if trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2 {
        return Value::String(trimmed[1..trimmed.len() - 1].replace("''", "'"));
    }
    if trimmed.starts_with('[') && trimmed.ends_with(']') {
        let inner = &trimmed[1..trimmed.len() - 1];
        let items = split_top_level(inner, ',')
            .into_iter()
            .map(|item| item.trim().to_string())
            .filter(|item| !item.is_empty())
            .map(|item| parse_yaml_scalar(&item))
            .collect();
        return Value::Array(items);
    }
    if let Ok(value) = trimmed.parse::<i64>() {
        return Value::Number(value.into());
    }
    if let Ok(value) = trimmed.parse::<f64>() {
        if let Some(number) = serde_json::Number::from_f64(value) {
            return Value::Number(number);
        }
    }
    Value::String(trimmed.to_string())
}

fn split_top_level(input: &str, separator: char) -> Vec<String> {
    let mut items = Vec::new();
    let mut current = String::new();
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for ch in input.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && quote == Some('"') {
            current.push(ch);
            escaped = true;
            continue;
        }
        if let Some(active) = quote {
            current.push(ch);
            if ch == active {
                quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => {
                quote = Some(ch);
                current.push(ch);
            }
            '[' | '(' => {
                depth += 1;
                current.push(ch);
            }
            ']' | ')' => {
                depth -= 1;
                current.push(ch);
            }
            c if c == separator && depth == 0 => {
                items.push(current.clone());
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    items.push(current);
    items
}

pub fn parse_frontmatter_map(content: &str) -> BTreeMap<String, Value> {
    let (lines, _) = split_frontmatter(content);
    let mut map = BTreeMap::new();
    for line in lines.unwrap_or_default() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((key, value)) = trimmed.split_once(':') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        map.insert(key.to_string(), parse_yaml_scalar(value));
    }
    map
}

fn format_yaml_value(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        Value::String(text) => {
            let needs_quote = text.is_empty()
                || text != text.trim()
                || text.contains(':')
                || text.contains('#')
                || text.contains('\n')
                || text.starts_with([
                    '-', '[', ']', '{', '}', '"', '\'', '&', '*', '!', '|', '>', '@', '`',
                ])
                || text.parse::<f64>().is_ok()
                || text == "true"
                || text == "false"
                || text == "null";
            if needs_quote {
                serde_json::to_string(text).unwrap_or_else(|_| text.clone())
            } else {
                text.clone()
            }
        }
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(format_yaml_value).collect();
            format!("[{}]", inner.join(", "))
        }
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn set_frontmatter_fields(content: &str, updates: &[(String, Option<Value>)]) -> String {
    let (lines, body) = split_frontmatter(content);
    let mut lines = lines.unwrap_or_default();
    for (key, value) in updates {
        let index = lines.iter().position(|line| {
            line.split_once(':')
                .map(|(name, _)| name.trim() == key)
                .unwrap_or(false)
        });
        match (value, index) {
            (Some(value), Some(at)) => {
                lines[at] = format!("{key}: {}", format_yaml_value(value));
            }
            (Some(value), None) => {
                lines.push(format!("{key}: {}", format_yaml_value(value)));
            }
            (None, Some(at)) => {
                lines.remove(at);
            }
            (None, None) => {}
        }
    }
    join_frontmatter(&lines, &body)
}

fn replace_h1(content: &str, title: &str) -> String {
    let (lines, body) = split_frontmatter(content);
    let mut replaced = false;
    let mut out = Vec::new();
    for line in body.lines() {
        if !replaced && (line.starts_with("# ") || line.starts_with("#\t")) {
            out.push(format!("# {title}"));
            replaced = true;
        } else {
            out.push(line.to_string());
        }
    }
    if !replaced {
        out.insert(0, format!("# {title}"));
        out.insert(1, String::new());
    }
    let mut next = out.join("\n");
    if body.ends_with('\n') && !next.ends_with('\n') {
        next.push('\n');
    }
    match lines {
        Some(lines) => join_frontmatter(&lines, &next),
        None => next,
    }
}

// ---------------------------------------------------------------------------
// Parsing and validation
// ---------------------------------------------------------------------------

fn extract_db_json(content: &str) -> Result<&str> {
    let normalized = content.strip_prefix('\u{feff}').unwrap_or(content);
    let Some(start) = normalized.find("<!-- tome:db") else {
        return Err(invalid("缺少数据库配置块"));
    };
    let after = &normalized[start + "<!-- tome:db".len()..];
    let Some(end) = after.find("-->") else {
        return Err(invalid("数据库配置块缺少结束 -->"));
    };
    let json = after[..end].trim();
    if json.is_empty() {
        return Err(invalid("数据库配置块为空"));
    }
    Ok(json)
}

fn normalize_relative_dir(raw: &str) -> Result<String> {
    let cleaned = raw.replace('\\', "/");
    let trimmed = cleaned.trim().trim_matches('/');
    if trimmed.is_empty() || trimmed == "." {
        return Ok(String::new());
    }
    vault::normalize_rel(trimmed)
}

fn validate_config(config: &DbConfig) -> Result<()> {
    if config.version != 1 {
        return Err(invalid(format!("不支持的数据库版本：{}", config.version)));
    }
    normalize_relative_dir(&config.row_dir)?;
    let mut seen_view_ids = HashSet::new();
    for (name, definition) in &config.properties.0 {
        if name.trim().is_empty() {
            return Err(invalid("属性名不能为空"));
        }
        let Some(object) = definition.as_object() else {
            return Err(invalid(format!("属性「{name}」定义必须是对象")));
        };
        let Some(kind) = object.get("type").and_then(Value::as_str) else {
            return Err(invalid(format!("属性「{name}」缺少 type")));
        };
        if !PROPERTY_TYPES.contains(&kind) {
            return Err(invalid(format!("属性「{name}」类型未知：{kind}")));
        }
        if matches!(kind, "select" | "multi-select") {
            if let Some(options) = object.get("options") {
                let Some(options) = options.as_array() else {
                    return Err(invalid(format!("属性「{name}」options 必须是数组")));
                };
                if options.iter().any(|option| !option.is_string()) {
                    return Err(invalid(format!("属性「{name}」options 必须是字符串数组")));
                }
            }
        }
        if kind == "formula" {
            let Some(expression) = object.get("expression").and_then(Value::as_str) else {
                return Err(invalid(format!("公式「{name}」缺少 expression")));
            };
            if expression.trim().is_empty() {
                return Err(invalid(format!("公式「{name}」expression 不能为空")));
            }
        }
        if kind == "relation" {
            if let Some(target) = object.get("target") {
                if !target.is_string() {
                    return Err(invalid(format!("关系「{name}」target 必须是路径")));
                }
            }
        }
    }
    for view in &config.views {
        let Some(object) = view.as_object() else {
            return Err(invalid("视图定义必须是对象"));
        };
        let Some(id) = object
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            return Err(invalid("视图缺少 id"));
        };
        if !seen_view_ids.insert(id.to_string()) {
            return Err(invalid(format!("视图 id 重复：{id}")));
        }
        let Some(name) = object
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
        else {
            return Err(invalid(format!("视图「{id}」缺少 name")));
        };
        let _ = name;
        let Some(view_type) = object.get("type").and_then(Value::as_str) else {
            return Err(invalid(format!("视图「{id}」缺少 type")));
        };
        if !VIEW_TYPES.contains(&view_type) {
            return Err(invalid(format!("视图「{id}」类型未知：{view_type}")));
        }
        for key in ["sorts", "filters", "groups"] {
            if let Some(value) = object.get(key) {
                if !value.is_array() {
                    return Err(invalid(format!("视图「{id}」{key} 必须是数组")));
                }
            }
        }
    }
    let mut seen_rows = HashSet::new();
    for row in &config.rows {
        if row.id.trim().is_empty() {
            return Err(invalid("内联行缺少 id"));
        }
        if !seen_rows.insert(row.id.clone()) {
            return Err(invalid(format!("内联行 id 重复：{}", row.id)));
        }
    }
    Ok(())
}

pub fn parse_db(content: &str) -> Result<DbConfig> {
    let frontmatter = parse_frontmatter_map(content);
    let kind = frontmatter.get("tome-type").and_then(Value::as_str);
    if kind != Some("database") {
        return Err(invalid(
            "不是 .db.md 页面（缺少数据库类型声明）",
        ));
    }
    let json = extract_db_json(content)?;
    let config: DbConfig = serde_json::from_str(json)
        .map_err(|err| invalid(format!("数据库元数据 JSON 损坏：{err}")))?;
    validate_config(&config)?;
    Ok(config)
}

pub fn render_db_content(content: &str, config: &DbConfig) -> Result<String> {
    validate_config(config)?;
    let json = serde_json::to_string_pretty(config)?;
    let normalized = content.strip_prefix('\u{feff}').unwrap_or(content);
    let Some(start) = normalized.find("<!-- tome:db") else {
        return Err(invalid("缺少数据库配置块"));
    };
    let after_start = start + "<!-- tome:db".len();
    let Some(rel_end) = normalized[after_start..].find("-->") else {
        return Err(invalid("数据库配置块缺少结束 -->"));
    };
    let end = after_start + rel_end + 3;
    let block = format!("<!-- tome:db\n{json}\n-->");
    let mut front = normalized[..start].to_string();
    if !front.contains("tome-type:") {
        front = set_frontmatter_fields(
            &front,
            &[(
                "tome-type".to_string(),
                Some(Value::String("database".to_string())),
            )],
        );
    }
    let suffix = &normalized[end..];
    let mut next = format!("{front}{block}{suffix}");
    // Keep a blank line after the block if original had one and we lost it.
    if !next.ends_with('\n') {
        next.push('\n');
    }
    Ok(next)
}

fn db_title(content: &str, path: &str) -> String {
    let map = parse_frontmatter_map(content);
    if let Some(title) = map.get("title").and_then(Value::as_str) {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let page_title = vault::page_title(content);
    if page_title != "未命名" {
        return page_title;
    }
    path.rsplit('/')
        .next()
        .unwrap_or(path)
        .trim_end_matches(DB_SUFFIX)
        .to_string()
}

fn db_body(content: &str) -> String {
    let (_, body) = split_frontmatter(content);
    let Some(start) = body.find("<!-- tome:db") else {
        return body.trim().to_string();
    };
    let after = &body[start + "<!-- tome:db".len()..];
    let Some(end) = after.find("-->") else {
        return body.trim().to_string();
    };
    let after_end = &after[end + 3..];
    format!("{}{}", body[..start].trim(), after_end.trim())
        .trim()
        .to_string()
}

fn db_parent(path: &str) -> &str {
    path.rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("")
}

fn row_dir_rel(db_path: &str, row_dir: &str) -> Result<String> {
    let parent = db_parent(db_path);
    let sub = normalize_relative_dir(row_dir)?;
    if sub.is_empty() {
        Ok(parent.to_string())
    } else if parent.is_empty() {
        Ok(sub)
    } else {
        Ok(format!("{parent}/{sub}"))
    }
}

fn ensure_directory(root: &Path, rel_dir: &str) -> Result<()> {
    if rel_dir.is_empty() {
        return Ok(());
    }
    let mut current = String::new();
    for segment in rel_dir.split('/') {
        let parent = if current.is_empty() {
            None
        } else {
            Some(current.as_str())
        };
        match vault::create_folder(root, parent, segment) {
            Ok(_) | Err(ZheyeError::AlreadyExists(_)) => {}
            Err(err) => return Err(err),
        }
        current = if current.is_empty() {
            segment.to_string()
        } else {
            format!("{current}/{segment}")
        };
    }
    Ok(())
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

fn property_type(config: &DbConfig, name: &str) -> Option<String> {
    config
        .properties
        .get(name)
        .and_then(|value| value.get("type"))
        .and_then(Value::as_str)
        .map(String::from)
}

fn typed_frontmatter_value(kind: &str, value: &Value) -> Value {
    match (kind, value) {
        ("multi-select", Value::Array(_)) => value.clone(),
        ("multi-select", Value::String(text)) => Value::Array(
            text.split([',', ';', '|'])
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .map(|part| Value::String(part.to_string()))
                .collect(),
        ),
        ("checkbox", Value::Bool(_)) => value.clone(),
        ("checkbox", Value::String(text)) => {
            Value::Bool(matches!(text.trim(), "true" | "1" | "yes" | "是"))
        }
        ("number", Value::String(text)) => text
            .trim()
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or_else(|| value.clone()),
        _ => value.clone(),
    }
}

fn inline_row_id() -> String {
    format!(
        "row_{}",
        &sha256_hex(format!("{}:{}", now_ms(), std::process::id()).as_bytes())[..16]
    )
}

fn schema_title_property(config: &DbConfig) -> Option<&str> {
    config
        .properties
        .0
        .iter()
        .find(|(_, def)| def.get("type").and_then(Value::as_str) == Some("title"))
        .map(|(name, _)| name.as_str())
}

fn compute_rollups(root: &Path, config: &DbConfig, rows: &mut [DbRow]) {
    let rollups: Vec<(String, String, String, String, String)> = config
        .properties
        .0
        .iter()
        .filter(|(_, def)| def.get("type").and_then(Value::as_str) == Some("rollup"))
        .filter_map(|(name, def)| {
            let relation = def
                .get("relation")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let property = def
                .get("property")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let function = def
                .get("function")
                .and_then(Value::as_str)
                .unwrap_or("sum")
                .to_string();
            let target = def
                .get("target")
                .and_then(Value::as_str)
                .or_else(|| {
                    config
                        .properties
                        .get(&relation)
                        .and_then(|rel| rel.get("target"))
                        .and_then(Value::as_str)
                })
                .unwrap_or("")
                .to_string();
            if relation.is_empty() || property.is_empty() {
                None
            } else {
                Some((name.clone(), relation, property, function, target))
            }
        })
        .collect();
    if rollups.is_empty() {
        return;
    }
    for row in rows {
        for (name, relation, property, function, target) in &rollups {
            let relation_values: Vec<String> = match row.properties.get(relation) {
                Some(Value::String(text)) if !text.trim().is_empty() => {
                    vec![text.trim().to_string()]
                }
                Some(Value::Array(items)) => items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .map(String::from)
                    .collect(),
                _ => Vec::new(),
            };
            let mut collected: Vec<Value> = Vec::new();
            for value in relation_values {
                for candidate in relation_candidates(&value, target) {
                    let Ok(page) = vault::read_page(root, &candidate) else {
                        continue;
                    };
                    let map = parse_frontmatter_map(&page.content);
                    if let Some(found) = map.get(property) {
                        collected.push(found.clone());
                        break;
                    }
                }
            }
            let computed = aggregate_rollup(function, &collected);
            row.properties.insert(name.clone(), computed);
        }
    }
}

fn relation_candidates(value: &str, target: &str) -> Vec<String> {
    let mut candidates = Vec::new();
    let target = target.trim().trim_end_matches('/');
    if value.ends_with(".md") {
        candidates.push(value.replace('\\', "/"));
    }
    if target.ends_with(".md") {
        candidates.push(target.to_string());
    } else if !target.is_empty() {
        candidates.push(format!("{target}/{value}.md"));
    }
    if value.contains('/') && !value.ends_with(".md") {
        candidates.push(format!("{value}.md"));
        if !target.is_empty() {
            candidates.push(format!("{target}/{value}.md"));
        }
    }
    let mut seen = HashSet::new();
    candidates.retain(|item| seen.insert(item.clone()));
    candidates
}

fn aggregate_rollup(function: &str, values: &[Value]) -> Value {
    let numbers: Vec<f64> = values
        .iter()
        .filter_map(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))
        })
        .collect();
    match function {
        "count" => Value::Number((values.len() as u64).into()),
        "avg" | "average" => {
            if numbers.is_empty() {
                Value::Null
            } else {
                let average = numbers.iter().sum::<f64>() / numbers.len() as f64;
                serde_json::Number::from_f64(average)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            }
        }
        "min" => numbers
            .iter()
            .copied()
            .reduce(f64::min)
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        "max" => numbers
            .iter()
            .copied()
            .reduce(f64::max)
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        "values" | "list" => Value::Array(values.to_vec()),
        "join" | "concat" => Value::String(
            values
                .iter()
                .map(|value| match value {
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                })
                .collect::<Vec<_>>()
                .join(", "),
        ),
        "first" => values.first().cloned().unwrap_or(Value::Null),
        _ => {
            if numbers.is_empty() && !values.is_empty() {
                Value::String(
                    values
                        .iter()
                        .map(|value| match value {
                            Value::String(text) => text.clone(),
                            other => other.to_string(),
                        })
                        .collect::<Vec<_>>()
                        .join(", "),
                )
            } else {
                let sum: f64 = numbers.iter().sum();
                serde_json::Number::from_f64(sum)
                    .map(Value::Number)
                    .unwrap_or(Value::Null)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Public operations
// ---------------------------------------------------------------------------

pub fn load_db(root: &Path, path: &str) -> Result<DbData> {
    let norm = vault::normalize_rel(path)?;
    if !is_db_path(&norm) {
        return Err(ZheyeError::InvalidPath(format!("不是 .db.md 文件：{path}")));
    }
    let page = vault::read_page(root, &norm)?;
    let config = parse_db(&page.content)?;
    let title = db_title(&page.content, &norm);
    let body = db_body(&page.content);
    let dir_rel = row_dir_rel(&norm, &config.row_dir)?;
    let mut node_paths = Vec::new();
    collect_pages(&vault::list_tree(root)?, &mut node_paths);
    let mut rows: Vec<DbRow> = Vec::new();
    for candidate in node_paths {
        if candidate == norm || !candidate.to_ascii_lowercase().ends_with(".md") {
            continue;
        }
        if candidate.to_ascii_lowercase().ends_with(DB_SUFFIX) {
            continue;
        }
        let parent = db_parent(&candidate);
        if parent != dir_rel {
            continue;
        }
        let Ok(row_page) = vault::read_page(root, &candidate) else {
            continue;
        };
        let map = parse_frontmatter_map(&row_page.content);
        let is_row = map
            .get("tome-row")
            .map(|value| {
                value
                    .as_bool()
                    .unwrap_or_else(|| value.as_str() == Some("true"))
            })
            .unwrap_or(false)
            || map.contains_key("tome-row-id");
        if !is_row {
            continue;
        }
        let id = map
            .get("tome-row-id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("row_{}", &sha256_hex(row_page.path.as_bytes())[..16]));
        let mut properties = BTreeMap::new();
        for (name, _) in &config.properties.0 {
            if let Some(value) = map.get(name) {
                let kind = property_type(&config, name).unwrap_or_default();
                properties.insert(name.clone(), typed_frontmatter_value(&kind, value));
            }
        }
        if let Some(title_name) = schema_title_property(&config) {
            let missing = properties
                .get(title_name)
                .and_then(Value::as_str)
                .map(|value| value.trim().is_empty())
                .unwrap_or(true);
            if missing {
                properties.insert(
                    title_name.to_string(),
                    Value::String(vault::page_title(&row_page.content)),
                );
            }
        }
        rows.push(DbRow {
            id,
            path: Some(row_page.path),
            inline: false,
            properties,
        });
    }
    for inline in &config.rows {
        rows.push(DbRow {
            id: inline.id.clone(),
            path: None,
            inline: true,
            properties: inline.properties.clone(),
        });
    }
    compute_rollups(root, &config, &mut rows);
    Ok(DbData {
        path: norm,
        title,
        body,
        config,
        rows,
    })
}

pub fn save_config(
    root: &Path,
    path: &str,
    config: &DbConfig,
    expected_hash: Option<&str>,
) -> Result<DbData> {
    let norm = vault::normalize_rel(path)?;
    let page = vault::read_page(root, &norm)?;
    if let Some(expected) = expected_hash {
        if expected != page.hash {
            return Err(ZheyeError::Conflict {
                current_hash: page.hash,
                conflict_path: norm,
            });
        }
    }
    // Refuse to overwrite a corrupted block: parse must succeed first.
    parse_db(&page.content)?;
    let next = render_db_content(&page.content, config)?;
    vault::write_page(root, &norm, &next, Some(&page.hash))?;
    load_db(root, &norm)
}

pub fn create_db(root: &Path, parent_rel: Option<&str>, title: Option<&str>) -> Result<DbData> {
    let root_canonical = vault::canonical_root(root)?;
    let parent_norm = match parent_rel.map(str::trim).filter(|value| !value.is_empty()) {
        Some(parent) => vault::normalize_rel(parent)?,
        None => String::new(),
    };
    let parent_abs = if parent_norm.is_empty() {
        root_canonical.clone()
    } else {
        root_canonical.join(&parent_norm)
    };
    if !parent_abs.is_dir() {
        return Err(ZheyeError::NotFound(parent_norm));
    }
    let title_text = title
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("未命名数据库")
        .to_string();
    let clean: String = title_text
        .chars()
        .map(|ch| {
            if matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let base = if clean.is_empty() {
        "未命名数据库".to_string()
    } else {
        clean
    };
    let mut file_name = format!("{base}{DB_SUFFIX}");
    let mut counter = 2;
    while parent_abs.join(&file_name).exists() {
        file_name = format!("{base} {counter}{DB_SUFFIX}");
        counter += 1;
    }
    let rel_path = if parent_norm.is_empty() {
        file_name
    } else {
        format!("{parent_norm}/{file_name}")
    };
    let mut properties = DbProperties::default();
    properties.insert("名称".to_string(), json!({ "type": "title" }));
    let config = DbConfig {
        version: 1,
        row_dir: ".".to_string(),
        properties,
        views: vec![json!({
            "id": "v_table",
            "name": "表格",
            "type": "table",
            "sorts": [],
            "filters": [],
            "groups": [],
        })],
        rows: Vec::new(),
        extra: BTreeMap::new(),
    };
    let json_text = serde_json::to_string_pretty(&config)?;
    let content = format!(
        "---\ntome-type: database\ntitle: {}\n---\n\n<!-- tome:db\n{json_text}\n-->\n\n",
        format_yaml_value(&Value::String(title_text))
    );
    fs::write(
        parent_abs.join(rel_path.rsplit('/').next().unwrap_or(&rel_path)),
        content,
    )?;
    load_db(&root_canonical, &rel_path)
}

pub fn create_row(root: &Path, path: &str, properties: BTreeMap<String, Value>) -> Result<DbData> {
    let data = load_db(root, path)?;
    let title_prop = schema_title_property(&data.config).map(String::from);
    let title = title_prop
        .as_deref()
        .and_then(|name| properties.get(name))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("未命名")
        .to_string();
    let dir_rel = row_dir_rel(&data.path, &data.config.row_dir)?;
    ensure_directory(root, &dir_rel)?;
    let parent = if dir_rel.is_empty() {
        None
    } else {
        Some(dir_rel.as_str())
    };
    let created = vault::create_page(root, parent, Some(&title))?;
    let row_id = inline_row_id();
    let mut updates: Vec<(String, Option<Value>)> = vec![
        ("tome-row".to_string(), Some(Value::Bool(true))),
        ("tome-row-id".to_string(), Some(Value::String(row_id))),
    ];
    if let Some(title_name) = &title_prop {
        updates.push((title_name.clone(), Some(Value::String(title.clone()))));
    }
    for (name, value) in properties {
        if !data.config.properties.contains_key(&name) {
            return Err(invalid(format!("未知属性：{name}")));
        }
        if name == "tome-row" || name == "tome-row-id" {
            continue;
        }
        let kind = property_type(&data.config, &name).unwrap_or_default();
        if matches!(kind.as_str(), "formula" | "rollup") {
            continue;
        }
        updates.push((name, Some(value)));
    }
    let next = set_frontmatter_fields(&created.content, &updates);
    vault::write_page(root, &created.path, &next, Some(&created.hash))?;
    load_db(root, &data.path)
}

pub fn update_row(
    root: &Path,
    path: &str,
    row_id: &str,
    patch: BTreeMap<String, Value>,
) -> Result<DbData> {
    let data = load_db(root, path)?;
    let page = vault::read_page(root, &data.path)?;
    if let Some(index) = data.config.rows.iter().position(|row| row.id == row_id) {
        let mut config = data.config.clone();
        for (name, value) in patch {
            if !config.properties.contains_key(&name) {
                return Err(invalid(format!("未知属性：{name}")));
            }
            if matches!(
                property_type(&config, &name).as_deref(),
                Some("formula" | "rollup")
            ) {
                continue;
            }
            config.rows[index].properties.insert(name, value);
        }
        let next = render_db_content(&page.content, &config)?;
        vault::write_page(root, &data.path, &next, Some(&page.hash))?;
        return load_db(root, &data.path);
    }
    let Some(row) = data
        .rows
        .iter()
        .find(|row| row.id == row_id && !row.inline)
        .cloned()
    else {
        return Err(ZheyeError::NotFound(row_id.to_string()));
    };
    let Some(row_path) = row.path else {
        return Err(ZheyeError::NotFound(row_id.to_string()));
    };
    let row_page = vault::read_page(root, &row_path)?;
    let title_name = schema_title_property(&data.config).map(String::from);
    let mut updates: Vec<(String, Option<Value>)> = Vec::new();
    let mut title_update: Option<String> = None;
    for (name, value) in patch {
        if !data.config.properties.contains_key(&name) {
            return Err(invalid(format!("未知属性：{name}")));
        }
        if matches!(
            property_type(&data.config, &name).as_deref(),
            Some("formula" | "rollup")
        ) {
            continue;
        }
        if Some(&name) == title_name.as_ref() {
            if let Value::String(text) = &value {
                if !text.trim().is_empty() {
                    title_update = Some(text.trim().to_string());
                }
            }
        }
        updates.push((name, Some(value)));
    }
    let mut next = set_frontmatter_fields(&row_page.content, &updates);
    if let Some(title) = title_update {
        next = replace_h1(&next, &title);
    }
    vault::write_page(root, &row_path, &next, Some(&row_page.hash))?;
    load_db(root, &data.path)
}

pub fn delete_row(root: &Path, path: &str, row_id: &str) -> Result<DbData> {
    let data = load_db(root, path)?;
    if data.config.rows.iter().any(|row| row.id == row_id) {
        let page = vault::read_page(root, &data.path)?;
        let mut config = data.config.clone();
        config.rows.retain(|row| row.id != row_id);
        let next = render_db_content(&page.content, &config)?;
        vault::write_page(root, &data.path, &next, Some(&page.hash))?;
        return load_db(root, &data.path);
    }
    let Some(row) = data.rows.iter().find(|row| row.id == row_id && !row.inline) else {
        return Err(ZheyeError::NotFound(row_id.to_string()));
    };
    let Some(row_path) = row.path.clone() else {
        return Err(ZheyeError::NotFound(row_id.to_string()));
    };
    vault::trash_entry(root, &row_path)?;
    load_db(root, &data.path)
}

// ---------------------------------------------------------------------------
// CSV and Notion import/export
// ---------------------------------------------------------------------------

fn csv_escape(text: &str) -> String {
    if text.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_string()
    }
}

fn value_to_csv(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .map(value_to_csv)
            .collect::<Vec<_>>()
            .join("; "),
        other => other.to_string(),
    }
}

pub fn export_csv(root: &Path, path: &str) -> Result<String> {
    let data = load_db(root, path)?;
    let columns: Vec<String> = data
        .config
        .properties
        .0
        .iter()
        .map(|(name, _)| name.clone())
        .collect();
    let mut lines = Vec::new();
    lines.push(
        columns
            .iter()
            .map(|name| csv_escape(name))
            .collect::<Vec<_>>()
            .join(","),
    );
    for row in &data.rows {
        let cells = columns
            .iter()
            .map(|name| {
                let value = row.properties.get(name).unwrap_or(&Value::Null);
                csv_escape(&value_to_csv(value))
            })
            .collect::<Vec<_>>()
            .join(",");
        lines.push(cells);
    }
    Ok(lines.join("\n"))
}

fn parse_csv_rows(input: &str) -> Result<Vec<Vec<String>>> {
    let text = input.strip_prefix('\u{feff}').unwrap_or(input);
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    let mut any = false;
    while let Some(ch) = chars.next() {
        any = true;
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
            continue;
        }
        match ch {
            '"' if field.is_empty() => in_quotes = true,
            ',' => {
                row.push(std::mem::take(&mut field));
            }
            '\r' => {}
            '\n' => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            other => field.push(other),
        }
    }
    if any && (!field.is_empty() || !row.is_empty()) {
        row.push(field);
        rows.push(row);
    }
    rows.retain(|row| !(row.len() == 1 && row[0].trim().is_empty()));
    if rows.is_empty() {
        return Err(invalid("CSV 为空"));
    }
    Ok(rows)
}

fn parse_import_value(kind: &str, raw: &str) -> Option<Value> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    match kind {
        "number" => text
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number),
        "checkbox" => Some(Value::Bool(matches!(
            text.to_ascii_lowercase().as_str(),
            "true" | "1" | "yes" | "y" | "是" | "✓"
        ))),
        "multi-select" => Some(Value::Array(
            text.split([',', ';', '|'])
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .map(|part| Value::String(part.to_string()))
                .collect(),
        )),
        "title" | "text" | "select" | "date" | "url" | "relation" => {
            Some(Value::String(text.to_string()))
        }
        _ => None,
    }
}

pub fn import_csv(root: &Path, path: &str, csv: &str) -> Result<DbData> {
    let page = vault::read_page(root, path)?;
    let mut config = parse_db(&page.content)?;
    let rows = parse_csv_rows(csv)?;
    let header = rows[0].clone();
    if header.is_empty() {
        return Err(invalid("CSV 缺少表头"));
    }
    let mut columns: Vec<(String, String)> = Vec::new();
    for (index, raw_name) in header.iter().enumerate() {
        let name = raw_name.trim().to_string();
        if name.is_empty() {
            return Err(invalid("CSV 表头存在空列"));
        }
        if let Some(kind) = property_type(&config, &name) {
            columns.push((name, kind));
        } else {
            let kind = if index == 0 && schema_title_property(&config).is_none() {
                "title".to_string()
            } else {
                "text".to_string()
            };
            config
                .properties
                .insert(name.clone(), json!({ "type": kind }));
            columns.push((name, kind));
        }
    }
    let json_text = render_db_content(&page.content, &config)?;
    let saved = vault::write_page(root, &page.path, &json_text, Some(&page.hash))?;
    let _ = saved;
    for row in rows.iter().skip(1) {
        let mut properties = BTreeMap::new();
        for (index, (name, kind)) in columns.iter().enumerate() {
            let raw = row.get(index).map(String::as_str).unwrap_or("");
            if let Some(value) = parse_import_value(kind, raw) {
                properties.insert(name.clone(), value);
            }
        }
        if properties.is_empty() {
            continue;
        }
        create_row(root, &config_path(&page.path), properties)?;
    }
    load_db(root, &page.path)
}

fn config_path(path: &str) -> String {
    path.to_string()
}

fn notion_property_schema(kind: &str, definition: &Value) -> Value {
    match kind {
        "title" => json!({ "title": {} }),
        "text" => json!({ "rich_text": {} }),
        "number" => json!({ "number": { "format": "number" } }),
        "select" => {
            let options: Vec<Value> = definition
                .get("options")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(|name| json!({ "name": name }))
                        .collect()
                })
                .unwrap_or_default();
            json!({ "select": { "options": options } })
        }
        "multi-select" => {
            let options: Vec<Value> = definition
                .get("options")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(|name| json!({ "name": name }))
                        .collect()
                })
                .unwrap_or_default();
            json!({ "multi_select": { "options": options } })
        }
        "date" => json!({ "date": {} }),
        "checkbox" => json!({ "checkbox": {} }),
        "url" => json!({ "url": {} }),
        "relation" => {
            json!({ "relation": { "type": "single_property", "database_id": definition.get("target").and_then(Value::as_str).unwrap_or("") } })
        }
        "rollup" => json!({ "rollup": {} }),
        "formula" => {
            json!({ "formula": { "expression": definition.get("expression").and_then(Value::as_str).unwrap_or("") } })
        }
        _ => json!({ "rich_text": {} }),
    }
}

fn notion_value(kind: &str, value: &Value) -> Value {
    match kind {
        "title" => {
            json!({ "title": [{ "type": "text", "text": { "content": value_to_csv(value) } }] })
        }
        "text" => {
            json!({ "rich_text": [{ "type": "text", "text": { "content": value_to_csv(value) } }] })
        }
        "number" => {
            json!({ "number": value.as_f64().or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok())) })
        }
        "select" => {
            let name = value.as_str().unwrap_or("");
            if name.is_empty() {
                json!({ "select": null })
            } else {
                json!({ "select": { "name": name } })
            }
        }
        "multi-select" => {
            let items: Vec<Value> = match value {
                Value::Array(items) => items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|name| json!({ "name": name }))
                    .collect(),
                Value::String(text) => text
                    .split([';', ','])
                    .map(str::trim)
                    .filter(|part| !part.is_empty())
                    .map(|name| json!({ "name": name }))
                    .collect(),
                _ => Vec::new(),
            };
            json!({ "multi_select": items })
        }
        "date" => {
            let text = value.as_str().unwrap_or("");
            if text.is_empty() {
                json!({ "date": null })
            } else {
                json!({ "date": { "start": text } })
            }
        }
        "checkbox" => json!({ "checkbox": value.as_bool().unwrap_or(false) }),
        "url" => {
            let text = value.as_str().unwrap_or("");
            if text.is_empty() {
                json!({ "url": null })
            } else {
                json!({ "url": text })
            }
        }
        "relation" => {
            let items: Vec<Value> = match value {
                Value::Array(items) => items
                    .iter()
                    .map(|item| json!({ "id": value_to_csv(item) }))
                    .collect(),
                Value::String(text) => text
                    .split([';', ','])
                    .map(str::trim)
                    .filter(|part| !part.is_empty())
                    .map(|id| json!({ "id": id }))
                    .collect(),
                _ => Vec::new(),
            };
            json!({ "relation": items })
        }
        "formula" | "rollup" => json!({ "number": value.as_f64() }),
        _ => {
            json!({ "rich_text": [{ "type": "text", "text": { "content": value_to_csv(value) } }] })
        }
    }
}

pub fn export_notion(root: &Path, path: &str) -> Result<String> {
    let data = load_db(root, path)?;
    let mut properties = Map::new();
    for (name, definition) in &data.config.properties.0 {
        let kind = definition
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("text");
        properties.insert(name.clone(), notion_property_schema(kind, definition));
    }
    let mut results = Vec::new();
    for row in &data.rows {
        let mut row_properties = Map::new();
        for (name, definition) in &data.config.properties.0 {
            let kind = definition
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("text");
            let value = row.properties.get(name).unwrap_or(&Value::Null);
            row_properties.insert(name.clone(), notion_value(kind, value));
        }
        results.push(json!({
            "object": "page",
            "id": row.id,
            "properties": Value::Object(row_properties),
        }));
    }
    let export = json!({
        "object": "database",
        "format": "tome-notion-export",
        "version": 1,
        "title": [{ "plain_text": data.title }],
        "properties": Value::Object(properties),
        "results": results,
    });
    Ok(serde_json::to_string_pretty(&export)?)
}

fn notion_plain_text(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.to_string();
    }
    if let Some(array) = value.as_array() {
        return array
            .iter()
            .filter_map(|item| {
                item.get("plain_text")
                    .and_then(Value::as_str)
                    .or_else(|| item.pointer("/text/content").and_then(Value::as_str))
                    .map(String::from)
            })
            .collect::<Vec<_>>()
            .join("");
    }
    String::new()
}

fn notion_extract_value(kind: &str, value: &Value) -> Option<Value> {
    if value.is_null() {
        return None;
    }
    match kind {
        "title" => {
            let text = notion_plain_text(value.get("title")?);
            if text.is_empty() {
                None
            } else {
                Some(Value::String(text))
            }
        }
        "text" => {
            let text = notion_plain_text(value.get("rich_text")?);
            if text.is_empty() {
                None
            } else {
                Some(Value::String(text))
            }
        }
        "number" => value.get("number").and_then(Value::as_f64).map(|number| {
            serde_json::Number::from_f64(number)
                .map(Value::Number)
                .unwrap_or(Value::Null)
        }),
        "select" => value
            .get("select")
            .and_then(|select| select.get("name"))
            .and_then(Value::as_str)
            .map(|name| Value::String(name.to_string())),
        "multi-select" => Some(Value::Array(
            value
                .get("multi_select")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("name").and_then(Value::as_str))
                        .map(|name| Value::String(name.to_string()))
                        .collect()
                })
                .unwrap_or_default(),
        )),
        "date" => value
            .get("date")
            .and_then(|date| date.get("start"))
            .and_then(Value::as_str)
            .map(|date| Value::String(date.to_string())),
        "checkbox" => value
            .get("checkbox")
            .and_then(Value::as_bool)
            .map(Value::Bool),
        "url" => value
            .get("url")
            .and_then(Value::as_str)
            .map(|url| Value::String(url.to_string())),
        "relation" => Some(Value::Array(
            value
                .get("relation")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("id").and_then(Value::as_str))
                        .map(|id| Value::String(id.to_string()))
                        .collect()
                })
                .unwrap_or_default(),
        )),
        _ => None,
    }
}

pub fn import_notion(root: &Path, path: &str, json_text: &str) -> Result<DbData> {
    let page = vault::read_page(root, path)?;
    let mut config = parse_db(&page.content)?;
    let value: Value = serde_json::from_str(json_text)
        .map_err(|err| invalid(format!("Notion 导出 JSON 无法解析：{err}")))?;
    let Some(properties) = value.get("properties").and_then(Value::as_object) else {
        return Err(invalid("Notion 导出缺少 properties"));
    };
    let mut imported_props = DbProperties::default();
    for (name, definition) in properties {
        let (kind, extra) = if definition.get("title").is_some() {
            ("title", Value::Null)
        } else if definition.get("rich_text").is_some() {
            ("text", Value::Null)
        } else if definition.get("number").is_some() {
            ("number", Value::Null)
        } else if definition.get("select").is_some() {
            (
                "select",
                definition.get("select").cloned().unwrap_or(Value::Null),
            )
        } else if definition.get("multi_select").is_some() {
            (
                "multi-select",
                definition
                    .get("multi_select")
                    .cloned()
                    .unwrap_or(Value::Null),
            )
        } else if definition.get("date").is_some() {
            ("date", Value::Null)
        } else if definition.get("checkbox").is_some() {
            ("checkbox", Value::Null)
        } else if definition.get("url").is_some() {
            ("url", Value::Null)
        } else if definition.get("relation").is_some() {
            (
                "relation",
                definition.get("relation").cloned().unwrap_or(Value::Null),
            )
        } else if definition.get("rollup").is_some() {
            ("rollup", Value::Null)
        } else if definition.get("formula").is_some() {
            (
                "formula",
                definition.get("formula").cloned().unwrap_or(Value::Null),
            )
        } else {
            ("text", Value::Null)
        };
        let mut def = Map::new();
        def.insert("type".to_string(), Value::String(kind.to_string()));
        if matches!(kind, "select" | "multi-select") {
            let options: Vec<Value> = extra
                .get("options")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("name").and_then(Value::as_str))
                        .map(|name| Value::String(name.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            def.insert("options".to_string(), Value::Array(options));
        } else if kind == "relation" {
            if let Some(target) = extra.get("database_id").and_then(Value::as_str) {
                def.insert("target".to_string(), Value::String(target.to_string()));
            }
        } else if kind == "formula" {
            let expression = extra
                .get("expression")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if expression.trim().is_empty() {
                def.insert("type".to_string(), Value::String("text".to_string()));
            } else {
                def.insert("expression".to_string(), Value::String(expression));
            }
        }
        imported_props.insert(name.clone(), Value::Object(def));
    }
    if !imported_props.0.is_empty() {
        if schema_title_property_from(&imported_props).is_none() {
            imported_props.insert("名称".to_string(), json!({ "type": "title" }));
        }
        config.properties = imported_props;
    }
    if config.views.is_empty() {
        config.views.push(json!({ "id": "v_table", "name": "表格", "type": "table", "sorts": [], "filters": [], "groups": [] }));
    }
    let rendered = render_db_content(&page.content, &config)?;
    vault::write_page(root, &page.path, &rendered, Some(&page.hash))?;
    let results = value
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for result in results {
        let Some(row_props) = result.get("properties").and_then(Value::as_object) else {
            continue;
        };
        let mut properties_to_create = BTreeMap::new();
        for (name, definition) in &config.properties.0 {
            let kind = definition
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("text");
            if matches!(kind, "formula" | "rollup") {
                continue;
            }
            let Some(prop_value) = row_props.get(name) else {
                continue;
            };
            if let Some(extracted) = notion_extract_value(kind, prop_value) {
                if extracted != Value::Null {
                    properties_to_create.insert(name.clone(), extracted);
                }
            }
        }
        if !properties_to_create.is_empty() {
            create_row(root, &page.path, properties_to_create)?;
        }
    }
    load_db(root, &page.path)
}

fn schema_title_property_from(properties: &DbProperties) -> Option<&str> {
    properties
        .0
        .iter()
        .find(|(_, def)| def.get("type").and_then(Value::as_str) == Some("title"))
        .map(|(name, _)| name.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Space");
        fs::create_dir_all(root.join(".tome")).unwrap();
        fs::create_dir_all(root.join("卡片/成员")).unwrap();
        fs::write(
            root.join("卡片/成员/张三.md"),
            "---\ntome-row: true\n预算: 100\n部门: 设计\n---\n# 张三\n",
        )
        .unwrap();
        fs::write(
            root.join("卡片/成员/李四.md"),
            "---\ntome-row: true\n预算: 50\n部门: 研发\n---\n# 李四\n",
        )
        .unwrap();
        let db_content = r#"---
tome-type: database
title: 成员表
---

<!-- tome:db
{
  "version": 1,
  "rowDir": "卡片/成员",
  "properties": {
    "名称": { "type": "title" },
    "部门": { "type": "select", "options": ["设计", "研发"] },
    "预算": { "type": "number" },
    "负责人": { "type": "relation", "target": "卡片/成员" },
    "总分": { "type": "formula", "expression": "预算 * 1.1" },
    "预算合计": { "type": "rollup", "relation": "负责人", "property": "预算", "function": "sum" }
  },
  "views": [
    { "id": "v_table", "name": "表格", "type": "table", "sorts": [], "filters": [], "groups": [] }
  ]
}
-->

视图说明
"#;
        fs::write(root.join("成员表.db.md"), db_content).unwrap();
        (dir, root)
    }

    #[test]
    fn parses_loads_external_rows_and_computes_rollup() {
        let (_dir, root) = setup();
        let data = load_db(&root, "成员表.db.md").unwrap();
        assert_eq!(data.title, "成员表");
        assert!(data.body.contains("视图说明"));
        assert_eq!(data.rows.len(), 2);
        assert_eq!(data.config.properties.0[0].0, "名称");
        let zhangsan = data
            .rows
            .iter()
            .find(|row| row.properties["名称"] == "张三")
            .unwrap();
        assert_eq!(zhangsan.path.as_deref(), Some("卡片/成员/张三.md"));
        assert_eq!(zhangsan.properties["预算"], json!(100));
        // Set relation to the other member and verify rollup sum.
        let mut patch = BTreeMap::new();
        patch.insert("负责人".to_string(), json!("李四"));
        let updated = update_row(&root, "成员表.db.md", &zhangsan.id, patch).unwrap();
        let zhangsan = updated
            .rows
            .iter()
            .find(|row| row.id == zhangsan.id)
            .unwrap();
        assert_eq!(zhangsan.properties["预算合计"], json!(50.0));
        let disk = fs::read_to_string(root.join("卡片/成员/张三.md")).unwrap();
        assert!(disk.contains("负责人: 李四"));
        assert!(disk.contains("tome-row: true"));
    }

    #[test]
    fn saves_config_preserves_order_body_and_detects_conflicts() {
        let (_dir, root) = setup();
        let data = load_db(&root, "成员表.db.md").unwrap();
        let mut config = data.config.clone();
        config
            .properties
            .insert("备注".to_string(), json!({ "type": "text" }));
        config.views.push(json!({ "id": "v_board", "name": "看板", "type": "board", "filters": [{"property":"部门","operator":"equals","value":"设计"}] }));
        let saved = save_config(&root, "成员表.db.md", &config, None).unwrap();
        assert_eq!(saved.config.properties.0.last().unwrap().0, "备注");
        assert_eq!(saved.config.views.len(), 2);
        let disk = fs::read_to_string(root.join("成员表.db.md")).unwrap();
        assert!(disk.contains("视图说明"));
        assert!(disk.contains("tome-type: database"));
        // Corrupt block must not be overwritten and stays an error.
        fs::write(
            root.join("损坏.db.md"),
            "---\ntome-type: database\n---\n\n<!-- tome:db\n{broken\n-->\n",
        )
        .unwrap();
        assert!(load_db(&root, "损坏.db.md").is_err());
        let conflict = save_config(&root, "成员表.db.md", &saved.config, Some("deadbeef"));
        assert!(matches!(conflict, Err(ZheyeError::Conflict { .. })));
        assert!(render_db_content(
            "---\ntome-type: database\n---\n\n<!-- tome:db\n{}\n-->\n",
            &saved.config
        )
        .is_ok());
        assert!(save_config(&root, "损坏.db.md", &saved.config, None).is_err());
    }

    #[test]
    fn creates_rows_update_and_delete_inline_rows() {
        let (_dir, root) = setup();
        let created = create_row(
            &root,
            "成员表.db.md",
            BTreeMap::from([
                ("名称".to_string(), json!("王五")),
                ("预算".to_string(), json!(80)),
                ("部门".to_string(), json!("设计")),
            ]),
        )
        .unwrap();
        let wangwu = created
            .rows
            .iter()
            .find(|row| row.properties["名称"] == "王五")
            .unwrap();
        assert!(wangwu.path.as_deref().unwrap().starts_with("卡片/成员/"));
        let row_path = wangwu.path.clone().unwrap();
        let deleted = delete_row(&root, "成员表.db.md", &wangwu.id).unwrap();
        assert!(deleted.rows.iter().all(|row| row.id != wangwu.id));
        assert!(!root.join(&row_path).exists());

        // Inline rows round-trip inside the JSON block.
        let data = load_db(&root, "成员表.db.md").unwrap();
        let mut page_content = fs::read_to_string(root.join("成员表.db.md")).unwrap();
        let mut config = data.config.clone();
        config.rows.push(InlineRow {
            id: "row_inline".to_string(),
            properties: BTreeMap::from([("名称".to_string(), json!("内联"))]),
        });
        page_content = render_db_content(&page_content, &config).unwrap();
        fs::write(root.join("成员表.db.md"), page_content).unwrap();
        let inline = update_row(
            &root,
            "成员表.db.md",
            "row_inline",
            BTreeMap::from([("预算".to_string(), json!(12))]),
        )
        .unwrap();
        let inline_row = inline
            .rows
            .iter()
            .find(|row| row.id == "row_inline")
            .unwrap();
        assert_eq!(inline_row.properties["预算"], json!(12));
        let deleted = delete_row(&root, "成员表.db.md", "row_inline").unwrap();
        assert!(deleted.rows.iter().all(|row| row.id != "row_inline"));
    }

    #[test]
    fn csv_and_notion_roundtrip() {
        let (_dir, root) = setup();
        let csv = export_csv(&root, "成员表.db.md").unwrap();
        assert!(csv.starts_with("名称,部门,预算"));
        assert!(csv.contains("张三"));
        let imported = import_csv(
            &root,
            "成员表.db.md",
            "名称,部门,预算\n赵六,研发,120\n钱七,设计,90\n",
        )
        .unwrap();
        let zhao = imported
            .rows
            .iter()
            .find(|row| row.properties["名称"] == "赵六")
            .unwrap();
        assert_eq!(zhao.properties["预算"], json!(120.0));

        let notion = export_notion(&root, "成员表.db.md").unwrap();
        let parsed: Value = serde_json::from_str(&notion).unwrap();
        assert_eq!(parsed["object"], "database");
        assert!(parsed["results"].as_array().unwrap().len() >= 4);
        // Fresh DB for Notion import.
        fs::write(
            root.join("导入表.db.md"),
            "---\ntome-type: database\ntitle: 导入表\n---\n\n<!-- tome:db\n{\"version\":1,\"rowDir\":\".\",\"properties\":{\"名称\":{\"type\":\"title\"}},\"views\":[{\"id\":\"v1\",\"name\":\"表格\",\"type\":\"table\"}]}\n-->\n",
        )
        .unwrap();
        let page = fs::read_to_string(root.join("导入表.db.md")).unwrap();
        assert!(page.contains("导入表"));
        let imported = import_notion(&root, "导入表.db.md", &notion).unwrap();
        assert!(imported.rows.len() >= 4);
        let first = imported
            .rows
            .iter()
            .find(|row| row.properties["名称"] == "张三")
            .unwrap();
        assert_eq!(first.properties["部门"], json!("设计"));
        assert_eq!(first.properties["预算"], json!(100.0));
    }

    #[test]
    fn create_db_and_rejects_traversal_row_dirs() {
        let (_dir, root) = setup();
        let data = create_db(&root, None, Some("项目表")).unwrap();
        assert_eq!(data.path, "项目表.db.md");
        assert_eq!(data.config.views[0]["type"], "table");
        assert_eq!(data.config.properties.0[0].0, "名称");
        assert!(is_db_path("项目表.db.md"));
        let bad = r#"---
tome-type: database
---
<!-- tome:db
{"version":1,"rowDir":"../escape","properties":{},"views":[]}
-->
"#;
        fs::write(root.join("坏.db.md"), bad).unwrap();
        assert!(load_db(&root, "坏.db.md").is_err());
    }
}
