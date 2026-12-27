// Run against pnpm dev. The preview uses in-memory notes and no AI credentials.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const input = page.locator(".ai-composer textarea");
const send = page.locator(".ai-send:not(.is-stop)");
const latest = page.locator(".ai-msg-assistant").last();
const latestCites = latest.locator(".ai-cite");
const first = "上周纪要.md";
const second = "本周纪要.md";
const statement = "联调通过后，计划周五上线。";

async function screenshot(name) {
  const out = process.env.TOME_SCREENSHOTS;
  if (!out) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: join(out, "ask-" + name + ".png") });
}

const requests = () => page.evaluate(() => window.askRequests);
const click = (selector) => page.locator(selector).click();
async function waitAnswer(number) {
  await page.waitForFunction((n) => document.querySelectorAll(".ai-save-page-btn").length === n, number);
}
async function followCitation(sentence) {
  await latestCites.first().click();
  await page.waitForFunction((text) => {
    const highlight = CSS.highlights.get("zheye-citation");
    return highlight && [...highlight][0].toString() === text;
  }, sentence);
}
const back = async () => {
  await page.getByRole("button", { name: "返回问答" }).click();
  await page.waitForFunction(() => !CSS.highlights.has("zheye-citation") && document.activeElement?.classList.contains("ai-cite"));
};

try {
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.evaluate(async ([first, second, statement]) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    for (const [path, body] of [
      [first, statement], [second, "上线推迟到下周一。"], ["私人笔记.md", "仅供个人查看。"],
    ]) {
      await ipc.vaultWrite("sp_mock", path, "# " + path.slice(0, -3) + "\n\n" + body + "\n", null);
    }
    await useAppStore.getState().refreshTree();
    await useAppStore.getState().openPage(first);
    window.askRequests = [];
    const original = ipc.askStart;
    ipc.askStart = (...args) => {
      window.askRequests.push({ scope: args[5], history: args[3] });
      return original(...args);
    };
  }, [first, second, statement]);

  await page.keyboard.press("ControlOrMeta+J");
  await page.locator("[data-ask-memory]").waitFor();
  // A Memory login alone must never route a page prompt to a bank.
  assert.equal(await input.count(), 0);
  assert.equal(await page.locator("[data-ask-compare]").count(), 0);
  await click(".ai-panel .ai-channel");
  await click('[data-ai-kind="ollama"]');
  await page.fill('input[name="model"]', "local-chat");
  await click('[data-ai-action="save"]');
  await click('[data-ask-scope="current"]');
  await input.fill("上周定了什么时间？");
  await input.press("Enter");
  await waitAnswer(1);
  assert.deepEqual((await requests())[0].scope, { kind: "current", paths: [first], compare: false });
  await followCitation(statement);
  await back();

  // Selecting two @mentions by keyboard must never submit an unfinished question.
  await click('[data-ask-scope="space"]');
  await input.fill("@上周");
  await page.locator(".ask-picker").waitFor();
  await input.press("Enter");
  await input.fill("@本周");
  await input.press("Enter");
  assert.equal(await page.locator("[data-ask-remove]").count(), 2);
  assert.equal((await requests()).length, 1);
  await click("[data-ask-compare]");
  await input.fill("上线日期有变化吗？");
  await send.click();
  await waitAnswer(2);
  const comparison = (await requests())[1];
  assert.deepEqual(comparison, { scope: { kind: "selected", paths: [first, second], compare: true }, history: [] });
  assert.equal(await latest.locator(".ai-source-chip").count(), 2);
  assert.equal(await latestCites.count(), 2);
  assert.equal(await latest.locator(".ai-content").getByText(/私人笔记/).count(), 0);
  await screenshot("comparison");

  // Page identity, not just the old path, determines where a citation opens.
  await page.evaluate(async ([first, second]) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    await useAppStore.getState().openPage(second);
    await ipc.vaultRename("sp_mock", first, "原计划.md");
    await ipc.vaultWrite("sp_mock", first, "# 同名文件\n\n与原计划无关。", null);
    await useAppStore.getState().refreshTree();
  }, [first, second]);
  await followCitation(statement);
  assert.match(await page.locator(".tree-page.is-active .tree-label").innerText(), /原计划/);
  await screenshot("citation");
  await back();

  await page.evaluate(async () => {
    const { applyAgentWrite } = await import("/src/lib/editorBridge.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    if (!applyAgentWrite("# 原计划\n\n时间待定。", "overwrite")) throw Error("Cannot update test note");
    await useAppStore.getState().flushSave();
  });
  await latestCites.first().click();
  await page.locator(".organize-source-note", { hasText: "已改动" }).waitFor();
  assert.equal(await page.evaluate(() => CSS.highlights.has("zheye-citation")), false);
  await back();
  assert.equal((await requests()).length, 2);
  await latest.locator(".ai-save-page-btn").click();
  await page.locator(".tree-page.is-active", { hasText: "文档对比" }).waitFor();
  const saved = await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    return useAppStore.getState().page.content;
  });
  assert.match(saved, /\[\[原计划\.md\]\]/);
  assert.match(saved, /\[\[本周纪要\.md\]\]/);
  assert.doesNotMatch(saved, /\[1:1\]|私人笔记/);

  // An empty selection must stay restricted and cannot silently become "space".
  await page.locator("[data-ask-remove]").first().click();
  assert(await send.isDisabled());
  await page.locator("[data-ask-remove]").first().click();
  await input.fill("不得扩大检索范围");
  assert(await send.isDisabled());
  assert.equal(await page.locator('[data-ask-scope="selected"]').getAttribute("aria-pressed"), "true");
  await click('[data-ask-scope="selected"]');
  await page.locator(".ask-search").fill("私人");
  assert.equal(await page.locator("[data-ask-path]").count(), 1);
  await page.keyboard.press("Escape");
  await page.locator(".ask-picker").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("Scoped Q&A, @mentions, comparison, page identity, paragraph review and saving passed");
} catch (error) {
  await screenshot("error");
  console.error(errors);
  throw error;
} finally {
  await browser.close();
}
