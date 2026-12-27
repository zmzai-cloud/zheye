// Build first with pnpm build. Then run node scripts/perf-startup.mjs [output directory].
// Use a loopback preview of production assets and fresh browser contexts, never the desktop app.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { findBrowserExecutable } from "./ui-harness.mjs";

// Exercise the production split points. A pending source import must not own
// the document, and an unavailable editor must not lock the rest of the app.
async function checkLazyEditors(browser, url) {
  const toggle = "ControlOrMeta+Shift+M";
  for (const failed of ["whiteboard", "source"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route("**/SourceEditor-*.js", async route => {
      if (failed === "source") return route.abort();
      await pending;
      await route.continue();
    });
    if (failed === "whiteboard") await page.route("**/WhiteboardEditor-*.js", route => route.abort());
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator(".tree-page", { hasText: "欢迎" }).first().click();
    const editor = page.locator(".tome-prose").first();
    const source = page.locator(".source-editor .cm-content").first();
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("切换前输入");
    await page.keyboard.press(toggle);
    if (failed === "source") {
      await page.locator(".toast-error", { hasText: "源码编辑器加载失败" }).waitFor();
    } else {
      await page.locator(".editor-loading", { hasText: "正在加载源码" }).waitFor();
      await page.keyboard.press(toggle);
      release();
    }
    await editor.waitFor();
    assert.match(await editor.innerText(), /切换前输入/);
    if (failed !== "source") {
      await page.keyboard.press(toggle);
      await source.waitFor();
      assert.match(await source.innerText(), /切换前输入/);
      await source.click();
      await page.keyboard.press("End");
      await page.keyboard.insertText("源码中输入");
      await page.keyboard.press(toggle);
      await editor.waitFor();
      assert.match(await editor.innerText(), /源码中输入/);
    }

    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("/白板");
    await page.locator(".slash-menu").waitFor();
    await page.keyboard.press("Enter");
    if (failed === "whiteboard") {
      await page.locator(".toast-error", { hasText: "白板组件加载失败" }).waitFor();
      await page.keyboard.press(toggle);
      await source.waitFor();
      assert.match(await source.innerText(), /源码中输入/);
    } else {
      const board = page.locator(".whiteboard-modal");
      await board.locator("canvas").first().waitFor();
      await board.locator(".whiteboard-close").click();
      await board.waitFor({ state: "detached" });
      assert.match(await editor.innerText(), /切换前输入/);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
}

const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
let server;
try {
  server = await preview({
    configFile: false,
    build: { outDir: resolve(process.argv[2] || "dist") },
    preview: { host: "127.0.0.1", port: 0 },
  });
  const url = "http://127.0.0.1:" + server.httpServer.address().port;
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector(".app-shell .tree-page")) return;
        observer.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.treeVisibleAt = performance.now();
        }));
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.treeVisibleAt > 0);
    const sample = await page.evaluate(() => {
      const assets = performance.getEntriesByType("resource").filter(r => r.name.startsWith(location.origin + "/"));
      const bytes = (extension) => assets.filter(r => r.name.endsWith(extension))
        .reduce((sum, r) => sum + r.decodedBodySize, 0);
      return {
        treeMs: window.treeVisibleAt,
        jsBytes: bytes(".js"),
        cssBytes: bytes(".css"),
        scripts: assets.filter(r => r.name.endsWith(".js")).map(r => r.name.split("/").pop()),
      };
    });
    assert.deepEqual(errors, []);
    assert(sample.jsBytes > 0 && sample.cssBytes > 0);
    assert(!sample.scripts.some(name => /^(SourceEditor|WhiteboardEditor)-/.test(name)));
    runs.push(sample);
    await page.close();
  }
  const times = runs.map(({ treeMs }) => Math.round(treeMs)).sort((a, b) => a - b);
  const { jsBytes, cssBytes, scripts } = runs[0];
  console.log(JSON.stringify({ jsBytes, cssBytes, scripts, treeMedianMs: times[2], treeSamplesMs: times }, null, 2));
  await checkLazyEditors(browser, url);
  console.log("Lazy editor checks passed");
} finally {
  await browser.close();
  await server?.close();
}
