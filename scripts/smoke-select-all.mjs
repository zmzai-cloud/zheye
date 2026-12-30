// Run with pnpm dev. The mock keeps both split notes out of real workspaces.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

const mod = process.platform === "darwin" ? "Meta" : "Control";
const title = "容器选择测试";
const code = [
  ["mermaid", "flowchart LR\nA[入口] --> B[出口]"],
  ["html", "<div>独立网页</div>"],
  ["typescript", "const size = 12;\nconsole.log(size);"],
  ["python", ""],
];
const content = [
  `# ${title}`,
  "普通正文开头。",
  ...code.map(([language, body]) => ["```" + language, body, "```"].join("\n")),
  "| 列一 | 列二 |\n| --- | --- |\n| 单元格甲 | 单元格乙 |",
  "> 引用段一\n>\n> 引用段二",
  "- [ ] 任务甲\n- [x] 任务乙",
  '<div class="tome-columns">\n<div class="tome-column">\n\n左栏第一段\n\n左栏第二段\n\n</div>\n<div class="tome-column">\n\n右栏保留\n\n```js\nconst nested = 1;\n```\n\n</div>\n</div>',
  "<details>\n<summary>更多</summary>\n\n折叠区域一\n\n折叠区域二\n\n</details>",
  "普通正文结尾。",
].join("\n\n");

