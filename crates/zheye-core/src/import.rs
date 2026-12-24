//! Lightweight "import as page": turn a local document or URL into a normal
//! Markdown page, keeping the original file and source metadata in the Space.
//!
//! No background tasks or inbox store live here: import is a single action.

use std::io::Read;
use std::path::Path;

use base64::Engine as _;
use flate2::read::{DeflateDecoder, ZlibDecoder};
use quick_xml::events::Event;
use serde::{Deserialize, Serialize};

use crate::error::{Result, ZheyeError};
use crate::util::{atomic_write, format_timestamp, now_ms, sanitize_file_name, sha256_hex};
use crate::vault::{self, PageContent};

/// Maximum accepted import size (bytes). Keeps IPC and parsing predictable.
pub const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedPage {
    pub path: String,
    pub title: String,
    pub kind: String,
    pub warning: Option<String>,
    pub original_path: Option<String>,
}

fn invalid(message: impl Into<String>) -> ZheyeError {
    ZheyeError::InvalidName(message.into())
}

fn extension_of(file_name: &str) -> String {
    file_name
        .rsplit_once('.')
        .map(|(_, ext)| ext.trim().to_ascii_lowercase())
        .unwrap_or_default()
}

fn file_stem(file_name: &str) -> String {
    file_name
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(file_name)
        .trim()
        .to_string()
}

fn single_line(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Strip frontmatter, normalize line endings to LF, and trim outer blank lines.
fn normalize_body(value: &str) -> String {
    let lf = value.replace("\r\n", "\n").replace('\r', "\n");
    lf.trim_matches('\n').to_string()
}

fn has_h1(body: &str) -> bool {
    body.lines().any(|line| {
        let line = line.trim_start();
        line.starts_with("# ") || line.starts_with("#\t")
    })
}

fn with_title(title: &str, body: &str) -> String {
    let body = normalize_body(body);
    if body.is_empty() {
        format!("# {title}")
    } else if has_h1(&body) {
        body
    } else {
        format!("# {title}\n\n{body}")
    }
}

fn decode_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return text.trim_start_matches('\u{feff}').to_string();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return text.trim_start_matches('\u{feff}').to_string();
    }
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => {
            // Common legacy encoding for Chinese plain-text files.
            let (text, _, _) = encoding_rs::GB18030.decode(bytes);
            text.into_owned()
        }
    }
}

fn source_footer(label: &str, timestamp: &str) -> String {
    format!("\n\n---\n\n> 来源：{label} · 导入于 {timestamp} UTC\n")
}

fn original_label(file_name: &str) -> String {
    format!("`{}`", file_name.replace('`', "'"))
}

/// Write the original bytes under `.tome/imports/<id>/<name>` inside the Space.
fn save_original(root: &Path, file_name: &str, bytes: &[u8]) -> Result<String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let safe_name = sanitize_file_name(file_name);
    let relative = format!(".tome/imports/{id}/{safe_name}");
    let abs = root.join(&relative);
    atomic_write(&abs, bytes)?;
    Ok(relative)
}

fn metadata_lines(kind: &str, fields: &[(&str, String)]) -> Vec<String> {
    let mut lines = vec![format!("zheye-source: {kind}")];
    for (key, value) in fields {
        lines.push(format!("{key}: {}", single_line(value)));
    }
    lines
}

fn merge_frontmatter(existing: Option<Vec<String>>, extra: Vec<String>, body: &str) -> String {
    let mut lines = existing.unwrap_or_default();
    for line in extra {
        let key = line.split(':').next().unwrap_or("").trim().to_string();
        if lines
            .iter()
            .position(|current| current.split(':').next().unwrap_or("").trim() == key)
            .is_some()
        {
            // Existing document metadata wins; never duplicate a key.
            continue;
        }
        lines.push(line);
    }
    if lines.is_empty() {
        body.to_string()
    } else {
        format!("---\n{}\n---\n{}", lines.join("\n"), body)
    }
}

fn finalize_page(
    root: &Path,
    parent_rel: Option<&str>,
    desired_title: &str,
    build: impl FnOnce(&str) -> (String, Option<String>),
    kind: &str,
    original_path: Option<String>,
) -> Result<ImportedPage> {
    let title = sanitize_file_name(desired_title);
    let created: PageContent = vault::create_page(root, parent_rel, Some(&title))?;
    let actual_title = created
        .path
        .rsplit('/')
        .next()
        .unwrap_or(&created.path)
        .rsplit_once('.')
        .map(|(stem, _)| stem.to_string())
        .unwrap_or_else(|| title.clone());
    let (content, warning) = build(&actual_title);
    let written = vault::write_page(root, &created.path, &content, Some(&created.hash))?;
    Ok(ImportedPage {
        path: written.path,
        title: actual_title,
        kind: kind.to_string(),
        warning,
        original_path,
    })
}

