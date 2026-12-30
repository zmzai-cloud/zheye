// Browser-level UI smoke test for the Vite dev build with the mock IPC layer.
// Run with: node scripts/smoke-ui.mjs  (requires `pnpm dev` to be running)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  disablePlaywrightFontWait,
  findBaseUrl,
  findBrowserExecutable,
  wrapScreenshots,
} from "./ui-harness.mjs";

// Playwright waits for `document.fonts.ready` without a bound before every
// screenshot. Excalidraw can leave a web-font request pending in headless
// Chromium, so the whiteboard screenshot occasionally hangs until the 30s
// timeout. Skip Playwright's implicit wait and settle fonts with our own
// bounded helper before each screenshot.
disablePlaywrightFontWait();
const { chromium } = await import("playwright");

const base = await findBaseUrl();
const outDir = process.env.TOME_SCREENSHOTS ? process.env.TOME_SCREENSHOTS + "/" : new URL("../screenshots/", import.meta.url).pathname;
mkdirSync(outDir, { recursive: true });

const executablePath = findBrowserExecutable(chromium);
const browser = await chromium.launch({ headless: true, executablePath });
const context = await browser.newContext({
  viewport: { width: 1280, height: 820 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
wrapScreenshots(page);
const errors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

const results = {};

async function openTools() {
  if (await page.locator(".glass-menu").count()) await page.keyboard.press("Escape");
  await page.locator('.doc-toolbar .toolbar-right button[title="工具"]').click();
  await page.waitForSelector(".glass-menu", { timeout: 2000 });
}
async function toolsItem(label) {
  return page.locator(".glass-menu-item", { hasText: label });
}

await page.goto(base, { waitUntil: "networkidle" });
await page.waitForSelector(".app-shell", { timeout: 15000 });
await page.waitForTimeout(400);
results.emptyScreenshot = true;

// Open the seeded page with an image and wait for the image node to resolve.
await page.locator(".tree-page", { hasText: "从这里开始" }).click();
await page.waitForSelector(".tome-prose", { timeout: 5000 });
await page.waitForTimeout(700);
results.imageNodes = await page.locator(".tome-image-node").count();
results.imageLoaded = await page
  .locator(".tome-image-node img")
  .first()
  .evaluate((img) => (img instanceof HTMLImageElement ? img.naturalWidth > 0 : false))
  .catch(() => false);
await page.screenshot({ path: `${outDir}m1-page-with-image.png` });

// Create a new page (starts as 未命名.md) and type a title + body.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(400);
const editor = page.locator(".tome-prose");
await editor.click();
await page.keyboard.press("Meta+A");
await page.keyboard.type("我的新标题");
await page.keyboard.press("Enter");
await page.keyboard.type("正文内容，用于测试查找和块操作。");
await page.keyboard.press("Enter");
await page.keyboard.type("第二段。");
await page.waitForTimeout(1300);
results.activeTreeLabel = await page.locator(".tree-page.is-active .tree-label").innerText();
results.sidebarRenamed = results.activeTreeLabel.includes("我的新标题");

// Hover a paragraph to show the block handle and open the block menu.
const paragraph = page.locator(".tome-prose p").last();
const box = await paragraph.boundingBox();
if (box) {
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.waitForTimeout(250);
}
results.blockHandleVisible = await page.locator(".block-handle").isVisible().catch(() => false);
if (results.blockHandleVisible) {
  await page.screenshot({ path: `${outDir}m1-block-handle.png` });
  await page.locator(".block-handle-btn").nth(1).click();
  await page.waitForTimeout(200);
  results.blockMenuVisible = await page.locator(".glass-menu").isVisible().catch(() => false);
  await page.screenshot({ path: `${outDir}m1-block-menu.png` });
  await page.keyboard.press("Escape");
}

// Find in page.
await page.keyboard.press("Meta+F");
await page.waitForSelector(".find-bar", { timeout: 3000 });
await page.keyboard.type("正文");
await page.waitForTimeout(300);
results.findCount = await page.locator(".find-count").innerText();
await page.screenshot({ path: `${outDir}m1-find.png` });
await page.keyboard.press("Escape");

// Command palette with content search (Rust-mock).
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 3000 });
await page.keyboard.type("正文内容");
await page.waitForTimeout(300);
results.paletteItems = await page.locator(".palette-item").count();
await page.screenshot({ path: `${outDir}m1-palette.png` });
await page.keyboard.press("Escape");

// Slash menu on an empty paragraph at the end.
await editor.click();
await page.keyboard.press("Meta+End").catch(() => {});
await page.keyboard.press("Enter");
await page.keyboard.type("/");
await page.waitForTimeout(250);
results.slashVisible = await page.locator(".slash-menu").isVisible().catch(() => false);
await page.screenshot({ path: `${outDir}m1-slash.png` });
if (results.slashVisible) await page.keyboard.press("Escape");

// Use the preview account model for local questions and writing. Memory has
// its own opt-in retrieval scope, exercised by smoke-memory-ask.mjs.
const selectPreviewModel = (preview) => preview.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  const { useAppStore } = await import("/src/store/app.ts");
  await ipc.aiSaveModel({ ...await ipc.aiModelConfig(), kind: "account", accountModel: "preview-chat" });
  await useAppStore.getState().refreshLocalAi();
});
await selectPreviewModel(page);
await page.keyboard.press("Meta+J");
await page.waitForSelector(".ai-panel", { timeout: 3000 });
await page.waitForTimeout(450);
results.aiPanelOpen = await page.locator(".ai-panel").isVisible();
await page.screenshot({ path: `${outDir}m2-ai-empty.png` });
const aiInput = page.locator(".ai-composer textarea");
await aiInput.fill("折页是什么？");
await aiInput.press("Enter");
await page.waitForSelector(".ai-source-chip", { timeout: 4000 });
await page.waitForTimeout(1400);
results.aiSources = await page.locator(".ai-source-chip").count();
results.aiAnswer = await page.locator(".ai-content").last().innerText();
await page.screenshot({ path: `${outDir}m2-ai-answer.png` });
await page.locator(".ai-cite").first().click();
await page.waitForTimeout(900);
results.aiOpenedPage = await page.locator(".tree-page.is-active .tree-label").innerText();
await page.screenshot({ path: `${outDir}m2-ai-citation.png` });

// Account menu: logout hides the composer behind a login gate; login restores it.
const account = page.locator(".account-row");
if (await account.locator(".account-label").innerText() !== "青禾" ||
    !(await account.locator(".account-status").isVisible())) throw new Error("Missing account identity or status");
await account.click();
await page.waitForSelector(".glass-menu", { timeout: 2000 });
if (await page.locator(".sidebar-account, .glass-menu").evaluateAll(nodes =>
  nodes.some(node => node.outerHTML.includes("zmk_")))) throw new Error("Account UI exposed a credential prefix");
const menuBottom = await page.locator(".glass-menu").evaluate(el => el.getBoundingClientRect().bottom);
if (menuBottom > (await account.boundingBox()).y) throw new Error("Account menu covers its trigger");
await page.locator(".glass-menu-item", { hasText: "同步管理" }).click();
const syncItems = page.locator(".sync-items input");
await syncItems.first().waitFor();
const countBeforeSync = await syncItems.count();
if (await page.locator(".sync-items input:checked").count()) throw new Error("Sync needs explicit opt-in");
await page.getByRole("button", { name: "全选待上传" }).click();
await syncItems.first().uncheck();
await page.locator(".sync-manager .primary-btn").click();
await page.getByText(`服务器已接收 ${countBeforeSync - 1} 项。`, { exact: false }).waitFor({ timeout: 3000 });
await page.locator('.sync-items [data-state="synced"]').first().waitFor({ timeout: 6000 });
if (await syncItems.count() !== 1 || await syncItems.first().isChecked()) throw new Error("Unselected sync item lost");
await page.keyboard.press("Escape");
await account.click();
await page.locator(".glass-menu-item", { hasText: "退出登录" }).click();
await page.waitForSelector(".ai-empty-auth", { timeout: 3000 });
results.loggedOutGate = await page.locator(".ai-empty-auth").isVisible();
await page.screenshot({ path: `${outDir}m2-ai-logged-out.png` });
if (await account.innerText() !== await page.locator(".ai-empty-auth .account-login").innerText())
  throw new Error("Account sign-in labels differ");
await page.locator(".account-row.is-out").click();
await page.waitForSelector(".ai-composer textarea", { timeout: 3000 });
if (await account.locator(".account-label").innerText() !== "青禾") throw new Error("Account name missing after login");
results.loggedBackIn = await page.locator(".ai-composer textarea").isVisible();
await page.screenshot({ path: `${outDir}m2-ai-logged-in.png` });
await page.keyboard.press("Meta+J");
await page.waitForTimeout(200);

