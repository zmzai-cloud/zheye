// Isolated Vite preview only. Do not run against an authenticated desktop.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.setDefaultTimeout(9000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const ask = page.locator(".ask-cloud");
const input = ask.locator("textarea");
const send = ask.locator(".ai-send:not(.is-stop)");
const requests = () => page.evaluate(() => window.memoryQuestions);
const shot = async name => {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "memory-ask-" + name + ".png") });
};
async function submit(value, count) {
  await input.fill(value);
  await input.press("Enter");
  await ask.locator(".ai-save-page-btn").nth(count - 1).waitFor();
}

try {
  const url = new URL(await findBaseUrl());
  assert(["127.0.0.1", "localhost"].includes(url.hostname));
  await page.route("**/*", route => {
    const target = new URL(route.request().url());
    if (target.origin === url.origin || ["data:", "blob:"].includes(target.protocol)) return route.continue();
    return route.abort();
  });
  await page.goto(url.href, { waitUntil: "networkidle" });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.evaluate(async () => {
    const { cloudMemory } = await import("/src/lib/cloudMemory.ts");
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw new Error("Expected an isolated Vite preview");
    const ask = cloudMemory.askStart;
    window.memoryQuestions = [];
    cloudMemory.askStart = (...args) => {
      const [, space, query, history, scope, report] = args;
      window.memoryQuestions.push({ space, query, history, scope, report });
      return ask(...args);
    };
    ipc.askStart = () => { throw new Error("Unexpected fallback to page search"); };
  });
  await page.keyboard.press("ControlOrMeta+J");
  await page.locator("[data-ask-memory]").click();
  await ask.locator('[data-memory-scope="current"][aria-pressed="true"]').waitFor();
  assert.equal((await requests()).length, 0);
  await submit("为什么调整了同步方案？", 1);
  assert.deepEqual((await requests())[0].scope.bankIds, ["lec_mockbank01"]);
  await submit("上周有什么变化？", 2);
  const calls = await requests();
  assert.equal(calls[1].history.length, 2);
  assert.equal(calls[1].history[0].content, calls[0].query);
  await shot("followup");

  await input.fill("空间记忆的草稿");
  await ask.locator('[data-memory-scope="memory"]').click();
  assert(await send.isDisabled());
  await ask.locator('[data-ask-bank="team_notes"]').click();
  assert.equal(await input.inputValue(), "");
  await ask.locator('[data-ask-bank="read_only"]').click();
  await ask.locator("[data-edit-banks]").click();
  await submit("里程碑是什么？", 1);
  assert.deepEqual((await requests()).at(-1).scope.bankIds, ["team_notes", "read_only"]);
  assert.deepEqual((await requests()).at(-1).history, []);
  await ask.locator('[data-memory-scope="current"]').click();
  assert.equal(await input.inputValue(), "空间记忆的草稿");
  await ask.locator('[data-memory-scope="library"]').click();
  assert.equal(await ask.locator(".ai-msg").count(), 0);
  assert(await input.isDisabled());
  await ask.locator('[data-ask-bank="team_notes"]').click();
  await ask.locator("[data-edit-banks]").click();
  await submit("产品调研", 1);
  assert.equal((await requests()).at(-1).scope.kind, "library");
  assert.deepEqual((await requests()).at(-1).history, []);
  assert.match(await ask.locator(".ai-source-chip").first().innerText(), /产品调研\.pdf · 第 8 页.*访谈/s);
  await shot("library");
  await ask.locator(".ai-cite").first().click();
  const detail = page.getByRole("dialog", { name: "查看出处" });
  await detail.locator("h3", { hasText: "产品调研.pdf" }).waitFor();
  assert.match(await detail.locator(".is-passage").innerText(), /访谈/);
  await detail.getByRole("button", { name: "关闭" }).click();
  await detail.waitFor({ state: "detached" });
  await ask.locator(".ai-report-btn").last().click();
  assert.equal(await input.inputValue(), "产品调研");
  await ask.locator('[name="memoryReport"]').click();
  await page.locator('[role="option"][data-value="week"]').click();
  await submit("同步", 2);
  const report = (await requests()).at(-1);
  assert.deepEqual(report.history, []);
  assert.match(report.report, /周报.*时间范围/s);
  await shot("report-wide");
  await page.setViewportSize({ width: 900, height: 600 });
  await page.waitForFunction(() => {
    const chat = document.querySelector(".ask-cloud .ai-scroll");
    return chat && chat.scrollHeight - chat.clientHeight - chat.scrollTop < 2;
  });
  await shot("report");
  assert(await ask.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
  assert(!(await page.evaluate(() => localStorage.getItem("tome.ai.sp_mock") || "")).includes("产品调研"));
  const button = ask.getByRole("button", { name: "确认存为新页面" });
  assert.equal(await page.locator(".tree-page", { hasText: "同步 · 周报" }).count(), 0);
  await page.evaluate(async () => {
    const { cloudMemory } = await import("/src/lib/cloudMemory.ts");
    const source = cloudMemory.source;
    cloudMemory.source = async () => {
      cloudMemory.source = source;
      throw new Error("离线，暂时无法核对原文");
    };
  });
  await button.click();
  await page.getByText("离线，暂时无法核对原文").waitFor();
  assert.equal(await page.locator(".tree-page", { hasText: "同步 · 周报" }).count(), 0);
  await button.click();
  await page.waitForFunction(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    return useAppStore.getState().page?.path.includes("周报");
  });
  const saved = await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    const { ipc } = await import("/src/lib/ipc.ts");
    return (await ipc.vaultRead("sp_mock", useAppStore.getState().page.path)).content;
  });
  assert.match(saved, /ai-report: true/);
  assert.match(saved, /参考来源.*产品调研\.pdf · 第 8 页/s);
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    await useAppStore.getState().logout();
  });
  await ask.waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-ask-memory]").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Memory scope selection, follow-ups, cited library reports, preview, save and logout isolation passed");
} catch (error) {
  await shot("failure");
  throw error;
} finally {
  await browser.close();
}
