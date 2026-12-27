// Interactive preview with isolated fixtures. Never submits content to a remote service.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";
disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
page.setDefaultTimeout(6000);
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
const dialog = page.locator(".memory-browser");
const click = async (name) => dialog.getByRole("button", { name, exact: true }).click();
async function shot(name) {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "memory-" + name + ".png") });
}
try {
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.locator(".tome-prose").first().waitFor();
  await page.evaluate(async () => {
    const activeModule = (path) => performance.getEntriesByType("resource")
      .findLast(entry => new URL(entry.name).pathname === path)?.name ?? path;
    const { cloudMemory: api } = await import(activeModule("/src/lib/cloudMemory.ts"));
    const { useAppStore } = await import(activeModule("/src/store/app.ts"));
    window.app = useAppStore;
    window.memoryApi = api;
    window.calls = [];
    for (const method of ["directory", "search", "preview", "confirm", "source"]) {
      const run = api[method];
      api[method] = async (...args) => {
        window.calls.push([method, ...args]);
        return run(...args);
      };
    }
  });
  const calls = method => page.evaluate(name => window.calls.filter(call => call[0] === name), method);
  const entry = page.getByRole("button", { name: "相关记忆", exact: true });
  await entry.click();
  await click("过往决定");
  const query = dialog.locator('input[type="search"]');
  assert((await query.inputValue()).includes("决定"));
  assert.equal((await calls("search")).length, 0);
  await click("检索");
  await dialog.getByText(/访谈中/).first().waitFor();
  assert.deepEqual((await calls("search"))[0][2].bankIds, ["lec_mockbank01"]);
  await shot("related");
  await click("云端资料库");
  await dialog.locator("select").selectOption("read_only");
  await dialog.getByText("周会决议.docx").first().waitFor();
  assert.equal(await dialog.getByRole("button", { name: "导入当前页" }).count(), 0);
  await dialog.locator("select").selectOption("team_notes");
  await dialog.getByRole("button", { name: /产品调研.pdf/ }).first().click();
  await dialog.getByText(/第 8 页 · 引用位置/).waitFor();
  await click("返回");
  await page.evaluate(() => {
    const read = window.memoryApi.source;
    window.memoryApi.source = async (...args) => {
      const doc = await read(...args);
      if (args[1].documentId !== "doc-2") return doc;
      return { ...doc, text: doc.text + "\n\n第二页不应被自动引用",
        passages: [...doc.passages, { index: 1, text: "第二页不应被自动引用", page: 3 }] };
    };
  });
  await dialog.getByRole("button", { name: /周会决议.docx/ }).first().click();
  await dialog.getByText("第二页不应被自动引用", { exact: true }).waitFor();
  assert.equal(await dialog.getByText("插入引用", { exact: true }).count(), 0);
  await dialog.getByRole("button", { name: "选用这段" }).last().click();
  await dialog.getByText(/第 3 页 · 引用位置/).waitFor();
  await click("返回");
  await query.fill("上周");
  await click("检索");
  await dialog.getByText("第 8 页", { exact: true }).first().waitFor();
  await shot("results");
  await dialog.getByRole("button", { name: /产品调研.pdf/ }).first().click();
  await dialog.getByText("插入引用", { exact: true }).waitFor();
  await shot("source");
  await click("返回");
  await click("导入当前页");
  await dialog.getByText(/独立副本/).waitFor();
  await shot("preview");
  assert.equal((await calls("confirm")).length, 0);
  await click("返回");
  assert.equal((await calls("confirm")).length, 0);
  await click("导入当前页");
  await click("确认导入");
  await dialog.getByText(/已接收|已存在/).waitFor();
  assert.equal((await calls("confirm")).length, 1);
  await dialog.getByRole("button", { name: /产品调研.pdf/ }).first().click();
  await click("插入引用");
  const quote = page.locator(".tome-prose blockquote").filter({ hasText: "产品调研.pdf" });
  await quote.waitFor();
  assert.match(await quote.innerText(), /第 8 页/);
  assert.match(await page.locator(".tome-prose").first().innerText(), /从这里开始/);
  await page.evaluate(() => window.app.getState().openPaletteWithQuery("只在本地输入"));
  await page.getByRole("button", { name: "搜索记忆与资料", exact: true }).click();
  await query.waitFor();
  assert.equal(await query.inputValue(), "只在本地输入");
  assert.equal((await calls("search")).length, 2);
  await click("检索");
  await page.evaluate(() => { window.memoryApi.source = async () => { throw new Error("访问权限已撤销"); }; });
  await dialog.getByRole("button", { name: /访谈中/ }).first().click();
  await dialog.getByText(/访问权限已撤销/).waitFor();
  assert.equal(await dialog.getByText(/访谈中/).count(), 0);
  assert.equal(await dialog.getByText("插入引用").count(), 0);
  await page.evaluate(() => {
    const { auth } = window.app.getState();
    window.app.setState({ auth: { ...auth, displayName: "另一账号" } });
  });
  await dialog.waitFor({ state: "detached" });
  await entry.click();
  await dialog.waitFor();
  await page.evaluate(() => window.app.getState().logout());
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Memory opt-in search, preview, copy, citation, lost access and logout passed");
} catch (e) {
  await shot("error");
  throw e;
} finally {
  await browser.close();
}
