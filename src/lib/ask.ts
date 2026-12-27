import { pageWikiLink } from "./markdown";
import type { AskScope, AskSource } from "./types";
import type { JSONContent } from "@tiptap/core";
import { citationPattern, pageCitations, parseAiMarkdown } from "./organize";

export const MAX_ASK_PAGES = 6;
export const SPACE_SCOPE: AskScope = { kind: "space", paths: [], compare: false };

export function isAskPage(path: string) {
  return /\.(?:md|markdown)$/i.test(path) && !/\.db\.(md|markdown)$/i.test(path) &&
    !/[\\:\p{Cc}]/u.test(path) && path.split("/").every((part) =>
      !!part && !part.startsWith(".") && !/(^|\.)assets$/i.test(part));
}

/** Never silently widen an invalid or stale selection to the entire space. */
export function scopeError(scope: AskScope, direct: boolean): string | null {
  const { paths, kind, compare } = scope;
  if (kind === "space") return compare || paths.length ? "请重新选择提问范围" : null;
  if (!direct) return "请切换模型后再指定页面";
  if (!paths.every(isAskPage) || new Set(paths.map((path) => path.normalize())).size !== paths.length) return "请选择不同的 Markdown 页面";
  if (compare && (kind !== "selected" || paths.length < 2)) return "对比至少需要两篇页面";
  if (kind === "current" && paths.length !== 1) return "请先打开一篇 Markdown 页面";
  if (!paths.length || paths.length > MAX_ASK_PAGES) return "请选择 1 至 6 篇页面";
  return null;
}

export function sameAskScope(a: AskScope = SPACE_SCOPE, b: AskScope = SPACE_SCOPE) {
  return a.kind === b.kind && a.compare === b.compare && a.paths.length === b.paths.length &&
    a.paths.every((path, i) => path === b.paths[i]);
}

export function isCitationText(node: JSONContent) {
  return node.type === "text" && !node.marks?.some((mark) => mark.type === "code" || mark.type === "link");
}

/** Discard local excerpts after streaming. Keep just the cited text at its
 * original position, including duplicates so a later review stays ambiguous. */
export function sourcesForHistory(answer: string, sources: AskSource[]): AskSource[] {
  if (!sources.some((s) => s.bankId === "local" && s.paragraphs)) return sources;
  const cited = new Set<string>();
  function visit(node: JSONContent) {
    if (node.type === "codeBlock") return;
    if (isCitationText(node)) {
      for (const match of (node.text ?? "").matchAll(citationPattern)) {
        if (match[2]) cited.add(match[0]);
      }
    }
    node.content?.forEach(visit);
  }
  try { visit(parseAiMarkdown(answer)); } catch { cited.clear(); }
  return sources.map((source) => {
    if (source.bankId !== "local" || !source.paragraphs) return source;
    const keep = new Set(source.paragraphs.filter((_, i) => cited.has(`[${source.index}:${i + 1}]`)));
    const paragraphs = source.paragraphs.map((text) => keep.has(text) ? text : "");
    return { ...source, text: paragraphs.find(Boolean)?.slice(0, 200) ?? "", paragraphs };
  });
}

export function answerMarkdown(title: string, answer: string, sources: AskSource[]) {
  const references = sources.map((source) => {
    const excerpt = source.text.replace(/\s+/g, " ").trim().slice(0, 200);
    if (source.bankId !== "local" || !source.path) {
      return `- [${source.index}] ${excerpt}${source.bankName ? `（${source.bankName}）` : ""}`;
    }
    const path = source.path;
    const label = pageWikiLink(path) ?? path.replace(/\s+/g, " ");
    return "- [" + source.index + "] " + label + (source.truncated ? "（仅节选）" : "");
  });
  // Paragraph numbers are only valid against the in-memory request snapshot.
  const body = pageCitations(answer.trim(), sources.length);
  return "# " + title + "\n\n" + body + (references.length ? "\n\n## 参考来源\n\n" + references.join("\n") : "") + "\n";
}
