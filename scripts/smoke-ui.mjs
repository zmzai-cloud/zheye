// Browser-level UI smoke test for the Vite dev build with the mock IPC layer.
// Run with: node scripts/smoke-ui.mjs  (requires `pnpm dev` to be running)
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.TOME_UI_URL ?? "http://127.0.0.1:1420";
const outDir = process.env.TOME_SCREENSHOTS ? process.env.TOME_SCREENSHOTS + "/" : new URL("../screenshots/", import.meta.url).pathname;
mkdirSync(outDir, { recursive: true });

const executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch({ headless: true, executablePath });
const context = await browser.newContext({
  viewport: { width: 1280, height: 820 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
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

// AI memory panel (mock stream): ask, verify sources/citations, open citation.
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
await syncItems.first().uncheck();
await page.locator(".sync-manager .primary-btn").click();
await page.getByText(`本次已同步 ${countBeforeSync - 1} 项。`, { exact: false }).waitFor({ timeout: 3000 });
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
results.themeColors = await settingsModal.locator(".theme-color-field input").count();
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
await page.keyboard.type("资料库");
await page.waitForTimeout(250);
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
await page.locator(".code-lang-select").selectOption("typescript");
await page.waitForTimeout(300);
results.codeLanguage = await page.locator(".code-lang-select").inputValue();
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
results.mermaidLanguage = await page.locator(".tome-code-block .code-lang-select").inputValue();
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
await page.keyboard.type("资料库");
await page.waitForTimeout(250);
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
  "---\ncard: true\ncover: ../assets/demo.svg\ncover-fit: cover\ncover-x: 50\ncover-y: 50\n---\n# 测试卡片\n\n卡片正文：用于嵌入测试。\n",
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
await page.keyboard.type("资料库");
await page.waitForTimeout(250);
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
await page.keyboard.type("新建页面");
await page.waitForTimeout(250);
await page.keyboard.press("Enter");
await page.waitForFunction(
  () => !document.querySelector(".doc-toolbar .crumb-current")?.textContent?.includes("测试卡片"),
  { timeout: 4000 },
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

// M4.3: document mind map — layout modes, preview, collapse and keyboard navigation.
await page.waitForTimeout(300);
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette", { timeout: 2000 });
await page.locator(".palette-input-row input").fill("思维导图");
await page.waitForTimeout(300);
await page.keyboard.press("Enter");
await page.waitForSelector(".mindmap-modal", { timeout: 3000 });
results.mindmapNodes = await page.locator(".mindmap-node").count();
results.mindmapSingle = await page.locator(".mindmap-modal.is-single").count();
await page.locator(".mindmap-mode-btn", { hasText: "双侧" }).click();
await page.waitForTimeout(200);
results.mindmapBoth = await page.locator(".mindmap-modal.is-both").count();
await page.locator(".mindmap-node.kind-paragraph").first().click();
await page.waitForTimeout(150);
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
await page.waitForTimeout(200);
results.mindmapClosed = (await page.locator(".mindmap-modal").count()) === 0;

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
const addProperty = async (name, type, extra) => {
  await page.locator(".db-prop-draft label").first().locator("input").fill(name);
  await page.locator(".db-prop-draft select").first().selectOption(type);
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
await firstRow.locator(".db-cell-select").selectOption("进行中");
await page.waitForTimeout(350);
await firstRow.locator('input[type="date"]').fill("2026-12-25");
await firstRow.locator('input[type="date"]').press("Enter");
await page.waitForTimeout(500);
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
  await page.locator(".db-add-view").selectOption(type);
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
await page.locator(".db-query-bar label").nth(0).locator("select").selectOption("预算");
await page.waitForTimeout(500);
results.dbSortFirst = await page.locator(".db-table tbody tr").first().locator(".db-cell-input").first().inputValue();
await page.locator(".db-dir-btn").click();
await page.waitForTimeout(500);
results.dbSortDescFirst = await page.locator(".db-table tbody tr").first().locator(".db-cell-input").first().inputValue();
await page.locator(".db-query-bar label").nth(1).locator("select").first().selectOption("状态");
await page.waitForTimeout(300);
await page.locator(".db-query-bar label").nth(1).locator("select").nth(1).selectOption("equals");
await page.locator(".db-filter-input").fill("完成");
await page.locator(".db-filter-input").press("Enter");
await page.waitForTimeout(500);
results.dbFilterRowCount = await page.locator(".db-table tbody tr").count();
results.dbFilterSummary = await page.locator(".db-footer-count").innerText();
await page.locator(".db-query-bar label").nth(1).locator("select").first().selectOption("");
await page.waitForTimeout(400);
await page.locator(".db-query-bar label").nth(2).locator("select").selectOption("状态");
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
await guide.getByText("打开问答").click();
await guide.getByText("完成引导").click();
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
  results.mindmapNodes < 3 ||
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