// M3: appearance settings.
await page.keyboard.press("Meta+Comma");
await page.waitForSelector(".settings-modal", { timeout: 3000 });
await page.locator(".settings-modal input[type=range]").first().focus();
for (let step = 0; step < 4; step += 1) {
  await page.keyboard.press("ArrowRight");
}
await page.locator('.paper-swatch[data-paper-swatch="sepia"]').click();
await page.waitForTimeout(200);
results.settingsApplied = await page.evaluate(() => {
  const root = document.documentElement;
  return {
    paper: root.dataset.paper,
    fontSize: getComputedStyle(root).getPropertyValue("--prose-size").trim(),
  };
});
const settingsModal = page.locator(".settings-modal");
await settingsModal.locator(".segmented-item", { hasText: "2 色" }).click();
await page.waitForTimeout(250);
results.themeColors = await settingsModal.locator(".theme-color-field .ui-color-trigger").count();
await settingsModal.locator(".segmented-item", { hasText: /^暗$/ }).click();
await page.waitForTimeout(300);
results.themeDark = await page.evaluate(() => document.documentElement.dataset.spaceMode);
// A saved sepia paper preset must not override the dark canvas.
const black = "rgb(0, 0, 0)";
for (const [selector, expected] of Object.entries({
  ".app-shell": black,
  ".sidebar": "rgb(20, 20, 20)",
  ".content-card": black,
  ".doc-toolbar": black,
  ".settings-modal": "rgb(32, 32, 32)",
})) {
  const background = await page.locator(selector).first().evaluate((el) => getComputedStyle(el).backgroundColor);
  if (background !== expected) throw Error(selector + " expected " + expected + ", got " + background);
}
await page.screenshot({ path: `${outDir}m3-theme.png` });
await settingsModal.locator(".segmented-item", { hasText: "自动" }).click();
await page.waitForTimeout(200);
await page.screenshot({ path: `${outDir}m3-settings.png` });
await page.locator(".settings-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(200);

// M3: bookmarks, read-only lock, version history.
await page.locator(".tree-page", { hasText: "我的新标题" }).click();
await page.waitForSelector(".tome-prose", { timeout: 3000 });
await page.waitForTimeout(300);
await page.locator(".tome-prose p").first().click();
await page.keyboard.press("Meta+D");
await page.waitForTimeout(300);
await openTools();
results.bookmarkMenuHasEntry = (
  await page.locator(".glass-menu").innerText()
).includes("我的新标题");
await page.screenshot({ path: `${outDir}m3-bookmarks.png` });
await page.keyboard.press("Escape");

await openTools();
await (await toolsItem("锁定为只读")).click();
await page.waitForSelector(".editor-root.is-readonly", { timeout: 3000 });
results.readonlyLocked = await page.locator(".editor-root.is-readonly").isVisible();
results.readonlyBadge = (await page.locator(".word-count").innerText()).includes("只读");
await page.screenshot({ path: `${outDir}m3-readonly.png` });
await openTools();
await (await toolsItem("解除只读")).click();
await page.waitForTimeout(300);

await openTools();
await (await toolsItem("版本历史…")).click();
await page.waitForSelector(".history-modal", { timeout: 3000 });
await page.waitForSelector(".history-item", { timeout: 3000 });
results.historyEntries = await page.locator(".history-item").count();
results.historyPreviewChars = (await page.locator(".history-preview-text").innerText()).length;
await page.screenshot({ path: `${outDir}m3-history.png` });
await page.locator(".history-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(200);

// M3: trash and restore via the library.
await openTools();
await (await toolsItem("移动到最近删除")).click();
await page.waitForSelector(".modal-actions .btn-danger", { timeout: 2000 });
await page.locator(".modal-actions .btn-danger").click();
await page.waitForTimeout(500);
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("资料库");
await page.locator(".palette-item.is-active", { hasText: "打开资料库" }).waitFor();
await page.keyboard.press("Enter");
await page.waitForSelector(".library-modal", { timeout: 3000 });
await page.locator(".m3-tab", { hasText: "最近删除" }).click();
await page.waitForSelector(".library-trash-row", { timeout: 3000 });
results.trashEntries = await page.locator(".library-trash-row").count();
await page.screenshot({ path: `${outDir}m3-library-trash.png` });
await page.locator(".library-trash-row .btn").first().click();
await page.waitForTimeout(500);
results.trashRestored = (await page.locator(".library-trash-row").count()) === 0;
await page.locator(".library-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(500);
results.trashPageBackInTree = await page
  .locator(".tree-page", { hasText: "我的新标题" })
  .isVisible()
  .catch(() => false);

// M3: wikilinks, tags, backlinks footer, focus mode, find/replace.
await page.locator(".tree-page", { hasText: "欢迎" }).first().click();
await page.waitForSelector(".page-footer", { timeout: 3000 });
await page.waitForTimeout(400);
results.wikilinkCount = await page.locator(".tome-wikilink").count();
results.tagCount = await page.locator(".page-tag").count();
await page.screenshot({ path: `${outDir}m3-links.png` });
await page.locator(".tome-wikilink").first().click();
await page.waitForTimeout(700);
results.wikilinkOpened = await page.locator(".tree-page.is-active .tree-label").innerText();
await page.waitForSelector(".page-backlink", { timeout: 3000 });
results.backlinkCount = await page.locator(".page-backlink").count();
await page.screenshot({ path: `${outDir}m3-backlinks.png` });

await page.keyboard.press("Meta+Shift+F");
await page.waitForSelector(".app-shell.is-focus-mode", { timeout: 2000 });
results.focusMode = await page.evaluate(() => ({
  sidebarHidden: document.querySelector(".sidebar") === null,
  toolbarHidden:
    getComputedStyle(document.querySelector(".doc-toolbar")).display === "none",
  editorVisible: Boolean(document.querySelector(".tome-prose")),
}));
await page.screenshot({ path: `${outDir}m3-focus.png` });
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
results.focusExited = (await page.locator(".app-shell.is-focus-mode").count()) === 0;

await page.locator(".tree-page", { hasText: "我的新标题" }).click();
await page.waitForTimeout(500);
await page.keyboard.press("Meta+F");
await page.waitForSelector(".find-bar", { timeout: 3000 });
const findInputs = page.locator(".find-bar input");
await findInputs.nth(0).fill("正文");
await findInputs.nth(1).fill("新正文");
await page.locator(".find-replace-row .find-replace-btn").first().click();
await page.waitForTimeout(500);
results.replaceApplied = (await page.locator(".tome-prose").innerText()).includes("新正文");
await page.screenshot({ path: `${outDir}m3-find-replace.png` });
await page.keyboard.press("Escape");

// M3: source mode round-trip (edit Markdown source, save, return to rich text).
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 3000 });
results.sourceModeEntered = await page.locator(".source-editor .cm-content").isVisible();
await page.locator(".source-editor .cm-content").click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("源码模式新增内容");
await page.waitForTimeout(1400);
results.sourceBadge = (await page.locator(".word-count").innerText()).includes("源码");
await page.screenshot({ path: `${outDir}m3-source.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".tome-prose:not([style*='display: none'])", { timeout: 3000 });
await page.waitForTimeout(300);
results.sourceRoundTrip = (await page.locator(".tome-prose").innerText()).includes("源码模式新增内容");
results.sourceEditorHidden = (await page.locator(".source-editor").count()) === 0;

// M3: favorites and pinned pages from the tree context menu.
await page.locator(".tree-page", { hasText: "欢迎" }).first().click({ button: "right" });
await page.waitForSelector(".glass-menu", { timeout: 2000 });
await page.locator(".glass-menu-item", { hasText: /^收藏$/ }).click();
await page.waitForSelector(".favorite-tile", { timeout: 2000 });
results.favoriteTiles = await page.locator(".favorite-tile").count();
await page.locator(".tree-page", { hasText: "欢迎" }).first().click({ button: "right" });
await page.waitForSelector(".glass-menu", { timeout: 2000 });
await page.locator(".glass-menu-item", { hasText: /^置顶$/ }).click();
await page.waitForSelector(".pinned-row", { timeout: 2000 });
results.pinnedRows = await page.locator(".pinned-row").count();
await page.screenshot({ path: `${outDir}m3-favorites-pins.png` });
await page.locator(".favorite-tile").first().click();
await page.waitForTimeout(600);
results.favoriteOpened = await page.locator(".tree-page.is-active .tree-label").innerText();

// M3: page icon & cover stored in frontmatter.
await openTools();
await (await toolsItem("页面图标与封面")).click();
await page.waitForSelector(".page-customize-modal", { timeout: 2000 });
await page.locator(".emoji-cell").first().click();
await page.waitForTimeout(300);
await page.locator(".cover-option.cover-dawn").click();
await page.waitForTimeout(400);
await page.screenshot({ path: `${outDir}m3-page-customize.png` });
await page.locator(".page-customize-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(400);
results.pageDecor = {
  icon: await page.locator(".page-decor .page-icon").innerText().catch(() => ""),
  cover: await page.locator(".page-decor .page-cover.cover-dawn").count(),
};
await page.screenshot({ path: `${outDir}m3-page-decor.png` });

// M3: callout alert, code block language/copy, Markdown round-trip, TSV paste.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(400);
await page.locator(".tome-prose").click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("/callout");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.keyboard.type("重要提醒内容");
await page.waitForTimeout(300);
results.calloutCount = await page.locator(".tome-prose .tome-callout.callout-note").count();
await page.keyboard.press("Enter");
await page.keyboard.press("Enter");
await page.keyboard.type("/code");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".tome-code-block", { timeout: 2000 });
await page.locator(".tome-code-block .code-block-content").click();
await page.keyboard.type("const n: number = 1;");
await page.locator(".code-lang-select").click();
await page.locator('.ui-select-menu .ui-select-option[data-value="typescript"]').click();
await page.waitForTimeout(300);
results.codeLanguage = await page.locator(".code-lang-select").getAttribute("data-value");
await page.locator(".code-copy-btn").click();
await page.waitForTimeout(200);
await page.screenshot({ path: `${outDir}m3-code-callout.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
const sourceText = await page.locator(".source-editor .cm-content").innerText();
results.markdownHasCallout = sourceText.includes("[!NOTE]") && sourceText.includes("重要提醒内容");
results.markdownHasFence = sourceText.includes("typescript") && sourceText.includes("const n");
await page.keyboard.press("Meta+Shift+M");
await page.waitForTimeout(400);
results.codeBlockAfterRoundTrip = await page.locator(".tome-code-block").count();
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(400);
await page.evaluate(() => {
  const data = new DataTransfer();
  data.setData("text/plain", "名称\t数量\t备注\n苹果\t3\t新鲜\n香蕉\t5\t");
  const event = new ClipboardEvent("paste", {
    clipboardData: data,
    bubbles: true,
    cancelable: true,
  });
  document.querySelector(".tome-prose")?.dispatchEvent(event);
});
await page.waitForTimeout(500);
results.tableCells = await page.locator(".tome-prose table td").count();
await page.screenshot({ path: `${outDir}m3-tsv-table.png` });

// M3: sidebar drag/move, multi-select, and folder hover preview.
await page.locator(".tree-add", { hasText: "新建文件夹" }).click();
await page.waitForSelector(".modal-input", { timeout: 2000 });
await page.locator(".modal-input").fill("资料");
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
const folderRow = page.locator(".tree-row.tree-folder", { hasText: "资料" }).first();
const welcomeRow = page.locator(".tree-row.tree-page", { hasText: "欢迎" }).first();
await welcomeRow.dragTo(folderRow);
await page.waitForTimeout(700);
const folderGroup = folderRow.locator("xpath=..");
if ((await folderGroup.locator(".tree-page").count()) === 0) {
  await folderRow.click();
  await page.waitForTimeout(300);
}
results.movedIntoFolder = await folderGroup.locator(".tree-page", { hasText: "欢迎" }).count();

await page.locator(".tree-row.tree-page", { hasText: "从这里开始" }).first().click({ modifiers: ["Meta"] });
await page.locator(".tree-row.tree-page", { hasText: "我的新标题" }).first().click({ modifiers: ["Meta"] });
await page.waitForSelector(".selection-bar", { timeout: 2000 });
results.selectionText = await page.locator(".selection-bar").innerText();
const selectedStart = page.locator(".tree-row.tree-page", { hasText: "从这里开始" }).first();
await selectedStart.dragTo(folderRow);
await page.waitForTimeout(800);
results.folderPagesAfterBatchMove = await folderGroup.locator(".tree-page").count();
results.selectionCleared = (await page.locator(".selection-bar").count()) === 0;
await page.screenshot({ path: `${outDir}m3-sidebar-move.png` });

await folderRow.hover();
await page.waitForTimeout(700);
await page.waitForSelector(".folder-preview", { timeout: 2000 });
results.previewItems = await page.locator(".folder-preview-item").count();
await page.locator(".folder-preview-search").fill("欢迎");
await page.waitForTimeout(200);
results.previewFiltered = await page.locator(".folder-preview-item").count();
await page.screenshot({ path: `${outDir}m3-folder-preview.png` });
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
results.previewClosed = (await page.locator(".folder-preview").count()) === 0;

await page.locator(".favorite-tile").first().click();
await page.waitForTimeout(600);
results.favoriteAfterMoveOpened = await page.locator(".tree-page.is-active .tree-label").innerText().catch(() => "");
await page.locator(".pinned-row").first().click();
await page.waitForTimeout(500);
results.pinnedAfterMoveOpened = await page.locator(".tree-page.is-active .tree-label").innerText().catch(() => "");

// M3: manual sidebar ordering via drop line.
const rootOrderBefore = await page
  .locator(".sidebar .tree > .tree-row.tree-page .tree-label")
  .allInnerTexts();
const rootPageLast = page
  .locator(".sidebar .tree-row.tree-page", { hasText: "未命名 2" })
  .first();
const rootPageFirst = page
  .locator(".sidebar .tree-row.tree-page", { hasText: /^未命名$/ })
  .first();
await rootPageFirst.dragTo(rootPageLast, { targetPosition: { x: 80, y: 2 } });
await page.waitForTimeout(700);
const rootOrderAfter = await page
  .locator(".sidebar .tree > .tree-row.tree-page .tree-label")
  .allInnerTexts();
results.treeOrderBefore = rootOrderBefore;
results.treeOrderAfter = rootOrderAfter;

// M3: split panes (add, switch, drag-to-edge, resize, equalize, close, max 4).
await openTools();
await (await toolsItem("添加分屏")).click();
await page.waitForTimeout(600);
results.splitAfterAdd = await page.locator(".split-pane").count();
results.splitPreviewsAfterAdd = await page.locator(".pane-preview-card").count();
results.splitDividersAfterAdd = await page.locator(".split-divider").count();
const otherPageRow = page.locator(".sidebar .tree-row.tree-page", { hasText: "未命名" }).first();
if (await otherPageRow.count()) {
  await otherPageRow.click();
  await page.waitForTimeout(500);
}
results.splitPreviewTitleAfterSwitch = await page.locator(".pane-preview-card .pane-preview-title").first().innerText().catch(() => "");
await page.locator(".pane-preview-card").first().click();
await page.waitForTimeout(600);
results.splitActiveTitleAfterFocus = await page.locator(".split-pane.is-active .crumb-current").innerText().catch(() => "");
results.splitNewPreviewTitle = await page.locator(".pane-preview-card .pane-preview-title").first().innerText().catch(() => "");

const workspaceBox = await page.locator(".split-workspace").boundingBox();
if (workspaceBox) {
  await page
    .locator(".sidebar .tree-row.tree-page", { hasText: "从这里开始" })
    .first()
    .dragTo(page.locator(".split-workspace"), {
      targetPosition: { x: workspaceBox.width - 12, y: Math.min(240, workspaceBox.height / 2) },
    });
  await page.waitForTimeout(800);
}
results.splitAfterEdgeDrop = await page.locator(".split-pane").count();
results.splitActiveAfterEdgeDrop = await page.locator(".split-pane.is-active .crumb-current").innerText().catch(() => "");
await page.screenshot({ path: `${outDir}m3-split-panes.png` });

const paneWidthsBefore = await page.locator(".split-pane").evaluateAll((els) =>
  els.map((el) => el.getBoundingClientRect().width),
);
const dividerBox = await page.locator(".split-divider").first().boundingBox();
if (dividerBox) {
  const cx = dividerBox.x + dividerBox.width / 2;
  const cy = dividerBox.y + dividerBox.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 70, cy, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(350);
}
const paneWidthsAfter = await page.locator(".split-pane").evaluateAll((els) =>
  els.map((el) => el.getBoundingClientRect().width),
);
results.splitDragChanged = paneWidthsBefore.some(
  (width, index) => Math.abs(width - paneWidthsAfter[index]) > 8,
);
await page.locator(".split-divider").first().dblclick();
await page.waitForTimeout(350);
const paneWidthsEqual = await page.locator(".split-pane").evaluateAll((els) =>
  els.map((el) => el.getBoundingClientRect().width),
);
results.splitEqualized = Math.max(...paneWidthsEqual) - Math.min(...paneWidthsEqual) < 6;

await openTools();
await (await toolsItem("添加分屏")).click();
await page.waitForTimeout(500);
results.splitMaxFour = await page.locator(".split-pane").count();
await openTools();
results.splitAddDisabledAtFour = await (await toolsItem("添加分屏")).isDisabled();
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
results.splitStillFour = await page.locator(".split-pane").count();
await page.keyboard.press("Control+Shift+Digit2");
await page.waitForTimeout(500);
results.splitActiveIndex2 = await page.locator(".split-pane").evaluateAll((els) =>
  els.findIndex((el) => el.classList.contains("is-active")),
);
await openTools();
await (await toolsItem("关闭当前分屏")).click();
await page.waitForTimeout(500);
results.splitAfterClose = await page.locator(".split-pane").count();

// M3: shortcuts cheatsheet.
await page.keyboard.press("Meta+/");
await page.waitForSelector(".shortcuts-modal", { timeout: 2000 });
results.shortcutsGroups = await page.locator(".shortcuts-modal .shortcuts-group").count();
results.shortcutsHasSplit = (await page.locator(".shortcuts-modal").innerText()).includes("添加分屏");
await page.screenshot({ path: `${outDir}m3-shortcuts.png` });
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
results.shortcutsClosed = (await page.locator(".shortcuts-modal").count()) === 0;

// M3: KaTeX formulas and footnotes with Markdown round-trip.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("/formula");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".modal-input", { timeout: 2000 });
await page.locator(".modal-input").fill("E = mc^2");
await page.keyboard.press("Enter");
await page.waitForSelector(".modal-input", { state: "detached", timeout: 2000 });
await page.waitForSelector(".split-pane.is-active .tome-math.is-block .katex-display", { timeout: 2500 });
await page.waitForSelector(".split-pane.is-active .tome-prose.ProseMirror-focused", { timeout: 2000 });
results.mathBlockCount = await page.locator(".split-pane.is-active .tome-math.is-block").count();
await page.keyboard.press("End");
await page.keyboard.press("Enter");
await page.keyboard.type("/inline");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".modal-input", { timeout: 2000 });
await page.locator(".modal-input").fill("a^2 + b^2 = c^2");
await page.keyboard.press("Enter");
await page.waitForSelector(".modal-input", { state: "detached", timeout: 2000 });
await page.waitForSelector(".split-pane.is-active .tome-math.is-inline .katex", { timeout: 2500 });
await page.waitForSelector(".split-pane.is-active .tome-prose.ProseMirror-focused", { timeout: 2000 });
results.mathInlineCount = await page.locator(".split-pane.is-active .tome-math.is-inline").count();
await page.waitForTimeout(300);
await page.keyboard.press("End");
await page.keyboard.press("Enter");
await page.keyboard.type("/footnote");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".modal-input", { timeout: 2000 });
await page.locator(".modal-input").fill("这是一个脚注");
await page.keyboard.press("Enter");
await page.waitForSelector(".split-pane.is-active .tome-footnote-def", { timeout: 2500 });
results.footnoteRefCount = await page.locator(".split-pane.is-active .tome-footnote-ref").count();
results.footnoteDefText = await page.locator(".split-pane.is-active .tome-footnote-def").innerText();
await page.screenshot({ path: `${outDir}m3-math-footnotes.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
const mathSource = await page.locator(".source-editor .cm-content").innerText();
results.mathMarkdown = {
  block: mathSource.includes("E = mc^2") && mathSource.includes("$$"),
  inline: mathSource.includes("a^2 + b^2 = c^2") && mathSource.includes("$a^2"),
  footnote: mathSource.includes("[^1]") && mathSource.includes("这是一个脚注"),
};
await page.keyboard.press("Meta+Shift+M");
await page.waitForTimeout(500);
results.mathAfterRoundTrip = {
  block: await page.locator(".split-pane.is-active .tome-math.is-block").count(),
  inline: await page.locator(".split-pane.is-active .tome-math.is-inline").count(),
  footnote: await page.locator(".split-pane.is-active .tome-footnote-def").count(),
};

// M3: two-column layout with nested editors and Markdown round-trip.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("/columns");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".split-pane.is-active .tome-columns", { timeout: 2500 });
results.columnsCount = await page.locator(".split-pane.is-active .tome-column").count();
await page.locator('.split-pane.is-active .tome-column[data-column="left"] .nested-prose').click();
await page.keyboard.type("左栏内容");
await page.locator('.split-pane.is-active .tome-column[data-column="right"] .nested-prose').click();
await page.keyboard.type("右栏内容");
await page.waitForTimeout(500);
await page.screenshot({ path: `${outDir}m3-columns.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
await page.waitForTimeout(150);
const columnSource = await page.locator(".source-editor .cm-content").innerText();
results.columnsMarkdown =
  columnSource.includes('<div class="tome-columns">') &&
  columnSource.includes("左栏内容") &&
  columnSource.includes("右栏内容");
await page.keyboard.press("Meta+Shift+M");
await page.waitForTimeout(500);
results.columnsAfterRoundTrip = await page.locator(".split-pane.is-active .tome-columns").count();
results.columnsLeftText = await page
  .locator('.split-pane.is-active .tome-column[data-column="left"] .nested-prose')
  .innerText()
  .catch(() => "");
results.columnsRightText = await page
  .locator('.split-pane.is-active .tome-column[data-column="right"] .nested-prose')
  .innerText()
  .catch(() => "");

// M3: collapsible details block with nested editor and Markdown round-trip.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("/details");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".split-pane.is-active .tome-details-block", { timeout: 2500 });
results.detailsDefaultSummary = await page
  .locator(".split-pane.is-active .details-summary-input")
  .inputValue();
await page.locator(".split-pane.is-active .details-summary-input").fill("更多说明");
await page.keyboard.press("Enter");
await page.waitForTimeout(200);
await page.locator(".split-pane.is-active .details-toggle").click();
await page.waitForSelector(".split-pane.is-active .tome-details-content .nested-prose", {
  timeout: 2000,
});
await page.locator(".split-pane.is-active .tome-details-content .nested-prose").click();
await page.keyboard.type("隐藏内容");
await page.waitForTimeout(500);
await page.screenshot({ path: `${outDir}m3-details.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
await page.waitForTimeout(150);
const detailSource = await page.locator(".source-editor .cm-content").innerText();
results.detailsMarkdown =
  detailSource.includes("<details>") &&
  detailSource.includes("<summary>更多说明</summary>") &&
  detailSource.includes("隐藏内容");
await page.keyboard.press("Meta+Shift+M");
await page.waitForTimeout(500);
results.detailsBlocksAfterRoundTrip = await page
  .locator(".split-pane.is-active .tome-details-block")
  .count();
results.detailsSummaryAfterRoundTrip = await page
  .locator(".split-pane.is-active .details-summary-input")
  .inputValue();
let detailsContentAfter = await page
  .locator(".split-pane.is-active .tome-details-content .nested-prose")
  .innerText()
  .catch(() => "");
if (!detailsContentAfter.includes("隐藏内容")) {
  await page.locator(".split-pane.is-active .details-toggle").click();
  await page.waitForTimeout(600);
  detailsContentAfter = await page
    .locator(".split-pane.is-active .tome-details-content .nested-prose")
    .innerText()
    .catch(() => "");
}
results.detailsContentAfterRoundTrip = detailsContentAfter;

// M3: block drag reorder via block handle grip.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("第二段");
await page.waitForTimeout(300);
await page.locator(".split-pane.is-active .tome-prose h1").first().hover();
await page.waitForSelector(".split-pane.is-active .block-handle-btn[title^=\"拖动重排\"]", {
  timeout: 2000,
});
const grip = page.locator('.split-pane.is-active .block-handle-btn[title^="拖动重排"]').first();
const targetParagraph = page.locator(".split-pane.is-active .tome-prose > p", { hasText: "第二段" }).first();
const targetBox = await targetParagraph.boundingBox();
const targetY = targetBox ? Math.max(2, targetBox.height - 2) : 10;
const orderBefore = await page
  .locator(".split-pane.is-active .tome-prose > *")
  .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? "").filter(Boolean));
await grip.dragTo(targetParagraph, { targetPosition: { x: 80, y: targetY } });
await page.waitForTimeout(500);
const orderAfter = await page
  .locator(".split-pane.is-active .tome-prose > *")
  .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? "").filter(Boolean));
results.blockDragOrderBefore = orderBefore;
results.blockDragOrderAfter = orderAfter;
await page.screenshot({ path: `${outDir}m3-block-drag.png` });

// M3: page error state from a stale favorite and keyboard tree navigation.
const activeTreeRow = page.locator(".sidebar .tree-row.tree-page.is-active").first();
await activeTreeRow.click({ button: "right" });
await page.waitForSelector(".glass-menu", { timeout: 2000 });
await page.locator(".glass-menu-item", { hasText: /^收藏$/ }).click();
await page.waitForTimeout(200);
await page.locator(".sidebar .tree-row.tree-page.is-active").first().click({ button: "right" });
await page.waitForSelector(".glass-menu", { timeout: 2000 });
await page.locator(".glass-menu-item", { hasText: /^移到最近删除$/ }).click();
await page.waitForSelector(".modal-card .btn-danger", { timeout: 2000 });
await page.locator(".modal-card .btn-danger").click();
await page.waitForTimeout(700);
await page.locator(".favorite-tile").first().click();
await page.waitForSelector(".error-state", { timeout: 2500 });
results.errorStateText = await page.locator(".error-state").innerText();
await page.screenshot({ path: `${outDir}m3-error-state.png` });
await page.locator(".error-state button", { hasText: "刷新文件树" }).click();
await page.waitForTimeout(300);
results.errorStateCleared = (await page.locator(".error-state").count()) === 0;
const kbPage = page.locator(".sidebar .tree-row.tree-page", { hasText: "从这里开始" }).first();
await kbPage.focus();
await page.keyboard.press("Enter");
await page.waitForTimeout(600);
results.treeKeyboardOpened = await page
  .locator(".sidebar .tree-row.tree-page.is-active .tree-label")
  .innerText()
  .catch(() => "");

// M4.1: global find/replace across pages and history diff UI.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("全局旧词 第一篇");
await page.waitForTimeout(900);
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("全局旧词 第二篇");
await page.waitForTimeout(900);
await page.keyboard.press("Meta+Shift+R");
await page.waitForSelector(".m4-replace-modal", { timeout: 2000 });
await page.locator(".m4-replace-modal .m4-field input").nth(0).fill("全局旧词");
await page.locator(".m4-replace-modal .m4-field input").nth(1).fill("统一新词");
await page.waitForSelector(".m4-match-item", { timeout: 2500 });
results.globalReplaceMatches = await page.locator(".m4-match-item").count();
results.globalReplaceSummary = await page.locator(".m4-result-summary").innerText();
await page.screenshot({ path: `${outDir}m4-global-replace.png` });
await page.locator(".m4-replace-modal .m4-dialog-actions .btn-primary").click();
await page.waitForSelector(".m4-outcome", { timeout: 2500 });
results.globalReplaceOutcome = await page.locator(".m4-outcome").innerText();
await page.locator(".m4-replace-modal .m4-dialog-actions .btn-ghost").click();
await page.waitForTimeout(500);
results.globalReplaceCurrent = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();

await openTools();
await (await toolsItem("版本历史")).click();
await page.waitForSelector(".history-modal .history-item", { timeout: 2500 });
await page.waitForSelector(".history-preview-meta", { timeout: 2500 });
await page.locator(".history-diff-toggle").click();
await page.waitForSelector(".history-diff-line", { timeout: 2500 });
results.historyDiffLines = await page.locator(".history-diff-line").count();
results.historyDiffChanged = await page
  .locator(".history-diff-line.is-delete, .history-diff-line.is-insert")
  .count();
results.historyDiffText = await page.locator(".history-diff").innerText();
await page.screenshot({ path: `${outDir}m4-history-diff.png` });
await page.locator(".history-modal button[title='关闭']").first().click();
await page.waitForTimeout(300);
results.historyDiffClosed = (await page.locator(".history-modal").count()) === 0;

// M4.1: custom shortcuts capture, conflict validation, reset, and style.json hot reload.
await page.keyboard.press("Meta+Comma");
await page.waitForSelector(".settings-modal", { timeout: 2500 });
const paletteShortcutRow = page.locator(".shortcut-editor-row", { hasText: "命令栏" }).first();
await paletteShortcutRow.scrollIntoViewIfNeeded();
await paletteShortcutRow.locator("button", { hasText: "修改" }).click();
await page.keyboard.press("Meta+Alt+K");
await page.waitForTimeout(150);
results.shortcutCustomized = await paletteShortcutRow
  .locator(".shortcut-editor-keys")
  .innerText();
const saveShortcutRow = page.locator(".shortcut-editor-row", { hasText: "立即保存" }).first();
await saveShortcutRow.scrollIntoViewIfNeeded();
await saveShortcutRow.locator("button", { hasText: "修改" }).click();
await page.keyboard.press("Meta+N");
await page.waitForTimeout(150);
results.shortcutConflict = await page
  .locator(".settings-shortcut-error")
  .innerText()
  .catch(() => "");
await saveShortcutRow.locator("button", { hasText: "取消" }).click();
await page.screenshot({ path: `${outDir}m4-settings-shortcuts.png` });
await page.locator(".settings-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(200);
await page.keyboard.press("Meta+Alt+K");
await page.waitForSelector(".palette", { timeout: 2500 });
results.customShortcutOpenedPalette = (await page.locator(".palette").count()) === 1;
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
await page.keyboard.press("Meta+Comma");
await page.waitForSelector(".settings-modal", { timeout: 2500 });
await paletteShortcutRow.scrollIntoViewIfNeeded();
await paletteShortcutRow.locator("button", { hasText: "重置" }).click();
await page.waitForTimeout(150);
results.shortcutReset = await paletteShortcutRow.locator(".shortcut-editor-keys").innerText();
await page.locator(".settings-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(200);

await page.evaluate(async () => {
  const mod = await import("/src/lib/ipc.ts");
  mod.mockSetStyle({
    accent: "#3366cc",
    fontSize: 19,
    lineHeight: 1.8,
    fontFamily: "Georgia, serif",
    paper: "sage",
    vars: { "--tome-radius": "12px" },
  });
});
await page.waitForTimeout(200);
results.styleOverrideApplied = await page.evaluate(() => ({
  exists: Boolean(document.getElementById("tome-style-overrides")),
  text: document.getElementById("tome-style-overrides")?.textContent ?? "",
  paper: document.documentElement.dataset.paper ?? "",
}));
await page.screenshot({ path: `${outDir}m4-style-hot-reload.png` });
await page.evaluate(async () => {
  const mod = await import("/src/lib/ipc.ts");
  mod.mockSetStyle(null);
});
await page.waitForTimeout(200);
results.styleOverrideCleared = await page.evaluate(() => ({
  absent: !document.getElementById("tome-style-overrides"),
  paper: document.documentElement.dataset.paper ?? "",
}));

// M4.1: Mermaid block rendering and Markdown round-trip.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("/mermaid");
await page.waitForSelector(".slash-menu", { timeout: 2000 });
await page.keyboard.press("Enter");
await page.waitForSelector(".tome-code-block .code-lang-select", { timeout: 2500 });
results.mermaidLanguage = await page.locator(".tome-code-block .code-lang-select").getAttribute("data-value");
await page.locator(".tome-code-block .code-mermaid-btn").click();
await page.waitForTimeout(150);
await page.locator(".tome-code-block .code-block-content").click();
await page.keyboard.type("graph TD");
await page.keyboard.press("Enter");
await page.keyboard.type("A[开始] --> B[结束]");
await page.waitForTimeout(250);
await page.locator(".tome-code-block .code-mermaid-btn").click();
await page.waitForSelector(".tome-code-block .mermaid-diagram svg", { timeout: 8000 });
results.mermaidSvgCount = await page.locator(".tome-code-block .mermaid-diagram svg").count();
results.mermaidText = await page.locator(".tome-code-block .mermaid-diagram").innerText();
await page.screenshot({ path: `${outDir}m4-mermaid.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
const mermaidSource = await page.locator(".source-editor .cm-content").innerText();
results.mermaidMarkdown =
  mermaidSource.includes("mermaid") &&
  mermaidSource.includes("graph TD") &&
  mermaidSource.includes("A[开始]");
await page.keyboard.press("Meta+Shift+M");
await page.waitForTimeout(500);
await page.waitForSelector(".tome-code-block .mermaid-diagram svg", { timeout: 8000 });
results.mermaidAfterRoundTrip = await page.locator(".tome-code-block .mermaid-diagram svg").count();

// M4.1: templates (save current page, create from template) and today note.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("模板正文标记");
await page.waitForTimeout(850);
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2500 });
await page.locator(".palette-input-row input").fill("模板");
await page.waitForTimeout(200);
await page.locator(".palette-item", { hasText: "模板：" }).first().click();
await page.waitForSelector(".m4-templates-modal", { timeout: 2500 });
await page.waitForSelector(".m4-template-item", { timeout: 2000 });
results.templateSeedCount = await page.locator(".m4-template-item").count();
await page.locator(".m4-template-name-input").fill("测试模板");
await page.locator(".m4-templates-modal .m4-template-save button").click();
await page.waitForSelector('.m4-template-item:has-text("测试模板")', { timeout: 2500 });
results.templateSaved = await page.locator(".m4-template-item", { hasText: "测试模板" }).count();
await page.locator(".m4-template-item", { hasText: "测试模板" }).click();
await page.screenshot({ path: `${outDir}m4-templates.png` });
await page.locator(".m4-templates-modal .btn-primary").click();
await page.waitForSelector(".m4-templates-modal", { state: "detached", timeout: 3000 });
await page.waitForTimeout(600);
results.templateCreatedContent = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText()
  .catch(() => "");
await page.keyboard.press("Meta+Alt+T");
await page
  .waitForFunction(
    () =>
      /^\d{4}-\d{2}-\d{2}$/.test(
        document.querySelector(".sidebar .tree-row.tree-page.is-active .tree-label")
          ?.textContent ?? "",
      ),
    null,
    { timeout: 4000 },
  )
  .catch(() => {});
results.todayNoteLabel = await page
  .locator(".sidebar .tree-row.tree-page.is-active .tree-label")
  .innerText()
  .catch(() => "");
results.todayNoteContent = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText()
  .catch(() => "");
results.todayNoteFolder = await page
  .locator(".sidebar .tree-row.tree-folder .tree-label", { hasText: "日记" })
  .count();
await page.screenshot({ path: `${outDir}m4-today-note.png` });

// M4.1: hand-drawn annotation styles, selection toolbar, edit bar and Markdown round-trip.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("手绘标注测试文本");
await page.waitForTimeout(200);
for (let i = 0; i < 4; i += 1) await page.keyboard.press("Shift+ArrowLeft");
await page.waitForSelector(".bubble-toolbar", { timeout: 2000 });
results.bubbleTooltips = await page.locator(".bubble-btn[data-tip]").count();
await page.locator('.bubble-toolbar button[title="手绘标注"]').click();
await page.waitForSelector(".annotation-style-panel", { timeout: 2000 });
results.annotationStyles = await page.locator(".annotation-style-btn").count();
await page.locator('.annotation-style-btn[title="黄色荧光"]').click();
results.annotationInkAnimated = await page
  .waitForSelector(".split-pane.is-active .tome-prose .is-ink-anim", { timeout: 700 })
  .then(() => true)
  .catch(() => false);
await page.waitForTimeout(250);
results.annotationYellow = await page
  .locator(".split-pane.is-active .tome-prose .tome-annotation.annotation-yellow")
  .count();
await page.waitForSelector(".annotation-edit-bar", { timeout: 2000 });
await page.locator('.annotation-mini-btn[aria-label="蓝色荧光"]').click();
await page.waitForTimeout(200);
results.annotationBlue = await page
  .locator(".split-pane.is-active .tome-prose .tome-annotation.annotation-blue")
  .count();
await page.locator(".annotation-note-input").fill("重点");
await page.keyboard.press("Enter");
await page.waitForTimeout(250);
results.annotationNote = await page
  .locator(".split-pane.is-active .tome-prose .tome-annotation.annotation-blue")
  .first()
  .getAttribute("title")
  .catch(() => "");
await page.screenshot({ path: `${outDir}m4-annotations.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
const annotationSource = await page.locator(".source-editor .cm-content").innerText();
results.annotationMarkdown =
  annotationSource.includes('data-annotation-style="blue"') &&
  annotationSource.includes("手绘标注");
await page.keyboard.press("Meta+Shift+M");
await page.waitForTimeout(500);
results.annotationRoundTrip = await page
  .locator(".split-pane.is-active .tome-prose .tome-annotation.annotation-blue")
  .count();

// M4.1: minimap toggle in settings, rendering blocks and jump click.
await page.keyboard.press("Meta+Comma");
await page.waitForSelector(".settings-modal", { timeout: 2500 });
const minimapRow = page
  .locator(".settings-modal .settings-row", { hasText: "文档小地图" })
  .first();
await minimapRow.scrollIntoViewIfNeeded();
await minimapRow.locator("button").click();
await page.waitForTimeout(150);
await page.locator(".settings-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(300);
results.minimapVisible = await page.locator(".editor-minimap").count();
results.minimapBlocks = await page.locator(".editor-minimap .minimap-block").count();
if (results.minimapBlocks > 0) {
  await page.locator(".editor-minimap .minimap-block").first().click();
  await page.waitForTimeout(200);
}
await page.screenshot({ path: `${outDir}m4-minimap.png` });

// M4.1: i18n (zh-CN / zh-TW / en) language switching across settings and sidebar.
await page.keyboard.press("Meta+Comma");
await page.waitForSelector(".settings-modal", { timeout: 2500 });
const languageRow = page.locator('.settings-modal [data-settings-row="language"]');
await languageRow.scrollIntoViewIfNeeded();
await languageRow.locator("button", { hasText: "English" }).click();
await page.waitForTimeout(250);
results.langSettingsTitleEn = await page
  .locator(".settings-modal .m3-modal-title h3")
  .innerText();
results.langSidebarSearchEn = await page.locator(".sidebar .palette-hint span").innerText();
results.langTypographyEn = await page
  .locator(".settings-modal .settings-section h4")
  .first()
  .innerText();
await page.screenshot({ path: `${outDir}m4-i18n-en.png` });
await languageRow.locator("button", { hasText: "Traditional Chinese" }).click();
await page.waitForTimeout(250);
results.langSettingsTitleTw = await page
  .locator(".settings-modal .m3-modal-title h3")
  .innerText();
results.langSidebarNewPageTw = await page
  .locator(".sidebar .tree-add span")
  .first()
  .innerText();
await languageRow.locator("button", { hasText: /簡體中文|简体中文/ }).click();
await page.waitForTimeout(250);
results.langRestored = await page
  .locator(".settings-modal .m3-modal-title h3")
  .innerText();
await page.locator(".settings-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(200);

// M4.2: AI writing from selection toolbar (streaming, replace + undo, insert below)
// and from the command palette.
await page.locator('.space-actions button[title^="新建页面"]').click();
await page.waitForTimeout(500);
await page.locator(".split-pane.is-active .tome-prose").first().click();
await page.keyboard.press("Meta+ArrowDown");
await page.keyboard.press("Enter");
await page.keyboard.type("这是需要改写的原始句子");
await page.waitForTimeout(200);
for (let i = 0; i < 5; i += 1) await page.keyboard.press("Shift+ArrowLeft");
await page.waitForSelector(".bubble-toolbar", { timeout: 2000 });
await page.locator('.bubble-toolbar button[title="AI 写作"]').click();
await page.waitForSelector(".ai-write-menu", { timeout: 2000 });
results.aiWriteMenuActions = await page.locator(".ai-write-menu-item").count();
if (await page.locator(".ai-write-result").count()) throw Error("Unexpected empty preview");
await page.locator(".ai-write-menu-item", { hasText: "翻译" }).click();
await page.locator("#write-field").fill("日本語");
await page.keyboard.press("Enter");
await page.waitForSelector(".ai-write-result.is-done", { timeout: 3000 });
if (!(await page.locator(".ai-write-result").innerText()).includes("日本語")) throw Error("Target ignored");
await page.getByRole("button", { name: "返回写作动作" }).click();
await page.locator(".ai-write-menu-item", { hasText: "自定义" }).click();
if (await page.locator(".ai-write-generate").isEnabled()) throw Error("Empty prompt enabled");
await page.locator("#write-field").fill("用一句话概括");
await page.keyboard.press("Enter");
await page.waitForSelector(".ai-write-result.is-done", { timeout: 3000 });
await page.getByRole("button", { name: "返回写作动作" }).click();
await page.locator(".ai-write-menu-item", { hasText: "改写" }).click();
await page.waitForSelector(".ai-write-modal", { timeout: 2000 });
results.aiWriteSelection = await page.locator(".ai-write-selection").textContent();
await page.waitForSelector(".ai-write-result.is-done", { timeout: 3000 });
results.aiWriteResult = await page.locator(".ai-write-result").innerText();
await page.screenshot({ path: `${outDir}m4-ai-write.png` });
await page.locator(".ai-write-replace").click();
await page.waitForFunction(() => !CSS.highlights || CSS.highlights.has("zheye-applied"));
await page.waitForSelector(".ai-write-modal", { state: "detached", timeout: 2000 });
await page.waitForTimeout(300);
results.aiWriteReplaced = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();
await page.keyboard.press("Meta+Z");
await page.waitForTimeout(300);
results.aiWriteUndone = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();
await page.locator(".split-pane.is-active .tome-prose").first().focus();
await page.keyboard.press("Meta+ArrowDown");
for (let i = 0; i < 4; i += 1) await page.keyboard.press("Shift+ArrowLeft");
await page.waitForSelector(".bubble-toolbar", { timeout: 2000 });
await page.locator('.bubble-toolbar button[title="AI 写作"]').click();
await page.waitForSelector(".ai-write-menu", { timeout: 2000 });
await page.locator(".ai-write-menu-item", { hasText: "续写" }).click();
await page.waitForSelector(".ai-write-modal", { timeout: 2000 });
await page.waitForSelector(".ai-write-result.is-done", { timeout: 3000 });
await page.locator(".ai-write-insert").click();
await page.waitForSelector(".ai-write-modal", { state: "detached", timeout: 2000 });
await page.waitForTimeout(300);
results.aiWriteInserted = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();

await page.locator(".split-pane.is-active .tome-prose").first().focus();
await page.keyboard.press("Meta+ArrowDown");
for (let i = 0; i < 4; i += 1) await page.keyboard.press("Shift+ArrowLeft");
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2500 });
await page.locator(".palette-input-row input").fill("AI 写作");
await page.waitForTimeout(200);
await page.locator(".palette-item", { hasText: "AI 写作" }).first().click();
await page.waitForSelector(".ai-write-modal", { timeout: 2500 });
results.aiWriteFromPalette = await page.locator(".ai-write-selection").textContent();
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// M4.2: save an AI answer as a page.
if ((await page.locator(".ai-panel").count()) === 0) {
  await page.keyboard.press("Meta+J");
}
await page.waitForSelector(".ai-panel", { timeout: 2500 });
await page.waitForSelector(".ai-save-page-btn", { timeout: 2500 });
await page.locator(".ai-save-page-btn").first().click();
await page
  .waitForFunction(
    () =>
      document
        .querySelector(".sidebar .tree-row.tree-page.is-active .tree-label")
        ?.textContent?.includes("AI 回答"),
    null,
    { timeout: 3000 },
  )
  .catch(() => {});
results.aiSavedPageLabel = await page
  .locator(".sidebar .tree-row.tree-page.is-active .tree-label")
  .innerText()
  .catch(() => "");
results.aiSavedPageContent = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText()
  .catch(() => "");
await page.screenshot({ path: `${outDir}m4-ai-save-answer.png` });

// M4.2: agent IPC frontend bridge applies an open-page write as one undoable
// editor transaction and rejects stale expectedHash writes.
results.agentBeforeWrite = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();
await page.evaluate(async () => {
  const agent = await import("/src/lib/agentBridge.ts");
  const store = await import("/src/store/app.ts");
  const path = store.useAppStore.getState().page?.path;
  await agent.handleAgentRequest({
    requestId: "smoke-agent-write",
    method: "writePage",
    params: {
      spaceId: "sp_mock",
      path,
      content: "# AI 回答\n\n来自 Agent 的写入\n\n新段落\n",
      mode: "overwrite",
    },
  });
});
await page.waitForTimeout(500);
results.agentApplied = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();
await page.locator(".split-pane.is-active .tome-prose").first().focus();
await page.keyboard.press("Meta+Z");
await page.waitForTimeout(400);
results.agentUndone = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();
await page.evaluate(async () => {
  const agent = await import("/src/lib/agentBridge.ts");
  const store = await import("/src/store/app.ts");
  const path = store.useAppStore.getState().page?.path;
  await agent.handleAgentRequest({
    requestId: "smoke-agent-conflict",
    method: "writePage",
    params: {
      spaceId: "sp_mock",
      path,
      content: "冲突写入不应出现",
      mode: "overwrite",
      expectedHash: "deadbeef",
    },
  });
});
await page.waitForTimeout(300);
results.agentConflictText = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();

// M4.3: knowledge cards — library tab, create, cover crop, embed, reference check.
const aiToggle = page.locator('.doc-toolbar button[title^="问这个空间"]');
if (await aiToggle.evaluate((el) => el.classList.contains("is-active")).catch(() => false)) {
  await aiToggle.click();
  await page.waitForTimeout(200);
}
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("资料库");
await page.locator(".palette-item.is-active", { hasText: "打开资料库" }).waitFor();
await page.keyboard.press("Enter");
await page.waitForSelector(".library-modal", { timeout: 3000 });
await page.locator(".m3-tab", { hasText: "卡片" }).click();
await page.waitForSelector(".library-cards", { timeout: 2000 });
results.cardLibraryTab = await page.locator(".library-cards").isVisible();
await page.locator(".library-cards-toolbar .btn-primary").click();
await page.waitForSelector(".modal-input", { timeout: 2000 });
await page.locator(".modal-input").fill("测试卡片");
await page.keyboard.press("Enter");
await page.waitForFunction(
  () => document.querySelector(".doc-toolbar .crumb-current")?.textContent?.includes("测试卡片"),
  { timeout: 5000 },
);
await page.waitForTimeout(400);
results.cardCreatedTitle = await page
  .locator(".split-pane.is-active .tome-prose")
  .innerText();
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
await page
  .locator(".split-pane.is-active .source-editor .cm-content")
  .click({ position: { x: 28, y: 14 } });
await page.keyboard.press("Meta+A");
await page.keyboard.insertText(
  "---\ncard: true\ncover: ../assets/demo.svg\ncover-fit: cover\ncover-x: 50\ncover-y: 50\n---\n# 测试卡片\n\n卡片正文：用于嵌入测试。\n\n## 验证步骤\n\n核对卡片内容。\n",
);
await page.waitForTimeout(300);
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".page-decor.is-card .page-cover img", { timeout: 3000 });
await page.waitForTimeout(900);
const coverBox = await page.locator(".page-decor.is-card .page-cover").boundingBox();
if (coverBox) {
  await page.mouse.move(coverBox.x + coverBox.width / 2, coverBox.y + coverBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(coverBox.x + coverBox.width / 2 + 36, coverBox.y + coverBox.height / 2 + 12, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}
results.cardCoverPosition = await page
  .locator(".page-decor.is-card .page-cover img")
  .evaluate((element) => element.style.objectPosition);
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".split-pane.is-active .source-editor .cm-content", { timeout: 2000 });
results.cardCoverFrontmatter =
  (await page.locator(".split-pane.is-active .source-editor .cm-content").innerText()).match(
    /cover-x:[^\n]*/,
  )?.[0] ?? "";
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".page-decor.is-card .page-cover img", { timeout: 3000 });
await page.waitForTimeout(300);
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("资料库");
await page.locator(".palette-item.is-active", { hasText: "打开资料库" }).waitFor();
await page.keyboard.press("Enter");
await page.waitForSelector(".library-modal", { timeout: 3000 });
await page.locator(".m3-tab", { hasText: "卡片" }).click();
await page.waitForSelector(".card-tile", { timeout: 3000 });
results.cardTiles = await page.locator(".card-tile").count();
results.cardTileText = await page.locator(".card-tile").first().innerText();
await page.screenshot({ path: `${outDir}m4-cards-library.png` });
await page.locator(".library-modal .m3-modal-head .icon-btn").click();
await page.waitForTimeout(200);

// Create a page with a pair card embed through source mode.
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("新建页面");
await page.locator(".palette-item.is-active", { hasText: "新建页面" }).waitFor();
await page.keyboard.press("Enter");
await page.waitForFunction(
  () => document.querySelector(".tree-page.is-active .tree-label")?.textContent?.startsWith("未命名"),
  null, { timeout: 4000 },
);
await page.waitForTimeout(400);
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".source-editor .cm-content", { timeout: 2000 });
await page
  .locator(".split-pane.is-active .source-editor .cm-content")
  .click({ position: { x: 28, y: 14 } });
await page.keyboard.press("Meta+A");
await page.keyboard.insertText(
  "# 卡片嵌入测试\n\n[测试卡片](卡片/测试卡片.md?pair=1)\n",
);
await page.waitForTimeout(300);
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".tome-card-embed", { timeout: 3000 });
await page.waitForTimeout(900);
results.cardEmbedCount = await page.locator(".tome-card-embed").count();
results.cardEmbedPair = await page.locator(".tome-card-embed.is-pair").count();
results.cardEmbedTitle = await page.locator(".card-embed-title").first().innerText();
results.cardEmbedExcerpt = await page.locator(".card-embed-excerpt").first().innerText();
await page.screenshot({ path: `${outDir}m4-card-embed.png` });
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".split-pane.is-active .source-editor .cm-content", { timeout: 2000 });
results.cardEmbedMarkdown = await page
  .locator(".split-pane.is-active .source-editor .cm-content")
  .innerText();
await page.keyboard.press("Meta+Shift+M");
await page.waitForSelector(".tome-card-embed", { timeout: 3000 });
await page.waitForTimeout(300);
await page.locator(".card-embed-btn", { hasText: "打开" }).first().click();
await page.waitForFunction(
  () => document.querySelector(".doc-toolbar .crumb-current")?.textContent?.includes("测试卡片"),
  { timeout: 3000 },
);
await page.waitForTimeout(300);
await openTools();
await (await toolsItem("移动到最近删除")).click();
await page.waitForSelector(".modal-actions .btn-danger", { timeout: 2000 });
results.cardDeleteWarning = await page.locator(".modal-card").innerText();
await page.screenshot({ path: `${outDir}m4-card-reference-check.png` });
await page.locator(".modal-actions .btn-ghost").click();
await page.waitForTimeout(200);

// Document mind map — the editor stays usable beside the live map.
await page.waitForTimeout(300);
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("思维导图");
await page.waitForTimeout(300);
await page.keyboard.press("Enter");
const mindmap = page.locator(".mindmap-panel");
await mindmap.locator(".mindmap-node").nth(3).waitFor({ timeout: 3000 });
await page.waitForFunction(() => {
  const panel = document.querySelector(".mindmap-panel");
  const editor = document.querySelector("#editor-scroll");
  if (!panel || !editor || !editor.clientWidth || !editor.clientHeight) return false;
  const pane = editor.closest(".content-card");
  const map = panel.getBoundingClientRect();
  const doc = editor.getBoundingClientRect();
  // The split-pane tests leave three columns open. Check the stack in a narrow
  // pane, and side-by-side positioning when the document has enough room.
  return map.right <= innerWidth + 1 && map.bottom <= innerHeight + 1 &&
    (pane.clientWidth < 580 ? doc.bottom <= map.top + 1 : doc.right <= map.left + 1);
}, null, { timeout: 3000 });
results.mindmapNodes = await page.locator(".mindmap-node").count();
results.mindmapSingle = await page.locator(".mindmap-panel.is-single").count();
await page.locator("#editor-scroll .tome-prose p", { hasText: "卡片正文" }).click();
await page.locator("#editor-scroll .tome-prose p", { hasText: "卡片正文" }).evaluate((el) => {
  // macOS End scrolls the viewport. Place the caret after the final inline node.
  window.getSelection().collapse(el, el.childNodes.length);
});
await page.keyboard.press("Enter");
await page.keyboard.insertText("导图同步检查");
await page.locator("#editor-scroll .tome-prose p", { hasText: /^导图同步检查$/ }).waitFor({ timeout: 3000 });
await mindmap.locator(".mindmap-node.kind-paragraph", { hasText: "导图同步检查" }).waitFor({ timeout: 3000 });
const zoomPercent = async () => parseInt(await mindmap.locator(".mindmap-zoom-value").innerText(), 10);
const initialZoom = await zoomPercent();
await mindmap.locator(".mindmap-zoom-in").click();
const zoomed = await zoomPercent();
await mindmap.locator(".mindmap-zoom-out").click();
results.mindmapZoom = zoomed > initialZoom && (await zoomPercent()) < zoomed;
await mindmap.locator(".mindmap-fit").click();
await mindmap.locator('.mindmap-mode-btn[aria-label="双侧布局"]').click();
results.mindmapBoth = await page.locator(".mindmap-panel.is-both").count();
await mindmap.locator(".mindmap-node.kind-paragraph", { hasText: "卡片正文" }).click();
await page.waitForFunction(() => document.getAnimations().some((animation) =>
  animation.id === "mindmap-target" && animation.effect?.target?.textContent?.includes("卡片正文"),
), null, { timeout: 2000 });
results.mindmapPreview = await page.locator(".mindmap-preview-text").innerText();
const headingNode = page.locator(".mindmap-node.kind-heading").first();
const headingId = await headingNode.getAttribute("data-mindmap-id");
await headingNode.click();
await page.keyboard.press("Enter");
await page.waitForTimeout(150);
results.mindmapCollapsed = await page.locator(".mindmap-node.is-collapsed").count();
await page.keyboard.press("ArrowDown");
await page.waitForTimeout(100);
results.mindmapSelectedAfterKey = await page
  .locator(".mindmap-node.is-selected")
  .getAttribute("data-mindmap-id");
results.mindmapHeadingId = headingId;
await page.screenshot({ path: `${outDir}m4-mindmap.png` });
await page.keyboard.press("Escape");
await mindmap.waitFor({ state: "detached", timeout: 3000 });
results.mindmapClosed = (await mindmap.count()) === 0;

// M4.4: .db.md database — properties, rows, formulas, import/export and 9 views.
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("新建数据库");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".db-view .db-table", { timeout: 5000 });
await page.waitForTimeout(400);
results.dbInitialBadge = await page.locator(".db-badge").first().innerText();
await page.locator(".db-actions .btn", { hasText: "属性" }).first().click();
await page.waitForSelector(".db-prop-panel", { timeout: 2000 });
const selectCustom = async (trigger, value) => {
  await trigger.click();
  await page.locator(".ui-select-menu").waitFor({ timeout: 2000 });
  await page.locator(`.ui-select-menu .ui-select-option[data-value="${value}"]`).click();
  await page.locator(".ui-select-menu").waitFor({ state: "detached", timeout: 2000 });
};
const addProperty = async (name, type, extra) => {
  await page.locator(".db-prop-draft label").first().locator("input").fill(name);
  await selectCustom(page.locator(".db-prop-draft .ui-select-trigger").first(), type);
  if (extra) await extra();
  await page.locator(".db-prop-draft .btn-primary").click();
  await page.waitForFunction(
    (propName) => Array.from(document.querySelectorAll(".db-prop-name")).some((el) => el.textContent?.trim() === propName),
    name,
    { timeout: 3000 },
  );
};
await addProperty("预算", "number");
await addProperty("状态", "select", async () => {
  await page.locator('.db-prop-draft input[placeholder^="待办"]').fill("待办, 进行中, 完成");
});
await addProperty("截止", "date");
await addProperty("总分", "formula", async () => {
  await page.locator('.db-prop-draft input[placeholder="预算 * 1.1"]').fill("预算 * 1.1");
});
results.dbProperties = await page.locator(".db-prop-name").allInnerTexts();
await page.locator(".db-prop-panel header .icon-btn").click();
await page.waitForTimeout(200);
// First row via UI.
await page.locator(".db-footer .btn-primary").click();
await page.waitForSelector(".db-table tbody tr .db-cell-input", { timeout: 3000 });
const firstRow = page.locator(".db-table tbody tr").first();
await firstRow.locator(".db-cell-input").nth(0).fill("项目 A");
await firstRow.locator(".db-cell-input").nth(0).press("Enter");
await page.waitForTimeout(350);
await firstRow.locator(".db-cell-input").nth(1).fill("100");
await firstRow.locator(".db-cell-input").nth(1).press("Enter");
await page.waitForTimeout(350);
await selectCustom(firstRow.locator(".db-cell-select"), "进行中");
await page.waitForTimeout(350);
await firstRow.locator('input[data-type="date"]').fill("2026-12-25");
await firstRow.locator('input[data-type="date"]').press("Enter");
await page.waitForTimeout(500);
const dateCellInput = firstRow.locator('input[data-type="date"]');
await dateCellInput.fill("2026-13-99");
await dateCellInput.press("Enter");
await page.waitForTimeout(300);
if ((await dateCellInput.inputValue()) === "2026-13-99") throw new Error("Invalid date accepted");
if ((await dateCellInput.inputValue()) !== "2026-12-25") throw new Error("Invalid date did not revert");
const dateTrigger = firstRow.locator(".ui-date-trigger");
await dateTrigger.click();
await page.locator(".ui-date-popover").waitFor({ timeout: 2000 });
await page.waitForTimeout(80);
const dateFocusIso = await page.locator(".ui-date-day:focus").getAttribute("data-iso");
if (!dateFocusIso) throw new Error("Date picker did not focus a day");
await page.keyboard.press("ArrowRight");
const dateMovedIso = await page.locator(".ui-date-day:focus").getAttribute("data-iso");
if (!dateMovedIso || dateMovedIso === dateFocusIso) throw new Error("Date picker keyboard navigation failed");
await page.keyboard.press("Escape");
await page.locator(".ui-date-popover").waitFor({ state: "detached", timeout: 2000 });
// A find bar left open by an earlier page should not cover later controls.
if (await page.locator(".find-bar").count()) {
  await page.keyboard.press("Escape");
  await page.waitForSelector(".find-bar", { state: "detached", timeout: 2000 });
}
// CSV import adds two rows.
await page.locator(".db-actions .btn", { hasText: "导入 CSV" }).click();
await page.waitForSelector(".db-io-panel", { timeout: 2000 });
await page.locator(".db-io-textarea").fill("名称,预算,状态,截止\n项目 B,50,完成,2026-12-28\n项目 C,200,待办,2026-12-30\n");
await page.screenshot({ path: `${outDir}m4-database-import.png` });
await page.locator(".db-io-actions .btn-primary").click();
await page.waitForSelector(".db-io-panel", { state: "detached", timeout: 4000 });
await page.waitForFunction(
  () => document.querySelectorAll(".db-table tbody tr").length >= 3,
  { timeout: 4000 },
);
await page.waitForTimeout(500);
results.dbRowCount = await page.locator(".db-table tbody tr").count();
results.dbComputedValues = await page.locator(".db-computed").allInnerTexts();
// Export CSV.
await page.locator(".db-actions .btn", { hasText: "导出 CSV" }).click();
await page.waitForSelector(".db-io-panel", { timeout: 2000 });
results.dbCsvExport = await page.locator(".db-io-textarea").inputValue();
await page.locator(".db-io-actions .btn-ghost").first().click();
await page.waitForTimeout(200);
// Notion export.
await page.locator(".db-actions .btn", { hasText: "Notion 导出" }).click();
await page.waitForSelector(".db-io-panel", { timeout: 2000 });
results.dbNotionExport = await page.locator(".db-io-textarea").inputValue();
await page.locator(".db-io-actions .btn-ghost").first().click();
await page.waitForTimeout(200);
// Add all eight remaining view types.
for (const type of ["board", "calendar", "gantt", "list", "gallery", "chart", "activity", "form"]) {
  const expectedBefore = await page.locator(".db-view-tab").count();
  await selectCustom(page.locator(".db-add-view"), type);
  await page.waitForFunction(
    (count) => document.querySelectorAll(".db-view-tab").length > count,
    expectedBefore,
    { timeout: 4000 },
  );
  await page.waitForTimeout(300);
}
results.dbViewTabs = await page.locator(".db-view-tab").allInnerTexts();
// Walk all nine views and capture the active render class.
await page.locator(".db-view-tab").first().click();
await page.waitForSelector(".db-table", { timeout: 3000 });
await page.waitForTimeout(300);
results.dbViewChecks = {};
results.dbViewChecks.table = await page.locator(".db-table").count();
const dbGroup = page.locator(".db-query-bar label").nth(2).locator(".ui-select-trigger");
if (await dbGroup.getAttribute("data-value")) throw new Error("未分组的表格应显示「无」");
const dbTitle = page.locator(".db-table textarea").first();
const originalTitle = await dbTitle.inputValue();
await dbTitle.fill("验收条件较长时应换行并完整显示".repeat(4));
if (await dbTitle.evaluate(el => el.scrollHeight > el.clientHeight + 1)) {
  throw new Error("数据库长文本被裁切");
}
await dbTitle.press("Escape");
await page.waitForTimeout(300);
if (await dbTitle.inputValue() !== originalTitle) throw new Error("取消后应保留原值");
const viewNames = ["表格", "看板", "日历", "甘特", "列表", "画廊", "图表", "动态", "表单"];
const viewSelectors = [".db-table", ".db-board", ".db-calendar", ".db-gantt", ".db-list", ".db-gallery", ".db-chart", ".db-activity", ".db-form"];
for (let i = 0; i < viewNames.length; i += 1) {
  await page.locator(".db-view-tab", { hasText: viewNames[i] }).first().click();
  await page.waitForTimeout(450);
  results.dbViewChecks[viewNames[i]] = await page.locator(viewSelectors[i]).count();
  if (viewNames[i] === "看板") await page.screenshot({ path: `${outDir}m4-database-board.png` });
  if (viewNames[i] === "日历") await page.screenshot({ path: `${outDir}m4-database-calendar.png` });
  if (viewNames[i] === "甘特") await page.screenshot({ path: `${outDir}m4-database-gantt.png` });
}
// Table: sort, filter, group and column widths persist via config saves.
await page.locator(".db-view-tab").first().click();
await page.waitForSelector(".db-table", { timeout: 3000 });
await page.waitForTimeout(400);
await selectCustom(page.locator(".db-query-bar label").nth(0).locator(".ui-select-trigger"), "预算");
await page.waitForTimeout(500);
results.dbSortFirst = await page.locator(".db-table tbody tr").first().locator(".db-cell-input").first().inputValue();
await page.locator(".db-dir-btn").click();
await page.waitForTimeout(500);
results.dbSortDescFirst = await page.locator(".db-table tbody tr").first().locator(".db-cell-input").first().inputValue();
await selectCustom(page.locator(".db-query-bar label").nth(1).locator(".ui-select-trigger").first(), "状态");
await page.waitForTimeout(300);
await selectCustom(page.locator(".db-query-bar label").nth(1).locator(".ui-select-trigger").nth(1), "equals");
await page.locator(".db-filter-input").fill("完成");
await page.locator(".db-filter-input").press("Enter");
await page.waitForTimeout(500);
results.dbFilterRowCount = await page.locator(".db-table tbody tr").count();
results.dbFilterSummary = await page.locator(".db-footer-count").innerText();
await selectCustom(page.locator(".db-query-bar label").nth(1).locator(".ui-select-trigger").first(), "");
await page.waitForTimeout(400);
await selectCustom(page.locator(".db-query-bar label").nth(2).locator(".ui-select-trigger"), "状态");
await page.waitForTimeout(500);
results.dbGroupRows = await page.locator(".db-group-row").allInnerTexts();
results.dbFirstColumnWidthBefore = await page.locator(".db-table th").first().evaluate((el) => el.style.width);
await page.locator(".db-col-resize").first().click();
await page.waitForTimeout(400);
results.dbFirstColumnWidthAfter = await page.locator(".db-table th").first().evaluate((el) => el.style.width);
await page.screenshot({ path: `${outDir}m4-database-table.png` });

// M4.5: whiteboard (.excalidraw.svg), Mermaid → whiteboard and exports.
await page.locator(".tree-page", { hasText: "欢迎" }).first().click();
await page.waitForSelector(".split-pane.is-active .tome-prose", { timeout: 3000 });
await page.waitForTimeout(500);
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("新建白板");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForSelector(".whiteboard-modal", { timeout: 4000 });
await page.waitForTimeout(300);
results.whiteboardInitialCount = await page.locator(".whiteboard-count").innerText();
await page.waitForSelector(".whiteboard-modal .excalidraw", { timeout: 12000 });
await page.waitForTimeout(600);
await page.locator('.wb-actions [aria-label="导入 Mermaid"]').click();
await page.locator(".whiteboard-mermaid-btn").click();
await page.waitForFunction(
  () => document.querySelector(".whiteboard-status")?.textContent?.includes("已从 Mermaid 导入"),
  { timeout: 4000 },
);
await page.waitForTimeout(400);
results.whiteboardAfterMermaid = await page.locator(".whiteboard-count").innerText();
results.whiteboardStatusAfterMermaid = await page.locator(".whiteboard-status").innerText();
await page.screenshot({ path: `${outDir}m4-whiteboard.png` });
await page.locator(".whiteboard-save").click();
await page.waitForFunction(
  () => document.querySelector(".whiteboard-status")?.textContent?.includes("已保存"),
  { timeout: 4000 },
);
results.whiteboardSavedStatus = await page.locator(".whiteboard-status").innerText();
await page.locator(".whiteboard-close").click();
await page.waitForSelector(".whiteboard-modal", { state: "detached", timeout: 3000 });
await page.waitForTimeout(600);
results.whiteboardImageCount = await page
  .locator(".split-pane.is-active .tome-image-node.is-whiteboard img")
  .count();
await page
  .locator(".split-pane.is-active .tome-image-node.is-whiteboard img")
  .first()
  .dblclick();
await page.waitForSelector(".whiteboard-modal .excalidraw", { timeout: 8000 });
await page.waitForTimeout(700);
results.whiteboardReopenedElements = await page.locator(".wb-element").count();
results.whiteboardReopenedCount = await page.locator(".whiteboard-count").innerText();
await page.locator(".whiteboard-close").click();
await page.waitForTimeout(300);

// Exports: HTML, DOCX, print/PDF dialog via palette commands.
const runPaletteCommand = async (query, toastText) => {
  await page.keyboard.press("Meta+K");
  await page.waitForSelector(".palette", { timeout: 2000 });
  await page.locator(".palette-input-row input").fill(query);
  await page.waitForTimeout(250);
  await page.keyboard.press("Enter");
  if (toastText) {
    await page.waitForFunction(
      (text) => Array.from(document.querySelectorAll(".toast")).some((el) => el.textContent?.includes(text)),
      toastText,
      { timeout: 4000 },
    );
  }
  await page.waitForTimeout(200);
};
await runPaletteCommand("导出 HTML", "已导出 HTML");
results.exportHtmlToast = await page.locator(".toasts").innerText();
await page.waitForTimeout(300);
await runPaletteCommand("导出 DOCX", "已导出 DOCX");
results.exportDocxToast = await page.locator(".toasts").innerText();
await page.waitForTimeout(300);
await runPaletteCommand("打印", "打印");
results.exportPdfToast = await page.locator(".toasts").innerText();

// Recreate the editor in a fresh browser context using only the saved Markdown.
// The mock registry itself is intentionally in-memory.
async function reopenInlineExample(content) {
  const preview = await browser.newPage({ colorScheme: "dark" });
  preview.setDefaultTimeout(5000);
  preview.on("pageerror", err => errors.push(err.message));
  preview.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await preview.goto(base, { waitUntil: "networkidle" });
  await preview.evaluate(async body => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Expected browser mock");
    const page = await ipc.vaultRead("sp_mock", "从这里开始.md");
    await ipc.vaultWrite("sp_mock", page.path, body, page.hash);
  }, content);
  await preview.locator(".tree-page", { hasText: "从这里开始" }).click();
  const first = preview.locator(".tome-prose p").first();
  await first.getByText("本地优先", { exact: true }).waitFor();
  if ((await first.innerText()) !== "折页是一个本地优先的个人 wiki：页面就是磁盘上的普通 Markdown 文件。")
    throw Error("Inline Markdown leaked into the document");
  const overlap = await first.locator("mark .annotation-wavy, .annotation-wavy mark").allTextContents();
  if (overlap.join("") !== "wiki：件。" || await first.locator("strong mark, mark strong").count() !== 1)
    throw Error("Highlight or annotation boundaries changed on reload");
  return preview;
}
const wave = '<span data-annotation-style="wavy">';
const original = "# 从这里开始\n\n==折页是一个**本地优先**的个人 " + wave +
  "wiki：</span>==" + wave + "页面就是磁盘上的普通 Markdown 文==件。==</span>\n\n正文";
const initial = await reopenInlineExample(original);
await initial.locator(".tome-prose p").last().click();
await initial.keyboard.press("Meta+ArrowDown");
await initial.keyboard.insertText("已修改");
await initial.keyboard.press("Meta+S");
await initial.waitForFunction(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  return (await ipc.vaultRead("sp_mock", "从这里开始.md")).content.includes("已修改");
}, null, { timeout: 5000 });
const savedBody = await initial.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  return (await ipc.vaultRead("sp_mock", "从这里开始.md")).content;
});
await initial.close();
const reopened = await reopenInlineExample(savedBody);
await reopened.getByText("正文已修改", { exact: true }).waitFor();
// Check how Tiptap writes and reopens each pair, including HTML fallback
// delimiters that need a browser DOM. Compare mark ranges, not only text.
await reopened.locator(".tome-prose").first().evaluate(async element => {
  const { serializeMarkdown } = await import("/src/lib/inlineMarks.ts");
  const { prepareMarkdownForEditor } = await import("/src/lib/markdown.ts");
  const { schema, markdown } = element.editor;
  const types = ["bold", "italic", "strike", "underline", "link", "highlight", "tomeAnnotation"];
  const mark = type => type === "link" ? { type, attrs: { href: "https://example.org/?a=1&b=2" } } : { type };
  for (const a of types) {
    for (const b of types) {
      if (a === b) continue;
      for (const ranges of [[[a], [a, b], [b]], [[a], [a, b], [a]], [[a, b], [a], [a, b]]]) {
        const content = ranges.map((marks, i) => ({ type: "text", text: "甲乙丙"[i], marks: marks.map(mark) }));
        const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph", content }] });
        const raw = serializeMarkdown({ markdown, getJSON: () => doc.toJSON() });
        const result = schema.nodeFromJSON(markdown.parse(prepareMarkdownForEditor(raw)));
        if (!doc.eq(result)) throw Error(`Markdown round-trip changed ${a} + ${b}: ${raw}`);
      }
    }
  }
});
await reopened.close();

// v0.1.2 stability: external updates, conflict copies, clipboard, IME and
// crash-draft recovery, all in a fresh mock context.
const stability = await browser.newPage({
  viewport: { width: 1280, height: 820 },
  colorScheme: "light",
});
stability.setDefaultTimeout(8000);
stability.on("pageerror", (err) => errors.push("stability: " + err.message));
stability.on("console", (msg) => {
  if (msg.type() === "error") errors.push("stability: " + msg.text());
});
await stability.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
await stability.goto(base, { waitUntil: "networkidle" });
await stability.waitForSelector(".app-shell", { timeout: 15000 });
await stability.locator(".tree-page", { hasText: "从这里开始" }).click();
await stability.waitForSelector(".tome-prose", { timeout: 5000 });
await stability.waitForTimeout(300);

// A clean page reloads when it changes on disk, without asking.
await stability.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  const disk = await ipc.vaultRead("sp_mock", "从这里开始.md");
  await ipc.vaultWrite("sp_mock", "从这里开始.md", "# 从这里开始\n\n外部更新内容", disk.hash);
});
await stability.waitForFunction(
  () => document.querySelector(".tome-prose")?.textContent?.includes("外部更新内容"),
  null,
  { timeout: 5000 },
);
await stability.waitForFunction(
  () => [...document.querySelectorAll(".toast")].some((toast) => toast.textContent?.includes("页面已在外部更新")),
  null,
  { timeout: 3000 },
);
results.externalUpdateReloaded = true;

// Editing while the file changes externally must keep both versions.
await stability.locator(".tome-prose").click();
await stability.keyboard.press("Meta+ArrowDown");
await stability.keyboard.type("冲突输入");
await stability.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  const disk = await ipc.vaultRead("sp_mock", "从这里开始.md");
  await ipc.vaultWrite("sp_mock", "从这里开始.md", "# 从这里开始\n\n第二次外部更新", disk.hash);
});
await stability.waitForFunction(
  () => [...document.querySelectorAll(".toast")].some((toast) => toast.textContent?.includes("冲突副本")),
  null,
  { timeout: 6000 },
);
const conflictState = await stability.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  const original = await ipc.vaultRead("sp_mock", "从这里开始.md");
  const copy = await ipc.vaultRead("sp_mock", "从这里开始 (冲突).md");
  return {
    originalHasExternal: original.content.includes("第二次外部更新"),
    copyHasInput: copy.content.includes("冲突输入"),
    activeLabel: document.querySelector(".tree-page.is-active .tree-label")?.textContent ?? "",
    editorHasInput: document.querySelector(".tome-prose")?.textContent?.includes("冲突输入") ?? false,
  };
});
if (
  !conflictState.originalHasExternal ||
  !conflictState.copyHasInput ||
  !conflictState.activeLabel.includes("冲突") ||
  !conflictState.editorHasInput
) {
  throw Error("Save conflict did not preserve both the external file and the edit");
}
results.conflictPreservedBoth = true;

// Copying the editor selection exposes plain text to the clipboard.
await stability.locator(".tome-prose").click();
await stability.keyboard.press("Meta+A");
await stability.keyboard.press("Meta+C");
await stability.waitForTimeout(200);
const copied = await stability.evaluate(() => navigator.clipboard.readText());
if (!copied.includes("冲突输入")) throw Error("Editor copy did not reach the clipboard");
results.copyText = true;

// Pasting semantic HTML keeps bold, highlight and link marks.
await stability.evaluate(() => {
  const editor = document.querySelector(".tome-prose");
  editor.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  const data = new DataTransfer();
  data.setData(
    "text/html",
    '<p><strong>粘贴粗体</strong>与<mark>粘贴高亮</mark>和<a href="https://example.org/?a=1&amp;b=2">粘贴链接</a></p>',
  );
  data.setData("text/plain", "粘贴粗体与粘贴高亮和粘贴链接");
  editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
});
await stability.waitForTimeout(300);
const pasted = await stability.evaluate(() => {
  const editor = document.querySelector(".tome-prose");
  return {
    strong: Array.from(editor.querySelectorAll("strong")).map((el) => el.textContent),
    marks: Array.from(editor.querySelectorAll("mark")).map((el) => el.textContent),
    links: Array.from(editor.querySelectorAll("a")).map((el) => el.getAttribute("href")),
  };
});
if (
  !pasted.strong.includes("粘贴粗体") ||
  !pasted.marks.includes("粘贴高亮") ||
  !pasted.links.includes("https://example.org/?a=1&b=2")
) {
  throw Error("HTML paste lost formatting: " + JSON.stringify(pasted));
}
results.pasteFormatting = true;

// IME composition Enter must not execute the highlighted command.
await stability.keyboard.press("Meta+K");
await stability.waitForSelector(".palette", { timeout: 2000 });
await stability.locator(".palette-input-row input").fill("设置");
await stability.evaluate(() => {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  );
});
await stability.waitForTimeout(150);
if (!(await stability.locator(".palette").isVisible())) {
  throw Error("IME composition Enter executed a command palette item");
}
await stability.keyboard.press("Escape");
results.imeCompositionGuard = true;

// An unsaved draft survives a crash/reload and can be restored.
const draftPath = await stability.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  const { writeDraft } = await import("/src/lib/drafts.ts");
  const created = await ipc.vaultCreatePage("sp_mock", null, "草稿测试");
  await ipc.vaultWrite("sp_mock", created.path, "# 草稿测试\n\n磁盘正文", created.hash);
  const disk = await ipc.vaultRead("sp_mock", created.path);
  writeDraft("sp_mock", created.path, {
    content: "# 草稿测试\n\n草稿恢复正文",
    baseHash: disk.hash,
    savedAt: Date.now(),
  });
  return created.path;
});
await stability.locator(".tree-page", { hasText: "草稿测试" }).waitFor({ timeout: 3000 });
await stability.locator(".tree-page", { hasText: "草稿测试" }).click();
await stability.waitForSelector(".modal-card", { timeout: 3000 });
if (!(await stability.locator(".modal-card").innerText()).includes("恢复未保存的草稿")) {
  throw Error("Draft recovery dialog missing");
}
await stability.getByRole("button", { name: "恢复草稿" }).click();
await stability.waitForFunction(
  () => document.querySelector(".tome-prose")?.textContent?.includes("草稿恢复正文"),
  null,
  { timeout: 5000 },
);
await stability.waitForFunction(
  async (path) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { readDraft } = await import("/src/lib/drafts.ts");
    const disk = await ipc.vaultRead("sp_mock", path);
    return disk.content.includes("草稿恢复正文") && readDraft("sp_mock", path) === null;
  },
  draftPath,
  { timeout: 5000 },
);
results.draftRecovered = true;

// Real IME composition through CDP: commit text, undo and redo as one step.
const cdp = await stability.context().newCDPSession(stability);
await stability.locator(".tome-prose").click();
await stability.keyboard.press("Meta+ArrowDown");
await stability.keyboard.press("Enter");
await cdp.send("Input.imeSetComposition", { text: "shu", selectionStart: 3, selectionEnd: 3 });
await stability.waitForTimeout(60);
await cdp.send("Input.imeSetComposition", { text: "输入法测试", selectionStart: 5, selectionEnd: 5 });
await stability.waitForTimeout(60);
await cdp.send("Input.insertText", { text: "输入法测试" });
await stability.waitForFunction(
  () => document.querySelector(".tome-prose")?.textContent?.includes("输入法测试"),
  null,
  { timeout: 3000 },
);
await stability.keyboard.press("Meta+Z");
await stability.waitForFunction(
  () => !document.querySelector(".tome-prose")?.textContent?.includes("输入法测试"),
  null,
  { timeout: 3000 },
);
await stability.keyboard.press("Meta+Shift+Z");
await stability.waitForFunction(
  () => document.querySelector(".tome-prose")?.textContent?.includes("输入法测试"),
  null,
  { timeout: 3000 },
);
results.imeCompositionUndo = true;

// A failed save keeps the draft and offers a retry action.
await stability.locator(".tome-prose").click();
await stability.keyboard.press("Meta+ArrowDown");
await stability.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  window.__smokeOrigVaultWrite = ipc.vaultWrite;
  ipc.vaultWrite = async () => {
    throw { code: "IO", message: "磁盘已满，保存失败" };
  };
});
await stability.keyboard.type("保存失败");
await stability.waitForFunction(
  () => [...document.querySelectorAll(".toast")].some((toast) => toast.textContent?.includes("磁盘已满")),
  null,
  { timeout: 3000 },
);
const failedSave = await stability.evaluate(async (path) => {
  const { readDraft } = await import("/src/lib/drafts.ts");
  return {
    retryLabel: document.querySelector(".toast-action")?.textContent ?? "",
    draft: readDraft("sp_mock", path)?.content?.includes("保存失败") ?? false,
  };
}, draftPath);
if (failedSave.retryLabel !== "重试" || !failedSave.draft) {
  throw Error("Failed save did not retain a draft/retry action: " + JSON.stringify(failedSave));
}
await stability.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  ipc.vaultWrite = window.__smokeOrigVaultWrite;
});
await stability.locator(".toast-action").click();
await stability.waitForFunction(
  async (path) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { readDraft } = await import("/src/lib/drafts.ts");
    const disk = await ipc.vaultRead("sp_mock", path);
    return disk.content.includes("保存失败") && readDraft("sp_mock", path) === null;
  },
  draftPath,
  { timeout: 5000 },
);
results.saveRetryRecovered = true;
await stability.close();

// Replay is available to existing users, including those without a sample space.
const tour = await browser.newPage({ viewport: { width: 900, height: 600 }, colorScheme: "dark" });
tour.setDefaultTimeout(5000);
tour.on("pageerror", (err) => errors.push("tour: " + err.message));
tour.on("console", (msg) => { if (msg.type() === "error") errors.push("tour: " + msg.text()); });
await tour.goto(base, { waitUntil: "networkidle" });
await tour.locator(".tree-page", { hasText: "欢迎" }).click();
const guide = tour.locator(".travel-guide");
const replay = "重新开始新手引导";
const openTourSettings = async () => {
  await tour.keyboard.press("Meta+Comma");
  await tour.locator(".settings-modal").getByRole("button", { name: replay }).click();
};
await openTourSettings();
await tour.getByRole("alertdialog").getByText("取消").click();
if (await tour.locator(".space-pill.is-active").getAttribute("title") !== "Personal")
  throw Error("Cancelling the guide changed spaces");
await openTourSettings();
await tour.getByRole("button", { name: "创建并开始" }).click();
await guide.getByText("1 / 3").waitFor();
await guide.getByText("打开出行清单").click();
await tour.locator(".tome-prose input[type=checkbox]").first().check();
await guide.getByText("清单已更新").waitFor();
await guide.getByText("下一步").click();
await guide.getByRole("button", { name: "打开问答" }).click();
await guide.getByRole("button", { name: "完成引导" }).click();
await guide.waitFor({ state: "hidden" });
await tour.locator('.space-pill[title="Personal"]').click();
await tour.locator(".tree-page", { hasText: "欢迎" }).waitFor();
await tour.locator('.space-pill[title="杭州旅行示例"]').click();
await tour.locator(".tome-prose h1", { hasText: "出行清单" }).waitFor();
if (await guide.isVisible()) throw Error("Completed guide reopened automatically");
await tour.locator('.space-pill[title="Personal"]').click();
await tour.locator(".tree-page", { hasText: "欢迎" }).waitFor();
await tour.locator(".account-row").click();
await tour.locator(".glass-menu-item", { hasText: replay }).click();
await guide.getByText("1 / 3").waitFor();
await tour.locator(".tome-prose h1", { hasText: "西湖的清晨" }).waitFor();
await guide.getByText("打开出行清单").click();
await guide.getByText("清单已更新").waitFor();
await guide.getByRole("button", { name: "跳过引导" }).click();
await tour.keyboard.press("Meta+K");
await tour.locator(".palette-input-row input").fill("用户指引");
await tour.locator(".palette").getByText(replay).click();
await guide.getByText("1 / 3").waitFor();
if (await tour.locator(".space-pill:not(.space-add)").count() !== 2)
  throw Error("Replaying duplicated the sample space");
await tour.close();

// v0.2.0 lightweight import + AI organize (mock browser).
{
  const v020 = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  v020.setDefaultTimeout(6000);
  v020.on("pageerror", (err) => errors.push("v020: " + err.message));
  v020.on("console", (msg) => { if (msg.type() === "error") errors.push("v020: " + msg.text()); });
  const fixtures = mkdtempSync(join(tmpdir(), "zheye-smoke-"));
  try {
    const condition = "如果联调通过，周五可以灰度。";
    writeFileSync(
      join(fixtures, "导入测试.md"),
      `---\ntags: [测试]\ntitle: 导入测试\n---\n# 导入测试\n\n${condition}\n\n这是导入正文。\n\n- 要点一\n- 要点二\n`,
    );
    writeFileSync(join(fixtures, "快速记录.txt"), "第一段纯文本。\n\n第二段纯文本。\n");
    writeFileSync(join(fixtures, "坏文件.pdf"), "%PDF-1.4\nnot-a-real-pdf\n");
    const waitToast = (text, timeout = 3000) =>
      v020.waitForFunction(
        (needle) => Array.from(document.querySelectorAll(".toast")).some((el) => el.textContent?.includes(needle)),
        text,
        { timeout },
      );
    await v020.goto(base, { waitUntil: "networkidle" });
    await v020.waitForSelector(".app-shell", { timeout: 15000 });
    await selectPreviewModel(v020);
    await v020.waitForTimeout(250);

    // Import markdown, txt and a broken PDF through the visible sidebar entry.
    const chooserPromise = v020.waitForEvent("filechooser", { timeout: 4000 });
    await v020.locator('.space-actions button[title="导入文件为页面…"]').click();
    const chooser = await chooserPromise;
    await chooser.setFiles([
      join(fixtures, "导入测试.md"),
      join(fixtures, "快速记录.txt"),
      join(fixtures, "坏文件.pdf"),
    ]);
    await waitToast("已导入 3 篇页面");
    await v020.waitForFunction(
      () => document.querySelector(".tome-prose h1")?.textContent?.includes("导入测试"),
      null,
      { timeout: 5000 },
    );
    const treeLabels = await v020.locator(".tree-page .tree-label").allInnerTexts();
    if (!["导入测试", "快速记录", "坏文件"].every((name) => treeLabels.includes(name))) {
      throw Error("Import did not create pages: " + JSON.stringify(treeLabels));
    }
    const importedText = await v020.locator(".tome-prose").innerText();
    if (!importedText.includes("这是导入正文") || !importedText.includes("来源：") || !importedText.includes("导入测试.md")) {
      throw Error("Imported markdown page content missing: " + importedText.slice(0, 200));
    }
    await v020.locator(".tree-page", { hasText: "坏文件" }).click();
    await v020.waitForFunction(
      () => document.querySelector(".tome-prose")?.innerText.includes("未能自动提取正文"),
      null,
      { timeout: 4000 },
    );
    results.v020Import = { pages: treeLabels.length, fallbackPdf: true };
    await v020.screenshot({ path: `${outDir}v020-import-fallback.png` });

    // Save link as page through command palette; invalid links keep the prompt safe.
    await v020.keyboard.press("Meta+K");
    await v020.waitForSelector(".palette-input-row input");
    await v020.locator(".palette-input-row input").fill("保存链接为页面");
    await v020.waitForTimeout(150);
    await v020.locator(".palette-item", { hasText: "保存链接为页面" }).first().click();
    await v020.waitForSelector(".modal-card input.modal-input");
    await v020.locator(".modal-card input.modal-input").fill("https://example.org/articles/local-first");
    await v020.keyboard.press("Enter");
    await waitToast("已保存为页面");
    await v020.waitForFunction(
      () => document.querySelector(".tome-prose h1")?.textContent?.includes("example.org"),
      null,
      { timeout: 4000 },
    );
    const linkText = await v020.locator(".tome-prose").innerText();
    if (!linkText.includes("来源链接") || !linkText.includes("https://example.org/articles/local-first")) {
      throw Error("Link page content missing: " + linkText.slice(0, 200));
    }
    await v020.keyboard.press("Meta+K");
    await v020.locator(".palette-input-row input").fill("保存链接为页面");
    await v020.waitForTimeout(150);
    await v020.locator(".palette-item", { hasText: "保存链接为页面" }).first().click();
    await v020.waitForSelector(".modal-card input.modal-input");
    await v020.locator(".modal-card input.modal-input").fill("not a url");
    await v020.keyboard.press("Enter");
    await waitToast("请输入有效的 http(s) 链接");
    results.v020Link = true;

    // AI organize selected pages -> preview doc/HTML -> export -> save new page.
    await v020.locator(".tree-row.tree-page", { hasText: "导入测试" }).first().click({ modifiers: ["Meta"] });
    await v020.locator(".tree-row.tree-page", { hasText: "快速记录" }).first().click({ modifiers: ["Meta"] });
    await v020.waitForSelector(".selection-bar");
    if (!(await v020.locator(".selection-bar").innerText()).includes("AI 整理")) {
      throw Error("Selection bar missing AI organize action");
    }
    await v020.locator(".selection-btn", { hasText: "AI 整理" }).click();
    await v020.waitForSelector(".organize-modal");
    const chips = await v020.locator(".organize-source-chip").allInnerTexts();
    if (chips.length !== 2 || !chips.some((chip) => chip.includes("导入测试"))) {
      throw Error("Organize sources wrong: " + JSON.stringify(chips));
    }
    await v020.locator(".organize-instruction").fill("帮我整理一下「导入测试」的思路，做成文档");
    await v020.evaluate(async () => {
      const { ipc } = await import("/src/lib/ipc.ts");
      const start = ipc.aiOrganizeStart;
      window.organizeCalls = 0;
      ipc.aiOrganizeStart = (...args) => {
        window.organizeCalls++;
        return start(...args);
      };
    });
    await v020.locator(".organize-instruction").press("Meta+Enter");
    await v020.waitForSelector(".organize-progress", { timeout: 2000 });
    results.v020OrganizeRunning = true;
    await v020.waitForSelector(".organize-doc-preview", { timeout: 5000 });
    await v020.waitForSelector(".organize-save", { timeout: 5000 });
    await v020.waitForTimeout(120);
    if (await v020.evaluate(() => window.organizeCalls) !== 1) throw Error("Duplicate organize request");
    const organizePreview = await v020.locator(".organize-doc-preview").innerText();
    if (!organizePreview.includes("核心内容") || !organizePreview.includes("[1]") || !organizePreview.includes("来源")) {
      throw Error("Organize preview missing content: " + organizePreview.slice(0, 200));
    }
    await v020.locator(".organize-title-input").fill("整理结果测试");
    const citationProbe = await v020.evaluate(async () => {
      const { citationPreviewHtml } = await import("/src/lib/organize.ts");
      const probe = document.createElement("div");
      probe.innerHTML = citationPreviewHtml(
        '<p>[1][2] [0][3] [[1]] <a href="#">[1]</a> <code>[1]</code></p><pre>[2]</pre>',
        ['目录/a.md', '另一目录/a.md'],
      );
      return Array.from(probe.querySelectorAll("button"), (b) => b.title);
    });
    if (citationProbe.join(",") !== "目录/a.md,另一目录/a.md") throw Error("Citation boundaries incorrect");
    const returnToPreview = async (trigger) => {
      await v020.locator(".organize-return").click();
      await trigger.and(v020.locator(":focus")).waitFor();
      if (await v020.locator(".organize-title-input").inputValue() !== "整理结果测试") throw Error("Lost preview title");
      if (await v020.evaluate(() => CSS.highlights.has("zheye-citation"))) throw Error("Stale citation highlight on return");
    };
    const verifySource = async (trigger, path, expectedParagraph) => {
      await trigger.click();
      await v020.locator(".organize-return").waitFor();
      const current = await v020.evaluate(async () => (await import("/src/store/app.ts")).useAppStore.getState().page?.path);
      if (current !== path) throw Error("Wrong source: " + current);
      if (expectedParagraph) {
        await v020.waitForFunction((text) => {
          const highlight = CSS.highlights.get("zheye-citation");
          if (highlight?.size !== 1) return false;
          const [range] = highlight;
          return range.toString() === text && document.querySelector(".tome-prose").contains(range.startContainer);
        }, expectedParagraph);
      } else if (await v020.evaluate(() => CSS.highlights.has("zheye-citation"))) {
        throw Error("Page-only chip unexpectedly highlighted a paragraph");
      }
      await returnToPreview(trigger);
    };
    const firstCitation = '.organize-citation[data-source-index="0"][data-paragraph="1"]';
    await verifySource(v020.locator(".organize-doc-preview").locator(firstCitation), "导入测试.md", condition);
    await verifySource(v020.locator(".organize-source-chip").nth(1), "快速记录.md");
    await v020.locator(".organize-instruction").fill("没有提交的新要求");
    if (await v020.locator(".organize-doc-preview h1").innerText() !== "整理结果测试") throw Error("Stale document H1");
    await v020.locator('.organize-mode-btn[data-mode="html"]').click();
    await v020.waitForSelector(".organize-html-preview");
    if (await v020.locator(".organize-html-preview .tome-export h1").innerText() !== "整理结果测试") {
      throw Error("HTML preview document missing");
    }
    await v020.evaluate(async () => {
      const { ipc } = await import("/src/lib/ipc.ts");
      const save = ipc.exportHtml;
      ipc.exportHtml = (path, html) => {
        window.exportedHtml = html;
        return save(path, html);
      };
    });
    const htmlCitation = v020.locator(".organize-html-preview").locator(firstCitation);
    await verifySource(htmlCitation, "导入测试.md", condition);
    // Reuse the original preview after editing the open source. Neither a duplicate
    // nor a changed paragraph at the old ordinal should claim to be the evidence.
    const verifyFallback = async (body, reason) => {
      await v020.evaluate(async (text) => {
        const { applyAgentWrite } = await import("/src/lib/editorBridge.ts");
        const { useAppStore } = await import("/src/store/app.ts");
        if (!applyAgentWrite(`# 导入测试\n\n${text}\n`, "overwrite")) throw Error("Failed to edit citation fixture");
        await useAppStore.getState().flushSave();
      }, body);
      await htmlCitation.click();
      await v020.locator(".organize-source-note", { hasText: reason }).waitFor();
      if (await v020.evaluate(() => CSS.highlights.has("zheye-citation"))) throw Error("False paragraph match: " + reason);
      await returnToPreview(htmlCitation);
    };
    await verifyFallback(`${condition}\n\n${condition}`, "多处");
    await verifyFallback("周五正式上线。", "已改动");
    results.organizeParagraphCitations = true;
    if (await v020.evaluate(() => window.organizeCalls) !== 1) throw Error("Source navigation regenerated result");
    await v020.screenshot({ path: `${outDir}v020-ai-organize.png` });
    await v020.locator(".organize-export").click();
    await waitToast("已导出 HTML");
    const exported = await v020.evaluate(() => window.exportedHtml);
    if (!exported || exported.length < 500 || !exported.includes("<h1>整理结果测试</h1>") ||
        !exported.includes("tome-export") || exported.includes("organize-citation") ||
        !exported.includes("[1]") || exported.includes("[1:1]")) {
      throw Error("Standalone HTML must include the edited H1 without preview controls");
    }
    if (!(await v020.locator(".toast").last().innerText()).includes("整理结果测试.html")) {
      throw Error("HTML export did not use the edited title");
    }
    await v020.evaluate(async () => {
      const { ipc } = await import("/src/lib/ipc.ts");
      const create = ipc.vaultCreatePage;
      ipc.vaultCreatePage = async () => {
        ipc.vaultCreatePage = create;
        throw { code: "IO", message: "模拟页面创建失败" };
      };
    });
    await v020.locator(".organize-save").click();
    await v020.locator(".organize-error").waitFor();
    await v020.locator(".organize-save").click();
    await v020.waitForSelector(".organize-modal", { state: "detached", timeout: 4000 });
    await waitToast("已保存为页面");
    await v020.waitForFunction(
      () => document.querySelector(".tome-prose h1")?.textContent?.includes("整理结果测试"),
      null,
      { timeout: 4000 },
    );
    const savedText = await v020.locator(".tome-prose").innerText();
    if (!savedText.includes("核心内容") || !savedText.includes("来源：[1] 导入测试.md、[2] 快速记录.md") || !savedText.includes("由折页 AI 整理")) {
      throw Error("Saved organized page content missing: " + savedText.slice(0, 300));
    }
    const savedMeta = await v020.evaluate(async () => {
      const { useAppStore } = await import("/src/store/app.ts");
      const { ipc } = await import("/src/lib/ipc.ts");
      const state = useAppStore.getState();
      const path = state.page?.path ?? "";
      const page = await ipc.vaultRead("sp_mock", path);
      return { path, content: page.content, selection: state.selectedPaths.length };
    });
    if (savedMeta.content.includes("没有提交的新要求") || !savedMeta.content.includes("要求：帮我整理一下")) {
      throw Error("Organized page recorded the wrong instruction");
    }
    if (savedMeta.content.includes("[1:1]") || !savedMeta.content.split("## 来源")[0].includes("[1]")) {
      throw Error("Saved Markdown must retain readable page citations");
    }
    if (!savedMeta.path.includes("整理结果测试") || !savedMeta.content.startsWith("---\nai-organized: true\n") || savedMeta.selection !== 0) {
      throw Error("Saved organized metadata unexpected: " + JSON.stringify({ path: savedMeta.path, selection: savedMeta.selection }));
    }
    results.v020Organize = { savedPath: savedMeta.path, htmlExport: true };

    // Stop a running organize without touching existing pages.
    const beforeCancelCount = await v020.locator(".tree-page").count();
    await v020.locator(".tree-row.tree-page", { hasText: "快速记录" }).first().click({ modifiers: ["Meta"] });
    await v020.waitForSelector(".selection-bar");
    await v020.locator(".selection-btn", { hasText: "AI 整理" }).click();
    await v020.waitForSelector(".organize-modal");
    await v020.locator(".organize-instruction").fill("");
    if (await v020.locator(".organize-start").isEnabled()) throw Error("Empty organize instruction enabled");
    await v020.locator(".organize-instruction").fill("整理测试取消");
    // Freeze the mock's 170 ms completion timer while Playwright checks actionability.
    await v020.clock.install();
    await v020.clock.pauseAt(new Date(Date.now() + 1000));
    await v020.locator(".organize-start").click();
    await v020.waitForSelector(".organize-stop", { timeout: 2000 });
    await v020.locator(".organize-stop").click();
    await v020.clock.runFor(250);
    await v020.clock.resume();
    await v020.waitForSelector(".organize-status-note", { timeout: 2000 });
    if (!(await v020.locator(".organize-status-note").innerText()).includes("已停止整理")) {
      throw Error("Organize stop note missing");
    }
    await v020.locator(".organize-close").click();
    await v020.waitForSelector(".organize-modal", { state: "detached", timeout: 2000 });
    if ((await v020.locator(".tree-page").count()) !== beforeCancelCount) {
      throw Error("Canceled organize changed the page tree");
    }
    results.v020OrganizeCancel = true;

    // Command palette exposes the same entry points.
    await v020.keyboard.press("Meta+K");
    await v020.locator(".palette-input-row input").fill("AI 整理当前页");
    await v020.waitForTimeout(150);
    if ((await v020.locator(".palette-item", { hasText: "AI 整理当前页 / 所选页面" }).count()) < 1) {
      throw Error("Command palette missing AI organize");
    }
    await v020.keyboard.press("Escape");
    await v020.locator('.space-actions button[title="导入文件为页面…"]').waitFor();
    results.v020Commands = true;
  } finally {
    await v020.close().catch(() => {});
    rmSync(fixtures, { recursive: true, force: true });
  }
}

console.log(JSON.stringify({ results, errors }, null, 2));
await browser.close();
if (errors.length) process.exitCode = 1;
if (
  results.whiteboardInitialCount !== "0 个元素" ||
  !(Number((results.whiteboardAfterMermaid ?? "").match(/\d+/)?.[0] ?? 0) > 0) ||
  results.whiteboardSavedStatus?.indexOf("已保存") === -1 ||
  results.whiteboardImageCount !== 1 ||
  !(Number((results.whiteboardReopenedCount ?? "").match(/\d+/)?.[0] ?? 0) > 0) ||
  !results.exportHtmlToast?.includes("已导出 HTML") ||
  !results.exportDocxToast?.includes("已导出 DOCX") ||
  !results.exportPdfToast?.includes("打印")
) {
  process.exitCode = 1;
}

if (
  !results.dbInitialBadge?.includes("1 列") ||
  results.dbProperties?.length !== 5 ||
  results.dbRowCount !== 3 ||
  !results.dbComputedValues?.includes("110") ||
  !results.dbComputedValues?.includes("55") ||
  !results.dbComputedValues?.includes("220") ||
  !results.dbCsvExport?.includes("项目 B") ||
  !results.dbNotionExport?.includes('"object": "database"') ||
  results.dbViewTabs?.length !== 9 ||
  Object.values(results.dbViewChecks ?? {}).some((count) => count !== 1) ||
  results.dbSortFirst !== "项目 B" ||
  results.dbSortDescFirst !== "项目 C" ||
  results.dbFilterRowCount !== 1 ||
  !results.dbFilterSummary?.includes("筛选后 1 行") ||
  results.dbGroupRows?.length !== 3 ||
  results.dbFirstColumnWidthBefore === results.dbFirstColumnWidthAfter
) {
  process.exitCode = 1;
}

if (
  !results.cardLibraryTab ||
  !results.cardCreatedTitle?.includes("测试卡片") ||
  results.cardTiles < 1 ||
  !results.cardTileText?.includes("测试卡片") ||
  results.cardEmbedCount !== 1 ||
  results.cardEmbedPair !== 1 ||
  results.cardEmbedTitle !== "测试卡片" ||
  !results.cardEmbedExcerpt?.includes("卡片正文") ||
  !results.cardEmbedMarkdown?.includes("[测试卡片](卡片/测试卡片.md?pair=1)") ||
  !results.cardDeleteWarning?.includes("引用") ||
  !results.cardDeleteWarning?.includes("卡片嵌入测试") ||
  results.mindmapNodes < 4 ||
  !results.mindmapZoom ||
  results.mindmapSingle !== 1 ||
  results.mindmapBoth !== 1 ||
  !results.mindmapPreview?.includes("卡片正文") ||
  results.mindmapCollapsed < 1 ||
  !results.mindmapSelectedAfterKey ||
  results.mindmapSelectedAfterKey === results.mindmapHeadingId ||
  !results.mindmapClosed
) {
  process.exitCode = 1;
}
if (
  !results.cardCoverPosition ||
  results.cardCoverPosition === "50% 50%" ||
  !/cover-x: \d+/.test(results.cardCoverFrontmatter ?? "")
) {
  process.exitCode = 1;
}

if (!results.imageLoaded || !results.sidebarRenamed || !results.blockHandleVisible) {
  process.exitCode = 1;
}
if (!results.aiPanelOpen || results.aiSources < 1 || !results.aiOpenedPage.includes("欢迎")) {
  process.exitCode = 1;
}
if (!results.loggedOutGate || !results.loggedBackIn) {
  process.exitCode = 1;
}
if (
  results.settingsApplied?.paper !== "sepia" ||
  results.settingsApplied?.fontSize !== "18px" ||
  !results.bookmarkMenuHasEntry ||
  !results.readonlyLocked ||
  !results.readonlyBadge ||
  results.historyEntries < 1 ||
  !results.trashRestored ||
  !results.trashPageBackInTree
) {
  process.exitCode = 1;
}
if (
  results.wikilinkCount < 1 ||
  results.tagCount < 1 ||
  !results.wikilinkOpened?.includes("从这里开始") ||
  results.backlinkCount < 1 ||
  !results.focusMode?.sidebarHidden ||
  !results.focusMode?.toolbarHidden ||
  !results.focusExited ||
  !results.replaceApplied
) {
  process.exitCode = 1;
}
if (
  !results.sourceModeEntered ||
  !results.sourceBadge ||
  !results.sourceRoundTrip ||
  !results.sourceEditorHidden
) {
  process.exitCode = 1;
}
if (
  results.favoriteTiles < 1 ||
  results.pinnedRows < 1 ||
  !results.favoriteOpened?.includes("欢迎")
) {
  process.exitCode = 1;
}
if (
  results.themeColors !== 2 ||
  results.themeDark !== "dark" ||
  results.pageDecor?.icon !== "📘" ||
  results.pageDecor?.cover < 1
) {
  process.exitCode = 1;
}
if (
  results.calloutCount < 1 ||
  results.codeLanguage !== "typescript" ||
  !results.markdownHasCallout ||
  !results.markdownHasFence ||
  results.codeBlockAfterRoundTrip < 1 ||
  results.tableCells < 1
) {
  process.exitCode = 1;
}
if (
  results.movedIntoFolder < 1 ||
  !results.selectionText?.includes("已选 2 项") ||
  results.folderPagesAfterBatchMove < 3 ||
  !results.selectionCleared ||
  results.previewItems < 3 ||
  results.previewFiltered !== 1 ||
  !results.previewClosed ||
  !results.favoriteAfterMoveOpened?.includes("欢迎") ||
  !results.pinnedAfterMoveOpened?.includes("欢迎")
) {
  process.exitCode = 1;
}
if (
  results.splitAfterAdd !== 2 ||
  results.splitPreviewsAfterAdd !== 1 ||
  results.splitDividersAfterAdd !== 1 ||
  results.splitAfterEdgeDrop !== 3 ||
  !results.splitDragChanged ||
  !results.splitEqualized ||
  results.splitMaxFour !== 4 ||
  !results.splitAddDisabledAtFour ||
  results.splitStillFour !== 4 ||
  results.splitActiveIndex2 !== 1 ||
  results.splitAfterClose !== 3
) {
  process.exitCode = 1;
}
if (
  !(rootOrderBefore.length >= 2) ||
  rootOrderAfter[0] !== "未命名" ||
  rootOrderAfter[1] !== "未命名 2" ||
  JSON.stringify(rootOrderBefore) === JSON.stringify(rootOrderAfter) ||
  results.shortcutsGroups < 3 ||
  !results.shortcutsHasSplit ||
  !results.shortcutsClosed
) {
  process.exitCode = 1;
}
if (
  results.mathBlockCount !== 1 ||
  results.mathInlineCount !== 1 ||
  results.footnoteRefCount !== 1 ||
  !results.footnoteDefText?.includes("这是一个脚注") ||
  !results.mathMarkdown?.block ||
  !results.mathMarkdown?.inline ||
  !results.mathMarkdown?.footnote ||
  results.mathAfterRoundTrip?.block !== 1 ||
  results.mathAfterRoundTrip?.inline !== 1 ||
  results.mathAfterRoundTrip?.footnote !== 1
) {
  process.exitCode = 1;
}
if (
  results.columnsCount !== 2 ||
  !results.columnsMarkdown ||
  results.columnsAfterRoundTrip !== 1 ||
  !results.columnsLeftText?.includes("左栏内容") ||
  !results.columnsRightText?.includes("右栏内容") ||
  results.detailsDefaultSummary !== "折叠内容" ||
  !results.detailsMarkdown ||
  results.detailsBlocksAfterRoundTrip !== 1 ||
  results.detailsSummaryAfterRoundTrip !== "更多说明" ||
  !results.detailsContentAfterRoundTrip?.includes("隐藏内容")
) {
  process.exitCode = 1;
}

if (
  !results.blockDragOrderBefore?.[0]?.includes("未命名") ||
  results.blockDragOrderAfter?.[0] !== "第二段" ||
  !results.blockDragOrderAfter?.[1]?.includes("未命名")
) {
  process.exitCode = 1;
}
if (
  !results.errorStateText?.includes("无法打开页面") ||
  !results.errorStateCleared ||
  !results.treeKeyboardOpened?.includes("从这里开始")
) {
  process.exitCode = 1;
}
if (
  results.globalReplaceMatches < 2 ||
  !results.globalReplaceSummary?.includes("2 个页面") ||
  !results.globalReplaceOutcome?.includes("替换 2 个页面") ||
  !results.globalReplaceCurrent?.includes("统一新词") ||
  results.historyDiffLines < 2 ||
  results.historyDiffChanged < 1 ||
  !results.historyDiffClosed
) {
  process.exitCode = 1;
}
if (
  !results.shortcutCustomized?.includes("K") ||
  !results.shortcutCustomized?.includes("⌥") ||
  !results.shortcutConflict?.includes("新建页面") ||
  !results.customShortcutOpenedPalette ||
  !results.shortcutReset?.includes("⌘K") ||
  !results.styleOverrideApplied?.exists ||
  !results.styleOverrideApplied?.text.includes("#3366cc") ||
  !results.styleOverrideApplied?.text.includes("19px") ||
  results.styleOverrideApplied?.paper !== "sage" ||
  !results.styleOverrideCleared?.absent ||
  results.styleOverrideCleared?.paper === "sage"
) {
  process.exitCode = 1;
}
if (
  results.mermaidLanguage !== "mermaid" ||
  results.mermaidSvgCount < 1 ||
  !results.mermaidMarkdown ||
  results.mermaidAfterRoundTrip < 1 ||
  results.templateSeedCount < 2 ||
  results.templateSaved < 1 ||
  !results.templateCreatedContent?.includes("模板正文标记") ||
  !/^\d{4}-\d{2}-\d{2}$/.test(results.todayNoteLabel ?? "") ||
  !results.todayNoteContent?.includes("今日重点") ||
  results.todayNoteFolder < 1
) {
  process.exitCode = 1;
}
if (
  results.bubbleTooltips < 10 ||
  !results.annotationInkAnimated ||
  results.annotationStyles !== 12 ||
  results.annotationYellow < 1 ||
  results.annotationBlue < 1 ||
  !results.annotationNote?.includes("重点") ||
  !results.annotationMarkdown ||
  results.annotationRoundTrip < 1 ||
  results.minimapVisible < 1 ||
  results.minimapBlocks < 1
) {
  process.exitCode = 1;
}
if (
  results.langSettingsTitleEn !== "Appearance & Settings" ||
  results.langSidebarSearchEn !== "Search & commands" ||
  results.langTypographyEn !== "Typography" ||
  results.langSettingsTitleTw !== "外觀與設定" ||
  results.langSidebarNewPageTw !== "新增頁面" ||
  results.langRestored !== "外观与设置"
) {
  process.exitCode = 1;
}
if (
  results.aiWriteMenuActions !== 6 ||
  !results.aiWriteSelection?.includes("原始") ||
  !results.aiWriteResult?.includes("改写结果：") ||
  !results.aiWriteReplaced?.includes("改写结果：") ||
  !results.aiWriteUndone?.includes("这是需要改写的原始句子") ||
  results.aiWriteUndone?.includes("改写结果：") ||
  !results.aiWriteInserted?.includes("续写结果：") ||
  !results.aiWriteFromPalette?.trim() ||
  !results.aiSavedPageLabel?.includes("AI 回答") ||
  !results.aiSavedPageContent?.includes("Markdown")
) {
  process.exitCode = 1;
}
if (
  !results.agentApplied?.includes("来自 Agent 的写入") ||
  !results.agentApplied?.includes("新段落") ||
  results.agentUndone?.includes("来自 Agent 的写入") ||
  !results.agentUndone?.includes("参考来源") ||
  results.agentConflictText?.includes("冲突写入不应出现")
) {
  process.exitCode = 1;
}
