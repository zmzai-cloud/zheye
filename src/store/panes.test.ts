import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as editor from "../lib/editorBridge";
import { ipc } from "../lib/ipc";
import type { PageContent } from "../lib/types";
import { openBeside, useAppStore } from "./app";

const get = useAppStore.getState;
const file = (path: string) => ({ path, content: path, hash: path });
const disk = (path: string): PageContent => ({ ...file(path), modifiedMs: 1 });
const page = { ...file("a.md"), dirty: false, saving: false, version: 1, savedAt: 1 };
const panes = [
  { id: "left", path: "a.md", size: 0.4 },
  { id: "right", path: "b.md", size: 0.6 },
];

function delayRead() {
  let finish!: (page: PageContent) => void;
  const result = new Promise<PageContent>((resolve) => { finish = resolve; });
  vi.mocked(ipc.vaultRead).mockReturnValueOnce(result);
  return finish;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(ipc, "vaultRead").mockImplementation(async (_, path) => disk(path));
  vi.spyOn(ipc, "spaceSetLayout").mockResolvedValue({ version: 1, spaces: [] });
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    activeSpaceId: "one",
    spaces: [{ id: "one", name: "One", path: "/one", createdAtMs: 1 }],
    activePaneId: "left",
    panes,
    page,
    toast: vi.fn(),
    updatePrefs: vi.fn(),
    refreshTree: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps the old editor in its own pane until the other file is ready", async () => {
  const finish = delayRead();
  const pending = get().openPageInPane("right", "c.md");
  await Promise.resolve();
  expect(ipc.vaultRead).toHaveBeenCalledWith("one", "c.md");
  expect(get()).toMatchObject({ activePaneId: "left", panes, page });
  finish(disk("c.md"));
  await pending;
  expect(get().panes.map((p) => p.path)).toEqual(["a.md", "c.md"]);
  expect(get()).toMatchObject({ activePaneId: "right", page: file("c.md"), backStack: [] });
});

it("discards obsolete reads and errors when the next file is already opening", async () => {
  const finish = delayRead();
  const pending = get().activatePane("right");
  await Promise.resolve();
  const last = get().openPage("c.md");
  finish(disk("b.md"));
  await Promise.all([pending, last]);
  expect(get()).toMatchObject({ activePaneId: "left", page: file("c.md"), backStack: ["a.md"] });
  expect(get().panes.map((p) => p.path)).toEqual(["c.md", "b.md"]);
  vi.mocked(ipc.vaultRead).mockRejectedValueOnce(new Error("obsolete"));
  const stale = get().activatePane("right");
  await Promise.resolve();
  await get().activatePane("left");
  await stale;
  expect(get().toast).not.toHaveBeenCalled();
});

it("does not discard changes made during a slow read", async () => {
  const finish = delayRead();
  const pending = get().addPane("new.md");
  await Promise.resolve();
  get().markDirty();
  finish(disk("new.md"));
  await pending;
  expect(get()).toMatchObject({ activePaneId: "left", panes, page: { path: "a.md", dirty: true } });
});

it("stays on the original file if saving failed", async () => {
  vi.spyOn(editor, "getEditorMarkdown").mockReturnValue("unsaved");
  vi.spyOn(ipc, "vaultWrite").mockRejectedValue(new Error("write failed"));
  get().markDirty();
  await get().closePane("left");
  expect(ipc.vaultWrite).toHaveBeenCalledExactlyOnceWith("one", "a.md", "unsaved", "a.md");
  expect(ipc.vaultRead).not.toHaveBeenCalled();
  expect(get()).toMatchObject({ activePaneId: "left", panes, page: { path: "a.md", dirty: true } });
});

it("duplicates the saved document even if its title renamed the file", async () => {
  vi.spyOn(editor, "getEditorMarkdown").mockReturnValue("# new");
  vi.spyOn(ipc, "vaultWrite").mockResolvedValue({ path: "a.md", hash: "updated" });
  vi.spyOn(ipc, "vaultFollowTitle").mockResolvedValue("new.md");
  get().markDirty();
  await get().addPane("a.md");
  expect(ipc.vaultRead).not.toHaveBeenCalled();
  expect(get().page).toMatchObject({ path: "new.md", content: "# new", dirty: false });
  expect(get().panes.map((p) => p.path)).toEqual(["new.md", "b.md", "new.md"]);
});

