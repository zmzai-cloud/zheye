import assert from "node:assert/strict";
import { chromium } from "playwright";
import { findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  const requests = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.route("https://**/*", route => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: '<button onclick="this.textContent=42">画布</button>' });
  });
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();
  const board = "https://www.tldraw.com/f/test_Board-87?d=v-2481.71.11894.4864.pz9&lang=zh";
  const site = "https://example.org/report.html";
  const open = async body => page.evaluate(async body => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Mock only");
    const { useAppStore } = await import("/src/store/app.ts");
    const store = useAppStore.getState();
    const id = store.activeSpaceId;
    const file = await ipc.vaultCreatePage(id, null, "展示" + Date.now());
    await ipc.vaultWrite(id, file.path, body, file.hash);
    await store.refreshTree();
    await store.openPage(file.path);
  }, body);
  const markdown = () => page.evaluate(async () => (await import("/src/lib/editorBridge.ts")).getEditorMarkdown());
  const frame = page.locator(".web-embed iframe");
  const toggle = page.locator('.web-embed [title="转为链接"]');
  await open("# WorkOS Brain\n\n" + board + "\n\n正文 " + board);
  await frame.waitFor();
  assert.equal(await frame.getAttribute("src"), board);
  const exported = await page.evaluate(async () => {
    const { captureRenderedExportHtml } = await import("/src/lib/exportActions.ts");
    return captureRenderedExportHtml();
  });
  assert.ok(
    exported.includes(
      `<a href="${board.replaceAll("&", "&amp;")}" rel="noopener noreferrer">`,
    ),
    exported,
  );
  assert.ok(!exported.includes("web-embed"));
  assert.ok(!exported.includes("<iframe"));
  const canvas = page.frameLocator(".web-embed iframe").locator("button");
  await canvas.click();
  assert.equal(await canvas.innerText(), "42");
  assert.equal(requests.length, 1);
  await toggle.click();
  await page.locator(".embed-action").waitFor();
  const collapsed = await markdown();
  assert.ok(collapsed.includes("zheye:link"), collapsed);
  await open(collapsed);
  await page.locator(".embed-action").waitFor();
  assert.equal(await frame.count(), 0);
  await page.locator(".embed-action").click();
  await frame.waitFor();
  const expanded = await markdown();
  assert.ok(expanded.includes(board), expanded);
  await open(expanded);
  await frame.waitFor();
  assert.equal(await frame.getAttribute("src"), board);
  await open("# 粘贴");
  await page.locator(".tome-prose h1", { hasText: "粘贴" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const paste = text => page.locator(".tome-prose").evaluate((el, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  await paste(board);
  await frame.waitFor();
  await page.keyboard.insertText("后续正文");
  assert.ok((await markdown()).includes("后续正文"));
  await page.keyboard.press("Enter");
  await paste(site);
  await page.locator(".embed-action").waitFor();
  assert.ok(!requests.includes(site));
  await page.locator(".embed-action").click();
  await frame.last().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelectorAll(".web-embed iframe").length === 2);
  assert.equal(await frame.last().getAttribute("sandbox"), "allow-scripts");
  await open("# 粘贴嵌入代码");
  await page.locator(".tome-prose h1", { hasText: "粘贴嵌入代码" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await paste('<iframe src="https://example.org/frame" allow="camera" onload="alert(1)"></iframe>');
  await frame.waitFor();
  assert.equal(await frame.getAttribute("allow"), null);
  assert.equal(await frame.getAttribute("src"), "https://example.org/frame");
  assert.ok(!(await markdown()).includes("onload"));
  await open('# HTML\n\n```html\n<h1>预览标题</h1><script>parent.alert(1)</script><iframe src="https://example.org/leak"></iframe>\n```');
  await page.getByText("预览 HTML", { exact: true }).click();
  await page.frameLocator(".html-preview").locator("h1").waitFor();
  assert.ok(!requests.some(url => url.includes("leak")));
  await page.getByText("编辑源码", { exact: true }).click();
  assert.ok((await markdown()).includes("parent.alert(1)"));
  assert.deepEqual(errors, []);
  console.log("Embed smoke passed");
} finally {
  await browser.close();
}