const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();
  await page.evaluate(async ({ title, content }) => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Browser mock only");
    const { useAppStore } = await import("/src/store/app.ts");
    const store = useAppStore.getState();
    await ipc.vaultCreatePage(store.activeSpaceId, null, title, content);
    await store.refreshTree();
  }, { title, content });

  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.locator("[data-split-toggle]").click();
  await page.locator(".palette-input-row input").fill(title);
  await page.locator(".palette-item", { hasText: title }).click();
  const other = page.locator(".pane-preview-prose");
  await other.locator("h1", { hasText: "从这里开始" }).waitFor();
  const before = await other.textContent();
  const editor = page.locator(".split-pane.is-active .tome-prose:not(.nested-prose)");
  await editor.locator("h1", { hasText: title }).waitFor();

  const select = async (scope, expected, label, trigger = scope) => {
    await trigger.click();
    for (let press = 1; press <= 2; press++) {
      await page.keyboard.press(`${mod}+a`);
      const actual = await scope.evaluate(el => {
        const selection = window.getSelection();
        return {
          inside: el.contains(selection.anchorNode) && el.contains(selection.focusNode),
          collapsed: selection.isCollapsed,
          text: selection.toString().replace(/\n+/g, "\n"),
        };
      });
      assert.deepEqual(actual, { inside: true, collapsed: !expected, text: expected },
        `${label}: select all #${press} escaped its container or missed content`);
    }
  };

  const replaceAndUndo = async (scope, expected, label, trigger) => {
    const original = await scope.textContent();
    await select(scope, expected, label, trigger);
    if (label === "mermaid") assert.equal(await page.locator(".bubble-toolbar").count(), 0);
    const replacement = "替换当前内容";
    await page.keyboard.insertText(replacement);
    assert.equal(await scope.textContent(), replacement, `${label}: replace`);
    assert.equal(await editor.locator("h1").textContent(), title);
    assert.ok((await editor.textContent()).includes("普通正文结尾。"));
    await page.keyboard.press(`${mod}+z`);
    assert.equal(await scope.textContent(), original, `${label}: undo`);
  };

  const block = language => editor.locator(`.tome-code-block:has(.code-lang-select[data-value="${language}"])`);
  await block("mermaid").locator(".mermaid-diagram svg").waitFor({ timeout: 10000 });
  for (const [language, source] of code) {
    if (language === "html") await block(language).getByText("预览 HTML").click();
    // Switching from a rendered preview should already put the caret inside the source.
    const trigger = ["mermaid", "html"].includes(language) ? block(language).getByText("编辑源码") : undefined;
    await replaceAndUndo(block(language).locator(".code-block-content"), source, language, trigger);
  }

  const source = block("mermaid").locator(".code-block-content");
  await source.click();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowRight");
  assert.equal(await page.evaluate(() => getSelection().toString().length), 1);
  // WebKit dispatches selectstart directly to the focused editing host for
  // Edit → Select All. A selection starting on text must remain untouched.
  assert.equal(await source.evaluate(el => el.firstChild.dispatchEvent(
    new Event("selectstart", { bubbles: true, cancelable: true }))), true);
  assert.equal(await editor.evaluate(el => el.dispatchEvent(
    new Event("selectstart", { bubbles: true, cancelable: true }))), false);
  assert.equal(await page.evaluate(() => getSelection().toString()), code[0][1]);
  await page.keyboard.press("Backspace");
  assert.equal(await source.textContent(), "");
  await page.keyboard.press(`${mod}+z`);
  assert.equal(await source.textContent(), code[0][1]);
  await select(source, code[0][1], "paste into Mermaid");
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "sequenceDiagram\nA->>B: 测试");
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  });
  assert.equal(await source.textContent(), "sequenceDiagram\nA->>B: 测试");
  assert.equal(await editor.locator("h1").textContent(), title);
  await page.keyboard.press(`${mod}+z`);
  assert.equal(await source.textContent(), code[0][1]);
  assert.equal(await block("typescript").locator(".code-block-content").textContent(), code[2][1]);

  await replaceAndUndo(editor.locator("th").first(), "列一", "table header");
  await replaceAndUndo(editor.locator("td").first(), "单元格甲", "table cell");
  assert.equal(await editor.locator("td").last().textContent(), "单元格乙");
  await replaceAndUndo(editor.locator("blockquote"), "引用段一\n引用段二", "quote");
  await replaceAndUndo(editor.locator("li p").first(), "任务甲", "task");
  assert.equal(await editor.locator("li p").last().textContent(), "任务乙");

  const columns = editor.locator(".tome-column .nested-prose");
  await replaceAndUndo(columns.first(), "左栏第一段\n左栏第二段", "left column");
  await replaceAndUndo(columns.last().locator("pre code"), "const nested = 1;", "nested code");
  assert.equal(await columns.last().locator("p").first().textContent(), "右栏保留");
  const details = editor.locator(".tome-details-content .nested-prose");
  if (!await details.isVisible()) await editor.locator(".details-toggle").click();
  await replaceAndUndo(details, "折叠区域一\n折叠区域二", "details");
  const summary = editor.locator(".details-summary-input");
  await summary.click();
  await page.keyboard.press(`${mod}+a`);
  assert.ok(await summary.evaluate(input => document.activeElement === input &&
    input.selectionStart === 0 && input.selectionEnd === input.value.length && input.value === "更多"));

  // Ordinary text keeps full-document selection, limited to the active split.
  await editor.locator("p", { hasText: "普通正文开头" }).click();
  await page.keyboard.press(`${mod}+a`);
  const all = await page.evaluate(() => window.getSelection().toString());
  assert.ok(all.includes(title) && all.includes("普通正文结尾。"));
  assert.ok(!all.includes("从这里开始"));

  // Full-page Markdown source is a separate editor with its own keymap.
  await page.keyboard.press(`${mod}+Shift+M`);
  const markdown = page.locator(".source-editor .cm-content");
  await markdown.locator(".cm-line").first().click();
  await page.keyboard.press(`${mod}+a`);
  assert.ok(await markdown.evaluate(el => {
    const sel = getSelection();
    return el.contains(sel.anchorNode) && el.contains(sel.focusNode) &&
      sel.toString().includes("容器选择测试") && sel.toString().includes("普通正文结尾。");
  }), "source mode should keep selection inside CodeMirror");
  assert.equal(await other.textContent(), before);
  assert.deepEqual(errors, []);
  console.log(`Select-all smoke passed (${mod}+A): code, cells, quote, task, nested editors, source, split, paste, delete and undo`);
} finally {
  await browser.close();
}
