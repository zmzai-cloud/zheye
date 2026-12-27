import type { RelatedPage } from "./types";

export interface PreviewNote {
  path: string;
  content: string;
  tags: string[];
  targets: string[];
}

function title(note: PreviewNote) {
  return (/^#\s+(.+)$/m.exec(note.content)?.[1]?.trim() ||
    note.path.split("/").pop()!.replace(/\.(md|markdown)$/i, "")).slice(0, 160);
}

function titleTerms(note: PreviewNote) {
  const text = title(note).slice(0, 96).toLowerCase();
  const tokens = [...text.matchAll(/(?=(\p{Script=Han}{2}))/gu)].map((item) => item[1]);
  tokens.push(...text.match(/[a-z][a-z0-9]{3,}/g) ?? []);
  return tokens.filter((term) => !/^(笔记|记录|会议|纪要|计划|总结|项目|未命|命名|notes?|meeting|project|untitled)$/.test(term));
}

function isDocument(path: string) {
  return /\.(md|markdown)$/i.test(path) && !/\.db\.(md|markdown)$/i.test(path) &&
    !path.includes("\\") && path.split("/").every((part) => !!part && !part.startsWith(".") && !/(^|\.)assets$/i.test(part));
}

// Browser preview only. Native suggestions come from zheye_core::links.
export function previewRelated(current: PreviewNote, others: PreviewNote[]): RelatedPage[] {
  if (!isDocument(current.path)) return [];
  const terms = new Set(titleTerms(current));
  const targets = new Set(current.targets.filter(isDocument));
  return others.flatMap((note) => {
    if (!isDocument(note.path) || note.path === current.path || targets.has(note.path) ||
        note.targets.includes(current.path)) return [];
    const sharedTag = note.tags.find((tag) => current.tags.includes(tag) && tag.length <= 80) ?? null;
    const sharedTarget = note.targets.find((path) => targets.has(path)) ?? null;
    const titleMatch = titleTerms(note).some((term) => terms.has(term));
    const score = (sharedTag ? 4 : 0) + (sharedTarget ? 3 : 0) + (titleMatch ? 2 : 0);
    const item = { path: note.path, title: title(note), sharedTag, sharedTarget, titleMatch };
    return score ? [{ score, item }] : [];
  }).sort((a, b) => b.score - a.score || (a.item.path < b.item.path ? -1 : 1))
    .slice(0, 3).map(({ item }) => item);
}
