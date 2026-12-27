import { beforeEach, expect, it, vi } from "vitest";

import { cloudMemory } from "./cloudMemory";
import type { AskSource } from "./types";

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./ipc", () => ({ isTauri: () => true }));

const source: AskSource = {
  index: 1, bankId: "project", bankName: "项目", documentId: "doc-1", kind: "library",
  filename: "访谈.pdf", passageIndex: 4, accountKey: "acct", text: "引用原文", type: "document",
  path: "不应传输.md", score: null, link: "https://external.invalid/",
};

beforeEach(() => { invoke.mockClear(); });

it("looks up the approved source by identity only and rejects old, unbound references", async () => {
  await cloudMemory.source("space", source);
  expect(invoke).toHaveBeenCalledWith("memory_source", {
    spaceId: "space", accountKey: "acct", bankId: "project", documentId: "doc-1", kind: "library", passageIndex: 4,
  });
  await expect(cloudMemory.source("space", { ...source, accountKey: undefined })).rejects.toThrow(/原文/);
  await expect(cloudMemory.source("space", { ...source, documentId: null })).rejects.toThrow(/原文/);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps confirmation separate from preview and sends only the one-use token", async () => {
  await cloudMemory.preview("space", "acct", "target", "我的笔记.md");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("memory_preview", {
    spaceId: "space", accountKey: "acct", targetBankId: "target", path: "我的笔记.md",
  });
  await cloudMemory.confirm("space", "receipt");
  expect(invoke).toHaveBeenLastCalledWith("memory_confirm", { spaceId: "space", token: "receipt" });
});

it("uses the cloud command with explicit scope instead of local page retrieval", async () => {
  const scope = { kind: "library" as const, accountKey: "acct", bankIds: ["team"] };
  await cloudMemory.askStart("q", "space", "同步", [], scope, "生成周报");
  expect(invoke).toHaveBeenCalledWith("memory_ask_start", {
    requestId: "q", spaceId: "space", query: "同步", scope, history: [], report: "生成周报",
  });
});
