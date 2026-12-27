import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cloudMemory, type CloudDirectory, type CloudScope } from "../lib/cloudMemory";
import * as bridge from "../lib/ipc";
import type { AskStreamPayload } from "../lib/types";
import { useAppStore } from "./app";
import {
  closeMemoryAsk, openMemoryAsk, saveCloudAnswer, selectCloudScope, sendMemoryAsk, setCloudDraft, stopMemoryAsk, useMemoryAsk,
} from "./memoryAsk";
import { cloudKey } from "../lib/askMemory";

const scope: CloudScope = { kind: "memory", accountKey: "A", bankIds: ["lec_notes"], current: true };
const dir: CloudDirectory = {
  accountKey: "A", currentBankId: "lec_notes", strict: true, libraryAsk: true, report: true,
  banks: ["lec_notes", "shared"].map(bankId => ({ bankId, name: bankId, memoryCount: 2, canManage: false, shared: true })),
};
const auth = { loggedIn: true, memoryBase: "https://memory.example.test", prefix: null };
const { getState: read } = useMemoryAsk;
const { ipc } = bridge;
let emit: (payload: AskStreamPayload) => void;
const source = {
  index: 1, accountKey: "A", bankId: "lec_notes", kind: "memory",
  bankName: "我的笔记", documentId: "tome-a", text: "一段未公开的原文",
};
const finish = (requestId: string) => {
  emit({ requestId, event: "sources", data: { sources: [source] } });
  emit({ requestId, event: "delta", data: { text: "周一" } });
  emit({ requestId, event: "delta", data: { text: "上线 [1]" } });
  emit({ requestId, event: "done", data: {} });
};

beforeEach(() => {
  vi.spyOn(bridge, "mockOnAskStream").mockImplementation(listener => {
    emit = listener;
    return vi.fn();
  });
  vi.spyOn(cloudMemory, "directory").mockResolvedValue(dir);
  vi.spyOn(cloudMemory, "askStart").mockResolvedValue();
  vi.spyOn(ipc, "askStart").mockResolvedValue();
  vi.spyOn(ipc, "askCancel").mockResolvedValue(true);
  vi.spyOn(cloudMemory, "source").mockResolvedValue({ title: "记录", text: "引用原文", path: "改名后.md" });
  vi.spyOn(ipc, "vaultCreatePage").mockResolvedValue({ path: "新页面.md", hash: "new", content: "", modifiedMs: 0 });
  vi.spyOn(ipc, "vaultWrite").mockResolvedValue({ path: "新页面.md", hash: "saved" });
  useAppStore.setState({
    ...useAppStore.getInitialState(), activeSpaceId: "space", auth,
    aiOpen: true, toggleAi: vi.fn(), openPage: vi.fn(), refreshTree: vi.fn(), flushSave: vi.fn(), toast: vi.fn(),
  });
});

afterEach(() => {
  closeMemoryAsk();
  vi.restoreAllMocks();
});

it("prefills a handoff without sending and never widens stale or unbound scopes", async () => {
  await openMemoryAsk(scope, "项目历史");
  expect(read().drafts[cloudKey(scope)].text).toBe("项目历史");
  expect(cloudMemory.askStart).not.toHaveBeenCalled();
  await openMemoryAsk({ ...scope, accountKey: "B" }, "其他人的草稿");
  expect(read().drafts).toEqual({});
  expect(read().error).toContain("账号");
  vi.mocked(cloudMemory.directory).mockResolvedValue({ ...dir, currentBankId: null });
  await openMemoryAsk();
  await sendMemoryAsk("未绑定空间");
  expect(cloudMemory.askStart).not.toHaveBeenCalled();
  expect(ipc.askStart).not.toHaveBeenCalled();
});

it("discards a delayed directory after logout or space switch", async () => {
  const opening = openMemoryAsk();
  useAppStore.setState({ auth: { ...auth, loggedIn: false } });
  await opening;
  expect(read().session).toBeNull();
  expect(read().directory).toBeNull();
  useAppStore.setState({ auth });
  await openMemoryAsk();
  await sendMemoryAsk("问这个空间");
  const id = read().request!.id;
  useAppStore.setState({ activeSpaceId: "another" });
  finish(id);
  expect(ipc.askCancel).toHaveBeenCalledWith(id);
  expect(read().turns).toEqual([]);
});

