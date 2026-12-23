//! Export helpers: unique output naming and a dependency-free DOCX writer
//! (stored ZIP + Office Open XML) fed by the frontend's normalized document
//! model.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::error::{Result, ZheyeError};
use crate::util::atomic_write;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDoc {
    pub title: String,
    #[serde(default)]
    pub blocks: Vec<ExportBlock>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ExportBlock {
    Heading {
        level: u8,
        text: String,
    },
    Paragraph {
        text: String,
        #[serde(default)]
        style: Option<String>,
    },
    Quote {
        text: String,
    },
    Code {
        #[serde(default)]
        language: Option<String>,
        text: String,
    },
    List {
        #[serde(default)]
        ordered: bool,
        items: Vec<String>,
    },
    Table {
        rows: Vec<Vec<String>>,
    },
    Image {
        data_url: String,
        #[serde(default)]
        alt: Option<String>,
        #[serde(default)]
        width: Option<f64>,
        #[serde(default)]
        height: Option<f64>,
    },
    Divider,
}

pub fn unique_export_path(destination: &Path) -> PathBuf {
    if !destination.exists() {
        return destination.to_path_buf();
    }
    let parent = destination.parent().unwrap_or_else(|| Path::new(""));
    let stem = destination
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("export");
    let extension = destination.extension().and_then(|value| value.to_str());
    let mut counter = 2;
    loop {
        let name = match extension {
            Some(ext) => format!("{stem} {counter}.{ext}"),
            None => format!("{stem} {counter}"),
        };
        let candidate = parent.join(name);
        if !candidate.exists() {
            return candidate;
        }
        counter += 1;
    }
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn xml_runs(text: &str) -> String {
    let mut out = String::new();
    for (index, line) in text.split('\n').enumerate() {
        if index > 0 {
            out.push_str("<w:r><w:br/></w:r>");
        }
        out.push_str(&format!(
            "<w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>",
            xml_escape(line)
        ));
    }
    out
}

fn paragraph(
    text: &str,
    style: Option<&str>,
    shading: Option<&str>,
    indent: Option<u32>,
) -> String {
    let mut props = String::new();
    if let Some(style) = style {
        props.push_str(&format!("<w:pStyle w:val=\"{style}\"/>"));
    }
    if let Some(indent) = indent {
        props.push_str(&format!("<w:ind w:left=\"{indent}\"/>"));
    }
    if let Some(fill) = shading {
        props.push_str(&format!(
            "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/>"
        ));
    }
    let ppr = if props.is_empty() {
        String::new()
    } else {
        format!("<w:pPr>{props}</w:pPr>")
    };
    format!("<w:p>{ppr}{}</w:p>", xml_runs(text))
}

struct Media {
    name: String,
    bytes: Vec<u8>,
    rel_id: String,
}

fn parse_image_data_url(data_url: &str) -> Option<(Vec<u8>, &'static str, &'static str)> {
    let rest = data_url.strip_prefix("data:image/")?;
    let (header, payload) = rest.split_once(',')?;
    let (kind, encoding) = header.split_once(';')?;
    if encoding != "base64" {
        return None;
    }
    let (ext, content_type) = match kind {
        "png" => ("png", "image/png"),
        "jpeg" | "jpg" => ("jpg", "image/jpeg"),
        "gif" => ("gif", "image/gif"),
        "webp" => ("webp", "image/webp"),
        _ => return None,
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload)
        .ok()?;
    Some((bytes, ext, content_type))
}

fn drawing_xml(
    rel_id: &str,
    doc_pr_id: usize,
    name: &str,
    width_px: f64,
    height_px: f64,
) -> String {
    let cx = (width_px * 9525.0).round() as i64;
    let cy = (height_px * 9525.0).round() as i64;
    format!(
        "<w:p><w:pPr><w:jc w:val=\"center\"/></w:pPr><w:r><w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\"><wp:extent cx=\"{cx}\" cy=\"{cy}\"/><wp:docPr id=\"{doc_pr_id}\" name=\"{}\"/><a:graphic xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:pic xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:nvPicPr><pic:cNvPr id=\"{doc_pr_id}\" name=\"{}\"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed=\"{rel_id}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>",
        xml_escape(name),
        xml_escape(name),
    )
}

fn build_document_xml(doc: &ExportDoc) -> (String, Vec<Media>) {
    let mut body = String::new();
    let mut media: Vec<Media> = Vec::new();
    let mut image_counter = 0usize;
    let mut rel_counter = 3usize;
    for block in &doc.blocks {
        match block {
            ExportBlock::Heading { level, text } => {
                let level = (*level).clamp(1, 3);
                body.push_str(&paragraph(
                    text,
                    Some(&format!("Heading{level}")),
                    None,
                    None,
                ));
            }
            ExportBlock::Paragraph { text, style } => {
                if text.trim().is_empty() {
                    continue;
                }
                match style.as_deref() {
                    Some("callout") => {
                        body.push_str(&paragraph(text, None, Some("FFF4D6"), Some(240)));
                    }
                    Some("highlight") => {
                        body.push_str(&paragraph(text, None, Some("FFF7CC"), None));
                    }
                    _ => body.push_str(&paragraph(text, None, None, None)),
                }
            }
            ExportBlock::Quote { text } => {
                body.push_str(&paragraph(text, Some("Quote"), Some("F4F1EA"), Some(480)));
            }
            ExportBlock::Code { language, text } => {
                if let Some(language) = language.as_deref().filter(|value| !value.is_empty()) {
                    body.push_str(&paragraph(
                        &format!("代码 · {language}"),
                        Some("CodeLabel"),
                        Some("EFEBE0"),
                        None,
                    ));
                }
                body.push_str(&paragraph(text, Some("CodeBlock"), Some("F6F3EC"), None));
            }
            ExportBlock::List { ordered, items } => {
                for (index, item) in items.iter().enumerate() {
                    let prefix = if *ordered {
                        format!("{}. ", index + 1)
                    } else {
                        "• ".to_string()
                    };
                    body.push_str(&paragraph(
                        &format!("{prefix}{item}"),
                        None,
                        None,
                        Some(360),
                    ));
                }
            }
            ExportBlock::Table { rows } => {
                if rows.is_empty() {
                    continue;
                }
                let columns = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
                let mut table = String::from(
                    "<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/><w:tblBorders>",
                );
                for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
                    table.push_str(&format!(
                        "<w:{edge} w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"C9C0B0\"/>"
                    ));
                }
                table.push_str("</w:tblBorders></w:tblPr>");
                for (row_index, row) in rows.iter().enumerate() {
                    table.push_str("<w:tr>");
                    for column in 0..columns {
                        let cell = row.get(column).cloned().unwrap_or_default();
                        let fill = if row_index == 0 { "F4EFE4" } else { "FFFFFF" };
                        table.push_str(&format!(
                            "<w:tc><w:tcPr><w:tcW w:w=\"0\" w:type=\"auto\"/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/></w:tcPr><w:p><w:pPr><w:spacing w:after=\"0\"/></w:pPr>{}</w:p></w:tc>",
                            if row_index == 0 {
                                format!("<w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>", xml_escape(&cell))
                            } else {
                                xml_runs(&cell)
                            }
                        ));
                    }
                    table.push_str("</w:tr>");
                }
                body.push_str(&table);
                body.push_str(&paragraph("", None, None, None));
            }
            ExportBlock::Image {
                data_url,
                alt,
                width,
                height,
            } => {
                if let Some((bytes, ext, content_type)) = parse_image_data_url(data_url) {
                    image_counter += 1;
                    let name = format!("image{image_counter}.{ext}");
                    let rel_id = format!("rId{rel_counter}");
                    rel_counter += 1;
                    let width_px = width
                        .filter(|value| *value > 0.0)
                        .unwrap_or(480.0)
                        .min(640.0);
                    let height_px = height
                        .filter(|value| *value > 0.0)
                        .unwrap_or(width_px * 0.62)
                        .min(860.0);
                    body.push_str(&drawing_xml(
                        &rel_id,
                        image_counter + 100,
                        alt.as_deref().unwrap_or(&name),
                        width_px,
                        height_px,
                    ));
                    let _ = content_type;
                    media.push(Media {
                        name,
                        bytes,
                        rel_id,
                    });
                } else if let Some(alt) = alt.as_deref().filter(|value| !value.trim().is_empty()) {
                    body.push_str(&paragraph(
                        &format!("[图片：{alt}]"),
                        Some("Quote"),
                        None,
                        None,
                    ));
                }
            }
            ExportBlock::Divider => {
                body.push_str("<w:p><w:pPr><w:pBdr><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"1\" w:color=\"C9C0B0\"/></w:pBdr></w:pPr></w:p>");
            }
        }
    }
    let sect = "<w:sectPr><w:footerReference w:type=\"default\" r:id=\"rId2\"/><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"720\" w:footer=\"720\" w:gutter=\"0\"/></w:sectPr>";
    let document = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><w:body>{body}{sect}</w:body></w:document>"
    );
    (document, media)
}

