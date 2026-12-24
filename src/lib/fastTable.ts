import { Table } from "@tiptap/extension-table";

/**
 * Tiptap's Table Markdown tokenizer splits all remaining source into lines on
 * every block position, even in documents without tables. That makes loading a
 * large page quadratic. Only the first two lines can identify a GFM table, so
 * check those without touching the rest of the source and reject immediately
 * for ordinary paragraphs.
 */
const baseTokenizer = (Table as unknown as {
  config: {
    markdownTokenizer: {
      name: string;
      level: "block";
      start: (src: string) => number;
      tokenize: (src: string, tokens: unknown[], helper: unknown) => unknown;
    };
  };
}).config.markdownTokenizer;

function tableStartsAt(src: string): boolean {
  const firstBreak = src.indexOf("\n");
  if (firstBreak < 0) return false;
  const secondBreak = src.indexOf("\n", firstBreak + 1);
  const header = src.slice(0, firstBreak);
  if (!header.includes("|")) return false;
  const separator = src.slice(firstBreak + 1, secondBreak < 0 ? src.length : secondBreak);
  return separator.includes("|") && /^[ \t|:]*-[ \t|:-]*$/.test(separator);
}

export const TableWithFastMarkdown = Table.extend({
  markdownTokenizer: {
    ...baseTokenizer,
    start(src: string) {
      return tableStartsAt(src) ? 0 : -1;
    },
    tokenize(src: string, tokens: unknown[], helper: unknown) {
      if (!tableStartsAt(src)) return;
      return baseTokenizer.tokenize(src, tokens, helper);
    },
  },
} as any);