it("keeps streamed answers volatile and isolates follow-ups by explicit scope", async () => {
  await openMemoryAsk();
  await sendMemoryAsk("何时上线");
  finish(read().request!.id);
  expect(read().turns[0].answer.content).toContain("周一上线 [1]");
  await sendMemoryAsk("依据？");
  expect(vi.mocked(cloudMemory.askStart).mock.calls.at(-1)?.[3]).toEqual([
    { role: "user", content: "何时上线" }, { role: "assistant", content: "周一上线 [1]" },
  ]);
  const stopped = read().request!.id;
  stopMemoryAsk();
  const other: CloudScope = { kind: "library", bankIds: ["shared"], accountKey: "A" };
  selectCloudScope(other);
  await sendMemoryAsk("资料库问题");
  const live = read().request!.id;
  finish(stopped);
  expect(read().request!.id).toBe(live);
  expect(cloudMemory.askStart).toHaveBeenLastCalledWith(live, "space", "资料库问题", [], other, undefined);
  expect(useAppStore.getState().aiTurns).toEqual({});
  expect(ipc.askStart).not.toHaveBeenCalled();
  emit({ event: "sources", requestId: live, data: { sources: [source] } });
  expect(read().request).toBeNull();
  expect(read().turns).toEqual([]);
  expect(read().error).toMatch(/范围不符/);
});

it("retries network failures in place and erases responses after revocation", async () => {
  await openMemoryAsk();
  vi.mocked(cloudMemory.askStart).mockRejectedValueOnce(new Error("网络离线"));
  await sendMemoryAsk("离线重试");
  expect(read().turns[0].answer.error).toBe("网络离线");
  await sendMemoryAsk("", undefined, read().turns[0]);
  expect(read().turns).toHaveLength(1);
  finish(read().request!.id);
  await sendMemoryAsk("追问");
  emit({ requestId: read().request!.id, event: "error", data: { code: "FORBIDDEN", message: "已撤销" } });
  expect(read().turns).toEqual([]);
  expect(read().directory).toBeNull();
});

it("uses a fresh query for reports, waits for confirmation and writes only to a new page", async () => {
  await openMemoryAsk();
  await sendMemoryAsk("何时上线");
  finish(read().request!.id);
  await sendMemoryAsk("折页", "week");
  const id = read().request!.id;
  expect(cloudMemory.askStart).toHaveBeenLastCalledWith(id, "space", "折页", [], scope, expect.stringContaining("时间范围"));
  finish(id);
  expect(ipc.vaultCreatePage).not.toHaveBeenCalled();
  await saveCloudAnswer(id);
  expect(ipc.vaultCreatePage).toHaveBeenCalledWith("space", null, "折页 · 周报", expect.stringContaining("[[改名后.md]]"));
  expect(ipc.vaultWrite).not.toHaveBeenCalled();
  expect(vi.mocked(ipc.vaultCreatePage).mock.calls[0][3]).not.toContain("一段未公开的原文");
  vi.mocked(cloudMemory.directory).mockResolvedValue({ ...dir, accountKey: "B" });
  await saveCloudAnswer(id);
  expect(ipc.vaultCreatePage).toHaveBeenCalledTimes(1);
  expect(read().turns).toEqual([]);
});

it("keeps unsent drafts with their own scope and clears all drafts on account change", async () => {
  await openMemoryAsk();
  setCloudDraft("我的项目", "week");
  const library: CloudScope = { accountKey: "A", bankIds: ["lec_notes"], kind: "library" };
  selectCloudScope(library);
  expect(read().drafts[cloudKey(library)]).toBeUndefined();
  setCloudDraft("资料库问题", "");
  selectCloudScope(scope);
  expect(read().drafts[cloudKey(scope)]).toEqual({ text: "我的项目", template: "week" });
  useAppStore.setState({ auth: { ...auth, displayName: "另一位用户" } });
  expect(read().drafts).toEqual({});
});

