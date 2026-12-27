import { create } from "zustand";
import { useAppStore, type AiTurn } from "./app";
import { cloudMemory, type CloudDirectory, type CloudScope } from "../lib/cloudMemory";
import { cloudHistory, cloudKey, cloudPage, cloudReportPreview, cloudScopeError, cloudSources, memoryReport, type ReportKind } from "../lib/askMemory";
import { ipc, isTauri, mockOnAskStream, onAskStream } from "../lib/ipc";
import type { AskSource, AskStreamPayload } from "../lib/types";

interface Exchange {
  id: string;
  query: string;
  scope: CloudScope;
  report?: ReturnType<typeof memoryReport>;
  answer: AiTurn;
}

interface MemoryAsk {
  session: { spaceId: string } | null;
  directory: CloudDirectory | null;
  error: string;
  scope: CloudScope | null;
  drafts: Record<string, { text: string; template: ReportKind | "" }>;
  turns: Exchange[];
  request: { id: string; unlisten?: () => void } | null;
  saving: boolean;
}

// Keep cloud snippets and questions in memory only. They must never enter the
// local model's context, chat history, or another account's drafts.
const empty: MemoryAsk = {
  session: null, directory: null, scope: null, drafts: {}, error: "", turns: [], request: null, saving: false,
};
export const useMemoryAsk = create<MemoryAsk>(() => empty);
const { setState: update, getState: read } = useMemoryAsk;

function message(error: unknown) {
  const value = typeof error === "string" ? error : (error as { message?: string } | null)?.message;
  return typeof value === "string" && value && !value.trimStart().startsWith("<") ? value : "无法连接 Memory，请稍后重试";
}

function accessChanged(error: unknown) {
  const code = (error as { code?: string } | null)?.code ?? "";
  return /FORBIDDEN|UNAUTHENTICATED|401|403|权限|账号|登录|授权|范围不符/.test(code + " " + message(error));
}

export function closeMemoryAsk() {
  const { request } = read();
  update(empty);
  if (request) {
    request.unlisten?.();
    void ipc.askCancel(request.id).catch(() => {});
  }
}

useAppStore.subscribe((next, prev) => {
  if (read().session && (!next.aiOpen || next.activeSpaceId !== prev.activeSpaceId ||
    next.auth !== prev.auth || next.askScope !== prev.askScope || next.aiRequest)) closeMemoryAsk();
});

export async function openMemoryAsk(scope?: CloudScope, query = "") {
  const app = useAppStore.getState();
  const spaceId = app.activeSpaceId;
  if (!spaceId || !app.auth?.loggedIn) return app.toast("请先登录 ZMZAI 账号", "info");
  if (app.aiRequest || read().request || read().saving) return app.toast("请稍候，或先停止当前回答", "info");
  app.toggleAi(true);
  const session = { spaceId };
  update({ ...empty, session });
  try {
    const directory = await cloudMemory.directory(spaceId);
    if (read().session !== session) return;
    if (scope && scope.accountKey !== directory.accountKey) throw new Error("账号已更换，请重新选择范围");
    const selected = scope ?? { kind: "memory", accountKey: directory.accountKey, current: true,
      bankIds: directory.currentBankId ? [directory.currentBankId] : [] };
    update({ directory, scope: selected });
    if (query && !cloudScopeError(directory, selected)) setCloudDraft(query, "");
  } catch (error) {
    if (read().session === session) update({ error: message(error) });
  }
}

export function selectCloudScope(scope: CloudScope) {
  const { directory, request, saving } = read();
  if (request || saving || !directory || scope.accountKey !== directory.accountKey) return;
  update({ scope });
}

export function setCloudDraft(text: string, template: ReportKind | "") {
  const { scope, drafts } = read();
  if (scope) update({ drafts: { ...drafts, [cloudKey(scope)]: { text, template } } });
}

export function clearCloudTurns() {
  const { scope, turns, request, saving } = read();
  if (!scope || request || saving) return;
  const key = cloudKey(scope);
  update({ turns: turns.filter(pair => cloudKey(pair.scope) !== key) });
  setCloudDraft("", "");
}

function patchAnswer(id: string, change: Partial<AiTurn>, finish = false) {
  const { request, turns } = read();
  if (request?.id !== id) return;
  update({
    turns: turns.map(pair => pair.id === id ? { ...pair, answer: { ...pair.answer, ...change, streaming: !finish } } : pair),
    request: finish ? null : request,
  });
  if (finish) request.unlisten?.();
}

export function stopMemoryAsk() {
  const { request } = read();
  if (!request) return;
  patchAnswer(request.id, { stopped: true }, true);
  void ipc.askCancel(request.id).catch(() => {});
}

function rejectRequest(id: string, error: unknown) {
  const { request } = read();
  if (request?.id !== id) return;
  const reason = message(error);
  if (accessChanged(error)) {
    // Don't keep displaying a transcript after permission has been revoked.
    request.unlisten?.();
    update({ ...empty, session: read().session, error: reason });
  } else patchAnswer(id, { error: reason, content: "", sources: [] }, true);
}

