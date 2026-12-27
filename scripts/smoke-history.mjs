// Run against pnpm dev. This isolated browser context owns the entire fixture.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const control = (name) => page.locator("[data-chat-" + name + "]");
const trigger = control("history");
const search = control("search");
const composer = page.locator(".ai-composer textarea");
const current = page.locator('[data-chat-select][aria-current="true"]');
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("tome.ai.sp_mock")));
const focused = async (locator) => {
  await locator.waitFor();
  await page.waitForFunction((el) => document.activeElement === el, await locator.elementHandle());
};
async function shot(name) {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "history-" + name + ".png") });
}
async function openPanel() {
  // Persistent local conversations require a selected model. A cloud-only
  // login no longer silently sends this draft to Memory.
  await page.evaluate(async () => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    await ipc.aiSaveModel({ ...await ipc.aiModelConfig(), kind: "account", accountModel: "preview-chat" });
    await useAppStore.getState().refreshLocalAi();
  });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  if (!await trigger.count()) await page.keyboard.press("ControlOrMeta+J");
  await trigger.waitFor();
}

try {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("initialized")) return;
    sessionStorage.setItem("initialized", "yes");
    localStorage.setItem("tome.ai.sp_mock", JSON.stringify([
      { role: "user", id: "question", content: "杭州半日游先去哪里？" },
      { role: "assistant", id: "answer", content: "可以从西湖边的步道开始。" },
    ]));
  });
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await openPanel();
  await page.getByText("可以从西湖边的步道开始。").waitFor();
  await composer.fill("回到原对话后再发");
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  assert.equal((await saved()).version, 2);
  assert.equal(await composer.inputValue(), "");
  assert.equal(await page.locator(".ai-msg").count(), 0);
  await composer.fill("如何整理读书笔记？");
  await composer.press("Enter");
  await page.locator(".ai-save-page-btn").waitFor();
  await trigger.click();
  await focused(search);
  assert.equal(await control("row").count(), 2);
  await current.waitFor();
  await control("rename").first().click();
  await control("title").fill("读书笔记整理方法");
  await control("title").press("Enter");
  await focused(current);
  await shot("menu");
  const bounds = await control("popover").evaluate((el) => ({
    horizontal: el.scrollWidth - el.clientWidth,
    vertical: el.getBoundingClientRect().bottom - el.closest(".ai-panel").getBoundingClientRect().bottom,
  }));
  assert(bounds.horizontal <= 1 && bounds.vertical <= 1);
  await search.fill("杭州");
  assert.equal(await control("row").count(), 1);
  await control("select").click();
  await focused(composer);
  assert.equal(await composer.inputValue(), "回到原对话后再发");
  assert.equal((await saved()).activeId, "legacy");
  assert(!JSON.stringify(await saved()).includes("回到原对话后再发"));

  await page.reload({ waitUntil: "networkidle" });
  await openPanel();
  await trigger.click();
  assert.equal(await control("row").count(), 2);
  assert.match(await current.innerText(), /杭州/);
  assert.match(await control("select").first().innerText(), /读书笔记整理方法/);
  await page.locator('[data-chat-delete="legacy"]').click();
  await focused(control("cancel"));
  await page.keyboard.press("Escape");
  assert.equal(await control("row").count(), 2);
  await page.locator('[data-chat-delete="legacy"]').click();
  await control("confirm-delete").click();
  await focused(control("select"));
  assert.equal(await control("row").count(), 1);
  assert(!JSON.stringify(await saved()).includes("西湖边的步道"));
  await page.keyboard.press("Enter");
  await focused(composer);
  await trigger.click();
  await control("delete").click();
  await control("confirm-delete").click();
  await focused(search);
  assert.equal(await saved(), null);
  await page.keyboard.press("Escape");
  await focused(trigger);
  assert.deepEqual(errors, []);
  console.log("Chat migration, search, rename, drafts, reload, cancellation and deletion passed");
} catch (error) {
  await shot("error");
  throw error;
} finally {
  await browser.close();
}
