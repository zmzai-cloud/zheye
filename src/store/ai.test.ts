import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ipc } from "../lib/ipc";
import { SPACE_SCOPE } from "../lib/ask";
import { currentChatDraft, useAppStore } from "./app";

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
  ], "", SPACE_SCOPE);
  expect(storage.get("tome.ai.wiki")).not.toContain("<html>");
});

async function exchange(question: string, answer: string) {
  await get().sendAiMessage(question);
  const { requestId } = get().aiRequest!;
  get().handleAskStream({ requestId, event: "delta", data: { text: answer } });
  get().handleAskStream({ requestId, event: "done", data: {} });
  return get().aiBooks.wiki.activeId!;
}

function restartChat() {
  useAppStore.setState({ aiBooks: {}, aiTurns: {}, aiDrafts: {}, askScope: SPACE_SCOPE, aiRequest: null });
  get().initAiForSpace("wiki");
}

it("migrates the old conversation in place without dropping it when a new chat starts", async () => {
  const old = JSON.stringify([
    { id: "1", role: "user", content: "过去的问题" },
    { id: "2", role: "assistant", content: "旧回答" },
  ]);
  storage.set("tome.ai.wiki", old);
  restartChat();
  expect(storage.get("tome.ai.wiki")).toEqual(old);
  expect(get().aiBooks.wiki.chats[0].title).toBe("过去的问题");
  get().newAiChat();
  get().newAiChat();
  expect(get().aiBooks.wiki.chats).toHaveLength(1);
  expect(get().aiTurns.wiki).toEqual([]);
  const id = await exchange("独立问题", "独立回答");
  expect(vi.mocked(ipc.askStart).mock.calls[0][3]).toEqual([]);
  get().renameAiChat(id, "  有用的   研究  ");
  restartChat();
  expect(get().aiBooks.wiki.activeId).toBe(id);
  expect(get().aiBooks.wiki.chats.map((c) => c.title)).toEqual(["有用的 研究", "过去的问题"]);
  get().selectAiChat("legacy");
  await exchange("再次追问", "后续内容");
  expect(vi.mocked(ipc.askStart).mock.calls[1][3]).toEqual([
    { role: "user", content: "过去的问题" }, { role: "assistant", content: "旧回答" },
  ]);
  get().deleteAiChat(id);
  restartChat();
  expect(storage.get("tome.ai.wiki")).not.toContain("独立回答");
  expect(get().aiTurns.wiki).toHaveLength(4);
  get().deleteAiChat("legacy");
  expect(get().aiTurns.wiki).toEqual([]);
  expect(storage.has("tome.ai.wiki")).toBe(false);
});

it("keeps drafts in memory per chat, preserves the selected scope and isolates spaces", async () => {
  const selection = { kind: "selected" as const, paths: ["甲.md", "乙.md"], compare: true };
  get().setAskScope(selection);
  const first = await exchange("问题甲", "内容甲");
  get().setChatInput("留在第一段会话");
  get().newAiChat();
  expect(get().askScope).toEqual(SPACE_SCOPE);
  expect(currentChatDraft(get())).toBeUndefined();
  const second = await exchange("问题乙", "内容乙");
  get().setChatInput("第二个草稿");
  get().selectAiChat(first);
  expect(get().askScope).toEqual(selection);
  expect(currentChatDraft(get())?.text).toBe("留在第一段会话");
  get().selectAiChat(second);
  expect(currentChatDraft(get())?.text).toBe("第二个草稿");
  get().selectAiChat(first);
  expect(storage.get("tome.ai.wiki")).not.toContain("草稿");
  restartChat();
  expect(get().askScope).toEqual(selection);
  expect(currentChatDraft(get())).toBeUndefined();
  useAppStore.setState({ activeSpaceId: "other" });
  get().initAiForSpace("other");
  get().selectAiChat(first);
  get().deleteAiChat(first);
  expect(get().aiTurns.other).toEqual([]);
  expect(get().askScope).toEqual(SPACE_SCOPE);
  expect(get().aiBooks.wiki.chats).toHaveLength(2);
});

