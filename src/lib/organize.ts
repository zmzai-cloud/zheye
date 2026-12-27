import { pageWikiLink } from "./markdown";
import { generateHTML, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";

import { buildExportHtml } from "./exportDoc";

/** Strip a wrapping code fence and leading frontmatter from model output. */
export function normalizeOrganizedMarkdown(raw: string): string {
  let value = raw.replace(/\r\n?/g, "\n").trim();
  for (let i = 0; i < 2; i += 1) {
    const fence = /^```(?:markdown|md)?[ \t]*\n([\s\S]*?)\n```[ \t]*$/i.exec(value);
    if (!fence) break;
    value = fence[1].trim();
  }
  if (value.startsWith("---\n")) {
    const end = value.indexOf("\n---", 4);
    if (end > 0) {
      const after = value.slice(end + 4);
      if (after.startsWith("\n")) value = after.slice(1).trim();
    }
  }
  return value.trim();
}

/** First H1 in the organized Markdown (used as the default page title). */
export function titleFromMarkdown(markdown: string, fallback = "整理结果"): string {
  const match = /^#\s+(.+)$/m.exec(normalizeOrganizedMarkdown(markdown));
  if (!match) return fallback;
  const title = match[1]
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return title || fallback;
}

export function ensureTitleHeading(markdown: string, title: string): string {
  const normalized = normalizeOrganizedMarkdown(markdown);
  const cleanTitle = title.replace(/\s+/g, " ").trim() || "整理结果";
  const h1 = /^#\s+.+$/m;
  if (h1.test(normalized)) {
    return normalized.replace(h1, () => `# ${cleanTitle}`);
  }
  return `# ${cleanTitle}\n\n${normalized}`;
}

export interface OrganizedPageInput {
  markdown: string;
  title: string;
  sourcePaths: string[];
  instruction: string;
  report?: boolean;
  now?: Date;
}

/** Build the Markdown page that gets written when the user confirms saving. */
export function buildOrganizedPageContent(input: OrganizedPageInput): string {
  const now = input.now ?? new Date();
  const body = pageCitations(ensureTitleHeading(input.markdown, input.title), input.sourcePaths.length);
  if (input.report) {
    const references = input.sourcePaths.map((path, index) => {
      const link = pageWikiLink(path) ?? path.replace(/\s+/g, " ");
      return `- [${index + 1}] ${link}`;
    });
    return [
      "---", "ai-report: true", `organized-at: ${now.toISOString()}`, "---", "",
      body, "", "## 参考来源", "", ...references, "",
    ].join("\n");
  }
  const instruction = input.instruction.replace(/\s+/g, " ").trim();
  const truncated =
    instruction.length > 120 ? `${instruction.slice(0, 120)}…` : instruction;
  const sources = input.sourcePaths.length ? input.sourcePaths.map((path, i) => `[${i + 1}] ${path}`).join("、") : "未记录";
  const footer = [
    "",
    "",
    "---",
    "",
    `> 由折页 AI 整理${truncated ? ` · 要求：${truncated}` : ""} · 来源：${sources}`,
    "",
  ].join("\n");
  const frontmatter = [
    "---",
    "ai-organized: true",
    `organized-at: ${now.toISOString()}`,
    "---",
    "",
  ].join("\n");
  return `${frontmatter}${body}${footer}`;
}

const organizeExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3, 4] },
    link: { openOnClick: false, autolink: true },
  }),
  TableKit,
];
const organizeMarkdown = new MarkdownManager({ extensions: organizeExtensions });

export function mockOrganizeParagraphs(body: string): string[] {
  return organizeMarkdown.instance.lexer(body)
    .filter((block) => block.type === "paragraph")
    .map((block) => block.raw.trim());
}

export const citationPattern = /(?<!\[)\[([1-9]\d?)(?::([1-9]\d{0,4}))?\](?!\])/g;

export function parseAiMarkdown(markdown: string): JSONContent {
  return organizeMarkdown.parse(markdown) as JSONContent;
}

/** Keep the Markdown verbatim outside prose citations, including literal code and URLs. */
export function pageCitations(markdown: string, pageCount: number): string {
  if (!/\[\d+:\d+\]/.test(markdown)) return markdown;
  const parser = organizeMarkdown.instance;
  const tokens = parser.lexer(markdown);
  let cursor = 0;
  let output = "";
  parser.walkTokens(tokens, (token) => {
    if (token.type === "link" || token.type === "image") {
      // Consume links as a whole so a citation-like label stays literal.
      token.tokens = [];
    } else if (("tokens" in token && token.tokens?.length) || token.type === "list" || token.type === "table") {
      return;
    }
    const start = markdown.indexOf(token.raw, cursor);
    if (start < 0) return;
    output += markdown.slice(cursor, start);
    output += token.type === "text"
      ? token.raw.replace(citationPattern, (match, page, paragraph) =>
          paragraph && Number(page) <= pageCount ? `[${page}]` : match)
      : token.raw;
    cursor = start + token.raw.length;
  });
  return output + markdown.slice(cursor);
}

/** Render organized Markdown to a safe HTML fragment for preview / export. */
export function organizedMarkdownHtml(markdown: string): string {
  const normalized = normalizeOrganizedMarkdown(markdown);
  if (!normalized) return "";
  const json = parseAiMarkdown(normalized);
  return generateHTML(json, organizeExtensions);
}

/** Full standalone HTML document (reuses the app's print/export template). */
export function buildOrganizedStandaloneHtml(
  title: string,
  markdown: string,
  katexCss: string,
  pageCount: number,
  reportSources?: string[],
): string {
  const body = pageCitations(ensureTitleHeading(markdown, title), pageCount);
  let html = organizedMarkdownHtml(body);
  if (reportSources?.length) {
    const list = document.createElement("ol");
    for (const path of reportSources) {
      const item = document.createElement("li");
      item.textContent = path.split("/").pop() ?? "";
      list.append(item);
    }
    html += "<h2>参考来源</h2>" + list.outerHTML;
  }
  return buildExportHtml(title, html, katexCss);
}

/** Only preview text is interactive. Never interpolate model text or paths into markup. */
export function citationPreviewHtml(html: string, paths: string[]): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.includes("[") && !node.parentElement?.closest("pre,code,a,button,kbd")) {
      nodes.push(node);
    }
  }
  for (const node of nodes) {
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const match of node.data.matchAll(citationPattern)) {
      const index = Number(match[1]) - 1;
      const path = paths[index];
      if (!path) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "organize-citation";
      button.dataset.sourceIndex = String(index);
      const paragraph = match[2];
      if (paragraph) button.dataset.paragraph = paragraph;
      button.textContent = `[${match[1]}]`;
      button.title = paragraph ? `${path} · 定位引用段落` : path;
      button.setAttribute("aria-label", `核对来源 ${match[1]} · ${button.title}`);
      fragment.append(node.data.slice(offset, match.index), button);
      offset = match.index + match[0].length;
    }
    if (offset) {
      fragment.append(node.data.slice(offset));
      node.replaceWith(fragment);
    }
  }
  return template.innerHTML;
}
