// Browser mock only. Run against pnpm dev; never open a real space.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { findBaseUrl, findBrowserExecutable } from "./ui-harness.mjs";

const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
const errors = [];
try {
  const page = await browser.newPage({ reducedMotion: "no-preference" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Expected mock IPC");
    const store = useAppStore.getState();
    await ipc.vaultCreateFolder(store.activeSpaceId, null, "阅读");
    for (const title of ["一", "二", "三"]) await ipc.vaultCreatePage(store.activeSpaceId, "阅读", title);
    await store.refreshTree();
    window.played = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.matches(".moving-caret")) window.played.push("caret");
      else if (animation.id) window.played.push(animation.id);
      return animation;
    };
  });
  const played = () => page.evaluate(() => window.played);
  const folder = page.locator(".tree-folder", { hasText: "阅读" });
  const pages = page.locator(".tree-branch .tree-page");
  await folder.click();
  await page.waitForTimeout(550);
  assert.equal(await page.locator(".folder-preview").count(), 0);
  await pages.first().waitFor({ state: "detached" });
  await folder.press("ArrowRight");
  await pages.last().waitFor();
  await folder.press("ArrowLeft");
  await folder.press("ArrowRight");
  await page.waitForTimeout(250);
  assert.equal(await pages.count(), 3);
  assert.ok((await played()).includes("folder-disclosure"));
  const open = async (title) => page.locator(".tree-page", { hasText: title }).first().click();
  await open("欢迎");
  // A second click while the marker is moving must start at its *visible*
  // position. Switching between documents with headings must not reopen the rail.
  await page.locator(".outline-panel").waitFor();
  await page.evaluate(() => Promise.all(document.getAnimations().filter(a =>
    ["tree-selection", "panel-right"].includes(a.id)).map(a => a.finished.catch(() => {}))));
  const retarget = await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    const count = () => window.played.filter(name => name === "panel-right").length;
    const initial = count();
    const go = async (path, time) => {
      await useAppStore.getState().openPage(path);
      const marker = document.querySelector(".tree-current");
      const anim = marker.getAnimations().find(a => a.id === "tree-selection");
      anim.pause();
      anim.currentTime = time;
      return marker.getBoundingClientRect().top;
    };
    const from = await go("从这里开始.md", 35);
    const to = await go("欢迎.md", 0);
    document.querySelector(".tree-current").getAnimations().forEach(a => a.finish());
    return { jump: Math.abs(to - from), railStarts: count() - initial };
  });
  assert.ok(retarget.jump < 2, JSON.stringify(retarget));
  assert.equal(retarget.railStarts, 0);
  await open("从这里开始");
  await page.locator('.tome-prose h1', { hasText: "从这里开始" }).waitFor();
  assert.ok((await played()).includes("page-reveal"));
  assert.ok((await played()).includes("tree-selection"));
  const image = page.locator(".tome-image-node img").first();
  await image.click();
  await page.locator(".image-preview[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".image-preview").waitFor({ state: "detached" });
  assert.ok((await played()).includes("image-zoom"));

  const paper = page.locator("#editor-scroll");
  // Match the native macOS titlebar insets without requiring AppKit in Chromium.
  await page.evaluate(() => document.documentElement.classList.add("is-mac-window"));
  const initialWidth = (await paper.boundingBox()).width;
  const headerCenter = async selector => {
    const rect = await page.locator(selector).first().boundingBox();
    return rect.y + rect.height / 2;
  };
  const brand = await page.locator(".sidebar-brand .brand-mark").boundingBox();
  assert.ok(brand.x >= 96, "leave a gap after the native zoom button");
  for (const selector of [".brand-mark", ".sidebar-collapse", ".toolbar-left button"]) {
    assert.ok(Math.abs(await headerCenter(selector) - 34) <= 1, selector);
  }
  const originalTree = await page.locator(".sidebar .tree").elementHandle();
  await page.locator(".sidebar-collapse").click();
  await page.locator(".sidebar").waitFor({ state: "hidden" });
  assert.ok(await originalTree.evaluate(tree => tree.isConnected && !!tree.closest("[inert][hidden]")));
  assert.ok((await paper.boundingBox()).width >= initialWidth);
  const expand = page.getByRole("button", { name: "展开侧栏", exact: true });
  await expand.waitFor();
  assert.equal(await expand.count(), 1);
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  const toggleRect = await expand.boundingBox();
  assert.ok(Math.abs(await headerCenter(".sidebar-expand") - 34) <= 1);
  assert.ok(Math.abs(toggleRect.x + toggleRect.width / 2 - brand.x - brand.width / 2) <= 1);
  const toolbarRect = await page.locator(".doc-toolbar").boundingBox();
  const backRect = await page.locator(".toolbar-left button").first().boundingBox();
  assert.ok(toggleRect.y >= toolbarRect.y && toggleRect.y + toggleRect.height <= toolbarRect.y + toolbarRect.height);
  assert.ok(toggleRect.x + toggleRect.width <= backRect.x);
  await expand.click();
  await page.locator(".sidebar").waitFor();
  assert.ok(await originalTree.evaluate(tree => tree === document.querySelector(".sidebar .tree") && !tree.closest("[inert]")));
  await page.waitForTimeout(300);
  await page.keyboard.press("Meta+J");
  await page.locator(".ai-panel").waitFor();
  await page.keyboard.press("Meta+J");
  await page.locator(".ai-panel").waitFor({ state: "detached" });
  assert.ok((await played()).includes("panel-left"));
  assert.ok((await played()).includes("panel-right"));
  assert.ok(Math.abs((await paper.boundingBox()).width - initialWidth) < 2);
  // Sample the actual layout at known times. Crossing a container breakpoint
  // used to reverse the paper width and move Back under the native traffic lights.
  await page.setViewportSize({width:900, height:600});
  await page.waitForFunction(() => document.querySelector(".split-workspace").dataset.railMode === "compact"
    && !document.querySelector(".outline-panel"));
  const checkSidebarTravel = async () => {
    for (const closing of [true, false]) {
      const steps = await page.evaluate(async () => {
        const { useAppStore } = await import("/src/store/app.ts");
        const measure = () => [
          document.querySelector("#editor-scroll").getBoundingClientRect().width,
          document.querySelector(".toolbar-left .icon-btn").getBoundingClientRect().left,
        ];
        const samples = [measure()];
        useAppStore.getState().toggleSidebar();
        await Promise.resolve();
        const a = document.querySelector(".sidebar").getAnimations().find(a => a.id === "panel-left");
        a.pause();
        for (let i=0; i<=20; i++) {
          a.currentTime = a.effect.getTiming().duration * i/20;
          samples.push(measure());
        }
        a.finish();
        // Include the paint after WAAPI releases the closing keyframe.
        for (let i = 0; i < 3; i++) {
          await new Promise(requestAnimationFrame);
          samples.push(measure());
        }
        return samples;
      });
      for (let i=1; i<steps.length; i++) {
        const [w, back] = steps[i], [prevW, prevBack] = steps[i-1];
        assert.ok((w-prevW)*(closing ? 1 : -1) >= -1, JSON.stringify(steps));
        assert.ok((back-prevBack)*(closing ? -1 : 1) >= -1 && back>=120, JSON.stringify(steps));
      }
      await page.waitForFunction(() => !document.getAnimations().some(a => a.id === "panel-left"));
    }
  };
  await checkSidebarTravel();
  const sidebarWidth = await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    const store = useAppStore.getState();
    store.setSidebarWidth(400);
    store.toggleAi(true);
    return store.sidebarWidth;
  });
  await page.waitForFunction(() => document.querySelector("[data-ai-overlay] .ai-panel")
    && !document.getAnimations().some(a => a.id === "panel-right"));
  await checkSidebarTravel();
  await page.evaluate(async width => {
    const { useAppStore } = await import("/src/store/app.ts");
    useAppStore.getState().toggleAi(false);
    useAppStore.getState().setSidebarWidth(width);
  }, sidebarWidth);
  await page.locator(".ai-panel").waitFor({ state: "detached" });
  await page.setViewportSize({width:1280, height:720});
  await page.locator(".outline-panel").waitFor();
  const paragraph = page.locator(".tome-prose p").first();
  await paragraph.click({ position: { x: 18, y: 10 } });
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => window.played.includes("caret"));
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowRight");
  assert.ok(await page.evaluate(() => !document.getSelection().isCollapsed));
  assert.equal(await page.locator(".moving-caret").count(), 0);
  await page.keyboard.press("ArrowRight");
  const beforeClick = (await played()).length;
  await paragraph.click({ position: { x: 85, y: 10 } });
  await page.waitForFunction((n) => window.played.slice(n).includes("caret"), beforeClick);
  await page.keyboard.insertText("触感");
  assert.ok((await paragraph.innerText()).includes("触感"));
  assert.equal(await page.locator(".moving-caret").count(), 0);
  assert.notEqual(await paragraph.evaluate(el => getComputedStyle(el).caretColor), "rgba(0, 0, 0, 0)");
  await page.keyboard.press("ArrowLeft");
  await page.locator(".tome-prose").dispatchEvent("compositionstart");
  assert.equal(await page.locator(".moving-caret").count(), 0);
  await page.locator(".tome-prose").dispatchEvent("compositionend");
  await page.keyboard.press("Meta+Comma");
  await page.locator('[aria-label="写作时淡化界面"]').click();
  await page.keyboard.press("Escape");
  await page.locator(".settings-modal").waitFor({ state: "detached" });
  await page.locator('.space-actions button[title^="新建页面"]').click();
  await page.waitForFunction(() => document.activeElement?.matches(".tome-prose") &&
    document.getSelection()?.toString().startsWith("未命名"));
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.locator(".bubble-toolbar").count(), 0, "auto-selected title must leave the body clear");
  await page.keyboard.insertText("晨读");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## ");
  await page.locator(".tome-prose h2").waitFor();
  await page.keyboard.type("Reading");
  await page.locator("html.is-typing").waitFor();
  assert.equal(await page.locator(".tome-prose h1").innerText(), "晨读");
  assert.ok((await played()).includes("tree-reflow"));
  assert.ok((await played()).includes("markdown-format"));
  await page.keyboard.press("Meta+K");
  await page.locator(".palette").waitFor();
  assert.ok(await page.locator(".palette-input-row input").evaluate((input) => document.activeElement === input));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await page.locator(".palette").waitFor({ state: "detached" });
  assert.equal(await page.locator("html.is-typing").count(), 0);

  const toTrash = pages.filter({ hasText: "二" });
  await toTrash.click({ button: "right" });
  await page.locator(".glass-menu-item", { hasText: "移到最近删除" }).click();
  await page.locator(".modal-actions .btn-danger").click();
  await toTrash.waitFor({ state: "detached" });
  await page.locator(".toast-action", { hasText: "撤销" }).click();
  await toTrash.waitFor();
  assert.equal(await pages.count(), 3);

  const beforeDelete = await pages.locator(".tree-label").allTextContents();
  await pages.first().click({ modifiers: ["Meta"] });
  await pages.last().click({ modifiers: ["Meta"] });
  await page.locator(".selection-btn.is-danger").click();
  await page.locator(".modal-actions .btn-danger").click();
  await page.waitForFunction(() => document.querySelectorAll(".tree-branch .tree-page").length === 1);
  await page.locator(".toast-action", { hasText: "撤销" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".tree-branch .tree-page").length === 3);
  assert.deepEqual(await pages.locator(".tree-label").allTextContents(), beforeDelete);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const count = (await played()).length;
  await page.keyboard.press("ArrowLeft");
  await folder.press("ArrowLeft");
  await pages.first().waitFor({ state: "detached" });
  await folder.press("ArrowRight");
  await page.keyboard.press("Meta+J");
  await page.locator(".ai-panel").waitFor();
  await page.keyboard.press("Meta+J");
  await page.locator(".ai-panel").waitFor({ state: "detached" });
  await open("欢迎");
  await page.locator(".tome-prose h1", { hasText: "欢迎" }).waitFor();
  assert.equal((await played()).length, count);
  // Switching to an empty right pane must leave the same toggle over the left pane.
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    await useAppStore.getState().addPane(null);
  });
  const leftPane = page.locator(".split-pane:not(.is-active)");
  await leftPane.locator(".pane-preview-head").waitFor();
  await page.locator(".split-pane.is-active .pane-preview-head").waitFor();
  await page.locator(".sidebar-collapse").click();
  await expand.waitFor();
  assert.equal(await expand.count(), 1);
  const splitRect = await expand.boundingBox();
  assert.equal(splitRect.x, toggleRect.x);
  assert.equal(splitRect.y, toggleRect.y);
  assert.ok(splitRect.x + splitRect.width <= (await leftPane.locator(".pane-preview-title").boundingBox()).x);
  await expand.click();
  await page.locator(".sidebar-collapse").waitFor();
  // Scroll a long file list all the way down. Parking the tree should keep
  // its scroll offset and offscreen rows must remain keyboard accessible.
  await page.evaluate(async () => {
    const { useAppStore } = await import("/src/store/app.ts");
    const tree = Array.from({length: 180}, (_, i) =>
      ({ name: i + ".md", path: i + ".md", kind: "page" }));
    useAppStore.setState({tree});
  });
  const last = page.locator('.tree-page[data-entry="179.md"]');
  await last.focus();
  await expectInViewport(last);
  const scroller = page.locator(".sidebar-scroll");
  const top = await scroller.evaluate(el => el.scrollTop);
  assert.ok(top > 4000);
  await page.locator(".sidebar-collapse").click();
  await expand.click();
  await expectInViewport(last);
  assert.ok(Math.abs(await scroller.evaluate(el => el.scrollTop) - top) < 2);
  async function expectInViewport(row) {
    const bounds = await row.boundingBox();
    assert.ok(bounds && bounds.y > 0 && bounds.y + bounds.height <= page.viewportSize().height);
  }
  assert.deepEqual(errors, []);
  console.log("Motion smoke passed", await played());
} finally {
  await browser.close();
}
