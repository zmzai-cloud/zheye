// Browser mock only. Run against pnpm dev; never open a real space.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();
  await page.locator(".tree-page", { hasText: "欢迎" }).first().click();
  await page.locator(".tome-prose h1").waitFor();

  // Modal dialogs isolate global shortcuts and keep focus inside.
  await page.locator(".tome-prose p").first().click();
  await page.keyboard.press("Meta+Comma");
  await page.locator(".settings-modal").waitFor();
  await page.waitForTimeout(80);
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest?.(".settings-modal")));
  await page.keyboard.press("Meta+K");
  await page.waitForTimeout(150);
  assert.equal(await page.locator(".palette").count(), 0);
  assert.equal(await page.locator(".settings-modal").count(), 1);
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press("Tab");
    assert.ok(
      await page.evaluate(() => !!document.activeElement?.closest?.(".settings-modal")),
      "Tab must stay inside the modal",
    );
  }
  await page.keyboard.press("Escape");
  await page.locator(".settings-modal").waitFor({ state: "detached" });
  await page.waitForTimeout(80);
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest?.(".tome-prose")));

  // Command palette blocks background shortcuts and closes with its own shortcut.
  await page.locator(".tome-prose p").first().click();
  await page.keyboard.press("Meta+K");
  await page.locator(".palette").waitFor();
  assert.ok(
    await page.locator(".palette-input-row input").evaluate((input) => document.activeElement === input),
  );
  const pagesBefore = await page.locator(".tree-page").count();
  await page.keyboard.press("Meta+N");
  await page.waitForTimeout(250);
  assert.equal(await page.locator(".palette").count(), 1);
  assert.equal(await page.locator(".tree-page").count(), pagesBefore);
  await page.keyboard.press("Meta+K");
  await page.locator(".palette").waitFor({ state: "detached" });
  await page.waitForTimeout(80);
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest?.(".tome-prose")));

  // Context menus are keyboard navigable.
  await page.locator(".tree-page", { hasText: "欢迎" }).first().click({ button: "right" });
  await page.locator(".glass-menu").waitFor();
  await page.waitForTimeout(60);
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^打开/);
  await page.keyboard.press("ArrowDown");
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^重命名/);
  await page.keyboard.press("ArrowUp");
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^打开/);
  await page.keyboard.press("Escape");
  await page.locator(".glass-menu").waitFor({ state: "detached" });

  // Outline opens and closes through the same interruptible panel motion.
  const outlineToggle = page.locator("[data-outline-toggle]");
  await outlineToggle.click();
  await page.waitForFunction(() =>
    document.querySelector(".outline-panel")?.getAnimations().some((item) => item.id === "panel-right"),
  );
  await outlineToggle.click();
  await page.waitForFunction(() =>
    document.querySelector(".outline-panel")?.getAnimations().some((item) => item.id === "panel-right"),
  );
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".outline-panel").count(), 1);

  // Long page fixture for selection toolbar and share preview.
  await page.evaluate(async () => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Expected mock IPC");
    const { useAppStore } = await import("/src/store/app.ts");
    const store = useAppStore.getState();
    const id = store.activeSpaceId;
    const file = await ipc.vaultCreatePage(id, null, "交互检查");
    const md = [
      "# 交互检查",
      "## 第一节",
      ...Array.from({ length: 70 }, (_, i) => `第 ${i + 1} 段，用于检查长文档滚动时选区工具栏的位置。`),
      "## 第二节",
      "末尾段落，用于生成目录并检查分享预览中的页内锚点。",
    ].join("\n\n");
    await ipc.vaultWrite(id, file.path, md, file.hash);
    await store.refreshTree();
  });
  await page.locator(".tree-page", { hasText: "交互检查" }).first().click();
  await page.locator(".tome-prose h1", { hasText: "交互检查" }).waitFor();
  await page.waitForTimeout(150);

  // Scroll anchoring of the floating selection toolbar.
  await page.locator(".tome-prose p").first().click();
  await page.keyboard.press("Shift+End");
  await page.locator(".bubble-toolbar").waitFor();
  await page.locator("#editor-scroll").evaluate((element) => {
    element.scrollTop = 900;
  });
  await page.waitForTimeout(150);
  assert.equal(await page.locator(".bubble-toolbar").count(), 1);
  const bubble = await page.locator(".bubble-toolbar").boundingBox();
  assert.ok(bubble && bubble.y >= 59 && bubble.y + bubble.height <= 811, JSON.stringify(bubble));
  await page.keyboard.press("Escape");
  await page.locator(".bubble-toolbar").waitFor({ state: "detached" }).catch(() => {});

  // Share preview anchors must not navigate the srcdoc frame to the app URL.
  await page.locator(".share-trigger").click();
  await page.locator(".share-panel[open]").waitFor();
  await page.getByRole("button", { name: "预览", exact: true }).click();
  const preview = page.frameLocator(".share-panel iframe");
  await preview.locator("main h1").waitFor();
  await preview.locator("details summary").click();
  await preview.locator("details a").last().click();
  await page.waitForTimeout(80);
  assert.ok(
    (await preview.locator("body").evaluate(() => location.href)).startsWith("about:srcdoc"),
    "Preview anchors must stay inside the reader document",
  );
  assert.equal(await preview.locator("main h1").innerText(), "交互检查");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.locator(".share-panel").getByRole("button", { name: "关闭", exact: true }).click();

  assert.deepEqual(errors, []);
  console.log("Interaction smoke passed");
} finally {
  await browser.close();
}
