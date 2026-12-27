import { isAskPage } from "./ask";
import { displayName } from "./markdown";
import type { TreeNode } from "./types";

export interface AskMention {
  start: number;
  end: number;
  query: string;
}

/** Match an unfinished reference up to the caret, without treating email as a page. */
export function askMentionAt(text: string, caret: number): AskMention | null {
  const before = text.slice(0, caret);
  const start = Math.max(before.lastIndexOf("@"), before.lastIndexOf("＠"));
  if (start < 0 || (start && /[a-z0-9_.%+-]/i.test(before[start - 1]))) return null;
  const query = before.slice(start + 1);
  if (/[\n\r，。！？；、,!?;]/.test(query)) return null;
  return { start, end: caret, query };
}

export function askPageIndex(tree: TreeNode[]) {
  const pages = new Map<string, { name: string; search: string }>();
  const names = new Set<string>();
  const duplicates = new Set<string>();
  function visit(nodes: TreeNode[]) {
    for (const node of nodes) {
      if (node.kind === "page" && isAskPage(node.path)) {
        const name = displayName(node.path);
        if (names.has(name)) duplicates.add(name);
        names.add(name);
        pages.set(node.path, { name, search: node.path.normalize().toLowerCase() });
      }
      if (node.children) visit(node.children);
    }
  }
  visit(tree);

  return {
    pages,
    label(path: string) {
      const name = pages.get(path)?.name ?? displayName(path);
      return duplicates.has(name) ? path : name;
    },
    search(query: string) {
      const terms = query.trim().normalize().toLowerCase().split(/\s+/);
      const matches: string[] = [];
      for (const [path, page] of pages) {
        if (terms.every((term) => page.search.includes(term))) matches.push(path);
      }
      return matches;
    },
  };
}
