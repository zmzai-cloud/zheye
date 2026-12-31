import assert from "node:assert/strict";
import { chromium } from "playwright";
import { findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

const live = process.env.ZHEYE_SHARE_LIVE === "1";
const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.setDefaultTimeout(6500);
const errors = [];
page.on("pageerror", (e) => {
  console.log(e.message);
  errors.push(e.message);
});
const reader = await browser.newPage();
const ui = (name) => page.getByRole("button", { name, exact: true });
const shot = async (p, name) => {
  if (process.env.ZHEYE_SHOTS) await p.screenshot({ path: process.env.ZHEYE_SHOTS + "/" + name + ".png" });
};
try {
  if (!live)
    await page.route("**/src/lib/share.ts*", async (route) => {
      const res = await route.fetch();
      await route.fulfill({
        response: res,
        body: (await res.text()).replaceAll("https://zheye.zmzai.cloud/s/", "http://127.0.0.1:17847/s/"),
      });
    });
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();
  await page.waitForTimeout(400);
  await page.evaluate(async () => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Mock only");
    const store = (await import("/src/store/app.ts")).useAppStore.getState();
    const id = store.activeSpaceId;
    const file = await ipc.vaultCreatePage(id, null, "西湖的一个早晨");
    const md = [
      "# 西湖的一个早晨",
      "![晨光](assets/demo.svg)",
      "## 断桥",
      "七点沿着白堤向西走。参见[参考链接](https://example.org/reference)。",
      "## 孤山",
      "> 坐在湖边，慢慢吃一顿早饭。",
      "- [x] 相机",
      "- [ ] 雨伞",
      "| 时间 | 地点 |\n| --- | --- |\n| 07:00 | 断桥 |",
      "\n```js\nconst longLine = '" + "abc".repeat(60) + "';\n```",
    ].join("\n\n");
    await ipc.vaultWrite(id, file.path, md, file.hash);
    await store.refreshTree();
  });
  await page.locator(".tree-page", { hasText: "西湖的一个早晨" }).first().click();
  await page.locator(".tome-prose img").first().waitFor();
  await page.evaluate(async () => {
    const { capture, reader } = await import("/src/lib/share.ts");
    const root = document.createElement("article");
    root.innerHTML =
      '<h1>文档</h1><div class="tome-card-embed">private-card</div><pre class="is-mermaid-hidden">private-code</pre><a href="file:///private-path">附件</a><img src="data:,missing">';
    const html = reader(capture(root, "<script>alert(1)</script>"));
    if (/private-|<script>|data:,missing/.test(html)) throw Error("Snapshot leaked hidden data");
  });
  await ui("分享").click();
  await page.locator(".sh-scope").waitFor();
  await page.keyboard.press("Meta+K");
  await page.waitForTimeout(120);
  assert.equal(await page.locator(".palette").count(), 0, "Share dialog must guard global shortcuts");
  await page.waitForTimeout(260);
  await shot(page, "share");
  await ui("预览").click();
  const preview = page.frameLocator(".share-panel iframe");
  await preview.locator("h1").waitFor();
  await preview.locator("details summary").click();
  await preview.locator("details a").last().click();
  await page.waitForTimeout(80);
  assert.ok(
    (await preview.locator("body").evaluate(() => location.href)).startsWith("about:srcdoc"),
    "Preview anchors must stay inside the reader document",
  );
  assert.equal(await preview.locator("main h1").innerText(), "西湖的一个早晨");
  await ui("返回").click();
  await ui("离线文件").click();
  const download = page.waitForEvent("download");
  await ui("保存 HTML 文件").click();
  const html = await (await download).path();
  const { readFileSync } = await import("node:fs");
  await reader.setContent(readFileSync(html, "utf8"));
  assert.equal(await reader.locator("main img").count(), 1);
  assert.equal(await reader.locator('main a[href="https://example.org/reference"]').count(), 1);
  await reader.setViewportSize({ width: 320, height: 640 });
  await reader.emulateMedia({ reducedMotion: "reduce" });
  assert.ok(await reader.evaluate(() => {
    const row = document.querySelector("table tr");
    for (let i = 0; i < 6; i++) row.append(row.cells[0].cloneNode(true));
    return getComputedStyle(document.documentElement).scrollBehavior === "auto" &&
      document.documentElement.scrollWidth <= innerWidth &&
      ["pre", "table"].every(selector => {
        const box = document.querySelector(selector);
        box.scrollLeft = 20;
        return box.scrollLeft > 0;
      });
  }), "Long code and wide tables must scroll independently on small screens");
  await reader.emulateMedia({ reducedMotion: "no-preference" });
  await ui("只读链接").click();
  await ui("创建分享链接").click();
  const input = page.getByLabel("分享链接", { exact: true });
  await input.waitFor({ timeout: 48000 });
  const url = await input.inputValue();
  assert.equal((await reader.goto(url)).status(), 200);
  assert.equal(await reader.locator('main a[href="https://example.org/reference"]').count(), 1);
  for (const [width, height] of [
    [390, 844],
    [1280, 820],
    [1680, 960],
  ]) {
    for (const colorScheme of ["light", "dark"]) {
      await reader.setViewportSize({ width, height });
      await reader.emulateMedia({ colorScheme });
      assert.ok(
        await reader.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector("main img").naturalWidth > 0,
        ),
      );
      await shot(reader, "reader-" + width + colorScheme);
    }
  }
  assert.doesNotMatch(await reader.innerText("main"), /Task item checkbox/);
  assert.match(await reader.innerText("main"), /☑ 相机/);
  if (!live) {
    assert.equal(await reader.locator("li.task-item").count(), 2);
    assert.equal(await reader.locator("li.task-item").first().evaluate(el => getComputedStyle(el).listStyleType), "none");
  }
  await reader.locator("summary").click();
  await reader.locator("details a").last().click();
  assert.ok(reader.url().endsWith("#h1"));
  await ui("关闭").click();
  await page.locator(".tome-prose h1").click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.insertText("第二版");
  assert.ok(!(await reader.content()).includes("第二版"));
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  const caret = () => page.evaluate(() => {
    const s = getSelection();
    return {
      editor: document.activeElement.matches("#editor-scroll .tome-prose"),
      at: s.focusOffset,
      selected: s.toString(),
      text: s.focusNode?.textContent?.slice(0, 60),
    };
  });
  const beforePreview = await caret();
  assert.ok(beforePreview.editor);
  assert.ok(beforePreview.selected);
  const reads = [];
  let sent = 0;
  page.on("request", (req) => {
    if (req.url() !== url) return;
    if (req.method() === "GET") reads.push(!req.headers().authorization && !req.headers().cookie && !req.headers().referer);
    if (req.method() === "PUT") sent++;
  });
  await ui("分享").click();
  if (!live) {
    await page.context().grantPermissions(["clipboard-write"], { origin: await findBaseUrl() });
    await page.locator(".share-panel .sh-copy").click();
    await page.getByText("链接已复制").waitFor();
  }
  await ui("预览本地稿").click();
  assert.match(await preview.locator("main").innerText(), /第二版/);
  assert.equal(reads.length, 0, "Local preview must not access the link");
  assert.equal(sent, 0, "Copy and preview must not publish changes");
  if (!live) {
    await page.route(url, route => route.fulfill({
      contentType: "text/html",
      body: '<header id="top"></header><main><img src="https://example.org/blocked.png"></main>',
    }), { times: 1 });
    await ui("读者所见").click();
    await page.getByText("无法识别分享内容，请稍后重试。").waitFor();
    assert.equal(await page.locator(".share-panel iframe").count(), 0);
    await ui("重试").click();
  } else await ui("读者所见").click();
  assert.doesNotMatch(await preview.locator("main").innerText(), /第二版/);
  assert.ok(reads.length && reads.every(Boolean), "Link preview must be anonymous");
  await ui("本地稿").click();
  assert.match(await preview.locator("main").innerText(), /第二版/);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.textContent === "预览本地稿");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.matches("#editor-scroll .tome-prose"));
  assert.deepEqual(await caret(), beforePreview, "Closing preview should restore the editing position");
  await ui("分享").click();
  await page.setViewportSize({ width: 900, height: 600 });
  await page.waitForTimeout(250);
  assert.ok(await page.locator(".share-panel").evaluate(panel => {
    const rect = panel.getBoundingClientRect();
    return rect.top > 0 && rect.bottom <= innerHeight && rect.left >= 0 &&
      rect.right <= innerWidth && panel.scrollHeight <= panel.clientHeight + 1;
  }), "Published actions must fit the minimum desktop window");
  await ui("读者所见").click();
  assert.doesNotMatch(await preview.locator("main").innerText(), /第二版/);
  await ui("返回").click();
  await page.waitForFunction(() => document.activeElement?.textContent === "读者所见");
  assert.equal(sent, 0);
  await ui("更新分享内容").click();
  await page.getByText("内容已更新，链接不变").waitFor({ timeout: 48000 });
  assert.equal(sent, 1);
  await ui("读者所见").click();
  assert.match(await preview.locator("main").innerText(), /第二版/);
  await ui("返回").click();
  assert.equal(await input.inputValue(), url);
  assert.equal((await reader.goto(url)).status(), 200);
  assert.ok((await reader.content()).includes("第二版"));
  await ui("停止分享").click();
  await ui("确认停止").click();
  await page.getByText("已停止分享").waitFor();
  assert.equal((await reader.goto(url)).status(), 404);
  assert.deepEqual(errors, []);
  console.log("Share smoke passed", live ? "live" : "local");
} finally {
  await page.evaluate(async () => {
    const { shares, send } = await import("/src/lib/share.ts");
    for (const item of shares()) await send(item);
  });
  await browser.close();
}
