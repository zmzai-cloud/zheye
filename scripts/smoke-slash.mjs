import assert from "node:assert/strict";
import { chromium } from "playwright";
import { findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.route("https://example.org/**", route => route.fulfill({ body: "Example" }));
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();
  const menu = page.locator(".slash-menu:not(.slash-submenu)");
  const active = menu.locator(".is-active .slash-label");
  const markdown = () => page.evaluate(async () => (await import("/src/lib/editorBridge.ts")).getEditorMarkdown());
  const start = async (query = "", long = false) => {
    await page.evaluate(async long => {
      const { isTauri, ipc } = await import("/src/lib/ipc.ts");
      if (isTauri()) throw Error("Mock only");
      const { useAppStore } = await import("/src/store/app.ts");
      const store = useAppStore.getState();
      const id = store.activeSpaceId;
      const file = await ipc.vaultCreatePage(id, null, "编辑笔记" + Date.now());
      await ipc.vaultWrite(id, file.path, "# 编辑笔记" + (long ? "\n\n正文".repeat(36) : ""), file.hash);
      await store.refreshTree();
      await store.openPage(file.path);
    }, long);
    await page.locator(".tome-prose h1", { hasText: "编辑笔记" }).click();
    await page.keyboard.press("Meta+ArrowDown");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("/" + query);
    await menu.waitFor();
  };

  await start();
  const sub = page.locator(".slash-submenu");
  const charts = menu.locator('[data-command="图表与白板"]');
  const items = await menu.locator(".slash-item:not([aria-haspopup])").count();
  let total = items;
  for (const group of await menu.locator("[aria-haspopup]").all()) {
    await group.click();
    total += await sub.locator(".slash-item").count();
  }
  assert.equal(total, 38);
  await charts.hover();
  await sub.locator('[data-command="flowchart"]').waitFor();
  assert.equal(await sub.locator(".slash-item").count(), 9);
  for (const mode of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: mode });
    for (const [width, height] of [[900, 600], [1280, 820], [1680, 960]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      const bounds = await menu.boundingBox();
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= height && bounds.x + bounds.width <= width);
      assert.ok(await page.locator(".slash-item").evaluateAll(rows => rows.every(row => {
        const center = el => { const r = el.getBoundingClientRect(); return r.y + r.height / 2; };
        return row.scrollWidth <= row.clientWidth &&
          [...row.children].every(el => Math.abs(center(row) - center(el)) < 1);
      })));
      const second = await sub.boundingBox();
      const parentRow = await charts.boundingBox();
      const firstRow = await sub.locator(".slash-item").first().boundingBox();
      if (parentRow.y + second.height < height - 10) assert.ok(Math.abs(parentRow.y - firstRow.y) < 1);
      assert.ok(second.y >= 0 && second.y + second.height <= height && second.x >= 0 &&
        second.x + second.width <= width && (second.x >= bounds.x + bounds.width || second.x + second.width <= bounds.x));
      if (process.env.TOME_SCREENSHOTS) {
        const x = Math.floor(Math.min(bounds.x, second.x)) - 6;
        const y = Math.floor(Math.min(bounds.y, second.y)) - 6;
        await page.screenshot({
          clip: { x, y, width: Math.ceil(Math.max(bounds.x + bounds.width, second.x + second.width)) - x + 6,
            height: Math.ceil(Math.max(bounds.y + bounds.height, second.y + second.height)) - y + 6 },
          path: process.env.TOME_SCREENSHOTS + "/slash-" + mode + width + ".png",
        });
      }
    }
  }
  await page.keyboard.press("ArrowUp");
  assert.equal(await sub.locator(".is-active .slash-label").textContent(), "手绘白板");
  await page.keyboard.press("ArrowLeft");
  await sub.waitFor({ state: "detached" });
  assert.equal(await active.textContent(), "图表与白板");
  await page.keyboard.press("ArrowRight");
  await sub.waitFor();
  await page.keyboard.press("Escape");
  await sub.waitFor({ state: "detached" });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  assert.equal(await sub.locator(".is-active .slash-label").textContent(), "脚注");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowDown");
  assert.equal(await active.textContent(), "正文");
  assert.equal(await menu.evaluate(el => el.scrollTop), 0);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 900, height: 600 });
  await start("", true);
  await page.waitForTimeout(300);
  const atBottom = await menu.boundingBox();
  assert.ok(atBottom.y > 0 && atBottom.y + atBottom.height <= 600);
  const caretTop = await page.evaluate(() => window.getSelection().getRangeAt(0).getBoundingClientRect().top);
  assert.ok(atBottom.y + atBottom.height < caretTop, "menu should flip above the last line");
  // Move the editor into the right half to simulate a narrow split pane.
  const offset = await page.addStyleTag({ content: ".tome-prose { padding-left: 360px !important; }" });
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await charts.click();
  await page.waitForTimeout(190);
  assert.ok((await sub.boundingBox()).x < (await menu.boundingBox()).x, "submenu should flip left");
  await offset.evaluate(node => node.remove());
  await page.keyboard.insertText("网页");
  assert.equal(await active.textContent(), "嵌入网页");
  await menu.locator(".is-active").click();
  const prompt = page.locator(".modal-input");
  await prompt.fill("https://example.org/test");
  await prompt.press("Enter");
  await page.locator(".web-embed iframe").waitFor();
  assert.ok((await markdown()).includes("zheye:embed"));
  for (const [query, expected] of [
    ["link", "https://example.org/test"], ["wiki", "[[编辑笔记]]"],
    ["tip", "[!TIP]"], ["important", "[!IMPORTANT]"], ["warning", "[!WARNING]"],
    ["caution", "[!CAUTION]"], ["html", "```html"], ["date", /\d{4}-\d\d-\d\d/], ["time", /\d\d:\d\d/],
  ]) {
    await start(query);
    await page.keyboard.press("Enter");
    if (query === "wiki" || query === "link") {
      await prompt.fill(query === "wiki" ? "编辑笔记" : "https://example.org/test");
      await prompt.press("Enter");
    }
    const text = await markdown();
    assert.ok(typeof expected === "string" ? text.includes(expected) : expected.test(text), query + " " + text);
  }
  await start("embed");
  await page.keyboard.press("Enter");
  await prompt.fill("file:///tmp/test.html");
  await prompt.press("Enter");
  await page.locator(".toast", { hasText: "请输入有效的 HTTPS 地址" }).waitFor();
  assert.equal(await page.locator(".web-embed").count(), 0);
  await start("wiki");
  await page.keyboard.press("Enter");
  await prompt.waitFor();
  await prompt.press("Escape");
  assert.ok(!(await markdown()).includes("[["));
  await page.setViewportSize({ width: 1280, height: 820 });
  for (const [query, header] of [
    ["流程图", "flowchart"], ["时序图", "sequenceDiagram"], ["状态图", "stateDiagram-v2"],
    ["时间线", "timeline"], ["mindmap", "mindmap"], ["gantt", "gantt"], ["饼图", "pie"], ["er", "erDiagram"],
  ]) {
    await start(query);
    await page.keyboard.press("Enter");
    const text = await markdown();
    assert.ok(text.includes("```mermaid\n" + header), text);
    await page.locator(".mermaid-diagram svg, .mermaid-error").first().waitFor({ timeout: 12000 });
    assert.equal(await page.locator(".mermaid-error").count(), 0, query);
    await page.keyboard.insertText("继续写");
    assert.ok((await markdown()).trim().endsWith("```\n\n继续写"), await markdown());
    const saved = await page.evaluate(async () => {
      const { useAppStore } = await import("/src/store/app.ts");
      const { ipc } = await import("/src/lib/ipc.ts");
      const store = useAppStore.getState();
      const path = store.page.path;
      await store.flushSave();
      const disk = await ipc.vaultRead(store.activeSpaceId, path);
      await store.openPage("从这里开始.md");
      return { path, content: disk.content };
    });
    assert.ok(saved.content.includes(text.trim()), query);
    await page.locator(".mermaid-diagram").waitFor({ state: "detached" });
    await page.evaluate(async path => {
      const { useAppStore } = await import("/src/store/app.ts");
      await useAppStore.getState().openPage(path);
    }, saved.path);
    await page.locator(".mermaid-diagram svg").first().waitFor();
    assert.ok((await markdown()).includes(text.trim()), query);
    if (header === "flowchart") {
      const previous = await page.locator(".mermaid-diagram svg").first().getAttribute("id");
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForFunction(id => {
        const svg = document.querySelector(".mermaid-diagram svg");
        return svg && svg.id !== id;
      }, previous, { timeout: 4000 });
      assert.ok((await markdown()).includes(text.trim()));
    }
  }
  await start();
  const focused = () => page.evaluate(async () =>
    (await import("/src/store/app.ts")).useAppStore.getState().focusMode);
  await page.evaluate(async () => (await import("/src/store/app.ts")).useAppStore.getState().toggleFocusMode());
  await charts.click();
  await sub.waitFor();
  await page.keyboard.press("Escape");
  await sub.waitFor({ state: "detached" });
  assert.ok(await focused(), "closing a submenu must keep focus mode");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.ok(await focused(), "closing the menu must keep focus mode");
  await page.keyboard.press("Escape");
  assert.equal(await focused(), false);

  await start();
  await charts.hover();
  const board = sub.locator('[data-command="whiteboard"]');
  await board.waitFor();
  await page.waitForTimeout(180);
  const target = await board.boundingBox();
  await page.mouse.move(target.x + 30, target.y + target.height / 2, { steps: 24 });
  await board.click();
  await page.locator(".whiteboard-modal .excalidraw").waitFor({ timeout: 12000 });
  await page.locator(".whiteboard-close").click();
  assert.ok((await markdown()).includes(".excalidraw.svg"));
  assert.deepEqual(errors, []);
  console.log("Slash menu smoke passed");
} finally {
  await browser.close();
}
