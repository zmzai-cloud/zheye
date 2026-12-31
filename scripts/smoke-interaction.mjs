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
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^在右侧分屏打开/);
  await page.keyboard.press("ArrowDown");
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^重命名/);
  await page.keyboard.press("ArrowUp");
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /^在右侧分屏打开/);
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
    store.updatePrefs({ minimap: true }, false);
  });
  await page.locator(".tree-page", { hasText: "交互检查" }).first().click();
  await page.locator(".tome-prose h1", { hasText: "交互检查" }).waitFor();
  await page.waitForTimeout(150);

  // Dragging should not chase the pointer or spill into the sidebar at minimum width.
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 900, height: 600 });
  await page.waitForTimeout(250);
  const first = page.locator("#editor-scroll .tome-prose p").first();
  const line = await first.boundingBox();
  const pane = await page.locator("#editor-scroll").boundingBox();
  // Enter the paragraph with a real pointer move after the window resize.
  await page.mouse.move(line.x + 32, line.y + 13, { steps: 6 });
  const grip = await page.locator(".block-handle").boundingBox();
  assert.ok(grip.x >= pane.x && grip.x + grip.width <= line.x);
  await page.mouse.move(line.x + 2, line.y + 12);
  await page.mouse.down();
  await page.mouse.move(line.x + 132, line.y + 12, { steps: 12 });
  assert.equal(await page.locator(".bubble-toolbar, .block-handle").count(), 0);
  await page.mouse.up();
  await page.locator(".bubble-toolbar").waitFor();
  await page.waitForTimeout(220);
  const bar = await page.locator(".bubble-toolbar").boundingBox();
  assert.ok(bar.x >= pane.x && bar.x + bar.width <= pane.x + pane.width);
  assert.ok(bar.y + bar.height <= line.y || bar.y >= line.y + 20);
  const selected = await page.evaluate(() => String(getSelection()));
  assert.ok(selected.length > 0);
  await page.keyboard.press("Escape");
  await page.locator(".bubble-toolbar").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => String(getSelection())), selected);
  await page.setViewportSize(viewport);
  await page.waitForTimeout(200);

  // A detour to another note should not lose a backwards selection in a long document.
  const middle = page.locator(".tome-prose p", { hasText: "第 32 段" }).first();
  const scroller = page.locator("#editor-scroll");
  await middle.click({ position: { x: 90, y: 12 } });
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  const position = () => page.evaluate(() => {
    const selection = getSelection();
    return {
      top: document.querySelector("#editor-scroll").scrollTop,
      line: selection.anchorNode?.textContent,
      start: selection.anchorOffset, end: selection.focusOffset,
      focus: document.activeElement.matches("#editor-scroll .tome-prose"),
    };
  });
  const origin = await position();
  assert.ok(origin.focus && origin.top > 400 && origin.start > origin.end);
  const other = page.locator(".tree-page", { hasText: "欢迎" }).first();
  const home = page.locator(".tree-page", { hasText: "交互检查" }).first();
  await other.click();
  await page.locator(".tome-prose h1", { hasText: "欢迎" }).waitFor();
  await page.locator('.minimap-block[title*="欢迎"]').first().waitFor();
  assert.equal(await page.locator('.minimap-block[title="第二节"]').count(), 0);
  assert.equal(await scroller.evaluate(node => node.scrollTop), 0);
  await page.locator('.toolbar-left button[title^="后退"]').click();
  await middle.waitFor();
  assert.deepEqual(await position(), origin);
  await page.locator('.toolbar-left button[title^="前进"]').click();
  await page.locator(".tome-prose h1", { hasText: "欢迎" }).waitFor();
  await home.click();
  await middle.waitFor();
  assert.deepEqual(await position(), origin);

  // Cancelling a search restores the original range, even after a distant match.
  await page.keyboard.press("Meta+f");
  const query = page.locator(".find-row input").first();
  await query.fill("第一节");
  await page.waitForFunction(() => document.querySelector("#editor-scroll").scrollTop < 4);
  await page.keyboard.press("Escape");
  await page.locator(".find-bar").waitFor({ state: "detached" });
  const afterFind = await position();
  assert.ok(Math.abs(afterFind.top - origin.top) <= 2);
  assert.deepEqual({ ...afterFind, top: origin.top }, origin);

  // Click-away cancels AI writing without moving the caret through the backdrop.
  const write = page.locator('.bubble-toolbar button[title="AI 写作"]');
  await write.click();
  await page.locator(".ai-write-modal").waitFor();
  await page.mouse.click(275, 175);
  await page.locator(".ai-write-modal").waitFor({ state: "detached" });
  assert.deepEqual(await position(), afterFind);
  // An immediate edit after "insert below" must land on the last inserted line,
  // never replace the original selection. Both edits have separate undo steps.
  await write.click();
  await page.locator(".ai-write-modal").waitFor();
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    useAppStore.setState(s => ({
      aiWrite: { ...s.aiWrite, status: "done", result: "第一行\n最后一行" },
    }));
  });
  await page.locator(".ai-write-insert").click();
  await page.keyboard.insertText("。");
  assert.equal(await middle.innerText(), origin.line);
  const inserted = page.locator(".tome-prose p", { hasText: "最后一行" });
  assert.equal(await inserted.innerText(), "最后一行。");
  await page.keyboard.press("Meta+z");
  assert.equal(await inserted.innerText(), "最后一行");
  await page.keyboard.press("Meta+z");
  await inserted.waitFor({ state: "detached" });
  assert.equal(await middle.innerText(), origin.line);

  // "Next" changes the replacement target even if the caret is many paragraphs away.
  await page.keyboard.press("Meta+f");
  await query.fill("用于检查");
  await page.locator('.find-row button[title="下一个"]').click();
  assert.equal(await page.locator(".find-count").innerText(), "2 / 70");
  await page.locator(".find-replace-row input").fill("临时替换");
  await page.locator(".find-replace-btn").first().click();
  const changed = page.locator(".tome-prose p", { hasText: "临时替换" });
  assert.match(await changed.innerText(), /^第 2 段/);
  await page.keyboard.press("Escape");
  await page.locator(".tome-prose").focus();
  await page.keyboard.press("Meta+z");
  await changed.waitFor({ state: "detached" });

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
  await page.locator(".bubble-toolbar").waitFor({ state: "detached" });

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

  // Arrow keys and typing must not reconfigure Tiptap or remount later blocks.
  const marker = page.locator(".minimap-viewport");
  await page.locator('.minimap-block[title="交互检查"]').waitFor();
  const tail = await page.locator('.minimap-block[title="第二节"]').elementHandle();
  await first.click({ position: { x: 35, y: 11 } });
  await page.evaluate(() => {
    const view = document.querySelector(".tome-prose").editor.view;
    const setProps = view.setProps;
    window.reconfigured = 0;
    view.setProps = function (options) {
      window.reconfigured++;
      return setProps.call(this, options);
    };
    window.restoreProps = () => { view.setProps = setProps; };
  });
  for (let i = 0; i < 6; ++i) await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("小地图");
  await page.locator('.minimap-block[title*="小地图"]').waitFor();
  assert.equal(await tail.evaluate(el => el.isConnected), true);
  assert.equal(await page.evaluate(() => { window.restoreProps(); return window.reconfigured; }), 0);
  await page.keyboard.press("Meta+z");
  await page.locator('.minimap-block[title*="小地图"]').waitFor({ state: "detached" });
  await page.keyboard.press("Shift+ArrowRight");
  const bold = page.locator('.bubble-btn[title="粗体"]');
  await bold.click();
  await page.locator('.bubble-btn.is-active[title="粗体"]').waitFor();
  await bold.click();
  await page.locator('.bubble-btn.is-active[title="粗体"]').waitFor({ state: "detached" });
  await page.keyboard.press("ArrowRight");

  // A heading jump should own the scroll until it reaches the destination.
  const markerStart = await marker.boundingBox();
  const secondHeading = page.locator(".outline-item", { hasText: "第二节" });
  await secondHeading.evaluate(button => {
    const editor = document.querySelector(".tome-prose").editor;
    window.extraScrolls = 0;
    const count = ({ transaction }) => { if (transaction.scrolledIntoView) window.extraScrolls++; };
    button.addEventListener("click", () => editor.on("transaction", count), { capture: true, once: true });
    window.stopCounting = () => editor.off("transaction", count);
  });
  await secondHeading.click();
  await page.waitForFunction(() => {
    const el = document.querySelector("#editor-scroll");
    return el.scrollHeight - el.clientHeight - el.scrollTop < 2;
  });
  assert.equal(await page.evaluate(() => { window.stopCounting(); return window.extraScrolls; }), 0);
  assert.ok((await marker.boundingBox()).y > markerStart.y + 60);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".outline-item", { hasText: "交互检查" }).click();
  const headingTop = await page.locator(".tome-prose h1").evaluate(el =>
    el.getBoundingClientRect().top - el.closest("#editor-scroll").getBoundingClientRect().top);
  assert.ok(headingTop >= 0 && headingTop <= 26);
  await page.locator("#editor-scroll").evaluate(el => { el.scrollTop = 0; });
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Compare work, not wall-clock timings. Fast revisits must still read disk,
  // while unchanged pages can reuse parsed input and one view transaction.
  const switches = await page.evaluate(async () => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Expected mock IPC");
    const { useAppStore } = await import("/src/store/app.ts");
    const { activeSpaceId: id, openPage } = useAppStore.getState();
    const editor = document.querySelector(".tome-prose").editor;
    const paths = ["从这里开始.md", "欢迎.md"];
    const visit = async (path) => {
      await openPage(path, { resumeView: true });
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (useAppStore.getState().page.path !== path) throw Error("Wrong active page");
    };
    for (const path of paths) await visit(path);
    const { markdown, view } = editor;
    const parse = markdown.parse;
    const setProps = view.setProps;
    let parsed = 0;
    let configured = 0;
    let replaced = 0;
    const count = ({ transaction }) => { if (transaction.docChanged) replaced++; };
    editor.on("transaction", count);
    markdown.parse = function (...args) { parsed++; return parse.apply(this, args); };
    view.setProps = function (...args) { configured++; return setProps.apply(this, args); };
    try {
      for (let i = 0; i < 8; i++) await visit(paths[i % 2]);
      const result = { parsed, configured, replaced };
      const disk = await ipc.vaultRead(id, paths[0]);
      await ipc.vaultWrite(id, disk.path, disk.content + "\n\n外部编辑已落盘", disk.hash);
      await visit(disk.path);
      return { ...result, fresh: editor.state.doc.textContent.includes("外部编辑已落盘") };
    } finally {
      markdown.parse = parse;
      view.setProps = setProps;
      editor.off("transaction", count);
    }
  });
  assert.deepEqual(switches, { parsed: 0, configured: 0, replaced: 8, fresh: true });

  assert.deepEqual(errors, []);
  console.log("Interaction smoke passed");
} finally {
  await browser.close();
}
