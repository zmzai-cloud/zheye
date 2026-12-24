import { TaskList } from "@tiptap/extension-task-list";

/**
 * Tiptap's TaskList Markdown tokenizer scans all remaining source on every
 * block position looking for task items. In a large document with thousands of
 * ordinary paragraphs this makes parsing quadratic (~19s for a 1MB page).
 *
 * The task-list syntax can only begin at the current position, so reject
 * immediately unless the source starts with a task item (allowing indentation
 * and blank lines, matching the upstream start pattern). Otherwise delegate
 * to the original tokenizer unchanged.
 */
const baseTokenizer = (TaskList as unknown as {
  config: {
    markdownTokenizer: {
      name: string;
      level: "block";
      start: (src: string) => number;
      tokenize: (src: string, tokens: unknown[], lexer: unknown) => unknown;
    };
  };
}).config.markdownTokenizer;

export const TaskListWithFastMarkdown = TaskList.extend({
  markdownTokenizer: {
    ...baseTokenizer,
    start(src: string) {
      return baseTokenizer.start(src);
    },
    tokenize(src: string, tokens: unknown[], lexer: unknown) {
      if (!/^\s*[-+*]\s+\[[ xX]\]\s+/.test(src)) return;
      return baseTokenizer.tokenize(src, tokens, lexer);
    },
  },
} as any);
