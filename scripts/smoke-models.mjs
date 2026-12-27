// Browser mock. The Rust tests exercise the network and secret storage separately.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(chromium) });
const errors = [];
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(6500);
const click = (selector) => page.locator(selector).click();
const source = (name) => click('[data-ai-kind="' + name + '"]');
const action = (name) => click('[data-ai-action="' + name + '"]');
const open = () => click(".ai-panel .ai-channel");
const save = async () => {
  await action("save");
  await page.locator(".settings-modal").waitFor({ state: "detached" });
};
const pick = async (value) => {
  await click('[name="aiModel"]');
  await click('[role="option"][data-value="' + value + '"]');
};
const shot = async (name) => {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.waitForTimeout(280);
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "models-" + name + ".png") });
};
const checkModel = async (root, model) => {
  await page.locator(root + " .ai-channel", { hasText: model }).waitFor();
};
try {
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.locator(".tome-prose").first().waitFor();
  await click(".account-row");
  await page.locator(".glass-menu-item", { hasText: "退出登录" }).click();
  await page.keyboard.press("ControlOrMeta+J");
  await page.locator(".ai-empty-auth").waitFor();

  await open();
  await source("account");
  await page.locator('[data-ai-action="login"]').waitFor();
  await source("ollama");
  assert.equal(await page.inputValue('[name="baseUrl"]'), "http://127.0.0.1:11434/v1");
  assert(await page.isDisabled('[data-ai-action="save"]'));
  await action("list");
  await pick("local-small");
  await action("test");
  await page.locator(".ai-model-notice", { hasText: "连接成功" }).waitFor();
  await shot("ollama");
  await save();
  await checkModel(".ai-panel", "local-small");
  await page.fill(".ai-composer textarea", "折页是什么？");
  await page.press(".ai-composer textarea", "Enter");
  await page.locator(".ai-source-chip").first().waitFor();

  // Changing the model from a writing popover must preserve the selection.
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    useAppStore.getState().openAiWrite("rewrite", "这段选区应被保留", { from: 1, to: 4 });
  });
  await checkModel(".ai-write-header", "local-small");
  await click(".ai-write-header .ai-channel");
  await source("custom");
  await page.fill('[name="baseUrl"]', "https://example.test/v1");
  await page.fill('[name="apiKey"]', "preview-only");
  await page.fill('[name="model"]', "my-chat");
  await save();
  await checkModel(".ai-write-header", "my-chat");
  await page.locator(".ai-write-menu-item", { hasText: "改写" }).click();
  await page.locator(".ai-write-result.is-done").waitFor();
  assert.match(await page.innerText(".ai-write-result"), /选区应被保留/);
  await click('[aria-label="关闭 AI 写作"]');

  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    useAppStore.getState().openAiOrganize();
  });
  await checkModel(".organize-header", "my-chat");
  await click(".organize-header .ai-channel");
  await page.locator('[data-ai-action="clear-key"]').waitFor();
  assert.equal(await page.inputValue('[name="apiKey"]'), "");
  await action("clear-key");
  await save();
  await click(".organize-header .ai-channel");
  await page.locator('[name="apiKey"]').waitFor();
  assert.equal(await page.locator('[data-ai-action="clear-key"]').count(), 0);
  await source("lmstudio");
  assert.equal(await page.inputValue('[name="baseUrl"]'), "http://127.0.0.1:1234/v1");
  await page.fill('[name="model"]', "studio-chat");
  await save();
  await checkModel(".organize-header", "studio-chat");
  await click(".organize-start");
  await page.locator(".organize-result-bar").waitFor();
  await click(".organize-close");

  await checkModel(".ai-panel", "studio-chat");
  await open();
  await source("account");
  await action("login");
  await pick("preview-reasoning");
  await save();
  await checkModel(".ai-panel", "preview-reasoning");
  await click(".account-row");
  await page.locator(".glass-menu-item", { hasText: "退出登录" }).click();
  await page.locator(".ai-empty-auth").waitFor();
  await open();
  await source("ollama");
  assert.equal(await page.inputValue('[name="model"]'), "local-small");
  await save();
  await checkModel(".ai-panel", "local-small");
  assert.deepEqual(errors, []);
  console.log("Model settings, signed-out chat, writing, organize, account switching and logout passed");
} catch (error) {
  await shot("error");
  throw error;
} finally {
  await browser.close();
}
