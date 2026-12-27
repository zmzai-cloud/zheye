// Run with pnpm dev. The fixture uses in-memory preview pages only.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 960, height: 680 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const source = "西湖路线.md";
const destination = "杭州/湖边散步.md";
const body = "# 西湖路线\n\n#杭州 [[城市地图]] [[已读]]\n";
const footer = page.locator(".page-related");
const rows = footer.locator(".related-row");
async function screenshot(name) {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "related-" + name + ".png") });
}

try {
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.mouse.move(650, 100);
  await page.locator(".tome-prose", { hasText: "从这里开始" }).first().waitFor();
  await page.evaluate(async ([source, destination, body]) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    for (const [path, content] of [
      [source, body], [destination, "# 西湖散步\n\n#杭州 [[城市地图|地图]]\n"],
      ["城市地图.md", "# 城市地图\n"], ["门票.md", "# 景区门票\n\n#杭州\n"],
      ["已读.md", "# 西湖旧闻\n\n#杭州\n"], ["反链.md", "# 西湖攻略\n\n#杭州 [[西湖路线]]\n"],
      ["不相关.md", "# 购物清单\n"], ["车站.md", "# 怎么坐车\n\n[[城市地图]]\n"],
    ]) await ipc.vaultWrite("sp_mock", path, content, null);
    await useAppStore.getState().refreshTree();
    window.relatedCalls = [];
    window.relatedWrites = [];
    const originalLinks = ipc.vaultPageLinks;
    const originalWrite = ipc.vaultWrite;
    ipc.vaultPageLinks = (...args) => {
      window.relatedCalls.push(args[1]);
      return originalLinks(...args);
    };
    ipc.vaultWrite = (...args) => {
      window.relatedWrites.push(args[1]);
      return originalWrite(...args);
    };
    // Keep the test isolated from the host clipboard.
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => { window.copiedWiki = text; } },
    });
    await useAppStore.getState().openPage(source);
  }, [source, destination, body]);
  await footer.locator("summary").waitFor();
  assert.equal(await footer.evaluate((el) => el.open), false);
  await footer.locator("summary").focus();
  await page.keyboard.press("Enter");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);
  assert.deepEqual(await rows.locator("strong").allTextContents(), ["西湖散步", "景区门票", "怎么坐车"]);
  assert.match(await rows.first().innerText(), /共同标签 #杭州.*都链接到《城市地图》.*标题相近/);
  assert.equal(await page.locator(".page-backlink", { hasText: "西湖攻略" }).count(), 1);
  await screenshot("expanded");
  await rows.first().locator(".related-copy").click();
  assert.equal(await page.evaluate(() => window.copiedWiki), "[[" + destination + "]]");
  assert.deepEqual(await page.evaluate(() => window.relatedWrites), []);
  assert.equal(await page.evaluate((path) => window.relatedCalls.filter((p) => p === path).length, source), 1);
  await page.evaluate(async () => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    await ipc.vaultTrash("sp_mock", "门票.md");
    await useAppStore.getState().refreshTree();
  });
  await page.waitForFunction(() => document.querySelectorAll(".related-row").length === 2);
  assert.deepEqual(await rows.locator("strong").allTextContents(), ["西湖散步", "怎么坐车"]);
  await rows.first().locator(".related-open").click();
  await page.waitForFunction(async (path) => {
    const { useAppStore } = await import("/src/store/app.ts");
    return useAppStore.getState().page?.path === path;
  }, destination);
  assert.deepEqual(await page.evaluate(() => window.relatedWrites), []);
  // Let an old footer resolve only after navigation. No result may leak to
  // the new page, and no extra IPC request should be made for suggestions.
  await page.evaluate(async (path) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    const previous = ipc.vaultPageLinks;
    ipc.vaultPageLinks = async (...args) => {
      const result = await previous(...args);
      if (args[1] === path) await new Promise((resolve) => { window.finishOldRelated = resolve; });
      return result;
    };
    await useAppStore.getState().openPage(path);
  }, source);
  await page.waitForFunction(() => !!window.finishOldRelated);
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    await useAppStore.getState().openPage("不相关.md");
    window.finishOldRelated();
  });
  await page.waitForFunction(() => window.relatedCalls.includes("不相关.md"));
  assert.equal(await footer.count(), 0);
  assert.deepEqual(errors, []);
  console.log("Related pages, local reasons, keyboard, navigation, copying, and stale results passed.");
} catch (error) {
  await screenshot("error");
  throw error;
} finally {
  await browser.close();
}
