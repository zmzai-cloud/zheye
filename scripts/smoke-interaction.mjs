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

  // Share panel custom select stays inside top layer and Esc closes only the menu.
  await page.locator(".share-trigger").click();
  await page.locator(".share-panel[open]").waitFor();
  const expiryTrigger = page.locator('.share-panel [aria-label="有效期"]');
  await expiryTrigger.click();
  await page.locator(".share-panel .ui-select-menu").waitFor();
  await page.keyboard.press("3");
  assert.equal(
    await page.locator('.ui-select-menu .ui-select-option[data-active="true"]').getAttribute("data-value"),
    "30",
    "Typeahead must jump to 30 天",
  );
  await page.waitForTimeout(750);
  await page.keyboard.press("1");
  assert.equal(
    await page.locator('.ui-select-menu .ui-select-option[data-active="true"]').getAttribute("data-value"),
    "1",
    "Typeahead query must reset after the timeout",
  );
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await page.locator(".ui-select-menu").waitFor({ state: "detached" });
  assert.equal(await page.locator(".share-panel[open]").count(), 1);
  await expiryTrigger.click();
  await page.locator('.ui-select-menu .ui-select-option[data-value="30"]').click();
  assert.equal(await expiryTrigger.getAttribute("data-value"), "30");
  await page.waitForTimeout(60);

  // Share panel primary button keeps contrast in both default and hover states.
  const primaryBtn = page.locator(".share-panel .sh-primary");
  const primaryDefault = await primaryBtn.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color };
  });
  assert.equal(primaryDefault.color, "rgb(255, 255, 255)", JSON.stringify(primaryDefault));
  assert.notEqual(primaryDefault.bg, "rgba(0, 0, 0, 0)", JSON.stringify(primaryDefault));
  await primaryBtn.hover();
  await page.waitForTimeout(180);
  const primaryHover = await primaryBtn.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color };
  });
  assert.equal(primaryHover.color, "rgb(255, 255, 255)", JSON.stringify(primaryHover));
  assert.equal(primaryHover.bg, primaryDefault.bg, JSON.stringify({ primaryDefault, primaryHover }));

  // Share preview anchors must not navigate the srcdoc frame to the app URL.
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

  // Custom color picker stays inside the modal focus scope, accepts full hex and restores focus.
  await page.locator(".tome-prose p").first().click();
  await page.keyboard.press("Meta+Comma");
  await page.locator(".settings-modal").waitFor();
  await page.locator(".ui-color-trigger").first().click();
  await page.locator(".ui-color-popover").waitFor();
  await page.waitForTimeout(80);
  const hexInput = page.locator(".ui-color-hex");
  assert.ok(
    await hexInput.evaluate((el) => document.activeElement === el),
    "Color picker should focus the hex input",
  );
  await hexInput.fill("");
  await page.keyboard.type("ff8800", { delay: 30 });
  await page.waitForTimeout(300);
  assert.equal((await hexInput.inputValue()).toLowerCase(), "ff8800");
  assert.equal(
    await page.locator(".ui-color-trigger").first().evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(255, 136, 0)",
  );
  await page.locator(".ui-color-swatch").nth(2).click();
  assert.ok(
    await page.evaluate(() =>
      !!document.activeElement?.closest?.(".ui-color-popover") &&
      !!document.activeElement?.closest?.(".settings-modal")),
    "Color swatches must remain inside the modal focus scope",
  );
  await page.keyboard.press("Escape");
  await page.locator(".ui-color-popover").waitFor({ state: "detached" });
  assert.equal(await page.locator(".settings-modal").count(), 1);
  await page.waitForTimeout(80);
  await page.keyboard.press("Escape");
  await page.locator(".settings-modal").waitFor({ state: "detached" });
  await page.waitForTimeout(80);
  assert.ok(
    await page.evaluate(() => !!document.activeElement?.closest?.(".tome-prose")),
    "Focus should return to the editor after closing settings",
  );

  assert.deepEqual(errors, []);
  console.log("Interaction smoke passed");
} finally {
  await browser.close();
}
