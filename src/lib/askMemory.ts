import type { CloudDirectory, CloudScope } from "./cloudMemory";
import type { AskHistoryTurn, AskSource } from "./types";
import { pageWikiLink } from "./markdown";
import { ensureTitleHeading, pageCitations } from "./organize";
import { REPORT_OUTLINE, reportInstruction } from "./report";

export const MAX_MEMORY_BANKS = 10;

export function cloudScopeError(dir: CloudDirectory, scope: CloudScope): string | null {
  const ids = scope.bankIds;
  if (!scope.accountKey || scope.accountKey !== dir.accountKey) return "账号已更换，请重新选择范围";
  if (scope.current && (scope.kind !== "memory" || !dir.currentBankId || ids.length !== 1 || ids[0] !== dir.currentBankId)) {
    return "当前空间尚未绑定可用的记忆库";
  }
  if (scope.kind === "library" && (!dir.strict || !dir.libraryAsk)) return "当前 Memory 版本暂不支持资料库问答";
  if (!ids.length) return scope.kind === "library" ? "请选择资料库" : "请选择记忆库";
  if (!dir.strict && ids.length > 1) return "当前 Memory 版本仅支持单库问答";
  if (ids.length > MAX_MEMORY_BANKS || new Set(ids).size !== ids.length) return "请重新选择范围";
  if (ids.some(id => !id.trim() || !dir.banks.some(bank => bank.bankId === id))) return "库已移除或权限已变化，请重新选择";
  return null;
}

export function cloudSources(scope: CloudScope, raw: unknown): AskSource[] {
  if (!Array.isArray(raw) || raw.some((source, index) => !source || source.index !== index + 1 ||
    source.accountKey !== scope.accountKey || !scope.bankIds.includes(source.bankId) ||
    source.kind !== scope.kind || typeof source.text !== "string")) {
    throw new Error("来源与所选范围不符，已停止回答");
  }
  return raw;
}

export function cloudKey(scope: CloudScope) {
  return JSON.stringify([scope.accountKey, scope.kind, !!scope.current, [...scope.bankIds].sort()]);
}

interface PastExchange {
  query: string;
  scope: CloudScope;
  answer: { content: string; streaming?: boolean; stopped?: boolean; error?: string };
}

export function cloudHistory(scope: CloudScope, turns: PastExchange[]): AskHistoryTurn[] {
  const key = cloudKey(scope);
  const history: AskHistoryTurn[] = [];
  let length = 0;
  for (const { query, scope: previous, answer } of [...turns].reverse()) {
    if (!answer.content.trim() || answer.streaming || answer.stopped || answer.error || cloudKey(previous) !== key) continue;
    const content = answer.content.trim().slice(0, 4000);
    length += content.length + query.length;
    if (length > 8000) break;
    history.unshift({ role: "user", content: query }, { role: "assistant", content });
    if (history.length === 6) break;
  }
  return history;
}

export const MEMORY_REPORTS = {
  week: "周报", month: "月报", review: "项目回顾", decisions: "决策变化", synthesis: "综合分析",
};
export type ReportKind = keyof typeof MEMORY_REPORTS;

function localDay(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

export function memoryReport(kind: ReportKind, topic: string, now = new Date()) {
  const start = new Date(now);
  if (kind === "week") start.setDate(now.getDate() - (now.getDay() + 6) % 7);
  if (kind === "month") start.setDate(1);
  const dates = kind === "week" || kind === "month" ? localDay(start) + " 至 " + localDay(now) : "";
  const clean = Array.from(topic.trim()).slice(0, 60).join("")
    .replace(/[\\/:*?"<>|#\[\]\r\n]/g, " ").replace(/\s+/g, " ").trim();
  const title = [clean, MEMORY_REPORTS[kind]].filter(Boolean).join(" · ");
  const outline = dates
    ? "时间范围 " + dates + "。只将有明确日期且在此范围内的事实列入进展，日期不明的材料单列待核实。\n进展与成果\n风险与阻塞\n下一阶段安排"
    : kind === "review" ? "项目目标\n里程碑与证据\n当前进展与风险\n后续安排"
    : kind === "decisions" ? "决策时间线\n原方案与依据\n观点变化及其原因\n仍有分歧的问题"
    : REPORT_OUTLINE;
  return { title, dates, instruction: reportInstruction(topic.trim() + " · " + MEMORY_REPORTS[kind], outline) };
}

export function cloudReportPreview(answer: string, report: ReturnType<typeof memoryReport>) {
  const body = ensureTitleHeading(answer, report.title);
  return report.dates ? body.replace(/^# .+$/m, heading => heading + "\n\n> 统计周期 " + report.dates) : body;
}

export function sourceLabel(source: AskSource) {
  return [source.filename || source.title || source.bankName || "长期记忆",
    source.page != null ? "第 " + source.page + " 页" : ""].filter(Boolean).join(" · ");
}

// Build links from authenticated service metadata. Never follow model-provided
// URLs or treat document IDs from another bank as local file paths.
function sourceLink(base: string, source: AskSource) {
  try {
    const url = new URL(base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
    const library = source.kind === "library";
    url.pathname = url.pathname.replace(/\/+$/, "") + "/banks/" + encodeURIComponent(source.bankId) +
      (library ? "/library" : source.documentId ? "/documents" : "/memories");
    url.search = "";
    url.hash = "";
    if (source.documentId) {
      url.searchParams.set(library ? "documentId" : "doc", source.documentId);
      if (library && source.passageIndex != null) url.searchParams.set("index", String(source.passageIndex));
    }
    return url.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
  } catch { return ""; }
}

export function cloudPage(title: string, answer: string, sources: AskSource[], base: string, report: boolean,
  currentBank: string | null, pageIds: Record<string, string>) {
  const paths = new Map(Object.entries(pageIds).map(([path, id]) => [id, path]));
  const refs = sources.map(source => {
    const path = source.kind === "memory" && source.bankId === currentBank && source.documentId
      ? paths.get(source.documentId) : undefined;
    const label = sourceLabel(source).replace(/\s+/g, " ").replace(/[[\]<>\\*_!|]/g, "\\$&");
    const url = sourceLink(base, source);
    const link = url ? "[" + label + "](" + url + ")" : label;
    return "- [" + source.index + "] " + [path && pageWikiLink(path), link].filter(Boolean).join(" · ");
  });
  const body = pageCitations(ensureTitleHeading(answer, title), sources.length);
  const meta = report ? ["---", "ai-report: true", "organized-at: " + new Date().toISOString(), "---", ""] : [];
  return [...meta, body, "", "## 参考来源", "", ...refs, ""].join("\n");
}
