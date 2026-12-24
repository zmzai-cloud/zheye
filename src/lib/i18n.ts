import { useCallback } from "react";

import type { Prefs } from "./types";
import { useAppStore } from "../store/app";

export type Language = Prefs["language"];

export const LANGUAGES: Array<{ id: Language; label: string }> = [
  { id: "zh-CN", label: "简体中文" },
  { id: "zh-TW", label: "繁體中文" },
  { id: "en", label: "English" },
];

/** Source Chinese string → Traditional Chinese / English translations. */
export const DICTIONARY: Record<string, { "zh-TW": string; en: string }> = {
  // Settings
  "重新开始新手引导": { "zh-TW": "重新開始新手引導", en: "Restart guided tour" },
  "界面语言": { "zh-TW": "介面語言", en: "Interface language" },
  "简体中文": { "zh-TW": "簡體中文", en: "Simplified Chinese" },
  "繁體中文": { "zh-TW": "繁體中文", en: "Traditional Chinese" },
  "English": { "zh-TW": "English", en: "English" },
  "外观与设置": { "zh-TW": "外觀與設定", en: "Appearance & Settings" },
  "外观与设置…": { "zh-TW": "外觀與設定…", en: "Appearance & Settings…" },
  "排版": { "zh-TW": "排版", en: "Typography" },
  "页面与侧栏": { "zh-TW": "頁面與側欄", en: "Pages & Sidebar" },
  "空间主题": { "zh-TW": "空間主題", en: "Space theme" },
  "纸面预设": { "zh-TW": "紙面預設", en: "Paper presets" },
  "专注与滚动": { "zh-TW": "專注與捲動", en: "Focus & scrolling" },
  "快捷键": { "zh-TW": "快捷鍵", en: "Shortcuts" },
  "正文字号": { "zh-TW": "正文字號", en: "Body font size" },
  "行距": { "zh-TW": "行距", en: "Line height" },
  "AI 助手字号": { "zh-TW": "AI 助手字號", en: "Assistant font size" },
  "页面宽度": { "zh-TW": "頁面寬度", en: "Page width" },
  "侧栏密度": { "zh-TW": "側欄密度", en: "Sidebar density" },
  "文档小地图": { "zh-TW": "文件小地圖", en: "Document minimap" },
  "配色数量": { "zh-TW": "配色數量", en: "Color count" },
  "颜色 {n}": { "zh-TW": "顏色 {n}", en: "Color {n}" },
  "{n} 色": { "zh-TW": "{n} 色", en: "{n} colors" },
  "与「{label}」冲突：{binding}": {
    "zh-TW": "與「{label}」衝突：{binding}",
    en: 'Conflicts with "{label}": {binding}',
  },
  "请按下包含修饰键的快捷键（⌘/⌃/⌥/⇧）": {
    "zh-TW": "請按下包含修飾鍵的快捷鍵（⌘/⌃/⌥/⇧）",
    en: "Press a shortcut that includes a modifier (⌘/⌃/⌥/⇧)",
  },
  "强度": { "zh-TW": "強度", en: "Intensity" },
  "颗粒": { "zh-TW": "顆粒", en: "Grain" },
  "明暗": { "zh-TW": "明暗", en: "Mode" },
  "自动": { "zh-TW": "自動", en: "Auto" },
  "亮": { "zh-TW": "亮", en: "Light" },
  "暗": { "zh-TW": "暗", en: "Dark" },
  "恢复默认主题": { "zh-TW": "恢復預設主題", en: "Reset theme" },
  "写作时淡化界面": { "zh-TW": "寫作時淡化介面", en: "Dim controls while typing" },
  "打字机滚动": { "zh-TW": "打字機捲動", en: "Typewriter scrolling" },
  "已开启": { "zh-TW": "已開啟", en: "On" },
  "已关闭": { "zh-TW": "已關閉", en: "Off" },
  "专注模式 · ⇧⌘F": { "zh-TW": "專注模式 · ⇧⌘F", en: "Focus mode · ⇧⌘F" },
  "进入专注模式": { "zh-TW": "進入專注模式", en: "Enter focus mode" },
  "舒适": { "zh-TW": "舒適", en: "Comfortable" },
  "紧凑": { "zh-TW": "緊湊", en: "Compact" },
  "窄": { "zh-TW": "窄", en: "Narrow" },
  "标准": { "zh-TW": "標準", en: "Standard" },
  "宽": { "zh-TW": "寬", en: "Wide" },
  "全宽": { "zh-TW": "全寬", en: "Full width" },
  "雪白": { "zh-TW": "雪白", en: "Snow" },
  "象牙": { "zh-TW": "象牙", en: "Ivory" },
  "暖褐": { "zh-TW": "暖褐", en: "Sepia" },
  "鼠尾草": { "zh-TW": "鼠尾草", en: "Sage" },
  "石板": { "zh-TW": "石板", en: "Slate" },
  "点击「修改」后按下新的组合键（需包含 ⌘/⌃/⌥/⇧）；冲突会提示且不会保存。": {
    "zh-TW": "點擊「修改」後按下新的組合鍵（需包含 ⌘/⌃/⌥/⇧）；衝突會提示且不會儲存。",
    en: "Click Edit then press a new combination (must include ⌘/⌃/⌥/⇧). Conflicts are reported and not saved.",
  },
  "修改": { "zh-TW": "修改", en: "Edit" },
  "取消": { "zh-TW": "取消", en: "Cancel" },
  "重置": { "zh-TW": "重置", en: "Reset" },
  "按下新快捷键…": { "zh-TW": "按下新快捷鍵…", en: "Press shortcut…" },
  "外观变更立即生效并保存到本机偏好设置；style.json 支持热重载。": {
    "zh-TW": "外觀變更立即生效並儲存到本機偏好設定；style.json 支援熱重載。",
    en: "Appearance changes apply immediately and are saved on this device; style.json hot-reloads.",
  },
  // Shortcuts
  "快捷键汇总": { "zh-TW": "快捷鍵彙總", en: "Keyboard Shortcuts" },
  "全局": { "zh-TW": "全域", en: "Global" },
  "导航与页面": { "zh-TW": "導覽與頁面", en: "Navigation & Pages" },
  "分屏": { "zh-TW": "分屏", en: "Splits" },
  "编辑器": { "zh-TW": "編輯器", en: "Editor" },
  "命令栏": { "zh-TW": "命令列", en: "Command palette" },
  "新建页面": { "zh-TW": "新增頁面", en: "New page" },
  "新建文件夹": { "zh-TW": "新增資料夾", en: "New folder" },
  "折叠 / 展开侧栏": { "zh-TW": "收合 / 展開側欄", en: "Collapse / expand sidebar" },
  "立即保存": { "zh-TW": "立即儲存", en: "Save now" },
  "全局查找替换": { "zh-TW": "全域尋找取代", en: "Global find & replace" },
  "后退": { "zh-TW": "上一頁", en: "Back" },
  "前进": { "zh-TW": "下一頁", en: "Forward" },
  "切换页面宽度": { "zh-TW": "切換頁面寬度", en: "Cycle page width" },
  "目录": { "zh-TW": "目錄", en: "Outline" },
  "页内查找与替换": { "zh-TW": "頁內尋找與取代", en: "Find & replace in page" },
  "源码模式": { "zh-TW": "原始碼模式", en: "Source mode" },
  "专注模式": { "zh-TW": "專注模式", en: "Focus mode" },
  "添加 / 移除书签": { "zh-TW": "新增 / 移除書籤", en: "Add / remove bookmark" },
  "AI 问答": { "zh-TW": "AI 問答", en: "AI Q&A" },
  "上一个 Space": { "zh-TW": "上一個 Space", en: "Previous space" },
  "下一个 Space": { "zh-TW": "下一個 Space", en: "Next space" },
  "今日笔记": { "zh-TW": "今日筆記", en: "Today's note" },
  "添加分屏": { "zh-TW": "新增分屏", en: "Add split" },
  "关闭当前分屏": { "zh-TW": "關閉目前分屏", en: "Close current split" },
  "切换到第 N 个分屏": { "zh-TW": "切換到第 N 個分屏", en: "Switch to split N" },
  "切换到下一个分屏": { "zh-TW": "切換到下一個分屏", en: "Switch to next split" },
  "在空段落打开块插入菜单": {
    "zh-TW": "在空段落開啟區塊插入選單",
    en: "Open block menu in an empty paragraph",
  },
  "撤销 / 重做": { "zh-TW": "復原 / 重做", en: "Undo / redo" },
  "切换 Space": { "zh-TW": "切換 Space", en: "Switch space" },
  "移动页面 / 文件夹": { "zh-TW": "移動頁面 / 資料夾", en: "Move page / folder" },
  "拖到面板边缘": { "zh-TW": "拖到面板邊緣", en: "Drag to pane edge" },
  "新建分屏并打开页面": { "zh-TW": "新增分屏並開啟頁面", en: "Create split and open page" },
  "快捷键可在 Mac（⌘/⌥/⌃）与 Windows/Linux（Ctrl/Alt）上按对应修饰键使用；可在「外观与设置 → 快捷键」中自定义并检测冲突；分屏拖动、双击分隔条与侧栏拖拽同样支持鼠标操作。":
    {
      "zh-TW":
        "快捷鍵可在 Mac（⌘/⌥/⌃）與 Windows/Linux（Ctrl/Alt）上按對應修飾鍵使用；可在「外觀與設定 → 快捷鍵」中自訂並偵測衝突；分屏拖動、雙擊分隔條與側欄拖拽同樣支援滑鼠操作。",
      en: "Shortcuts follow ⌘/⌥/⌃ on Mac and Ctrl/Alt on Windows/Linux. Customize them (with conflict checks) in Appearance & Settings → Shortcuts. Splits, dividers and sidebar dragging also work with the mouse.",
    },
  // Sidebar
  "搜索与命令": { "zh-TW": "搜尋與命令", en: "Search & commands" },
  "把页面拖到这里或右键收藏": {
    "zh-TW": "把頁面拖到這裡或右鍵收藏",
    en: "Drag pages here or right-click to favorite",
  },
  "这个空间还是空的。": { "zh-TW": "這個空間還是空的。", en: "This space is empty." },
  "新建第一篇页面": { "zh-TW": "新增第一篇頁面", en: "Create the first page" },
  "新建空间": { "zh-TW": "新增空間", en: "New space" },
  "新建空间…": { "zh-TW": "新增空間…", en: "New space…" },
  "搜索文档…": { "zh-TW": "搜尋文件…", en: "Search pages…" },
  "没有匹配的文档": { "zh-TW": "沒有符合的文件", en: "No matching pages" },
  "新建页面 (⌘N)": { "zh-TW": "新增頁面 (⌘N)", en: "New page (⌘N)" },
  "新建文件夹 (⇧⌘N)": { "zh-TW": "新增資料夾 (⇧⌘N)", en: "New folder (⇧⌘N)" },
  "收起侧栏": { "zh-TW": "收合側欄", en: "Collapse sidebar" },
  "展开侧栏": { "zh-TW": "展開側欄", en: "Expand sidebar" },
  "空间菜单": { "zh-TW": "空間選單", en: "Space menu" },
  "资料库": { "zh-TW": "資料庫", en: "Library" },
  "移除当前空间": { "zh-TW": "移除目前空間", en: "Remove current space" },
  "添加已有文件夹…": { "zh-TW": "新增既有資料夾…", en: "Add existing folder…" },
  "重命名空间": { "zh-TW": "重新命名空間", en: "Rename space" },
  "资料库（空间 / 最近删除）…": {
    "zh-TW": "資料庫（空間 / 最近刪除）…",
    en: "Library (spaces / recently deleted)…",
  },
  // Command palette
  "搜索页面、内容或命令…": {
    "zh-TW": "搜尋頁面、內容或命令…",
    en: "Search pages, content or commands…",
  },
  "搜索中…": { "zh-TW": "搜尋中…", en: "Searching…" },
  "没有找到匹配的页面或命令": {
    "zh-TW": "沒有找到符合的頁面或命令",
    en: "No matching pages or commands",
  },
  "没有找到结果": { "zh-TW": "沒有找到結果", en: "No results" },
  "切换到「{name}」": { "zh-TW": "切換到「{name}」", en: 'Switch to "{name}"' },
  "空间": { "zh-TW": "空間", en: "Space" },
  "收起目录": { "zh-TW": "收合目錄", en: "Collapse outline" },
  "展开目录": { "zh-TW": "展開目錄", en: "Expand outline" },
  "关闭 AI 问答": { "zh-TW": "關閉 AI 問答", en: "Close AI Q&A" },
  "问这个空间（AI 问答）": {
    "zh-TW": "詢問這個空間（AI 問答）",
    en: "Ask this space (AI Q&A)",
  },
  "退出 ZMZAI 账号": { "zh-TW": "登出 ZMZAI 帳號", en: "Sign out of ZMZAI" },
  "登录已失效": { "zh-TW": "登入已失效", en: "Session expired" },
  "等待浏览器登录…": { "zh-TW": "等待瀏覽器登入…", en: "Waiting for browser…" },
  "退出登录": { "zh-TW": "登出", en: "Sign out" },
  "ZMZAI 账号": { "zh-TW": "ZMZAI 帳號", en: "ZMZAI account" },
  "重新登录": { "zh-TW": "重新登入", en: "Sign in again" },
  "已登录": { "zh-TW": "已登入", en: "Signed in" },
  "同步失败": { "zh-TW": "同步失敗", en: "Sync failed" },
  "已同步": { "zh-TW": "已同步", en: "Synced" },
  "同步中": { "zh-TW": "同步中", en: "Syncing" },
  "同步管理": { "zh-TW": "同步管理", en: "Manage sync" },
  "登录 ZMZAI 账号": { "zh-TW": "登入 ZMZAI 帳號", en: "Sign in to ZMZAI" },
  "模板：从模板新建 / 存为模板": {
    "zh-TW": "範本：從範本新增 / 存為範本",
    en: "Templates: new from template / save as template",
  },
  "切换文档小地图": { "zh-TW": "切換文件小地圖", en: "Toggle document minimap" },
  "外观": { "zh-TW": "外觀", en: "Appearance" },
  "打开资料库（空间 / 最近删除）": {
    "zh-TW": "開啟資料庫（空間 / 最近刪除）",
    en: "Open library (spaces / recently deleted)",
  },
  "查看最近删除": { "zh-TW": "檢視最近刪除", en: "View recently deleted" },
  "为当前块添加 / 移除书签": {
    "zh-TW": "為目前區塊新增 / 移除書籤",
    en: "Bookmark current block",
  },
  "展开 / 收起全部文件夹": {
    "zh-TW": "展開 / 收合全部資料夾",
    en: "Expand / collapse all folders",
  },
  // Global replace
  "当前 Space 的全部页面": { "zh-TW": "目前 Space 的全部頁面", en: "All pages in this Space" },
  "查找": { "zh-TW": "尋找", en: "Find" },
  "替换为": { "zh-TW": "取代為", en: "Replace with" },
  "区分大小写": { "zh-TW": "區分大小寫", en: "Case sensitive" },
  "正在搜索…": { "zh-TW": "正在搜尋…", en: "Searching…" },
  "已完成：替换 {files} 个页面，共 {count} 处": {
    "zh-TW": "已完成：取代 {files} 個頁面，共 {count} 處",
    en: "Done: replaced {count} matches in {files} pages",
  },
  "正在替换…": { "zh-TW": "正在取代…", en: "Replacing…" },
  "全部替换": { "zh-TW": "全部取代", en: "Replace all" },
  "全部替换（{n} 处）": { "zh-TW": "全部取代（{n} 處）", en: "Replace all ({n})" },
  "关闭": { "zh-TW": "關閉", en: "Close" },
  "重新搜索": { "zh-TW": "重新搜尋", en: "Search again" },
  "输入要查找的内容，将先预览匹配页面，再执行替换。": {
    "zh-TW": "輸入要尋找的內容，將先預覽符合頁面，再執行取代。",
    en: "Type something to find. Matching pages are previewed before replacing.",
  },
  "没有找到匹配内容。": { "zh-TW": "沒有找到符合內容。", en: "No matches found." },
  "{pages} 个页面，共 {total} 处匹配": {
    "zh-TW": "{pages} 個頁面，共 {total} 處符合",
    en: "{pages} pages, {total} matches",
  },
  "{n} 处": { "zh-TW": "{n} 處", en: "{n} matches" },
  "留空表示删除匹配内容": {
    "zh-TW": "留空表示刪除符合內容",
    en: "Leave blank to delete matches",
  },
  // Templates
  "模板": { "zh-TW": "範本", en: "Templates" },
  "空间模板 · 支持 {{title}} {{date}} {{time}}": {
    "zh-TW": "空間範本 · 支援 {{title}} {{date}} {{time}}",
    en: "Space templates · supports {{title}} {{date}} {{time}}",
  },
  "还没有模板。可把当前页面保存为模板，或在空间模板文件夹中放入 .md 文件。": {
    "zh-TW": "還沒有範本。可把目前頁面儲存為範本，或在空间模板文件夹中放入 .md 檔案。",
    en: "No templates yet. Save the current page as a template or drop .md files into the templates folder.",
  },
  "载入中…": { "zh-TW": "載入中…", en: "Loading…" },
  "页面标题": { "zh-TW": "頁面標題", en: "Page title" },
  "留空则命名为「未命名」": {
    "zh-TW": "留空則命名為「未命名」",
    en: 'Leave blank to name it "Untitled"',
  },
  "用「{name}」新建页面": {
    "zh-TW": "用「{name}」新增頁面",
    en: 'New page from "{name}"',
  },
  "正在新建…": { "zh-TW": "正在新增…", en: "Creating…" },
  "选择左侧模板预览内容。": {
    "zh-TW": "選擇左側範本預覽內容。",
    en: "Select a template on the left to preview.",
  },
  "把当前页面保存为模板": {
    "zh-TW": "把目前頁面儲存為範本",
    en: "Save current page as template",
  },
  "模板名称，如 会议记录": {
    "zh-TW": "範本名稱，如 會議記錄",
    en: "Template name, e.g. Meeting notes",
  },
  "保存当前页": { "zh-TW": "儲存目前頁面", en: "Save current page" },
  "保存中…": { "zh-TW": "儲存中…", en: "Saving…" },
};

export function translate(
  language: Language,
  key: string,
  vars?: Record<string, string | number>,
): string {
  let text = key;
  if (language !== "zh-CN") {
    const entry = DICTIONARY[key];
    if (entry) text = entry[language] ?? key;
  }
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

export function useT(): (key: string, vars?: Record<string, string | number>) => string {
  const language = useAppStore((state) => state.prefs.language);
  return useCallback(
    (key: string, vars?: Record<string, string | number>) => translate(language, key, vars),
    [language],
  );
}
