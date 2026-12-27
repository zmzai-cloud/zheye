// Browser mock only. Run with TOME_UI_URL pointing to the local Vite server.
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true, executablePath: findBrowserExecutable(chromium) });
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));
page.setDefaultTimeout(7000);
const manager = page.locator(".sync-manager");
const rows = manager.locator(".sync-items li");
const button = (name) => manager.getByRole("button", { name, exact: true });
const open = async () => {
  await page.locator(".account-row").click();
  await page.locator(".glass-menu-item", { hasText: "同步管理" }).click();
  await rows.first().waitFor();
};
const shot = async (name) => {
  if (!process.env.TOME_SCREENSHOTS) return;
  mkdirSync(process.env.TOME_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, "sync-" + name + ".png") });
};
try {
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page", { hasText: "从这里开始" }).click();
  await page.locator(".tome-prose").first().waitFor();
  await open();
  await manager.getByText(/如果空间记忆库已共享/).waitFor();
  assert.equal(await manager.locator("input:checked").count(), 0);
  assert(await button("同步所选页面").isDisabled());
  const first = rows.first();
  const path = await first.locator("span").innerText();
  await first.locator("input").check();
  await button("同步所选页面").click();
  await manager.getByText("服务器已接收 1 项。").waitFor();
  await manager.locator('[data-state="processing"]').waitFor();
  assert.equal(await manager.locator('[data-state="synced"]').count(), 0);
  await shot("processing");
  await page.context().setOffline(true);
  await manager.getByText(/当前离线/).waitFor();
  await page.waitForTimeout(1700);
  assert.equal(await manager.locator('[data-state="processing"]').count(), 1);
  await page.context().setOffline(false);
  await manager.locator('[data-state="synced"]').waitFor();
  await page.keyboard.press("Escape");
  await open();
  await manager.locator('[data-state="synced"]').waitFor();
  assert.equal(await manager.locator("input:checked").count(), 0);
  await button("从云端移除 " + path).click();
  await shot("remove");
  await button("取消").click();
  assert.equal(await manager.locator('[data-state="synced"]').count(), 1);
  await button("从云端移除 " + path).click();
  await button("确认云端移除").click();
  await manager.getByText("已从云端移除，本地文件保持不变。").waitFor();
  assert.equal(await manager.locator('[data-state="synced"]').count(), 0);
  await manager.getByText(path, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await open();
  assert.equal(await manager.locator("input:checked").count(), 0);
  assert.equal(await manager.locator('[data-state="processing"],[data-state="synced"]').count(), 0);
  assert(await button("同步所选页面").isDisabled());
  assert.deepEqual(errors, []);
  console.log("Explicit sync scope, acceptance, offline recovery, completion and confirmed cloud-only removal passed");
} finally {
  await browser.close();
}