it("advances navigation history only after successfully opening the file in its own pane", async () => {
  useAppStore.setState({ backStack: ["b.md"] });
  vi.mocked(ipc.vaultRead).mockRejectedValueOnce(new Error("unavailable"));
  await get().goBack();
  expect(get()).toMatchObject({ activePaneId: "left", backStack: ["b.md"], forwardStack: [] });
  await get().goBack();
  expect(get()).toMatchObject({ activePaneId: "right", panes, backStack: [], forwardStack: ["a.md"] });
  await get().goForward();
  expect(get()).toMatchObject({ activePaneId: "left", panes, backStack: ["b.md"], forwardStack: [] });
});

it("rolls back failed switches, drops, splits and closes without changing layout", async () => {
  vi.mocked(ipc.vaultRead).mockRejectedValue(new Error("unreadable"));
  await get().activatePane("right");
  await get().openPageInPane("right", "missing.md");
  await get().addPane("missing.md");
  await get().closePane("left");
  expect(get().toast).toHaveBeenCalledTimes(4);
  expect(get()).toMatchObject({ activePaneId: "left", panes, page });
  expect(ipc.spaceSetLayout).not.toHaveBeenCalled();
});

it("focuses an already open file and allows explicitly splitting the current document", async () => {
  await get().addPane("b.md");
  expect(get()).toMatchObject({ activePaneId: "right", panes, page: file("b.md") });
  await get().addPane();
  expect(get().panes.map((p) => p.path)).toEqual(["a.md", "b.md", "b.md"]);
  await get().addPane("b.md", 0);
  expect(get().panes.map((p) => p.path)).toEqual(["b.md", "a.md", "b.md", "b.md"]);
  expect(get().activePaneId).toBe(get().panes[0].id);
  await get().addPane("a.md");
  expect(get().activePaneId).toBe("left");
  expect(get().panes).toHaveLength(4);
  expect(get().toast).not.toHaveBeenCalled();
  await get().addPane(null);
  expect(get().toast).toHaveBeenCalledTimes(1);
  expect(get().panes).toHaveLength(4);
});

it("opens a chosen file immediately to the right and reuses its column on subsequent visits", async () => {
  await openBeside("c.md");
  expect(get().panes.map((pane) => pane.path)).toEqual(["a.md", "c.md", "b.md"]);
  const opened = get().activePaneId;
  await get().activatePane("left");
  await openBeside("c.md");
  expect(get().activePaneId).toBe(opened);
  expect(get().panes).toHaveLength(3);
});

it("closing the split picker does not create a pane or change the next regular search", () => {
  get().setPaletteOpen(true, true);
  get().setPaletteOpen(false);
  expect(get()).toMatchObject({ panes, page, paletteOpen: false, paletteForSplit: false });
  get().openPaletteWithQuery("a");
  expect(get()).toMatchObject({ paletteSeed: "a", paletteOpen: true, paletteForSplit: false });
});

it("keeps a blank pane separate, preserves proportions, and closes to the nearest document", async () => {
  await get().addPane(null, 1);
  expect(get().page).toBeNull();
  expect(get().panes.map((p) => p.path)).toEqual(["a.md", null, "b.md"]);
  expect(get().panes[1].size).toBeCloseTo(1 / 3);
  expect(get().panes[0].size / get().panes[2].size).toBeCloseTo(2 / 3);
  await get().closePane(get().panes[1].id);
  expect(get()).toMatchObject({ activePaneId: "right", page: file("b.md") });
  expect(get().panes[0].size).toBeCloseTo(0.4);
  expect(get().panes[1].size).toBeCloseTo(0.6);
});

it("persists each space's own layout even when switching during the debounce", async () => {
  await get().addPane(null);
  const layout = { panes: get().panes, activePaneId: get().activePaneId };
  expect(get().spaces[0].layout).toEqual(layout);
  useAppStore.setState({ activeSpaceId: "two", panes, activePaneId: "left", page });
  await get().closePane("right");
  await vi.advanceTimersByTimeAsync(250);
  expect(ipc.spaceSetLayout).toHaveBeenCalledWith("one", layout);
  expect(ipc.spaceSetLayout).toHaveBeenCalledWith("two", {
    panes: [{ ...panes[0], size: 1 }], activePaneId: "left",
  });
});