fn styles_xml() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica" w:eastAsia="PingFang SC"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="280" w:after="140"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:color w:val="6B6152"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:eastAsia="PingFang SC"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="CodeLabel"><w:name w:val="Code Label"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="140" w:after="0"/></w:pPr><w:rPr><w:sz w:val="17"/><w:color w:val="7A6F5C"/></w:rPr></w:style>
</w:styles>"#
}

fn footer_xml() -> &'static str {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="16"/><w:color w:val="8B8172"/></w:rPr><w:t xml:space="preserve">折页 · </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:rPr><w:sz w:val="16"/><w:color w:val="8B8172"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>"#
}

fn content_types_xml(media: &[Media]) -> String {
    let mut defaults = String::from(
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>",
    );
    for ext in ["png", "jpg", "jpeg", "gif", "webp"] {
        if media
            .iter()
            .any(|item| item.name.ends_with(&format!(".{ext}")))
        {
            let content_type = if ext == "jpg" {
                "image/jpeg"
            } else {
                media_type_for(ext)
            };
            defaults.push_str(&format!(
                "<Default Extension=\"{ext}\" ContentType=\"{content_type}\"/>"
            ));
        }
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">{defaults}<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/><Override PartName=\"/word/footer1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml\"/></Types>"
    )
}

