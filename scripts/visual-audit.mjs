// Visual QA under the browser mock backend: light/dark at 900x600,
// 1280x820 and 1680x960, with screenshots for every major dialog.
// Run with: node scripts/visual-audit.mjs (requires `pnpm dev`).
import { mkdirSync } from "node:fs";
import {
  disablePlaywrightFontWait,
  findBaseUrl,
  findBrowserExecutable,
  wrapScreenshots,
} from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");

const base = await findBaseUrl();
const out = process.env.TOME_SCREENSHOTS ?? "screenshots";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: findBrowserExecutable(chromium),
});
const errors = [];
const sizes = [
  ["900x600", 900, 600],
  ["1280x820", 1280, 820],
  ["1680x960", 1680, 960],
];
const schemes = ["light", "dark"];

async function openDialog(page, action) {
  await action();
  await page.waitForTimeout(350);
}

async function palette(page, query) {
  await page.keyboard.press("Meta+K");
  await page.waitForSelector(".palette", { timeout: 2000 });
  await page.locator(".palette-input-row input").fill(query);
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
}

for (const scheme of schemes) {
  for (const [label, width, height] of sizes) {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: scheme,
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    wrapScreenshots(page);
    page.on("pageerror", (e) => errors.push(`${label}/${scheme}: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`${label}/${scheme}: ${m.text()}`); });
    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForSelector(".app-shell", { timeout: 15000 });
    await page.locator(".tree-page", { hasText: "从这里开始" }).click();
    await page.waitForSelector(".tome-prose", { timeout: 5000 });
    await page.waitForTimeout(500);
    const root = await page.evaluate(() => ({
      scheme: document.documentElement.dataset.spaceMode,
      paper: document.documentElement.dataset.paper,
    }));
    console.log(label, scheme, root);
    await page.screenshot({ path: `${out}/v012-${scheme}-${label}-main.png` });
    // Organize both previews using the existing browser mock.
    await page.evaluate(async () => {
      const { ipc } = await import("/src/lib/ipc.ts");
      const { useAppStore } = await import("/src/store/app.ts");
      await ipc.aiSaveModel({ ...await ipc.aiModelConfig(), kind: "account", accountModel: "preview-chat" });
      await useAppStore.getState().refreshLocalAi();
      useAppStore.getState().openAiOrganize();
    });
    await page.locator(".organize-start").click();
    await page.locator(".organize-citation").first().waitFor();
    await page.screenshot({ path: `${out}/organize-${scheme}-${label}-doc.png` });
    await page.locator('.organize-mode-btn[data-mode="html"]').click();
    await page.locator(".organize-html-preview").locator(".organize-citation").first().waitFor();
    await page.screenshot({ path: `${out}/organize-${scheme}-${label}-html.png` });
    await page.locator(".organize-close").click();
    // AI panel
    await page.keyboard.press("Meta+J");
    await page.waitForSelector(".ai-panel", { timeout: 3000 });
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${out}/v012-${scheme}-${label}-ai.png` });
    await page.keyboard.press("Meta+J");
    await page.waitForTimeout(250);
    // Mind map and editor, side by side at every window width.
    await page.locator("[data-mindmap-toggle]").click();
    await page.locator(".mindmap-panel .mindmap-node.kind-root").waitFor({ timeout: 3000 });
    await page.waitForTimeout(350);
    const sideBySide = await page.evaluate(() => {
      const editor = document.querySelector("#editor-scroll").getBoundingClientRect();
      const map = document.querySelector(".mindmap-panel").getBoundingClientRect();
      const controls = document.querySelector(".mindmap-head");
      return editor.width > 0 && editor.right <= map.left + 1 && map.right <= innerWidth + 1 &&
        controls.scrollWidth <= controls.clientWidth + 1;
    });
    if (!sideBySide) errors.push(`${label}/${scheme}: mind map layout overflow`);
    await page.screenshot({ path: `${out}/v012-${scheme}-${label}-mindmap.png` });
    await page.locator(".mindmap-close").click();
    await page.locator(".mindmap-panel").waitFor({ state: "detached", timeout: 3000 });
    // Settings
    await page.keyboard.press("Meta+Comma");
    await page.waitForSelector(".settings-modal", { timeout: 3000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/v012-${scheme}-${label}-settings.png` });
    await page.locator(".settings-modal .m3-modal-head .icon-btn").click();
    await page.waitForTimeout(200);
    if (label === "1280x820") {
      // Command palette
      await page.keyboard.press("Meta+K");
      await page.waitForSelector(".palette", { timeout: 2000 });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-palette.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      // Tools menu
      await page.locator('.doc-toolbar .toolbar-right button[title="工具"]').click();
      await page.waitForSelector(".glass-menu", { timeout: 2000 });
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-tools.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      // Library
      await palette(page, "资料库");
      await page.waitForSelector(".library-modal", { timeout: 3000 });
      await page.locator(".m3-tab", { hasText: "最近删除" }).click();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-library.png` });
      await page.locator(".library-modal .m3-modal-head .icon-btn").click();
      await page.waitForTimeout(200);
      // Templates
      await palette(page, "模板");
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-templates.png` });
      const tplClose = page.locator(".m4-modal .icon-btn, .m4-dialog .icon-btn, .m4-modal-head .icon-btn").first();
      if (await tplClose.count()) await tplClose.click().catch(() => {});
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(200);
      // Shortcuts
      await page.keyboard.press("Meta+/");
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-shortcuts.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      // Find bar
      await page.locator(".tome-prose p").first().click();
      await page.keyboard.press("Meta+F");
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-find.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      // Rename prompt
      await page.locator('.doc-toolbar .toolbar-right button[title="工具"]').click();
      await page.locator(".glass-menu-item", { hasText: "重命名" }).click();
      await page.waitForSelector(".modal-input", { timeout: 2000 });
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-prompt.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      // Destructive confirm
      await page.locator('.doc-toolbar .toolbar-right button[title="工具"]').click();
      await page.locator(".glass-menu-item", { hasText: "移动到最近删除" }).click();
      await page.waitForSelector(".modal-card .btn-danger", { timeout: 2000 });
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-confirm.png` });
      await page.locator(".modal-card .btn-ghost").click();
      await page.waitForTimeout(200);
      // AI writing dialog (selection + command palette)
      await page.locator(".tome-prose p").first().click();
      await page.keyboard.press("Meta+A");
      await palette(page, "AI 写作");
      await page.waitForSelector(".ai-write-modal", { timeout: 3000 });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-ai-write.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      // Global replace
      await page.keyboard.press("Meta+Shift+R");
      await page.waitForSelector(".m4-replace-modal", { timeout: 3000 });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-global-replace.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      // History
      await page.locator('.doc-toolbar .toolbar-right button[title="工具"]').click();
      await page.locator(".glass-menu-item", { hasText: "版本历史" }).click();
      await page.waitForSelector(".history-modal", { timeout: 3000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-history.png` });
      await page.locator(".history-modal .m3-modal-head .icon-btn").click();
      await page.waitForTimeout(200);
      // Page customize
      await page.locator('.doc-toolbar .toolbar-right button[title="工具"]').click();
      await page.locator(".glass-menu-item", { hasText: "页面图标与封面" }).click();
      await page.waitForSelector(".page-customize-modal", { timeout: 3000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-customize.png` });
      await page.locator(".page-customize-modal .m3-modal-head .icon-btn").click();
      await page.waitForTimeout(200);
      // Sync manager
      await page.locator(".account-row").click();
      await page.locator(".glass-menu-item", { hasText: "同步管理" }).click();
      await page.waitForSelector(".sync-manager", { timeout: 3000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-sync.png` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      // Database
      await palette(page, "新建数据库");
      await page.waitForSelector(".db-table", { timeout: 4000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-database.png` });
      // Whiteboard (needs a Markdown page as the active page)
      await page.locator(".tree-page", { hasText: "从这里开始" }).click();
      await page.waitForSelector(".tome-prose", { timeout: 5000 });
      await page.waitForTimeout(300);
      await palette(page, "新建白板");
      await page.waitForSelector(".whiteboard-modal .excalidraw", { timeout: 12000 });
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${out}/v012-${scheme}-${label}-whiteboard.png` });
      await page.locator(".whiteboard-close").click();
      await page.waitForTimeout(300);
    }
    await context.close();
  }
}
console.log(JSON.stringify({ errors }, null, 2));
await browser.close();
if (errors.length) process.exitCode = 1;
