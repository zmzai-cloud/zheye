// Performance check for large documents and many pages using the browser mock.
// Run with a fresh `pnpm dev` (no HMR-invalidated modules):
//   node scripts/perf-ui.mjs
import {
  disablePlaywrightFontWait,
  findBaseUrl,
  findBrowserExecutable,
} from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const base = await findBaseUrl();
const browser = await chromium.launch({
  headless: true,
  executablePath: findBrowserExecutable(chromium),
});
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.setDefaultTimeout(120000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});

await page.goto(base, { waitUntil: "networkidle" });
await page.waitForSelector(".app-shell");
await page.waitForTimeout(300);

const seed = await page.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  const { useAppStore } = await import("/src/store/app.ts");
  const created = await ipc.vaultCreatePage("sp_mock", null, "大文档");
  let body = "# 大文档\n\n";
  let index = 0;
  while (body.length < 1024 * 1024) {
    if (index % 40 === 0) body += "## 性能测试小节\n\n";
    body += "折页是一个本地优先的个人知识库，页面就是磁盘上的普通 Markdown 文件。支持中文排版、双向链接、公式、表格和 AI 问答。\n\n";
    if (index % 10 === 0) body += `- 条目 ${index}\n\n`;
    index += 1;
  }
  body += "大文档结尾标记\n";
  await ipc.vaultWrite("sp_mock", created.path, body, created.hash);
  await useAppStore.getState().refreshTree();
  return { path: created.path, bytes: body.length, blocks: (body.match(/\n\n/g) ?? []).length };
});

const openStart = performance.now();
await page.locator(".tree-page", { hasText: "大文档" }).click();
await page.waitForFunction(
  () => document.querySelector(".tome-prose")?.textContent?.includes("大文档结尾标记"),
  null,
  { timeout: 30000 },
);
const openMs = performance.now() - openStart;

const editorStats = await page.evaluate(async () => {
  const { serializeMarkdown } = await import("/src/lib/inlineMarks.ts");
  const { useAppStore } = await import("/src/store/app.ts");
  const { ipc } = await import("/src/lib/ipc.ts");
  const editor = document.querySelector(".tome-prose").editor;
  const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

  const lastPos = editor.state.doc.content.size - 1;
  editor.commands.setTextSelection(lastPos);
  const endTimes = [];
  for (let index = 0; index < 20; index += 1) {
    const started = performance.now();
    editor.commands.insertContent("字");
    endTimes.push(performance.now() - started);
  }
  editor.commands.setTextSelection(Math.floor(editor.state.doc.content.size / 2));
  const midTimes = [];
  for (let index = 0; index < 20; index += 1) {
    const started = performance.now();
    editor.commands.insertContent("字");
    midTimes.push(performance.now() - started);
  }

  const jsons = JSON.stringify(editor.getJSON());
  const serializeStart = performance.now();
  const markdown = serializeMarkdown(editor);
  const serializeMs = performance.now() - serializeStart;
  const saveStart = performance.now();
  await useAppStore.getState().flushSave();
  const saveMs = performance.now() - saveStart;
  const disk = await ipc.vaultRead("sp_mock", "大文档.md");
  return {
    contentBytes: markdown.length,
    jsonBytes: jsons.length,
    blockCount: editor.state.doc.childCount,
    typingEndAvgMs: average(endTimes),
    typingEndMaxMs: Math.max(...endTimes),
    typingMidAvgMs: average(midTimes),
    typingMidMaxMs: Math.max(...midTimes),
    serializeMs,
    saveMs,
    saved: disk.content === markdown,
  };
});

const many = await page.evaluate(async () => {
  const { ipc } = await import("/src/lib/ipc.ts");
  const { useAppStore } = await import("/src/store/app.ts");
  const seedStart = performance.now();
  for (let index = 0; index < 1000; index += 1) {
    await ipc.vaultCreatePage("sp_mock", null, `压测页面 ${index}`);
  }
  const seedMs = performance.now() - seedStart;
  const refreshStart = performance.now();
  await useAppStore.getState().refreshTree();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const treeRefreshMs = performance.now() - refreshStart;
  const searchStart = performance.now();
  const hits = await ipc.searchQuery("sp_mock", "压测页面 999", 8);
  const searchMs = performance.now() - searchStart;
  return {
    seedMs,
    treeRefreshMs,
    searchMs,
    hits: hits.length,
    renderedTreeNodes: document.querySelectorAll(".tree-page").length,
  };
});

const switchStart = performance.now();
await page.locator(".tree-page", { hasText: "压测页面 999" }).click();
await page.waitForFunction(
  () => document.querySelector(".split-pane.is-active .tome-prose")?.textContent?.includes("压测页面 999"),
  null,
  { timeout: 10000 },
);
const switchMs = performance.now() - switchStart;

const paletteStart = performance.now();
await page.keyboard.press("Meta+K");
await page.waitForSelector(".palette");
await page.locator(".palette-input-row input").fill("压测页面 12");
await page.waitForFunction(
  () =>
    [...document.querySelectorAll(".palette-item")].some((item) =>
      item.textContent?.includes("压测页面 12"),
    ),
  null,
  { timeout: 5000 },
);
const paletteMs = performance.now() - paletteStart;
const paletteItems = await page.locator(".palette-item").count();
await page.keyboard.press("Escape");

console.log(JSON.stringify({
  largeDocument: { ...seed, openMs, ...editorStats },
  manyPages: { ...many, switchMs, paletteMs, paletteItems },
  errors,
}, null, 2));
await browser.close();
if (errors.length) process.exitCode = 1;
