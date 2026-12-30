// With pnpm dev running, run node scripts/smoke-split.mjs in the browser mock.
// Set TOME_SCREENSHOTS to capture both themes at all three window sizes.
import assert from "node:assert/strict";
import { join } from "node:path";
import { disablePlaywrightFontWait, findBaseUrl, findBrowserExecutable, wrapScreenshots } from "./ui-harness.mjs";

disablePlaywrightFontWait();
const { chromium } = await import("playwright");
const browser = await chromium.launch({ executablePath: findBrowserExecutable(chromium) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(5000);
  wrapScreenshots(page);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(await findBaseUrl(), { waitUntil: "networkidle" });
  await page.locator(".tree-page").first().waitFor();

  const titles = ["西湖晨行路线", "湖畔观察手记"];
  const paths = await page.evaluate(async names => {
    const { ipc, isTauri } = await import("/src/lib/ipc.ts");
    if (isTauri()) throw Error("Browser mock only");
    const { useAppStore } = await import("/src/store/app.ts");
    const store = useAppStore.getState();
    const notes = [
      [
        "清晨从断桥出发，沿白堤走到孤山。把最初的一小时留给湖面和晨光。",
        "## 断桥到白堤", "- 06:30 在桥东看第一缕阳光\n- 07:00 穿过锦带桥，在柳树下休息",
        "桥上风大，沿北侧走可以避开骑行的人流。相机用小一点的光圈，让远山也清晰。",
        "## 从平湖秋月上孤山", "先看水边的亭子，再去浙江省博物馆。如果下雨，就在长廊里看湖。",
        "### 出门前", "- 充满相机电池\n- 带一件薄外套\n- 留出喝茶的时间",
        "## 途经地点",
      ].join("\n\n"),
      [
        "风从湖面吹过，船头在水里画了一道弧线。太阳刚好照到对岸的屋顶。",
        "## 早起的人", "> 岸边第一家茶铺刚开门。",
        "老板把椅子一张张搬出来，放在能看见水面的地方。一位常客已经在树下等着了。",
        "## 光线的变化", "过了锦带桥，树影越来越密。刚才还泛白的湖面忽然有了颜色。",
        "回看相机里的照片，我最喜欢那张只有一角船篷的。水面上能看见整座山。",
        "### 下次再来", "沿原路往回走一次，看看傍晚时分的逆光。",
        "## 现场记录",
      ].join("\n\n"),
    ];
    const files = [];
    for (const [index, name] of names.entries()) {
      const lines = Array.from({ length: 32 }, (_, i) =>
        index ? `记录 ${i + 1} · 岸边柳树的倒影。` : `路标 ${i + 1} · 沿湖向西步行。`);
      const content = [`# ${name}`, notes[index], ...lines].join("\n\n");
      files.push((await ipc.vaultCreatePage(store.activeSpaceId, null, name, content)).path);
    }
    await store.refreshTree();
    return files;
  }, titles);

  const panes = page.locator(".split-pane");
  const editor = page.locator(".split-pane.is-active .tome-prose");
  const preview = page.locator(".pane-preview-card .pane-preview-prose");
  await page.locator(".tree-page", { hasText: titles[0] }).click();
  await editor.locator("h1", { hasText: titles[0] }).waitFor();
  await page.locator("[data-split-toggle]").click();
  await page.locator(".palette-input-row input").fill(titles[1]);
  await page.locator(".palette-item", { hasText: titles[1] }).click();
  await preview.locator("h1", { hasText: titles[0] }).waitFor();
  await editor.locator("h1", { hasText: titles[1] }).waitFor();
  assert.equal(await panes.count(), 2);
  assert.ok(await panes.nth(1).evaluate(el => el.classList.contains("is-active")));
  await page.mouse.move(1, 1);

  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(mode => document.documentElement.dataset.spaceMode === mode, colorScheme);
    for (const [width, height] of [[900, 600], [1680, 960], [1280, 820]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      const [left, right] = await panes.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().toJSON()));
      assert.ok(left.width > 0 && left.right <= right.left && right.right <= width);
      for (const selector of [".pane-preview-head", ".doc-toolbar", ".pane-preview-scroll", "#editor-scroll"]) {
        assert.ok(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1),
          `${width}x${height} ${colorScheme} overflow in ${selector}`);
      }
      if (process.env.TOME_SCREENSHOTS) {
        await page.screenshot({ path: join(process.env.TOME_SCREENSHOTS, `split-${colorScheme}-${width}x${height}.png`) });
      }
    }
  }

  // Include the interval while the outgoing editor becomes a preview. Checking
  // only after both headings reappear misses a transient spinner or scroll reset.
  await page.evaluate(async () => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const read = ipc.vaultRead;
    ipc.vaultRead = async (...args) => {
      await new Promise(resolve => setTimeout(resolve, 100));
      return read(...args);
    };
  });
  const frameCounts = [];
  const watchSwitch = () => page.evaluateHandle(() => {
    const sample = () => Array.from(document.querySelectorAll(".split-pane"), pane => {
      const scroll = pane.querySelector("#editor-scroll, .pane-preview-scroll");
      const prose = scroll?.querySelector(".tome-prose");
      return {
        prose,
        top: scroll?.scrollTop,
        loading: scroll?.innerText.includes("正在加载"),
        text: prose?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? prose.textContent : "",
      };
    });
    const before = sample();
    if (before.length !== 2 || before.some(pane => !pane.text)) throw Error("Expected two visible notes before switch");
    const state = { frames: 0, failures: [] };
    const tick = () => {
      state.frames++;
      const panes = sample();
      if (panes.length !== 2) state.failures.push({ frame: state.frames, count: panes.length });
      before.forEach((expected, index) => {
        const actual = panes[index];
        if (!actual?.text || actual.prose !== expected.prose || actual.text !== expected.text || actual.loading ||
            Math.abs(actual.top - expected.top) > 2) {
          state.failures.push({ frame: state.frames, index, loading: actual?.loading,
            text: actual?.text.slice(0, 12), top: actual?.top, expected: expected.top });
        }
      });
      state.id = requestAnimationFrame(tick);
    };
    state.id = requestAnimationFrame(tick);
    return state;
  });

  // A single click in the middle of a preview line must place the caret there.
  // Keep the previous pane's scroll offset while switching with unsaved edits.
  const offsets = [];
  async function switchAndType(index, line, insertion) {
    const target = preview.locator("p", { hasText: line });
    const point = await target.evaluate(el => {
      el.scrollIntoView({ block: "center" });
      const range = document.createRange();
      range.setStart(el.firstChild, 4);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.left, y: rect.top + rect.height / 2, scroll: el.closest(".pane-preview-scroll").scrollTop };
    });
    assert.ok(point.scroll > 0);
    offsets[index] = point.scroll;
    const probe = await watchSwitch();
    await page.mouse.click(point.x, point.y);
    await editor.locator("h1", { hasText: titles[index] }).waitFor();
    await editor.and(page.locator(":focus")).waitFor();
    const { frames, failures } = await probe.evaluate(async state => {
      await new Promise(resolve => setTimeout(resolve, 360));
      cancelAnimationFrame(state.id);
      return state;
    });
    await probe.dispose();
    assert.ok(frames > 1);
    assert.equal(failures.length, 0, `${line}: first unstable frame of ${frames}: ${JSON.stringify(failures[0])}`);
    frameCounts.push(frames);
    const activeLine = editor.locator("p", { hasText: line });
    const offset = await activeLine.evaluate(el => {
      const selection = window.getSelection();
      return el.contains(selection.anchorNode) ? selection.anchorOffset : -1;
    });
    assert.ok(Math.abs(offset - 4) <= 1, `Unexpected caret offset in ${line}: ${offset}`);
    assert.ok(Math.abs(await page.locator("#editor-scroll").evaluate(el => el.scrollTop) - point.scroll) < 3);
    await page.keyboard.insertText(insertion);
    await editor.locator("p", { hasText: insertion }).waitFor();
    await preview.locator("h1", { hasText: titles[1 - index] }).waitFor();
    if (offsets[1 - index] != null) {
      const saved = await page.locator(".pane-preview-scroll").evaluate(el => el.scrollTop);
      assert.ok(Math.abs(saved - offsets[1 - index]) < 3, "Inactive pane lost its scroll position");
    }
  }
  await switchAndType(0, "路标 13", "左侧补记");
  await switchAndType(1, "记录 21", "右侧补记");
  await preview.getByText("左侧补记", { exact: false }).waitFor();
  await switchAndType(0, "路标 17", "再次核对");
  await preview.getByText("右侧补记", { exact: false }).waitFor();
  // Each pane keeps its own editor history, including across repeated focus changes.
  await page.locator(".pane-preview-title").click();
  await editor.locator("h1", { hasText: titles[1] }).waitFor();
  await editor.and(page.locator(":focus")).waitFor();
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.press(mod + "+z");
  await editor.getByText("右侧补记", { exact: false }).waitFor({ state: "detached" });
  assert.match(await preview.innerText(), /左侧补记[\s\S]*再次核对/);
  await page.keyboard.press(mod + "+Shift+z");
  await editor.getByText("右侧补记", { exact: false }).waitFor();
  await page.locator(".pane-preview-title").click();
  await editor.locator("h1", { hasText: titles[0] }).waitFor();
  await page.locator(".pane-preview-card .pane-close-btn").click();
  await preview.waitFor({ state: "detached" });
  assert.equal(await panes.count(), 1);
  await editor.locator("h1", { hasText: titles[0] }).waitFor();
  const [left, right] = await page.evaluate(async files => {
    const { ipc } = await import("/src/lib/ipc.ts");
    const { useAppStore } = await import("/src/store/app.ts");
    const store = useAppStore.getState();
    await store.flushSave();
    return Promise.all(files.map(async path => (await ipc.vaultRead(store.activeSpaceId, path)).content));
  }, paths);
  assert.match(left, /左侧补记[\s\S]*再次核对/);
  assert.doesNotMatch(left, /右侧补记/);
  assert.match(right, /右侧补记/);
  assert.doesNotMatch(right, /左侧补记|再次核对/);
  assert.deepEqual(errors, []);
  console.log("Split smoke passed: two notes, independent edits, caret, scroll, six layouts, close", { frameCounts });
} finally {
  await browser.close();
}
