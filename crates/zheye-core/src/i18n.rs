//! Native menu label dictionary (zh-CN / zh-TW / en). The web view has its own
//! TS dictionary; this Rust copy is for menus/CLI surfaces.

use std::collections::BTreeMap;

pub const LANGUAGES: [&str; 3] = ["zh-CN", "zh-TW", "en"];

pub fn normalize_language(language: &str) -> &'static str {
    match language {
        "zh-TW" => "zh-TW",
        "en" => "en",
        _ => "zh-CN",
    }
}

const MENU_ITEMS: &[(&str, &str, &str, &str)] = &[
    ("menu.file", "文件", "檔案", "File"),
    ("menu.edit", "编辑", "編輯", "Edit"),
    ("menu.view", "视图", "檢視", "View"),
    ("menu.page", "页面", "頁面", "Page"),
    ("menu.new_page", "新建页面", "新增頁面", "New Page"),
    ("menu.new_folder", "新建文件夹", "新增資料夾", "New Folder"),
    ("menu.save", "立即保存", "立即儲存", "Save Now"),
    ("menu.find", "页内查找", "頁內尋找", "Find in Page"),
    (
        "menu.global_replace",
        "全局查找替换",
        "全域尋找取代",
        "Global Find & Replace",
    ),
    ("menu.source_mode", "源码模式", "原始碼模式", "Source Mode"),
    ("menu.focus_mode", "专注模式", "專注模式", "Focus Mode"),
    ("menu.outline", "目录", "目錄", "Outline"),
    ("menu.ai", "AI 问答", "AI 問答", "AI Q&A"),
    ("menu.today_note", "今日笔记", "今日筆記", "Today's Note"),
    ("menu.templates", "模板", "範本", "Templates"),
    (
        "menu.settings",
        "外观与设置",
        "外觀與設定",
        "Appearance & Settings",
    ),
    ("menu.export_html", "导出 HTML", "匯出 HTML", "Export HTML"),
    ("menu.export_pdf", "导出 PDF", "匯出 PDF", "Export PDF"),
    ("menu.export_docx", "导出 DOCX", "匯出 DOCX", "Export DOCX"),
    ("menu.print", "打印", "列印", "Print"),
];

pub fn menu_label(language: &str, key: &str) -> String {
    let lang = normalize_language(language);
    MENU_ITEMS
        .iter()
        .find(|(item_key, _, _, _)| *item_key == key)
        .map(|(_, zh_cn, zh_tw, en)| match lang {
            "zh-TW" => (*zh_tw).to_string(),
            "en" => (*en).to_string(),
            _ => (*zh_cn).to_string(),
        })
        .unwrap_or_else(|| key.to_string())
}

pub fn menu_labels(language: &str) -> BTreeMap<String, String> {
    MENU_ITEMS
        .iter()
        .map(|(key, _, _, _)| ((*key).to_string(), menu_label(language, key)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_labels_cover_three_languages() {
        assert_eq!(menu_label("zh-CN", "menu.new_page"), "新建页面");
        assert_eq!(menu_label("zh-TW", "menu.new_page"), "新增頁面");
        assert_eq!(menu_label("en", "menu.new_page"), "New Page");
        assert_eq!(menu_label("fr", "menu.save"), "立即保存");
        assert_eq!(menu_label("en", "missing.key"), "missing.key");
        let labels = menu_labels("en");
        assert_eq!(labels.len(), MENU_ITEMS.len());
        assert_eq!(
            labels.get("menu.settings").map(String::as_str),
            Some("Appearance & Settings")
        );
        assert_eq!(normalize_language("zh-TW"), "zh-TW");
        assert_eq!(LANGUAGES.len(), 3);
    }
}