it("blocks chat changes while streaming and stops late deltas from reaching the next conversation", async () => {
  const first = await exchange("原问题", "原回答");
  get().newAiChat();
  await get().sendAiMessage("第二个问题");
  const { requestId } = get().aiRequest!;
  const second = get().aiBooks.wiki.activeId;
  get().selectAiChat(first);
  get().newAiChat();
  get().deleteAiChat(first);
  get().renameAiChat(first, "不应修改");
  expect(get().aiBooks.wiki.activeId).toBe(second);
  get().stopAi();
  get().selectAiChat(first);
  get().handleAskStream({ requestId, event: "delta", data: { text: "无关回答" } });
  expect(get().aiTurns.wiki[1].content).toBe("原回答");
  expect(get().aiBooks.wiki.chats[1].title).toBe("原问题");
});

it("keeps unreadable or newer histories intact and warns on quota failures", async () => {
  const future = JSON.stringify({ version: 3, chats: [] });
  storage.set("tome.ai.wiki", future);
  restartChat();
  await exchange("不会覆盖", "本次内容");
  expect(get().aiBooks.wiki.issue).toBe("unreadable");
  expect(storage.get("tome.ai.wiki")).toBe(future);
  storage.clear();
  restartChat();
  const id = await exchange("保留", "过去的内容");
  const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw Error("quota"); });
  get().newAiChat();
  await exchange("临时", "仅内存内容");
  expect(get().aiBooks.wiki.issue).toBe("unsaved");
  expect(get().aiTurns.wiki[1].content).toBe("仅内存内容");
  get().deleteAiChat(id);
  expect(get().aiBooks.wiki.chats).toHaveLength(2);
  write.mockRestore();
  get().selectAiChat(id);
  expect(get().aiBooks.wiki.issue).toBeUndefined();
  restartChat();
  expect(get().aiBooks.wiki.chats).toHaveLength(2);
});

