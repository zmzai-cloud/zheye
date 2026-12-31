import assert from "node:assert/strict";
import { chromium } from "playwright";
import { findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();
  await page.evaluate(async () => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Mock only");
    const save = ipc.whiteboardSave;
    window.writes = [];
    ipc.whiteboardSave = async (...args) => {
      window.writes.push(args[2].elements.length);
      if (window.fail) throw { code: "IO", message: "空间不足" };
      if (window.pause) await new Promise(resolve => { window.resume = resolve; });
      return save(...args);
    };
  });
  await page.locator(".tree-page", { hasText: "欢迎" }).first().click();
  await page.locator(".tome-prose").first().click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("/白板");
  await page.locator(".slash-menu").waitFor();
  await page.keyboard.press("Enter");
  const board = page.locator(".whiteboard-modal");
  const done = board.locator(".whiteboard-close");
  const preview = page.locator(".is-whiteboard img");
  const editor = page.locator(".split-pane.is-active .tome-prose");
  const resumeWriting = async () => {
    await board.waitFor({state:"detached"});
    await editor.and(page.locator(":focus")).waitFor();
  };
  const ready = async () => {
    await board.locator("canvas").first().waitFor();
    await page.waitForTimeout(500);
    const a = await page.locator(".wb-open").boundingBox();
    const b = await board.boundingBox();
    assert.ok(Math.abs(a.x-b.x)<2 && Math.abs(a.y-b.y)<2 && Math.abs(a.width-b.width)<2);
  };
  const draw = async (dx) => {
    await board.locator('label[title^="矩形"]').click();
    const r = await board.boundingBox();
    await page.mouse.move(r.x + r.width*.45+dx,r.y+155);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width*.45+dx+85,r.y+226,{steps:10});
    await page.mouse.up();
  };
  const shot = async (name) => {
    if (process.env.TOME_SCREENSHOTS) await board.screenshot({path: process.env.TOME_SCREENSHOTS+"/"+name+".png"});
  };
  await ready();
  await shot("start");
  const drawing = await board.locator(".excalidraw").elementHandle();
  await board.locator('[aria-label="放大内容"]').click();
  await board.getByText("120%", {exact:true}).waitFor();
  await board.locator('[title="重置缩放"]').click();
  await board.getByText("100%", {exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.evaluate(() => { window.pause = true; });
  await draw(0);
  await page.waitForFunction(() => !!window.resume);
  const saving = board.locator(".whiteboard-save");
  const targetX = (await done.boundingBox()).x;
  // The selected-shape bar must not place duplicate/delete behind zoom or Done.
  const actions = await board.locator(".wb-actions").boundingBox();
  const native = board.locator(".App-bottom-bar .App-toolbar-content > button");
  assert.ok(await native.count() >= 4);
  for (const button of await native.all()) {
    const b = await button.boundingBox();
    assert.ok(b.x + b.width <= actions.x || b.x >= actions.x + actions.width ||
      b.y >= actions.y + actions.height || b.y + b.height <= actions.y);
  }
  assert.equal(await saving.getAttribute("aria-busy"), "true");
  await draw(140);
  assert.equal(await saving.getAttribute("aria-busy"), "true");
  assert.equal(await saving.innerText(), "保存中…");
  await page.evaluate(() => { window.pause = false; window.resume(); });
  await page.waitForFunction(() => window.writes.length >= 2);
  await board.getByText("已保存", { exact: true }).waitFor();
  assert.equal((await done.boundingBox()).x, targetX);
  assert.deepEqual(await page.evaluate(() => window.writes), [1,2]);
  // The canvas must resize once to its destination, not once per animation frame.
  await board.evaluate(el => {
    const canvas = el.querySelector("canvas.excalidraw__canvas.static");
    window.canvasWidths = new Set([canvas.width]);
    window.canvasObserver = new MutationObserver(() => window.canvasWidths.add(canvas.width));
    window.canvasObserver.observe(canvas, {attributes:true,attributeFilter:["width"]});
  });
  await board.locator('[aria-label="放大画布"]').click();
  await page.waitForTimeout(450);
  await shot("full");
  assert.ok(await drawing.evaluate(el => el === document.querySelector(".whiteboard-modal .excalidraw")));
  assert.ok((await board.boundingBox()).width>1200);
  await board.locator('[aria-label="缩回正文"]').click();
  await ready();
  const widths = await page.evaluate(() => {
    window.canvasObserver.disconnect();
    return [...window.canvasWidths];
  });
  assert.ok(widths.length >= 2 && widths.length <= 3, "Canvas backing widths: " + widths);
  await page.evaluate(() => { window.fail = true; });
  await draw(240);
  await done.click();
  await board.locator(".wb-retry").waitFor();
  assert.ok(await board.isVisible());
  // A written scene can take longer to render than to save. The share action
  // must wait for this exact replacement, not capture the previous thumbnail.
  const oldPreview = await preview.getAttribute("src");
  await page.evaluate(async () => {
    window.fail = false;
    const { ipc } = await import("/src/lib/ipc.ts");
    const read = ipc.vaultReadAsset;
    ipc.vaultReadAsset = async (...args) => {
      ipc.vaultReadAsset = read;
      await new Promise(resolve => { window.releasePicture = resolve; });
      return read(...args);
    };
  });
  await board.locator(".wb-retry button").click();
  await board.getByText("已保存",{exact:true}).waitFor();
  await done.click();
  await resumeWriting();
  // Finishing the slash command leaves a writing line below the board, even
  // while its preview is still rendering.
  await page.keyboard.insertText("走到孤山，");
  await editor.locator("p", { hasText: "走到孤山，" }).waitFor();
  assert.equal(await preview.count(), 1);
  await page.waitForFunction(() => !!window.releasePicture);
  await page.locator(".share-trigger").click();
  await page.getByText("正在准备正文和插图…").waitFor();
  assert.ok(await page.locator(".share-panel .sh-primary").isDisabled());
  await page.evaluate(() => window.releasePicture());
  await page.locator(".share-panel .sh-secondary").click();
  await page.frameLocator(".share-panel iframe").locator("main img").first().waitFor();
  assert.notEqual(await preview.getAttribute("src"), oldPreview);
  await page.getByRole("button", {name:"返回",exact:true}).click();
  await page.locator(".share-panel [aria-label=关闭]").click();
  await page.waitForFunction(() => document.querySelector(".is-whiteboard img")?.src.startsWith("data:image/svg+xml;charset="));
  // Pointer edits return to the exact selection and scroll position. Done
  // also ends a full-canvas edit, without needing a second click.
  await editor.locator("p", { hasText: "走到孤山，" }).click();
  await page.keyboard.press("Meta+ArrowRight");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.waitForFunction(() => getSelection().toString() === "山，");
  const scroll = () => page.locator("#editor-scroll").evaluate(el => el.scrollTop);
  const top = await scroll();
  await preview.dblclick();
  await ready();
  await board.locator('[aria-label="放大画布"]').click();
  await page.waitForTimeout(360);
  await done.click();
  await resumeWriting();
  assert.ok(await page.evaluate(() => {
    const s = getSelection();
    return s.toString() === "山，" && s.anchorOffset > s.focusOffset;
  }));
  await page.locator(".wb-return").waitFor({state:"detached"});
  assert.ok(Math.abs(await scroll() - top) <= 2);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("风就停了。");
  await editor.locator("p", { hasText: "走到孤山，风就停了。" }).waitFor();
  await preview.focus();
  await page.keyboard.press("Enter");
  await ready();
  assert.equal(await board.locator(".whiteboard-count").textContent(), "3 个元素");
  for (const mode of ["light","dark"]) {
    await page.emulateMedia({colorScheme:mode});
    for (const [width,height] of [[900,600],[1280,820],[1680,960]]) {
      await page.setViewportSize({width,height});
      await page.waitForTimeout(400);
      await shot(mode+width);
      const trigger = board.locator(".main-menu-trigger");
      await trigger.click();
      const menu = board.locator(".dropdown-menu-container");
      await menu.waitFor();
      assert.doesNotMatch(await menu.innerText(), /GitHub|Follow us|Discord/);
      const bounds = await board.boundingBox();
      const popup = await menu.boundingBox();
      assert.ok(popup.width <= 250 && popup.y >= bounds.y &&
        popup.x >= bounds.x && popup.x + popup.width <= bounds.x + bounds.width &&
        popup.y + popup.height <= bounds.y + bounds.height);
      await menu.getByText("重置画布").click({trial:true});
      await shot("menu"+mode+width);
      await trigger.click();
      await menu.waitFor({state:"hidden"});
      await done.click({trial:true});
      assert.equal(await board.locator(".excalidraw").evaluate(el =>
        el.classList.contains("theme--dark")), mode === "dark");
      assert.ok(await done.evaluate(el => el.clientHeight >= el.scrollHeight));
    }
  }
  await board.locator('[aria-label="导入 Mermaid"]').click();
  await page.keyboard.press("Escape");
  await board.locator(".whiteboard-mermaid").waitFor({ state:"detached" });
  await page.keyboard.press("Escape");
  await board.waitFor({state:"detached"});
  await preview.and(page.locator(":focus")).waitFor();
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.keyboard.press("Enter");
  await ready();
  await board.locator('[aria-label="放大画布"]').click();
  assert.equal(await board.evaluate(el => el.getAnimations().length), 0);
  await page.keyboard.press("Escape");
  await ready();
  await draw(0);
  await page.locator(".tree-page", {hasText:"从这里开始"}).first().click();
  await board.waitFor({state:"detached"});
  assert.equal(await page.evaluate(() => window.writes.at(-1)), 4);

  // Open the board page on the right and check that the other pane keeps
  // its independent document while we insert and immediately type.
  await editor.locator("h1", {hasText:"从这里开始"}).waitFor();
  await page.locator("[data-split-toggle]").click();
  await page.locator(".palette-input-row input").fill("欢迎");
  await page.locator(".palette-item", {hasText:"欢迎"}).first().click();
  await editor.locator("h1", {hasText:"欢迎"}).waitFor();
  await editor.locator("p", { hasText: "走到孤山，风就停了。" }).click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("/白板");
  await page.locator(".slash-menu").waitFor();
  await page.keyboard.press("Enter");
  await ready();
  await done.click();
  await resumeWriting();
  await page.keyboard.insertText("右栏续写");
  await editor.locator("p", {hasText:"右栏续写"}).waitFor();
  assert.equal(await editor.locator(".is-whiteboard").count(), 2);
  assert.equal(await page.locator(".pane-preview-scroll .is-whiteboard").count(), 0);

  // If the user chooses another paragraph during the final write, it wins.
  await preview.last().dblclick();
  await ready();
  await page.evaluate(() => { window.pause = true; window.resume = null; });
  await draw(0);
  await done.click();
  await page.waitForFunction(() => !!window.resume);
  const previous = editor.locator("p", {hasText:"走到孤山，风就停了。"});
  await previous.click();
  await page.evaluate(() => { window.pause = false; window.resume(); });
  await resumeWriting();
  await page.waitForTimeout(60);
  assert.ok(await previous.evaluate(el => el.contains(getSelection().anchorNode)));
  await page.keyboard.insertText("手动选中");
  assert.equal((await editor.locator("p", { hasText: "手动选中" }).textContent()).replace("手动选中", ""), "走到孤山，风就停了。");
  assert.deepEqual(errors, []);
  console.log("Whiteboard smoke passed");
} finally { await browser.close(); }
