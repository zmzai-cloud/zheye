import { expect, it } from "vitest";
import type { CloudDirectory, CloudScope } from "./cloudMemory";
import { cloudHistory, cloudPage, cloudScopeError, cloudSources, memoryReport } from "./askMemory";
import type { AskSource } from "./types";

const scope: CloudScope = { kind: "memory", accountKey: "A", bankIds: ["lec_a"], current: true };
const directory: CloudDirectory = {
  accountKey: "A", currentBankId: "lec_a", strict: true, libraryAsk: true, report: true,
  banks: ["lec_a", "team"].map(bankId => ({ bankId, name: bankId, memoryCount: 3, canManage: true, shared: false })),
};
const source: AskSource = {
  index: 1, accountKey: "A", bankId: "lec_a", bankName: "设计", documentId: "tome-a",
  kind: "memory", score: null, type: "world", text: "不应写入的原文", link: "https://untrusted.test",
};

it("fails closed on empty, stale, revoked, mixed or unsupported scopes", () => {
  expect(cloudScopeError(directory, scope)).toBeNull();
  for (const change of [{ bankIds: [] }, { bankIds: [" "] }, { bankIds: ["team"] },
    { bankIds: ["team", "lec_a"] }, { bankIds: ["lec_a", "lec_a"], current: false },
    { accountKey: "B" }, { kind: "library" as const }]) {
    expect(cloudScopeError(directory, { ...scope, ...change })).toBeTruthy();
  }
  expect(cloudScopeError({ ...directory, banks: [] }, scope)).toBeTruthy();
  expect(cloudScopeError({ ...directory, libraryAsk: false }, { ...scope, current: false, kind: "library" })).toBeTruthy();
  expect(cloudScopeError({ ...directory, currentBankId: "team" }, scope)).toBeTruthy();
});

it("never replays questions from another account, source type, bank selection or stopping point", () => {
  const pair = { scope, query: "问", answer: { content: "答" } };
  expect(cloudHistory(scope, [pair, { ...pair, scope: { ...scope, kind: "library" } },
    { ...pair, scope: { ...scope, accountKey: "B" } }, { ...pair, scope: { ...scope, bankIds: ["team"] } },
    { ...pair, scope: { ...scope, current: false } }, { ...pair, answer: { content: "中断", stopped: true } },
  ])).toEqual([{ role: "user", content: "问" }, { role: "assistant", content: "答" }]);
  expect(cloudHistory(scope, Array.from({ length: 5 }, () => pair))).toHaveLength(6);
});

it("rejects an entire out-of-scope source event and duplicate citation IDs", () => {
  expect(cloudSources(scope, [source])).toEqual([source]);
  for (const patch of [{ bankId: "team" }, { accountKey: "B" }, { kind: "library" }, { index: 2 }]) {
    expect(() => cloudSources(scope, [{ ...source, ...patch }])).toThrow();
  }
  expect(() => cloudSources(scope, [source, source])).toThrow();
});

it("offers calendar report periods, preserving boundaries across month and year changes", () => {
  const day = new Date(2027, 0, 1);
  expect(memoryReport("week", "折页", day).instruction).toContain("2026-12-28 至 2027-01-01");
  expect(memoryReport("month", "折页", day).instruction).toContain("2027-01-01 至 2027-01-01");
  expect(memoryReport("decisions", "折页", day).instruction).toContain("变化");
  expect(memoryReport("review", "项目", day).instruction).toContain("项目");
  expect(memoryReport("synthesis", "主题", day).instruction).toContain("分歧");
});

it("preserves document and passage links without persisting snippets, PATs, or model-supplied URLs", () => {
  const library = { ...source, index: 2, documentId: "file/a", kind: "library" as const,
    filename: "研究[最终].pdf", passageIndex: 0, page: 12 };
  const page = cloudPage("周报", "# 未确认的标题\n\n内容 [1][2]", [source, library],
    "https://memory.example.test", true, "lec_a", { "移动后.md": "tome-a" });
  expect(page).toContain("ai-report: true");
  expect(page).toContain("# 周报");
  expect(page).toContain("内容 [1][2]");
  expect(page).toContain("[[移动后.md]]");
  expect(page).toContain("https://memory.example.test/banks/lec_a/library?documentId=file%2Fa&index=0");
  expect(page).toContain("第 12 页");
  expect(page).not.toMatch(/不应写入的原文|untrusted|未确认的标题/);
  expect(cloudPage("回答", "内容 [1]", [source], "https://memory.example.test", false, "other",
    { "同名.md": "tome-a" })).not.toContain("同名.md");
});