function receive({ event, data, requestId: id }: AskStreamPayload) {
  const { request, turns } = read();
  const pair = turns.at(-1);
  if (request?.id !== id || pair?.id !== id) return;
  const { answer, scope } = pair;
  try {
    if (event === "sources") {
      patchAnswer(id, { sources: cloudSources(scope, data.sources) });
    } else if (event === "delta" && typeof data.text === "string") {
      if (!answer.sources?.length) throw new Error("尚未收到所选范围的来源，已停止回答");
      const content = answer.content + data.text;
      if (/<!doctype\b|<(?:html|head|body|title|script|meta|link)\b/i.test(content)) throw new Error("服务返回了网页，请稍后重试");
      patchAnswer(id, { content });
    } else if (event === "done") {
      const error = data.llmDisabled || answer.content.trim() ? undefined :
        answer.sources?.length ? "未生成回答，请重试" : "没有找到相关来源，试试其他关键词";
      const content = pair.report && answer.content.trim() ? cloudReportPreview(answer.content, pair.report) : answer.content;
      patchAnswer(id, { error, content, llmDisabled: !!data.llmDisabled }, true);
    } else if (event === "error") rejectRequest(id, data);
  } catch (error) {
    rejectRequest(id, error);
    void ipc.askCancel(id).catch(() => {});
  }
}

export async function sendMemoryAsk(text: string, template?: ReportKind, retry?: Exchange) {
  const { session, directory, scope, request, turns, saving } = read();
  if (!session || !scope || !directory || request || saving || cloudScopeError(directory, scope)) return;
  if (retry && (!turns.includes(retry) || cloudKey(retry.scope) !== cloudKey(scope))) return;
  const query = retry?.query ?? text.trim();
  const report = retry?.report ?? (template ? memoryReport(template, query) : undefined);
  if (!query || query.length > 2000 || (report && (!directory.report || report.instruction.length > 2000))) return;
  const history = report ? [] : cloudHistory(scope, turns);
  const id = crypto.randomUUID();
  const pair: Exchange = {
    id, query, scope, report,
    answer: { id, role: "assistant", channel: "memory", content: "", streaming: true, createdAt: Date.now() },
  };
  const next = retry && turns.at(-1) === retry ? turns.slice(0, -1) : turns;
  update({ request: { id }, turns: [...next, pair] });
  if (!retry) setCloudDraft("", "");
  try {
    const unlisten = isTauri() ? await onAskStream(receive) : mockOnAskStream(receive);
    if (read().request?.id !== id) return unlisten();
    update({ request: { id, unlisten } });
    await cloudMemory.askStart(id, session.spaceId, query, history, scope, report?.instruction);
  } catch (error) {
    rejectRequest(id, error);
  }
}

// A bank may remain visible after a document is deleted or replaced. Recheck
// each distinct original before creating a copy, including its passage text.
async function verifyOriginals(spaceId: string, sources: AskSource[], active: () => boolean) {
  const verified = new Map<string, Awaited<ReturnType<typeof cloudMemory.source>>>();
  const paths: Record<string, string> = {};
  for (const source of sources) {
    if (!active()) break;
    if (!source.documentId) continue;
    const key = JSON.stringify([source.bankId, source.documentId]);
    const original = verified.get(key) ?? await cloudMemory.source(spaceId, source);
    verified.set(key, original);
    if (source.kind === "library") {
      const passage = original.passages?.find(item => item.index === source.passageIndex);
      if (original.title !== source.filename || !passage ||
          passage.page !== source.page || passage.text?.trim() !== source.text.trim()) {
        throw new Error("资料原文或页码已变化，请重新生成并核对");
      }
    } else if (original.path) paths[original.path] = source.documentId;
  }
  return paths;
}

export async function saveCloudAnswer(id: string) {
  const { session, scope, request, turns, saving } = read();
  const pair = turns.find(item => item.id === id);
  if (!session || request || saving || !scope || !pair || cloudKey(scope) !== cloudKey(pair.scope)) return;
  const { answer, report } = pair;
  if (!answer.content.trim() || !answer.sources?.length || answer.error || answer.streaming || answer.stopped) return;
  const { spaceId } = session;
  const app = useAppStore.getState();
  const current = () => read().session === session && useAppStore.getState().activeSpaceId === spaceId;
  // In the store, edits, reloads and completed saves replace the page object.
  // A changed object also catches edits saved in the middle of verification.
  const unchanged = () => {
    const live = useAppStore.getState();
    return current() && live.activePaneId === app.activePaneId && live.panes === app.panes &&
      live.page === app.page && !live.page?.dirty && !live.page?.saving && !live.whiteboard &&
      live.sourceMode === app.sourceMode;
  };
  update({ saving: true });
  try {
    const dir = await cloudMemory.directory(spaceId);
    if (!current()) return;
    const issue = cloudScopeError(dir, scope);
    if (issue) {
      update({ ...empty, session, error: issue });
      return;
    }
    const title = report?.title ?? "记忆问答";
    const ids = await verifyOriginals(spaceId, answer.sources, current);
    if (!current()) return;
    const content = cloudPage(title, answer.content, answer.sources, app.auth!.memoryBase, !!report, dir.currentBankId, ids);
    const page = await ipc.vaultCreatePage(spaceId, null, title, content);
    if (!current()) return;
    await app.refreshTree();
    if (unchanged()) await app.openPage(page.path, { ifCurrent: unchanged });
    if (current()) app.toast("已存为新页面 · " + page.path, "success");
  } catch (error) {
    if (!current()) return;
    if (accessChanged(error)) update({ ...empty, session, error: message(error) });
    else app.toast(message(error), "error");
  } finally {
    if (current()) update({ saving: false });
  }
}