it("keeps offline previews, blocks revoked sources and drops late save attempts across accounts", async () => {
  await openMemoryAsk();
  await sendMemoryAsk("设计", "review");
  const id = read().request!.id;
  finish(id);
  vi.mocked(cloudMemory.source).mockRejectedValueOnce(new Error("断网"));
  await saveCloudAnswer(id);
  expect(read().turns[0].answer.content).toContain("周一上线 [1]");
  expect(read().saving).toBe(false);
  expect(ipc.vaultCreatePage).not.toHaveBeenCalled();
  vi.mocked(cloudMemory.source).mockRejectedValueOnce({ code: "FORBIDDEN", message: "权限已撤销" });
  await saveCloudAnswer(id);
  expect(read().turns).toEqual([]);
  expect(ipc.vaultCreatePage).not.toHaveBeenCalled();

  await openMemoryAsk();
  await sendMemoryAsk("设计");
  const second = read().request!.id;
  finish(second);
  vi.mocked(cloudMemory.source).mockImplementationOnce(async () => {
    useAppStore.setState({ auth: { ...auth, displayName: "账号 B" } });
    return { title: "原文", text: "摘要" };
  });
  await saveCloudAnswer(second);
  expect(read().session).toBeNull();
  expect(ipc.vaultCreatePage).not.toHaveBeenCalled();
});

it("refuses changed library passages and saves the verified filename, page number and passage ID", async () => {
  await openMemoryAsk({ kind: "library", bankIds: ["shared"], accountKey: "A" });
  await sendMemoryAsk("调研", "synthesis");
  const requestId = read().request!.id;
  const hit = { ...source, bankId: "shared", kind: "library", filename: "访谈.pdf", page: 8, passageIndex: 3 };
  emit({ requestId, event: "sources", data: { sources: [hit] } });
  emit({ requestId, event: "delta", data: { text: "产品决策 [1]" } });
  emit({ requestId, event: "done", data: {} });
  const doc = (page: number) => ({
    title: "访谈.pdf", text: hit.text, passages: [{ page, index: 3, mediaType: "document", text: hit.text, startMs: null, endMs: null }],
  });
  vi.mocked(cloudMemory.source).mockResolvedValueOnce(doc(7)).mockResolvedValueOnce(doc(8));
  await saveCloudAnswer(requestId);
  expect(ipc.vaultCreatePage).not.toHaveBeenCalled();
  await saveCloudAnswer(requestId);
  const content = vi.mocked(ipc.vaultCreatePage).mock.calls[0][3];
  expect(content).toContain("访谈.pdf · 第 8 页");
  expect(content).toContain("https://memory.example.test/banks/shared/library?documentId=tome-a&index=3");
  expect(content).not.toContain("改名后.md");
});

const priorPage = { path: "原稿.md", dirty: false, version: 1, hash: "old", savedAt: 1, saving: false, content: "正文" };

it.each([
  { page: { ...priorPage, dirty: true } },
  { page: { ...priorPage, version: 2 } },
  { page: { ...priorPage, path: "另一页.md" } },
  { activePaneId: "second" },
  { panes: [{ id: "second", path: "另一页.md", size: 1 }] },
])("does not navigate over page or split changes during verification", async (change) => {
  useAppStore.setState({ page: priorPage, activePaneId: "first" });
  await openMemoryAsk();
  await sendMemoryAsk("项目", "week");
  const id = read().request!.id;
  finish(id);
  vi.mocked(cloudMemory.source).mockImplementationOnce(async () => {
    useAppStore.setState(change);
    return { title: "原文", text: "引用原文" };
  });
  await saveCloudAnswer(id);
  const app = useAppStore.getState();
  expect(ipc.vaultCreatePage).toHaveBeenCalledTimes(1);
  expect(app.openPage).not.toHaveBeenCalled();
  expect(app.toast).toHaveBeenCalledWith(expect.stringContaining("新页面.md"), "success");
});

it("rechecks the destination pane after reading the new report before replacing the editor", async () => {
  useAppStore.setState({ page: priorPage, activePaneId: "first", openPage: useAppStore.getInitialState().openPage });
  await openMemoryAsk();
  await sendMemoryAsk("进展", "week");
  const id = read().request!.id;
  finish(id);
  vi.spyOn(ipc, "vaultRead").mockImplementationOnce(async () => {
    useAppStore.setState({ page: { ...priorPage, dirty: true } });
    return { path: "新页面.md", content: "# 进展", hash: "saved", modifiedMs: 1 };
  });
  await saveCloudAnswer(id);
  expect(ipc.vaultRead).toHaveBeenCalledWith("space", "新页面.md");
  expect(useAppStore.getState().page).toEqual({ ...priorPage, dirty: true });
});
