// Browser preview only. No model server, keys or existing notes are required.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const question = "上线日期有变化吗？";
const topic = "发布计划专题报告";
const newest = "联调通过后，计划周三发布。";
const click = (selector) => page.locator(selector).click();
const requests = () => page.evaluate(() => window.reportRequests);
async function shot(name) {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "report-" + name + ".png") });
}

try {
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.evaluate(async (question) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    const get = useAppStore.getState;
    await get().logout();
    if (get().auth?.loggedIn) throw new Error("Expected a signed-out browser preview");
    const configure = async (model) => {
      const config = await ipc.aiModelConfig();
      config.kind = "ollama";
      config.ollama.model = model;
      await ipc.aiSaveModel(config);
    };
    await configure("local-chat");
    await get().refreshLocalAi();
    const paths = ["上周纪要.md", "本周纪要.md"];
    await ipc.vaultWrite("sp_mock", paths[0], "# 上周纪要\n\n未公开的安排。", null);
    await ipc.vaultWrite("sp_mock", paths[1], "# 本周纪要\n\n旧计划是周一。", null);
    await get().refreshTree();
    get().toggleAi(true);
    await get().sendAiMessage(question, { kind: "selected", paths, compare: true });

    window.reportRequests = [];
    const start = ipc.aiOrganizeStart;
    ipc.aiOrganizeStart = async (...args) => {
      window.reportRequests.push(args);
      // Simulate the model changing between confirmation and IPC dispatch.
      if (window.reportRequests.length === 1) await configure("other-model");
      return start(...args);
    };
    ipc.exportHtml = async (destination, html) => {
      window.reportExport = new DOMParser().parseFromString(html, "text/html").body.innerText;
      return destination;
    };
  }, question);
  await page.locator(".ai-report-btn").waitFor();
  await page.evaluate(async (newest) => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const old = await ipc.vaultRead("sp_mock", "本周纪要.md");
    await ipc.vaultRename("sp_mock", old.path, "发布纪要.md");
    await ipc.vaultWrite("sp_mock", old.path, "# 同名文件\n\n不属于原回答。", null);
    await ipc.vaultWrite("sp_mock", "发布纪要.md", "# 发布纪要\n\n" + newest, old.hash);
  }, newest);
  await click(".ai-report-btn");
  assert.equal(await page.inputValue("#report-topic"), question);
  assert.match(await page.inputValue("#report-outline"), /核心结论/);
  assert.match(await page.innerText(".report-modal .ai-channel"), /local-chat/);
  assert.equal(await page.locator(".report-source input:checked").count(), 2);
  assert.match(await page.innerText(".report-sources"), /发布纪要\.md/);
  await shot("setup");
  const checks = page.locator(".report-source input");
  await checks.first().uncheck();
  await checks.last().uncheck();
  assert(await page.isDisabled(".organize-start"));
  await checks.last().check();
  await page.fill("#report-topic", topic);
  await page.fill("#report-outline", "结论\n关键依赖\n待核对的问题");
  await page.keyboard.press("ControlOrMeta+Enter");
  assert.deepEqual(await requests(), []);

  await click(".organize-start");
  await page.locator(".organize-error", { hasText: "模型已变更" }).waitFor();
  await page.locator(".report-modal .ai-channel", { hasText: "other-model" }).waitFor();
  assert.equal((await requests()).length, 1);
  await click(".organize-start");
  await page.locator(".organize-save").waitFor();
  const [failed, submitted] = await requests();
  assert.deepEqual(submitted[2], ["发布纪要.md"]);
  assert.notEqual(failed[5].historyScope, submitted[5].historyScope);
  assert.equal(submitted[5].pageIds.length, 1);
  assert.match(submitted[3], /发布计划专题报告[\s\S]*关键依赖/);
  assert.doesNotMatch(JSON.stringify(submitted), /旧计划|未公开的安排|上线日期|同名文件/);
  assert.match(await page.innerText(".organize-doc-preview"), /周三发布/);
  assert.equal(await page.locator(".organize-source-chip").count(), 1);
  await shot("preview");
  await click('.organize-mode-btn[data-mode="html"]');
  await page.locator(".organize-html-preview .organize-citation[data-paragraph]").first().click();
  await page.waitForFunction((text) => {
    const ranges = CSS.highlights.get("zheye-citation");
    return ranges && [...ranges][0]?.toString() === text;
  }, newest);
  await page.getByRole("button", { name: "返回报告预览" }).click();
  await click(".organize-export");
  const exported = await page.evaluate(() => window.reportExport);
  assert.match(exported, /发布纪要\.md/);
  assert.doesNotMatch(exported, /上周纪要|旧计划|\[1:1\]/);
  await click(".organize-save");
  await page.locator(".tree-page.is-active", { hasText: topic }).waitFor();
  const saved = await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    return useAppStore.getState().page.content;
  });
  assert.match(saved, /ai-report: true/);
  assert.match(saved, /周三发布。 \[1\]/);
  assert.match(saved, /\[\[发布纪要\.md\]\]/);
  assert.doesNotMatch(saved, /旧计划|上周纪要|\[1:1\]|同名文件/);

  // A replacement file at an approved path must never join a later report.
  await click(".ai-report-btn");
  await page.locator("#report-topic").waitFor();
  await page.evaluate(async () => {
    const { ipc } = await import("/src/lib/ipc.ts");
    await ipc.vaultRename("sp_mock", "上周纪要.md", "归档.md");
    await ipc.vaultWrite("sp_mock", "上周纪要.md", "# 替代文件\n\n不能使用。", null);
  });
  await click(".organize-start");
  await page.locator(".organize-error", { hasText: "来源已变更" }).waitFor();
  assert.equal(await page.locator(".organize-save").count(), 0);
  await checks.first().uncheck();
  await click(".organize-start");
  await page.locator(".organize-stop").dispatchEvent("click");
  await page.locator(".organize-status-note", { hasText: "已停止" }).waitFor();
  await click(".organize-start");
  await page.locator(".organize-save").waitFor();
  assert.doesNotMatch(await page.innerText(".organize-doc-preview"), /替代文件|不能使用/);
  await click(".report-edit");
  assert.equal(await page.locator(".report-source input:checked").count(), 1);
  await click(".organize-close");

  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    useAppStore.getState().openAiOrganize(["发布纪要.md"]);
  });
  await page.locator(".organize-instruction").waitFor();
  assert.equal(await page.locator(".report-setup").count(), 0);
  await click(".organize-start");
  await page.locator(".organize-save").waitFor();
  assert.equal((await requests()).at(-1).length, 5);
  assert.deepEqual(errors, []);
  console.log("Report confirmation, selection, model changes, latest sources, citation review, export and save passed");
} catch (error) {
  await shot("error");
  console.error(errors);
  throw error;
} finally {
  await browser.close();
}
