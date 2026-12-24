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
  await draw(140);
  await page.evaluate(() => { window.pause = false; window.resume(); });
  await page.waitForFunction(() => window.writes.length >= 2);
  assert.deepEqual(await page.evaluate(() => window.writes), [1,2]);
  await board.locator('[aria-label="放大画布"]').click();
  await page.waitForTimeout(450);
  await shot("full");
  assert.ok(await drawing.evaluate(el => el === document.querySelector(".whiteboard-modal .excalidraw")));
  assert.ok((await board.boundingBox()).width>1200);
  await done.click();
  await ready();
  await page.evaluate(() => { window.fail = true; });
  await draw(240);
  await done.click();
  await board.locator(".wb-retry").waitFor();
  assert.ok(await board.isVisible());
  await page.evaluate(() => { window.fail = false; });
  await board.locator(".wb-retry").click();
  await board.getByText("已保存",{exact:true}).waitFor();
  await done.click();
  await board.waitFor({state:"detached"});
  await page.waitForFunction(() => document.querySelector(".is-whiteboard img")?.src.startsWith("data:image/svg+xml;charset="));
  await preview.dblclick();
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
  await page.emulateMedia({reducedMotion:"reduce"});
  await preview.dblclick();
  await ready();
  await board.locator('[aria-label="放大画布"]').click();
  assert.equal(await board.evaluate(el => el.getAnimations().length), 0);
  await done.click();
  await ready();
  await draw(0);
  await page.locator(".tree-page", {hasText:"从这里开始"}).first().click();
  await board.waitFor({state:"detached"});
  assert.equal(await page.evaluate(() => window.writes.at(-1)), 4);
  assert.deepEqual(errors, []);
  console.log("Whiteboard smoke passed");
} finally { await browser.close(); }