fn media_type_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => "application/octet-stream",
    }
}

fn document_rels_xml(media: &[Media]) -> String {
    let mut rels = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer\" Target=\"footer1.xml\"/>",
    );
    for media_item in media {
        rels.push_str(&format!(
            "<Relationship Id=\"{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/{}\"/>",
            media_item.rel_id, media_item.name
        ));
    }
    rels.push_str("</Relationships>");
    rels
}

// --- minimal stored ZIP writer ---------------------------------------------

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for byte in data {
        crc ^= *byte as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn write_zip(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        let crc = crc32(data);
        let size = data.len() as u32;
        let name_bytes = name.as_bytes();
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }
    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend_from_slice(&central);
    let count = entries.len() as u16;
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

pub fn build_docx(doc: &ExportDoc) -> Result<Vec<u8>> {
    let (document_xml, media) = build_document_xml(doc);
    let content_types = content_types_xml(&media);
    let rels = document_rels_xml(&media);
    let mut entries: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".to_string(), content_types.into_bytes()),
        (
            "_rels/.rels".to_string(),
            b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>".to_vec(),
        ),
        ("word/document.xml".to_string(), document_xml.into_bytes()),
        ("word/styles.xml".to_string(), styles_xml().as_bytes().to_vec()),
        ("word/footer1.xml".to_string(), footer_xml().as_bytes().to_vec()),
        ("word/_rels/document.xml.rels".to_string(), rels.into_bytes()),
    ];
    for media_item in media {
        entries.push((format!("word/media/{}", media_item.name), media_item.bytes));
    }
    Ok(write_zip(&entries))
}