/// Import local document bytes as a new Markdown page in the Space.
pub fn import_file(
    root: &Path,
    parent_rel: Option<&str>,
    file_name: &str,
    bytes: &[u8],
) -> Result<ImportedPage> {
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(invalid(format!(
            "文件过大（上限 {} MB）",
            MAX_IMPORT_BYTES / 1024 / 1024
        )));
    }
    let raw_name = Path::new(file_name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .trim();
    if raw_name.is_empty() {
        return Err(invalid("文件名不能为空"));
    }
    let ext = extension_of(raw_name);
    if !matches!(ext.as_str(), "md" | "markdown" | "txt" | "pdf" | "docx") {
        return Err(invalid(format!(
            "暂不支持 .{} 文件（支持 Markdown、TXT、PDF、DOCX）",
            if ext.is_empty() { "?" } else { &ext }
        )));
    }
    let stem = file_stem(raw_name);
    let title = if stem.is_empty() {
        "导入资料"
    } else {
        &stem
    };
    let timestamp = format_timestamp(now_ms());
    let label = original_label(raw_name);
    let original_path = save_original(root, raw_name, bytes)?;
    let mut fields = vec![
        ("zheye-source-name", raw_name.to_string()),
        ("zheye-source-file", original_path.clone()),
        ("zheye-imported-at", format!("{timestamp} UTC")),
    ];
    if ext == "md" || ext == "markdown" {
        fields.push(("zheye-source-hash", sha256_hex(bytes)));
    }
    let extra = metadata_lines("file", &fields);

    let imported = finalize_page(
        root,
        parent_rel,
        title,
        |actual_title| {
            let footer = source_footer(&label, &timestamp);
            let is_markdown = ext == "md" || ext == "markdown";
            let (existing, body, warning) = if is_markdown {
                let text = decode_text(bytes);
                let (existing, body) = crate::database::split_frontmatter(&text);
                (existing, with_title(actual_title, &body), None)
            } else if ext == "txt" {
                let text = decode_text(bytes);
                let text = normalize_body(&text);
                let body = if text.is_empty() {
                    "（文件内容为空）".to_string()
                } else {
                    text
                };
                (None, format!("# {actual_title}\n\n{body}"), None)
            } else {
                let (text, parse_error) = if ext == "docx" {
                    match extract_docx_text(bytes) {
                        Ok(text) => (text, None),
                        Err(message) => (String::new(), Some(message)),
                    }
                } else {
                    match extract_pdf_text(bytes) {
                        Ok(text) => (text, None),
                        Err(message) => (String::new(), Some(message)),
                    }
                };
                let (body, warning) = if text.trim().is_empty() {
                    let reason =
                        parse_error.unwrap_or_else(|| "文档中没有可提取的文字".to_string());
                    let warning = format!("未能自动提取正文：{reason}");
                    (format!("> {warning}。原始文件已保留。"), Some(warning))
                } else {
                    (
                        format!(
                            "{}\n\n> 解析结果由折页自动提取，如有缺漏请以原始文件为准。",
                            text.trim()
                        ),
                        None,
                    )
                };
                (None, format!("# {actual_title}\n\n{body}"), warning)
            };
            let content = format!("{body}{footer}");
            (merge_frontmatter(existing, extra, &content), warning)
        },
        "file",
        Some(original_path),
    )?;
    Ok(imported)
}

/// Import bytes delivered through IPC base64 (browser drop / tests).
pub fn import_base64(
    root: &Path,
    parent_rel: Option<&str>,
    file_name: &str,
    data_base64: &str,
) -> Result<ImportedPage> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|_| invalid("导入数据不是合法 base64"))?;
    import_file(root, parent_rel, file_name, &bytes)
}

fn url_title(url: &reqwest::Url) -> String {
    let host = url
        .host_str()
        .unwrap_or("网页链接")
        .trim_start_matches("www.");
    let path = url.path().trim_matches('/');
    if path.is_empty() {
        host.to_string()
    } else {
        let tail = path.rsplit('/').next().unwrap_or(path);
        let tail = tail.trim();
        if tail.is_empty() || tail.chars().count() > 48 {
            host.to_string()
        } else {
            format!("{host} · {tail}")
        }
    }
}

