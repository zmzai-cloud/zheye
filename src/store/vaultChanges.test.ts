import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ipc } from "../lib/ipc";
import { useAppStore } from "./app";

const get = useAppStore.getState;
const page = {
  path: "same.md", content: "original", hash: "a", dirty: false,
  saving: false, version: 1, savedAt: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(ipc, "searchInvalidate").mockResolvedValue();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    activeSpaceId: "one",
    refreshTree: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("coalesces bursts of vault writes without postponing refresh indefinitely", async () => {
  for (let i = 0; i < 1000; i++) {
    get().handleVaultChange({ spaceId: "one", paths: [i + ".md"] });
  }
  await vi.advanceTimersByTimeAsync(15);
  get().handleVaultChange({ spaceId: "one", paths: ["more.md"] });
  await vi.advanceTimersByTimeAsync(1);
  expect(get().refreshTree).toHaveBeenCalledTimes(1);
  expect(ipc.searchInvalidate).toHaveBeenCalledTimes(1);
  expect(get().vaultTick).toBe(1);

  get().handleVaultChange({ spaceId: "one", paths: ["later.md"] });
  await vi.runAllTimersAsync();
  expect(get().refreshTree).toHaveBeenCalledTimes(2);
  expect(get().vaultTick).toBe(2);
});

it("checks the open file immediately and drops obsolete reads and refreshes on space change", async () => {
  const read = vi.spyOn(ipc, "vaultRead").mockResolvedValue({
    path: page.path, content: "old space", hash: "b", modifiedMs: 100,
  });
  useAppStore.setState({ page });
  get().handleVaultChange({ spaceId: "one", paths: ["some.md"] });
  get().handleVaultChange({ spaceId: "one", paths: [page.path] });
  expect(read).toHaveBeenCalledWith("one", page.path);
  useAppStore.setState({ activeSpaceId: "two", page: { ...page, content: "new space" } });
  get().handleVaultChange({ spaceId: "two", paths: ["some.md"] });
  await vi.runAllTimersAsync();
  expect(get().page?.content).toBe("new space");
  expect(get().refreshTree).toHaveBeenCalledTimes(1);
  expect(ipc.searchInvalidate).toHaveBeenCalledExactlyOnceWith("two");
  expect(get().vaultTick).toBe(1);
});
