import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ipc } from "../lib/ipc";
import { useAppStore } from "./app";

const get = useAppStore.getState;
const storage = new Map<string, string>();
const local = { available: true, model: "test", provider: null, reason: null };

beforeEach(() => {
  storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.spyOn(ipc, "askStart").mockResolvedValue();
  vi.spyOn(ipc, "askCancel").mockResolvedValue(true);
  vi.spyOn(ipc, "localAiStatus").mockResolvedValue(local);
  vi.spyOn(ipc, "aiActionStart").mockResolvedValue();
  vi.spyOn(ipc, "aiActionCancel").mockResolvedValue(true);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    activeSpaceId: "wiki",
    localAi: local,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("restores old web errors and retries the selected pair without deleting later messages", async () => {
  const html = "<!DOCTYPE html><html>404</html>";
  storage.set("tome.ai.wiki", JSON.stringify([
    { id: "1", role: "user", content: "第一问" },
    { id: "2", role: "assistant", content: html, error: "HTTP 404 " + html },
    { id: "3", role: "user", content: "第二问" },
    { id: "4", role: "assistant", content: "第二答" },
  ]));
  get().initAiForSpace("wiki");
  expect(get().aiTurns.wiki[1].error).toContain("网页");
  expect(get().aiTurns.wiki[1].content).toBe("");
  await get().retryAi("2");
  expect(get().aiTurns.wiki).toHaveLength(6);
  expect(ipc.askStart).toHaveBeenCalledWith(expect.any(String), "wiki", "第一问", [
    { role: "user", content: "第二问" },
    { role: "assistant", content: "第二答" },
  ]);
  expect(storage.get("tome.ai.wiki")).not.toContain("<html>");
});

it("ignores late events after stopping and recovers interrupted requests as retryable", async () => {
  await get().sendAiMessage("问题");
  const { requestId, turnId } = get().aiRequest!;
  get().stopAi();
  get().handleAskStream({ requestId, event: "delta", data: { text: "迟到" } });
  expect(get().aiTurns.wiki[1]).toMatchObject({ stopped: true, content: "" });
  await get().retryAi(turnId);
  expect(get().aiTurns.wiki).toHaveLength(2);
  useAppStore.setState({ aiTurns: {}, aiRequest: null });
  get().initAiForSpace("wiki");
  expect(get().aiTurns.wiki[1]).toMatchObject({ stopped: true, streaming: false });
});

it("rejects split HTML in answers and HTML errors in writing", async () => {
  await get().sendAiMessage("问题");
  const { requestId } = get().aiRequest!;
  for (const text of ["<!DOC", "TYPE html><html>"]) {
    get().handleAskStream({ requestId, event: "delta", data: { text } });
  }
  expect(get().aiRequest).toBeNull();
  expect(get().aiTurns.wiki[1].content).toBe("");
  expect(get().aiTurns.wiki[1].error).toContain("网页");
  get().openAiWrite("rewrite", "原文", { from: 1, to: 3 });
  await get().startAiWrite();
  get().handleAiActionStream({
    requestId: get().aiWrite!.requestId!,
    event: "error",
    data: { message: "404 <html>404</html>" },
  });
  expect(get().aiWrite?.error).toContain("网页");
});

it("clears a finished preview when the writing action changes", async () => {
  get().openAiWrite("rewrite", "原文", { from: 1, to: 3 });
  await get().startAiWrite();
  const requestId = get().aiWrite!.requestId!;
  get().handleAiActionStream({ requestId, event: "delta", data: { text: "预览" } });
  get().handleAiActionStream({ requestId, event: "done", data: {} });
  expect(get().aiWrite?.result).toBe("预览");
  get().setAiWriteFields({ action: "translate" });
  expect(get().aiWrite).toMatchObject({ status: "editing", result: "" });
});

it("ignores a cancelled draft and keeps custom prompts out of other actions", async () => {
  get().openAiWrite("custom", "原文", { from: 1, to: 3 });
  get().setAiWriteFields({ instruction: "缩短为一句话" });
  await get().startAiWrite();
  const first = get().aiWrite!.requestId!;
  expect(ipc.aiActionStart).toHaveBeenCalledWith(
    first, "custom", "原文", null, "缩短为一句话", null,
  );
  get().stopAiWrite();
  expect(ipc.aiActionCancel).toHaveBeenCalledWith(first);
  get().setAiWriteFields({ action: "rewrite" });
  await get().startAiWrite();
  const next = get().aiWrite!.requestId!;
  expect(ipc.aiActionStart).toHaveBeenLastCalledWith(
    next, "rewrite", "原文", null, null, null,
  );
  get().handleAiActionStream({ requestId: first, event: "delta", data: { text: "迟到" } });
  expect(get().aiWrite).toMatchObject({ requestId: next, status: "streaming", result: "" });
  get().closeAiWrite();
  expect(ipc.aiActionCancel).toHaveBeenCalledWith(next);
  expect(get().aiWrite).toBeNull();
});