it("does not carry local conversation history into another model or service", async () => {
  const offline = { ...local, kind: "ollama" as const, historyScope: "first" };
  useAppStore.setState({ localAi: offline });
  await get().sendAiMessage("本地问题");
  const { requestId } = get().aiRequest!;
  get().handleAskStream({ requestId, event: "delta", data: { text: "本地回答" } });
  get().handleAskStream({ requestId, event: "done", data: {} });
  useAppStore.setState({ localAi: { ...local, kind: "custom", historyScope: "second" } });
  await get().sendAiMessage("新的问题");
  expect(ipc.askStart).toHaveBeenLastCalledWith(expect.any(String), "wiki", "新的问题", [], "second", SPACE_SCOPE);
  expect(get().aiTurns.wiki[1].content).toBe("本地回答");
  get().stopAi();
  useAppStore.setState({ localAi: offline });
  await get().sendAiMessage("继续");
  expect(ipc.askStart).toHaveBeenLastCalledWith(expect.any(String), "wiki", "继续", [
    { role: "user", content: "本地问题" }, { role: "assistant", content: "本地回答" },
  ], "first", SPACE_SCOPE);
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

it("only carries recent context from the same selection and mode", async () => {
  vi.spyOn(ipc, "aiOrganizeSourcePath").mockImplementation(async (_space, id) => id.slice(3));
  const selected = { kind: "selected" as const, paths: ["甲.md", "乙.md"], compare: false };
  const comparison = { ...selected, compare: true };
  const send = async (question: string, answer: string, scope = selected) => {
    await get().sendAiMessage(question, scope);
    const { requestId } = get().aiRequest!;
    get().handleAskStream({ requestId, event: "sources", data: {
      sources: scope.paths.map((path, i) => ({ index: i + 1, path, pageId: "id-" + path, bankId: "local", text: path })),
    } });
    get().handleAskStream({ requestId, event: "delta", data: { text: answer } });
    get().handleAskStream({ requestId, event: "done", data: {} });
  };
  await send("选页问题", "选页回答");
  await send("对比问题", "对比回答", comparison);
  await send("其他页面", "其他答案", { ...selected, paths: ["丙.md"] });
  await send("继续对比", "结论", comparison);
  const calls = vi.mocked(ipc.askStart).mock.calls;
  expect(calls.slice(0, 3).map((call) => call[3])).toEqual([[], [], []]);
  expect(calls[3][3]).toEqual([
    { role: "user", content: "对比问题" }, { role: "assistant", content: "对比回答" },
  ]);
  expect(calls[3][5]).toEqual(comparison);
  expect(JSON.parse(storage.get("tome.ai.wiki")!).chats[0].turns.at(-1).scope).toEqual(comparison);
});

it("retries the original page by identity even if the current page and scope changed", async () => {
  const original = { kind: "current" as const, paths: ["原名.md"], compare: false };
  await get().sendAiMessage("重试这篇", original);
  const { requestId, turnId } = get().aiRequest!;
  get().handleAskStream({ requestId, event: "sources", data: {
    sources: [{ index: 1, path: "原名.md", pageId: "stable", text: "原文" }],
  } });
  get().stopAi();
  get().setAskScope({ kind: "selected", paths: ["另一篇.md"], compare: false });
  const resolve = vi.spyOn(ipc, "aiOrganizeSourcePath").mockResolvedValueOnce(null).mockResolvedValueOnce("已移动.md");
  await get().retryAi(turnId);
  expect(ipc.askStart).toHaveBeenCalledTimes(1);
  expect(get().aiTurns.wiki).toHaveLength(2);
  await get().retryAi(turnId);
  expect(resolve).toHaveBeenLastCalledWith("wiki", "stable");
  expect(vi.mocked(ipc.askStart).mock.calls.at(-1)?.[5]).toEqual({ ...original, paths: ["已移动.md"] });
  expect(get().aiTurns.wiki).toHaveLength(2);
});

it("does not expand a restricted request or send an old question to a new provider on retry", async () => {
  const scope = { kind: "selected" as const, paths: ["本地.md"], compare: false };
  useAppStore.setState({ localAi: { ...local, historyScope: "device" } });
  await get().sendAiMessage("离线问题", scope);
  const id = get().aiRequest!.turnId;
  get().stopAi();
  useAppStore.setState({
    localAi: { ...local, kind: "auto", available: false, historyScope: "memory" },
    auth: { loggedIn: true, memoryBase: "", prefix: null },
  });
  await get().sendAiMessage("不能发送", scope);
  await get().retryAi(id);
  useAppStore.setState({ localAi: { ...local, historyScope: "other" } });
  await get().retryAi(id);
  expect(ipc.askStart).toHaveBeenCalledTimes(1);
  expect(get().aiTurns.wiki).toHaveLength(2);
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

it.each([true, false])("never sends a previous page's chat to a new file reusing its path (identified: %s)", async (identified) => {
  const scope = { kind: "current" as const, paths: ["周报.md"], compare: false };
  await get().sendAiMessage("第一篇", scope);
  const { requestId } = get().aiRequest!;
  get().handleAskStream({ requestId, event: "sources", data: {
    sources: identified ? [{ index: 1, path: "周报.md", pageId: "old", bankId: "local", text: "第一周" }] : [],
  } });
  get().handleAskStream({ requestId, event: "delta", data: { text: "第一周 [1]" } });
  get().handleAskStream({ requestId, event: "done", data: {} });
  vi.spyOn(ipc, "aiOrganizeSourcePath").mockResolvedValue("归档/周报.md");
  await get().sendAiMessage("第二篇", scope);
  expect(vi.mocked(ipc.askStart).mock.calls.at(-1)?.[3]).toEqual([]);
});