pub fn write_html(destination: &Path, html: &str) -> Result<PathBuf> {
    if destination.as_os_str().is_empty() {
        return Err(ZheyeError::InvalidPath("导出路径为空".to_string()));
    }
    let final_path = unique_export_path(destination);
    atomic_write(&final_path, html.as_bytes())?;
    Ok(final_path)
}

pub fn write_docx(destination: &Path, model_json: &str) -> Result<PathBuf> {
    if destination.as_os_str().is_empty() {
        return Err(ZheyeError::InvalidPath("导出路径为空".to_string()));
    }
    let doc: ExportDoc = serde_json::from_str(model_json)
        .map_err(|err| ZheyeError::InvalidName(format!("导出文档模型损坏：{err}")))?;
    let bytes = build_docx(&doc)?;
    let final_path = unique_export_path(destination);
    atomic_write(&final_path, &bytes)?;
    Ok(final_path)
}

pub fn write_markdown(destination: &Path, markdown: &str) -> Result<PathBuf> {
    if destination.as_os_str().is_empty() {
        return Err(ZheyeError::InvalidPath("导出路径为空".to_string()));
    }
    let final_path = unique_export_path(destination);
    atomic_write(&final_path, markdown.as_bytes())?;
    Ok(final_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn sample_doc() -> ExportDoc {
        ExportDoc {
            title: "导出测试".to_string(),
            blocks: vec![
                ExportBlock::Heading { level: 1, text: "导出测试".to_string() },
                ExportBlock::Paragraph { text: "正文含 <标签> & 符号".to_string(), style: None },
                ExportBlock::Paragraph { text: "高亮块内容".to_string(), style: Some("callout".to_string()) },
                ExportBlock::Quote { text: "引用文字".to_string() },
                ExportBlock::Code { language: Some("typescript".to_string()), text: "const n = 1;\nconsole.log(n);".to_string() },
                ExportBlock::List { ordered: true, items: vec!["第一项".to_string(), "第二项".to_string()] },
                ExportBlock::Table { rows: vec![vec!["名称".to_string(), "状态".to_string()], vec!["A".to_string(), "完成".to_string()]] },
                ExportBlock::Image {
                    data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=".to_string(),
                    alt: Some("示意图".to_string()),
                    width: Some(120.0),
                    height: Some(80.0),
                },
                ExportBlock::Divider,
            ],
        }
    }

    #[test]
    fn docx_zip_contains_document_styles_table_and_media() {
        let bytes = build_docx(&sample_doc()).unwrap();
        assert_eq!(&bytes[..4], b"PK\x03\x04");
        // Stored ZIP keeps names and XML readable.
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("[Content_Types].xml"));
        assert!(text.contains("word/document.xml"));
        assert!(text.contains("word/styles.xml"));
        assert!(text.contains("word/footer1.xml"));
        assert!(text.contains("word/media/image1.png"));
        assert!(text.contains("Heading1"));
        assert!(!text.contains("Callout") && text.contains("FFF4D6"));
        assert!(text.contains("代码 · typescript"));
        assert!(text.contains("&lt;标签&gt; &amp; 符号"));
        assert!(text.contains("<w:tbl>"));
        assert!(text.contains("r:embed=\"rId3\""));
        assert!(text.contains("PAGE"));
        // Error path for invalid JSON.
        assert!(write_docx(Path::new("/tmp/tome-invalid.docx"), "{bad").is_err());
    }

    #[test]
    fn unique_export_path_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("报告.html");
        assert_eq!(unique_export_path(&target), target);
        fs::write(&target, "one").unwrap();
        let second = unique_export_path(&target);
        assert_eq!(second.file_name().unwrap().to_str().unwrap(), "报告 2.html");
        fs::write(&second, "two").unwrap();
        let third = unique_export_path(&target);
        assert_eq!(third.file_name().unwrap().to_str().unwrap(), "报告 3.html");
        let written = write_html(&target, "<h1>x</h1>").unwrap();
        assert_eq!(
            written.file_name().unwrap().to_str().unwrap(),
            "报告 3.html"
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "one");
        assert_eq!(fs::read_to_string(&written).unwrap(), "<h1>x</h1>");
    }
}