/// Save a web URL as a normal Markdown page. No network request is required:
/// the link, title and timestamp are captured and remain fully editable.
pub fn import_link(root: &Path, parent_rel: Option<&str>, raw_url: &str) -> Result<ImportedPage> {
    let raw = raw_url.trim();
    let url = reqwest::Url::parse(raw).map_err(|_| invalid("请输入有效的 http(s) 链接"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(invalid("请输入有效的 http(s) 链接"));
    }
    let title = url_title(&url);
    let timestamp = format_timestamp(now_ms());
    let normalized = url.to_string();
    let extra = metadata_lines(
        "link",
        &[
            ("zheye-source-url", normalized.clone()),
            ("zheye-imported-at", format!("{timestamp} UTC")),
        ],
    );
    finalize_page(
        root,
        parent_rel,
        &title,
        |actual_title| {
            let body = format!(
                "# {actual_title}\n\n> 来源链接：[{normalized}]({normalized})\n\n保存于折页，可继续补充要点或使用 AI 整理。{}",
                source_footer(&format!("<{normalized}>"), &timestamp)
            );
            (merge_frontmatter(None, extra, &body), None)
        },
        "link",
        None,
    )
}

// ---------------------------------------------------------------------------
// Minimal DOCX reader: stored/deflated ZIP entry `word/document.xml` + XML text
// ---------------------------------------------------------------------------

fn read_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn zip_entry(zip: &[u8], wanted: &str) -> Result<Vec<u8>> {
    if zip.len() < 22 {
        return Err(invalid("DOCX 文件结构不完整"));
    }
    let min = zip.len().saturating_sub(65_557);
    let mut eocd = None;
    let mut cursor = zip.len() - 22;
    loop {
        if zip.get(cursor..cursor + 4) == Some(b"PK\x05\x06") {
            eocd = Some(cursor);
            break;
        }
        if cursor == min {
            break;
        }
        cursor -= 1;
    }
    let eocd = eocd.ok_or_else(|| invalid("DOCX 不是有效的 ZIP 文件"))?;
    let count = read_u16(zip, eocd + 10).unwrap_or(0) as usize;
    let cd_offset = read_u32(zip, eocd + 16).unwrap_or(0) as usize;
    let cd_size = read_u32(zip, eocd + 12).unwrap_or(0) as usize;
    if cd_offset == u32::MAX as usize || cd_size == u32::MAX as usize {
        return Err(invalid("暂不支持 ZIP64 文档"));
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| invalid("DOCX 目录越界"))?;
    if cd_end > zip.len() {
        return Err(invalid("DOCX 目录越界"));
    }
    let mut pos = cd_offset;
    for _ in 0..count {
        if zip.get(pos..pos + 4) != Some(b"PK\x01\x02") {
            return Err(invalid("DOCX 中央目录损坏"));
        }
        let method = read_u16(zip, pos + 10).ok_or_else(|| invalid("DOCX 目录损坏"))?;
        let compressed_size =
            read_u32(zip, pos + 20).ok_or_else(|| invalid("DOCX 目录损坏"))? as usize;
        let name_len = read_u16(zip, pos + 28).ok_or_else(|| invalid("DOCX 目录损坏"))? as usize;
        let extra_len = read_u16(zip, pos + 30).ok_or_else(|| invalid("DOCX 目录损坏"))? as usize;
        let comment_len = read_u16(zip, pos + 32).ok_or_else(|| invalid("DOCX 目录损坏"))? as usize;
        let local_offset =
            read_u32(zip, pos + 42).ok_or_else(|| invalid("DOCX 目录损坏"))? as usize;
        let name_end = pos
            .checked_add(46)
            .and_then(|start| start.checked_add(name_len))
            .ok_or_else(|| invalid("DOCX 目录损坏"))?;
        let name = String::from_utf8_lossy(
            zip.get(pos + 46..name_end)
                .ok_or_else(|| invalid("DOCX 目录损坏"))?,
        );
        if name == wanted {
            if zip.get(local_offset..local_offset + 4) != Some(b"PK\x03\x04") {
                return Err(invalid("DOCX 文件头损坏"));
            }
            let local_name_len = read_u16(zip, local_offset + 26)
                .ok_or_else(|| invalid("DOCX 文件头损坏"))?
                as usize;
            let local_extra_len = read_u16(zip, local_offset + 28)
                .ok_or_else(|| invalid("DOCX 文件头损坏"))?
                as usize;
            let data_start = local_offset
                .checked_add(30)
                .and_then(|start| start.checked_add(local_name_len))
                .and_then(|start| start.checked_add(local_extra_len))
                .ok_or_else(|| invalid("DOCX 数据越界"))?;
            let data_end = data_start
                .checked_add(compressed_size)
                .ok_or_else(|| invalid("DOCX 数据越界"))?;
            let compressed = zip
                .get(data_start..data_end)
                .ok_or_else(|| invalid("DOCX 数据越界"))?;
            let mut out = Vec::new();
            match method {
                0 => out.extend_from_slice(compressed),
                8 => {
                    let mut decoder = DeflateDecoder::new(compressed);
                    decoder
                        .read_to_end(&mut out)
                        .map_err(|_| invalid("DOCX 正文解压失败"))?;
                }
                other => return Err(invalid(format!("DOCX 使用了不支持的压缩方式 {other}"))),
            }
            if out.len() > MAX_IMPORT_BYTES {
                return Err(invalid("DOCX 正文过大"));
            }
            return Ok(out);
        }
        pos = pos
            .checked_add(46 + name_len + extra_len + comment_len)
            .ok_or_else(|| invalid("DOCX 目录损坏"))?;
    }
    Err(invalid("DOCX 缺少 word/document.xml"))
}

fn push_entity(out: &mut String, reference: &str) {
    match reference {
        "amp" => out.push('&'),
        "lt" => out.push('<'),
        "gt" => out.push('>'),
        "quot" => out.push('"'),
        "apos" => out.push('\''),
        _ => {
            let _ = reference;
        }
    }
}

fn extract_docx_xml(xml: &str) -> Result<String> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut paragraphs: Vec<String> = Vec::new();
    let mut paragraph: Option<String> = None;
    let mut in_text = 0usize;
    loop {
        let event = reader
            .read_event()
            .map_err(|_| invalid("DOCX 正文 XML 解析失败"))?;
        match event {
            Event::Start(e) => {
                let name = e.local_name();
                match name.as_ref() {
                    "p" => {
                        if paragraph.is_none() {
                            paragraph = Some(String::new());
                        }
                    }
                    "t" => in_text += 1,
                    _ => {}
                }
            }
            Event::End(e) => {
                let name = e.local_name();
                match name.as_ref() {
                    "p" => {
                        if let Some(text) = paragraph.take() {
                            let trimmed = text
                                .lines()
                                .map(|line| line.trim())
                                .filter(|line| !line.is_empty())
                                .collect::<Vec<_>>()
                                .join("\n");
                            if !trimmed.is_empty() {
                                paragraphs.push(trimmed);
                            }
                        }
                    }
                    "t" => in_text = in_text.saturating_sub(1),
                    _ => {}
                }
            }
            Event::Empty(e) => {
                let name = e.local_name();
                if name.as_ref() == "tab" {
                    if let Some(text) = paragraph.as_mut() {
                        text.push('\t');
                    }
                } else if matches!(name.as_ref(), "br" | "cr") {
                    if let Some(text) = paragraph.as_mut() {
                        text.push('\n');
                    }
                }
            }
            Event::Text(e) => {
                if in_text > 0 {
                    if let Some(text) = paragraph.as_mut() {
                        text.push_str(&e.xml10_content());
                    }
                }
            }
            Event::GeneralRef(e) => {
                if in_text > 0 {
                    if let Some(text) = paragraph.as_mut() {
                        if let Ok(Some(ch)) = e.resolve_char_ref() {
                            text.push(ch);
                        } else {
                            push_entity(text, e.xml10_content().as_ref());
                        }
                    }
                }
            }
            Event::CData(e) => {
                if in_text > 0 {
                    if let Some(text) = paragraph.as_mut() {
                        text.push_str(e.as_ref());
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(paragraphs.join("\n\n"))
}

fn extract_docx_text(bytes: &[u8]) -> std::result::Result<String, String> {
    let xml = zip_entry(bytes, "word/document.xml").map_err(|err| err.to_string())?;
    let xml = String::from_utf8(xml).map_err(|_| "DOCX 正文不是 UTF-8".to_string())?;
    extract_docx_xml(&xml).map_err(|err| err.to_string())
}

// ---------------------------------------------------------------------------
// Minimal PDF text extraction: direct streams (uncompressed or FlateDecode),
// literal/hex strings, Tj/TJ, simple line movement. Scanned or CID-encoded
// PDFs may yield no text; import then keeps the page with a clear note and the
// original file, never blocking the rest of the library.
// ---------------------------------------------------------------------------

fn parse_hex_digits(bytes: &[u8]) -> Option<u8> {
    let text = std::str::from_utf8(bytes).ok()?;
    u8::from_str_radix(text, 16).ok()
}

fn decode_pdf_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return text.into_owned();
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        if !text.is_empty() {
            return text.to_string();
        }
    }
    let (text, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
    text.into_owned()
}

fn parse_literal_string(data: &[u8], start: usize) -> (Vec<u8>, usize) {
    let mut out = Vec::new();
    let mut depth = 1usize;
    let mut i = start + 1;
    while i < data.len() {
        match data[i] {
            b'(' => {
                depth += 1;
                out.push(b'(');
                i += 1;
            }
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return (out, i + 1);
                }
                out.push(b')');
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= data.len() {
                    break;
                }
                match data[i] {
                    b'n' => {
                        out.push(b'\n');
                        i += 1;
                    }
                    b'r' => {
                        out.push(b'\r');
                        i += 1;
                    }
                    b't' => {
                        out.push(b'\t');
                        i += 1;
                    }
                    b'b' => {
                        out.push(8);
                        i += 1;
                    }
                    b'f' => {
                        out.push(12);
                        i += 1;
                    }
                    b'(' | b')' | b'\\' => {
                        out.push(data[i]);
                        i += 1;
                    }
                    b'\r' | b'\n' => {
                        if data[i] == b'\r' && data.get(i + 1) == Some(&b'\n') {
                            i += 2;
                        } else {
                            i += 1;
                        }
                    }
                    b'0'..=b'7' => {
                        let mut value = 0u16;
                        let mut count = 0;
                        while i < data.len() && count < 3 && matches!(data[i], b'0'..=b'7') {
                            value = value * 8 + (data[i] - b'0') as u16;
                            i += 1;
                            count += 1;
                        }
                        out.push((value & 0xFF) as u8);
                    }
                    other => {
                        out.push(other);
                        i += 1;
                    }
                }
            }
            b'\r' => {
                if data.get(i + 1) == Some(&b'\n') {
                    i += 1;
                }
                out.push(b'\n');
                i += 1;
            }
            other => {
                out.push(other);
                i += 1;
            }
        }
    }
    (out, i)
}

fn parse_hex_string(data: &[u8], start: usize) -> (Vec<u8>, usize) {
    let mut nibbles = Vec::new();
    let mut i = start + 1;
    while i < data.len() {
        let byte = data[i];
        if byte == b'>' {
            i += 1;
            break;
        }
        if byte.is_ascii_hexdigit() {
            nibbles.push(byte);
            i += 1;
        } else if byte.is_ascii_whitespace() {
            i += 1;
        } else {
            break;
        }
    }
    if nibbles.len() % 2 == 1 {
        nibbles.push(b'0');
    }
    let out = nibbles.chunks(2).filter_map(parse_hex_digits).collect();
    (out, i)
}

fn is_token_delimiter(byte: u8) -> bool {
    byte.is_ascii_whitespace()
        || matches!(
            byte,
            b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'/' | b'%' | b'{' | b'}'
        )
}

enum Operand {
    Text(Vec<u8>),
    Number(f64),
    Array(Vec<Operand>),
}

fn append_text(out: &mut String, bytes: &[u8]) {
    let text = decode_pdf_bytes(bytes);
    if text.is_empty() {
        return;
    }
    out.push_str(&text);
}

fn append_newline(out: &mut String) {
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn normalize_extracted_lines(text: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for line in text.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            if lines.last().map(|last| !last.is_empty()).unwrap_or(false) {
                lines.push(String::new());
            }
        } else {
            lines.push(line.to_string());
        }
    }
    while lines.last().map(|line| line.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines.join("\n")
}

fn show_operand(out: &mut String, operand: &Operand) {
    match operand {
        Operand::Text(bytes) => append_text(out, bytes),
        Operand::Array(items) => {
            for item in items {
                match item {
                    Operand::Text(bytes) => append_text(out, bytes),
                    Operand::Number(value) if *value <= -180.0 => {
                        if !out.ends_with(' ') && !out.ends_with('\n') {
                            out.push(' ');
                        }
                    }
                    _ => {}
                }
            }
        }
        Operand::Number(_) => {}
    }
}

fn extract_text_from_content(data: &[u8]) -> String {
    let mut out = String::new();
    let mut operands: Vec<Operand> = Vec::new();
    let mut array: Option<Vec<Operand>> = None;
    let mut i = 0usize;
    while i < data.len() {
        let byte = data[i];
        if byte.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if byte == b'%' {
            while i < data.len() && data[i] != b'\n' && data[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        match byte {
            b'(' => {
                let (bytes, next) = parse_literal_string(data, i);
                let operand = Operand::Text(bytes);
                if let Some(items) = array.as_mut() {
                    items.push(operand);
                } else {
                    operands.push(operand);
                }
                i = next;
            }
            b'<' if data.get(i + 1) == Some(&b'<') => {
                // Inline dictionary in content streams: skip its bytes safely.
                i += 2;
            }
            b'<' => {
                let (bytes, next) = parse_hex_string(data, i);
                let operand = Operand::Text(bytes);
                if let Some(items) = array.as_mut() {
                    items.push(operand);
                } else {
                    operands.push(operand);
                }
                i = next;
            }
            b'[' => {
                if array.is_none() {
                    array = Some(Vec::new());
                }
                i += 1;
            }
            b']' => {
                if let Some(items) = array.take() {
                    operands.push(Operand::Array(items));
                }
                i += 1;
            }
            b'/' => {
                i += 1;
                while i < data.len() && !is_token_delimiter(data[i]) {
                    i += 1;
                }
            }
            b'+' | b'-' | b'.' | b'0'..=b'9' => {
                let start = i;
                i += 1;
                while i < data.len()
                    && (data[i].is_ascii_digit() || matches!(data[i], b'.' | b'+' | b'-'))
                {
                    i += 1;
                }
                if let Ok(number) = std::str::from_utf8(&data[start..i])
                    .unwrap_or("")
                    .parse::<f64>()
                {
                    let operand = Operand::Number(number);
                    if let Some(items) = array.as_mut() {
                        items.push(operand);
                    } else {
                        operands.push(operand);
                    }
                }
            }
            b'\'' => {
                append_newline(&mut out);
                if let Some(Operand::Text(bytes)) = operands.last() {
                    let bytes = bytes.clone();
                    append_text(&mut out, &bytes);
                }
                operands.clear();
                i += 1;
            }
            b'"' => {
                append_newline(&mut out);
                if let Some(operand) = operands
                    .iter()
                    .rev()
                    .find(|op| matches!(op, Operand::Text(_)))
                {
                    show_operand(&mut out, operand);
                }
                operands.clear();
                i += 1;
            }
            _ if byte.is_ascii_alphabetic() || byte == b'_' || byte == b'*' => {
                let start = i;
                i += 1;
                while i < data.len() && !is_token_delimiter(data[i]) {
                    i += 1;
                }
                let operator = std::str::from_utf8(&data[start..i]).unwrap_or("");
                match operator {
                    "Tj" => {
                        if let Some(operand) = operands.last() {
                            show_operand(&mut out, operand);
                        }
                    }
                    "TJ" => {
                        if let Some(operand @ Operand::Array(_)) = operands.last() {
                            show_operand(&mut out, operand);
                        }
                    }
                    "Td" | "TD" | "T*" => append_newline(&mut out),
                    "ET" => {
                        if !out.ends_with('\n') {
                            out.push('\n');
                        }
                    }
                    "BI" => {
                        // Inline image: skip binary payload up to EI (best effort).
                        if let Some(index) = find_subslice(&data[i..], b"EI") {
                            i += index + 2;
                        } else {
                            i = data.len();
                        }
                    }
                    _ => {}
                }
                operands.clear();
            }
            _ => {
                i += 1;
            }
        }
    }
    normalize_extracted_lines(&out)
}

fn parse_direct_length(dict: &[u8]) -> Option<usize> {
    let marker = b"/Length";
    let mut search_end = dict.len();
    let mut result = None;
    while let Some(index) = find_subslice(&dict[..search_end], marker) {
        let mut cursor = index + marker.len();
        while cursor < dict.len() && dict[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        let start = cursor;
        while cursor < dict.len() && dict[cursor].is_ascii_digit() {
            cursor += 1;
        }
        if cursor > start {
            let mut probe = cursor;
            while probe < dict.len() && dict[probe].is_ascii_whitespace() {
                probe += 1;
            }
            let is_reference = dict
                .get(probe..)
                .map(|rest| rest.starts_with(b"0 R"))
                .unwrap_or(false);
            if !is_reference {
                if let Ok(value) = std::str::from_utf8(&dict[start..cursor])
                    .unwrap_or("")
                    .parse::<usize>()
                {
                    result = Some(value);
                }
            }
        }
        search_end = index;
    }
    result
}

fn pdf_streams(bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut streams = Vec::new();
    let mut pos = 0usize;
    while let Some(relative) = find_subslice(&bytes[pos..], b"stream") {
        let keyword = pos + relative;
        if keyword > 0 && bytes[keyword - 1].is_ascii_alphanumeric() {
            pos = keyword + 6;
            continue;
        }
        let after = keyword + 6;
        let data_start = if bytes.get(after..after + 2) == Some(b"\r\n") {
            after + 2
        } else if matches!(bytes.get(after), Some(b'\n')) || matches!(bytes.get(after), Some(b'\r'))
        {
            after + 1
        } else {
            pos = after;
            continue;
        };
        let dict_start = keyword.saturating_sub(2048);
        let dict = &bytes[dict_start..keyword];
        let compressed = find_subslice(dict, b"FlateDecode").is_some();
        let declared = parse_direct_length(dict).filter(|length| {
            data_start
                .checked_add(*length)
                .map(|end| end <= bytes.len())
                .unwrap_or(false)
        });
        let endstream =
            find_subslice(&bytes[data_start..], b"endstream").map(|idx| data_start + idx);
        let data_end = match declared {
            Some(length) => {
                let candidate = data_start + length;
                let mut probe = candidate;
                while probe < bytes.len() && bytes[probe].is_ascii_whitespace() {
                    probe += 1;
                }
                if bytes.get(probe..probe + 9) == Some(b"endstream") {
                    candidate
                } else {
                    endstream.unwrap_or(bytes.len()).min(bytes.len())
                }
            }
            None => endstream.unwrap_or(bytes.len()),
        };
        let mut raw_end = data_end;
        while raw_end > data_start && matches!(bytes[raw_end - 1], b'\r' | b'\n' | b' ' | b'\t') {
            raw_end -= 1;
        }
        if raw_end > data_start {
            let raw = &bytes[data_start..raw_end];
            let decoded = if compressed {
                let mut decoder = ZlibDecoder::new(raw);
                let mut out = Vec::new();
                decoder.read_to_end(&mut out).ok().map(|_| out)
            } else {
                Some(raw.to_vec())
            };
            if let Some(decoded) = decoded {
                if decoded.len() <= MAX_IMPORT_BYTES {
                    streams.push(decoded);
                }
            }
        }
        pos = endstream
            .map(|end| end + 9)
            .unwrap_or_else(|| data_end.min(bytes.len()))
            .max(after);
    }
    streams
}

fn extract_pdf_text(bytes: &[u8]) -> std::result::Result<String, String> {
    if !bytes.starts_with(b"%PDF-") && find_subslice(bytes, b"%PDF-").is_none() {
        return Err("不是有效的 PDF 文件".to_string());
    }
    let mut parts: Vec<String> = Vec::new();
    for stream in pdf_streams(bytes) {
        if find_subslice(&stream, b"BT").is_none()
            || (find_subslice(&stream, b"Tj").is_none()
                && find_subslice(&stream, b"TJ").is_none()
                && find_subslice(&stream, b"'").is_none()
                && find_subslice(&stream, b"\"").is_none())
        {
            continue;
        }
        let text = extract_text_from_content(&stream);
        if !text.trim().is_empty() {
            parts.push(text);
        }
    }
    if parts.is_empty() {
        return Err("未能从 PDF 提取文字（可能是扫描件、加密文件或使用特殊字体编码）".to_string());
    }
    Ok(parts.join("\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::{DeflateEncoder, ZlibEncoder};
    use flate2::Compression;
    use std::fs;
    use std::io::Write;
    use tempfile::tempdir;

    fn write_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, data) in entries {
            let offset = out.len() as u32;
            let size = data.len() as u32;
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes()); // crc (reader ignores)
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(data);

            central.extend_from_slice(b"PK\x01\x02");
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name.as_bytes());
        }
        let cd_offset = out.len() as u32;
        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(b"PK\x05\x06");
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    fn write_deflated_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, data) in entries {
            let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(data).unwrap();
            let compressed = encoder.finish().unwrap();
            let offset = out.len() as u32;
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&8u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(&compressed);

            central.extend_from_slice(b"PK\x01\x02");
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&8u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
            central.extend_from_slice(&(data.len() as u32).to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name.as_bytes());
        }
        let cd_offset = out.len() as u32;
        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(b"PK\x05\x06");
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    fn pdf_with_stream(content: &[u8], compressed: bool) -> Vec<u8> {
        let (stream_data, filter) = if compressed {
            let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(content).unwrap();
            (encoder.finish().unwrap(), " /Filter /FlateDecode")
        } else {
            (content.to_vec(), "")
        };
        let mut pdf = b"%PDF-1.4\n1 0 obj\n<< /Length ".to_vec();
        pdf.extend_from_slice(stream_data.len().to_string().as_bytes());
        pdf.extend_from_slice(filter.as_bytes());
        pdf.extend_from_slice(b" >>\nstream\n");
        pdf.extend_from_slice(&stream_data);
        pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");
        pdf
    }

    #[test]
    fn empty_parent_from_root_editor_preserves_body_and_metadata() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let file = import_file(root, Some(""), "plan.txt", b"route").unwrap();
        let page = vault::read_page(root, &file.path).unwrap();
        assert!(page.content.contains("zheye-source-file: .tome/imports/"));
        assert!(page.content.contains("route"));
        let url = "https://example.com/test#map";
        let link = import_link(root, Some(""), url).unwrap();
        let page = vault::read_page(root, &link.path).unwrap();
        assert!(page.content.contains(&format!("zheye-source-url: {url}")));
        assert!(page.content.contains("> 来源链接："));
        assert_eq!(
            vault::create_folder(root, Some(""), "notes").unwrap(),
            "notes"
        );
    }

    #[test]
    fn imports_markdown_with_frontmatter_and_original_file() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let source = "---\ntags: [research]\ntitle: 原题\n---\n# 原题\n\n正文 **重点**。\n";
        let imported = import_file(root, None, "研究笔记.md", source.as_bytes()).unwrap();
        assert_eq!(imported.path, "研究笔记.md");
        assert_eq!(imported.kind, "file");
        let page = vault::read_page(root, &imported.path).unwrap();
        assert!(page.content.starts_with("---\n"));
        assert!(page.content.contains("tags: [research]"));
        assert!(page.content.contains("zheye-source: file"));
        assert!(page.content.contains("zheye-source-name: 研究笔记.md"));
        assert!(page.content.contains("zheye-source-file: .tome/imports/"));
        assert!(page.content.contains("\n---\n# 原题\n\n正文 **重点**。"));
        assert!(page.content.contains("> 来源：`研究笔记.md`"));
        let original = root.join(imported.original_path.unwrap());
        assert_eq!(fs::read_to_string(original).unwrap(), source);
    }

    #[test]
    fn imports_txt_and_handles_gbk_and_name_collisions() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let first = import_file(root, None, "记录.txt", "第一段\n\n第二段".as_bytes()).unwrap();
        assert_eq!(first.path, "记录.md");
        let page = vault::read_page(root, &first.path).unwrap();
        assert!(page.content.contains("---\n# 记录\n\n第一段"));
        assert!(page.content.contains("zheye-source: file"));
        let second = import_file(root, None, "记录.txt", "另一份内容".as_bytes()).unwrap();
        assert_eq!(second.path, "记录 2.md");
        let second_page = vault::read_page(root, &second.path).unwrap();
        assert!(second_page
            .content
            .contains("\n---\n# 记录 2\n\n另一份内容"));
        let gbk = [0xB2, 0xE2, 0xCA, 0xD4]; // "测试" in GBK
        let decoded = decode_text(&gbk);
        assert_eq!(decoded, "测试");
    }

    #[test]
    fn imports_docx_with_stored_and_deflated_entries() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>第一段 &amp; 重点</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">第二段 </w:t></w:r><w:r><w:t>中文内容</w:t></w:r></w:p>
    <w:p><w:r><w:t>第一行</w:t><w:br/><w:t>第二行</w:t></w:r></w:p>
  </w:body>
</w:document>"#;
        for (label, zip) in [
            (
                "stored",
                write_stored_zip(&[("word/document.xml", xml.as_bytes())]),
            ),
            (
                "deflated",
                write_deflated_zip(&[("word/document.xml", xml.as_bytes())]),
            ),
        ] {
            let name = format!("访谈 {label}.docx");
            let imported = import_file(root, None, &name, &zip).unwrap();
            assert!(imported.warning.is_none(), "{label}");
            let page = vault::read_page(root, &imported.path).unwrap();
            assert!(
                page.content.contains("第一段 & 重点"),
                "{label}: {}",
                page.content
            );
            assert!(page.content.contains("第二段 中文内容"), "{label}");
            assert!(page.content.contains("第一行\n第二行"), "{label}");
            assert!(page.content.contains("zheye-source-file: .tome/imports/"));
        }
    }

    #[test]
    fn imports_pdf_plain_and_flate_streams_and_keeps_original_on_failure() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let content = b"BT /F1 12 Tf 72 720 Td (Hello PDF) Tj 0 -14 Td [(Second) -200 (line)] TJ 0 -14 Td <FEFF4E2D6587> Tj ET";
        for compressed in [false, true] {
            let name = format!("报告-{compressed}.pdf");
            let imported =
                import_file(root, None, &name, &pdf_with_stream(content, compressed)).unwrap();
            assert!(imported.warning.is_none());
            let page = vault::read_page(root, &imported.path).unwrap();
            assert!(page.content.contains("Hello PDF"), "{}", page.content);
            assert!(page.content.contains("Second line"), "{}", page.content);
            assert!(page.content.contains("中文"), "{}", page.content);
        }
        let broken = import_file(root, None, "坏文件.pdf", b"not a pdf").unwrap();
        assert!(broken.warning.is_some());
        let page = vault::read_page(root, &broken.path).unwrap();
        assert!(page.content.contains("未能自动提取正文"));
        assert!(page.content.contains("zheye-source-file: .tome/imports/"));
        assert!(root.join(broken.original_path.unwrap()).exists());
    }

    #[test]
    fn imports_link_into_a_page_and_rejects_unsupported_or_unsafe_input() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        assert!(vault::create_folder(root, None, "资料").is_ok());
        let imported = import_link(
            root,
            Some("资料"),
            "https://example.org/articles/local-first",
        )
        .unwrap();
        assert_eq!(imported.path, "资料/example.org · local-first.md");
        assert_eq!(imported.kind, "link");
        let page = vault::read_page(root, &imported.path).unwrap();
        assert!(page
            .content
            .contains("zheye-source-url: https://example.org/articles/local-first"));
        assert!(page
            .content
            .contains("https://example.org/articles/local-first"));
        assert!(import_link(root, None, "file:///etc/passwd").is_err());
        assert!(import_link(root, None, "not a url").is_err());
        assert!(import_file(root, None, "photo.png", b"x").is_err());
        assert!(import_base64(root, None, "备注.txt", "6K6w5b2V").is_ok());
    }
}
