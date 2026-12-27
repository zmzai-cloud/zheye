import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppStore, type AiTurn } from "../store/app";
import type { AskSource } from "./types";
import { ipc } from "./ipc";
import { buildOrganizedPageContent } from "./organize";
import { openAnswerReport, reportInstruction, reportSelection } from "./report";

const get = useAppStore.getState;
const source = (pageId: string | null, path: string): AskSource => ({
  pageId, path, index: 1, bankId: "local", bankName: "示例",
  text: "旧资料的摘录", type: "page", score: null, link: "", documentId: null,
});

function conversation(sources: AskSource[], patch: Partial<AiTurn> = {}) {
  const turns: AiTurn[] = [
    { role: "user", id: "prior", content: "上一次私人问题", createdAt: 1 },
    { role: "assistant", id: "ignored", content: "上一次私人回答", createdAt: 2 },
    { role: "user", id: "question", content: "  发布日期\n有变化吗？ ", createdAt: 3 },
    { role: "assistant", id: "answer", channel: "local", content: "旧回答 [1:1]", historyScope: "old-model", createdAt: 4, sources, ...patch },
  ];
  useAppStore.setState({ aiTurns: { wiki: turns } });
}

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState(), activeSpaceId: "wiki", toast: vi.fn() });
  vi.spyOn(ipc, "aiOrganizeSourcePath").mockImplementation(async (space, pageId) => {
    expect(space).toBe("wiki");
    return pageId === "gone" ? null : pageId + ".md";
  });
  vi.spyOn(ipc, "aiOrganizeStart").mockResolvedValue([]);
  vi.spyOn(ipc, "vaultRead");
});

afterEach(() => {
  vi.restoreAllMocks();
  useAppStore.setState(useAppStore.getInitialState());
});

it("opens only the setup, deduplicates identities and carries no earlier messages or cached answer text", async () => {
  conversation([
    source("甲", "旧名.md"), source("甲", "同一页.md"), source("乙", "乙.md"),
    { ...source("远程", "远程.md"), bankId: "memory" },
    source("越界", "../笔记.md"), source("无效", "项目.db.md"),
  ]);
  await openAnswerReport("answer");
  const seed = get().aiOrganize!;
  expect(seed).toEqual({
    spaceId: "wiki", paths: ["甲.md", "乙.md"],
    report: { topic: "发布日期 有变化吗？", pageIds: ["甲", "乙"] },
  });
  expect(ipc.aiOrganizeSourcePath).toHaveBeenCalledTimes(2);
  expect(ipc.aiOrganizeStart).not.toHaveBeenCalled();
  expect(ipc.vaultRead).not.toHaveBeenCalled();
  expect(reportSelection(seed, [false, true])).toEqual({ paths: ["乙.md"], pageIds: ["乙"] });
  expect(() => reportSelection(seed, [false, false])).toThrow();
  const prompt = reportInstruction(seed.report!.topic, "风险与证据\n待核对的问题");
  expect(prompt).toContain("发布日期 有变化吗？");
  expect(prompt).toContain("风险与证据\n待核对的问题");
  expect(prompt).not.toMatch(/私人|旧回答|旧资料|old-model/);
});

it("does not reuse paths after deletion or when the old answer lacks a page ID", async () => {
  conversation([source("gone", "已删除.md"), source(null, "历史记录.md"), source("新", "新.md")]);
  await openAnswerReport("answer");
  const seed = get().aiOrganize!;
  expect(seed.report?.pageIds).toEqual([null, null, "新"]);
  expect(() => reportSelection(seed, [true, true, true])).toThrow();
  expect(reportSelection(seed, [false, false, true])).toEqual({ paths: ["新.md"], pageIds: ["新"] });
  get().closeAiOrganize();
  conversation([source("gone", "已删除.md")]);
  await openAnswerReport("answer");
  expect(get().aiOrganize).toBeNull();
});

it("refuses ambiguous mappings and incomplete or nonlocal answers", async () => {
  for (const patch of [{ streaming: true }, { stopped: true }, { error: "失败" }, { channel: "memory" as const }, { content: "" }]) {
    conversation([source("一", "一.md")], patch);
    await openAnswerReport("answer");
    expect(get().aiOrganize).toBeNull();
  }
  expect(ipc.aiOrganizeSourcePath).not.toHaveBeenCalled();
  conversation([source("一", "一.md"), source("二", "二.md")]);
  vi.mocked(ipc.aiOrganizeSourcePath).mockResolvedValue("同一页.md");
  await openAnswerReport("answer");
  expect(get().aiOrganize).toBeNull();
});

it("discards late resolution when space, conversation or modal changes", async () => {
  conversation([source("一", "一.md")]);
  const switched = openAnswerReport("answer");
  useAppStore.setState({ activeSpaceId: "other" });
  await switched;
  expect(get().aiOrganize).toBeNull();

  useAppStore.setState({ activeSpaceId: "wiki" });
  const cleared = openAnswerReport("answer");
  useAppStore.setState({ aiTurns: {} });
  await cleared;
  expect(get().aiOrganize).toBeNull();

  conversation([source("一", "一.md")]);
  const replaced = openAnswerReport("answer");
  get().openAiOrganize(["普通整理.md"]);
  await replaced;
  expect(get().aiOrganize).toEqual({ spaceId: "wiki", paths: ["普通整理.md"] });
});

it("saves a report with stable page links and without the private prompt", () => {
  const saved = buildOrganizedPageContent({
    markdown: "# 旧标题\n\n周一发布 [1:1]。", title: "发布报告", sourcePaths: ["发布/纪要.md"],
    instruction: "私人问题", report: true,
  });
  expect(saved).toContain("ai-report: true");
  expect(saved).toContain("# 发布报告\n\n周一发布 [1]。");
  expect(saved).toContain("- [1] [[发布/纪要.md]]");
  expect(saved).not.toMatch(/私人问题|旧标题|ai-organized/);
});
