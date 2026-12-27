// Browser preview fixtures only. The desktop always uses Tauri and server-side permissions.
import { ipc, mockMemoryStream } from "./ipc";
import type { CloudBank, CloudDirectory, CloudDocument, CloudScope, cloudMemory } from "./cloudMemory";
import type { AskSource } from "./types";

const accountKey = "preview-memory-account";
const files = [
  ["产品调研.pdf", "访谈中，用户更在意断网时也能随时打开自己的笔记。", 8],
  ["周会决议.docx", "上周决定先开放用户选中的页面同步，本周再验证撤销权限。", 2],
  ["项目纪要.md", "原计划全量同步。根据试用反馈调整为用户主动选择。", null],
] as const;
const previews = new Map<string, { space: string; path: string; hash: string; target: string }>();

async function directory(spaceId: string): Promise<CloudDirectory> {
  if (!(await ipc.authStatus()).loggedIn) throw new Error("请先登录 ZMZAI 账号");
  const currentBankId = await ipc.spaceBankId(spaceId);
  const banks: CloudBank[] = [
    { bankId: "team_notes", name: "项目资料", canManage: true, shared: true, memoryCount: 21 },
    { bankId: "read_only", name: "团队共享", canManage: false, shared: true, memoryCount: 8 },
  ];
  if (currentBankId) banks.unshift({ bankId: currentBankId, name: "我的笔记", canManage: true, shared: false, memoryCount: 3 });
  return { banks, currentBankId, accountKey, strict: true, libraryAsk: true, report: true };
}

async function bank(spaceId: string, key: string | undefined, id: string) {
  const dir = await directory(spaceId);
  const item = dir.banks.find((b) => b.bankId === id);
  if (key !== accountKey || !item) throw new Error("访问权限已变化，请重新选择");
  return item;
}

async function search(spaceId: string, scope: CloudScope, query: string): Promise<AskSource[]> {
  if (!scope.bankIds.length || !query.trim()) throw new Error("请选择范围并填写查询内容");
  const dir = await directory(spaceId);
  if (scope.current && (scope.bankIds.length !== 1 || scope.bankIds[0] !== dir.currentBankId)) throw new Error("当前空间未绑定");
  const sources: AskSource[] = [];
  for (const bankId of scope.bankIds) {
    const { name: bankName } = await bank(spaceId, scope.accountKey, bankId);
    const library = scope.kind === "library";
    for (const [i, [filename, text, page]] of files.entries()) {
      sources.push({
        index: sources.length + 1, kind: scope.kind, bankId, bankName, text, accountKey,
        type: library ? "document" : "world", score: 0.9, link: "",
        documentId: "doc-" + (i + 1), ...(library ? { filename, page, passageIndex: 0 } : {}),
      });
    }
  }
  return sources;
}

export const previewMemory: typeof cloudMemory = {
  directory, search,
  async library(spaceId, key, bankId, offset = 0) {
    await bank(spaceId, key, bankId);
    const documents = files.map(([filename], i): CloudDocument => ({
      documentId: "doc-" + (i + 1), filename, mediaType: "document", sizeBytes: 2048,
      updatedAt: null, status: "ready", passageCount: 1,
    }));
    return { documents: documents.slice(offset), total: documents.length, summary: { ready: 3, pending: 0, failed: 0, passages: 3 } };
  },
  async source(spaceId, source) {
    await bank(spaceId, source.accountKey, source.bankId);
    const file = files.find((_, i) => "doc-" + (i + 1) === source.documentId);
    if (!file) throw new Error("来源已失效");
    const [title, text, page] = file;
    if (source.kind === "memory") return { title, text };
    return { title, text, passages: [{ index: 0, page, text, mediaType: "document", startMs: null, endMs: null }] };
  },
  async preview(spaceId, key, targetBankId, path) {
    const item = await bank(spaceId, key, targetBankId);
    if (!item.canManage) throw new Error("资料库为只读");
    const page = await ipc.vaultRead(spaceId, path);
    const token = crypto.randomUUID();
    previews.set(token, { space: spaceId, hash: page.hash, target: targetBankId, path });
    return { filename: path, token, shared: item.shared, text: page.content, targetName: item.name };
  },
  async confirm(spaceId, token) {
    const item = previews.get(token);
    previews.delete(token);
    if (!item || item.space !== spaceId || !(await bank(spaceId, accountKey, item.target)).canManage ||
        item.hash !== (await ipc.vaultRead(spaceId, item.path)).hash) throw new Error("页面或权限已变化，请重新预览");
    return { documentIds: ["tome-copy-test"], operationIds: ["op-1"], unchangedDocumentIds: [] };
  },
  async askStart(requestId, spaceId, query, _history, scope, report) {
    const sources = await search(spaceId, scope, query);
    const text = report
      ? "# 项目进展回顾\n\n## 决策变化\n\n团队已将全量同步调整为用户主动选择 [3]。\n\n## 下一步\n\n验证权限撤销 [2]。"
      : "试用时发现用户需要离线阅读 [1]，因此团队决定由用户主动选择同步内容 [3]。";
    mockMemoryStream(requestId, [
      { event: "sources", data: { sources, query, totalHits: sources.length } },
      ...(text.match(/[\s\S]{1,6}/gu) ?? []).map((part) => ({ event: "delta", data: { text: part } })),
      { event: "done", data: { llmDisabled: false, totalHits: sources.length } },
    ]);
  },
};
