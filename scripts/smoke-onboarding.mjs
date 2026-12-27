// Run against the local Vite dev server. Only the in-memory first-run fixture is used.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const url = new URL(await findBaseUrl());
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
url.searchParams.set("first-run", "1");
const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route(/^https?:/, (route) => {
  if (new URL(route.request().url()).origin === url.origin) return route.continue();
  errors.push("Unexpected external request");
  return route.abort();
});
const shot = async (name) => {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "onboarding-" + name + ".png"), timeout: 30000 });
};
const guide = page.locator(".travel-guide");
const next = () => guide.locator(".guide-next").click();
const click = (selector) => page.locator(selector).click();
const action = (name) => click('[data-ai-action="' + name + '"]');
const checkWidth = async (selector) => {
  const overflow = await page.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(overflow <= 1, selector + " overflows by " + overflow + "px");
};

try {
  await page.goto(url.href, { waitUntil: "networkidle" });
  await guide.getByText("1 / 3").waitFor();
  assert.equal(await page.evaluate(() => "__TAURI_INTERNALS__" in window), false);
  await page.locator(".tome-prose h1", { hasText: "西湖的清晨" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".tome-prose img")?.naturalWidth > 0);
  // Check the untouched viewport before a click can scroll the editor.
  const firstView = await page.locator("#editor-scroll").evaluate((scroller) => {
    const viewport = scroller.getBoundingClientRect();
    const heading = scroller.querySelector(".tome-prose h1").getBoundingClientRect();
    return { scrollTop: scroller.scrollTop, visible: heading.top >= viewport.top && heading.bottom <= viewport.bottom };
  });
  assert.deepEqual(firstView, { scrollTop: 0, visible: true }, "First-run title must be fully visible");
  assert.equal(await page.locator(".settings-modal, .ai-panel").count(), 0);
  await shot("start");
  await page.locator(".tome-prose p", { hasText: "六点半" }).first().click();
  await page.keyboard.insertText("直接编辑，无需配置。");
  await next();
  const saved = await page.evaluate(async () => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { registry } = await ipc.bootstrap();
    return (await ipc.vaultRead(registry.activeSpaceId, "西湖的清晨.md")).content;
  });
  assert.match(saved, /直接编辑，无需配置/);
  await page.locator(".tome-prose input[type=checkbox]").first().check();
  await guide.getByText("清单已更新").waitFor();
  await next();
  await next();
  await page.locator("[data-ai-setup]").waitFor();
  await checkWidth(".travel-guide");
  await checkWidth(".ai-first-model");
  await shot("optional-ai");
  await next();
  await guide.waitFor({ state: "hidden" });
  await click(".toast-close");
  await click("[data-ai-setup]");
  await page.locator('[data-ai-kind="ollama"][aria-pressed=true]').waitFor();
  assert.equal(await page.inputValue('[name="baseUrl"]'), "http://127.0.0.1:11434/v1");
  assert.equal(await page.inputValue('[name="apiKey"]'), "");
  await page.keyboard.press("Escape");
  await page.locator(".settings-modal").waitFor({ state: "hidden" });
  const savedKind = await page.evaluate(async () => (await (await import("/src/lib/ipc.ts")).ipc.aiModelConfig()).kind);
  assert.equal(savedKind, "account", "Previewing a local profile must not save or route any requests");
  await click("[data-ai-setup]");
  await action("list");
  await click('[name="aiModel"]');
  await click('[role="option"][data-value="local-chat"]');
  await action("test");
  await page.locator(".ai-model-notice", { hasText: "连接成功" }).waitFor();
  await checkWidth(".ai-model-settings");
  await shot("local");
  await action("save");
  await page.locator(".ai-channel", { hasText: "local-chat" }).waitFor();
  await click(".toast-close");
  await page.locator(".ai-suggestion", { hasText: "杭州半日游" }).click();
  await page.locator(".ai-cite").first().waitFor();
  await page.locator(".ai-send.is-stop").waitFor({ state: "hidden" });
  await shot("ask");
  assert.equal(await page.evaluate(async () => (await (await import("/src/lib/ipc.ts")).ipc.authStatus()).loggedIn), false);

  // Removing the last space shows the welcome screen, not the sample tour.
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    const state = useAppStore.getState();
    state.toggleAi(false);
    state.updateAppearance({ language: "en" });
    state.removeSpace(state.activeSpaceId);
  });
  await page.getByRole("alertdialog").getByRole("button", { name: "移除" }).click();
  await page.locator(".welcome").waitFor();
  await page.setViewportSize({ width: 390, height: 540 });
  await checkWidth(".welcome");
  await checkWidth(".welcome-card");
  await page.getByText("Explore the Hangzhou sample space").waitFor();
  await shot("empty");
  assert.deepEqual(errors, []);
  console.log("Signed-out first run, editing, optional local model, Q&A and empty registry passed");
} catch (error) {
  await shot("error").catch(() => {});
  throw error;
} finally {
  await browser.close();
}
