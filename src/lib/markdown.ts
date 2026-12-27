// Use an exact path, including the extension, so names shared by different
// folders never create a link to the wrong note. Wiki syntax has no escaping.
export function pageWikiLink(path: string) {
  return /[\[\]#|\x60\\\p{Cc}]/u.test(path) || path.trim() !== path ? null : "[[" + path + "]]";
}

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;

export interface SplitMarkdown {
  frontmatter: string;
  body: string;
}

/** Keep YAML frontmatter untouched; Tiptap only edits the Markdown body. */
export function splitFrontmatter(markdown: string): SplitMarkdown {
  const match = markdown.match(FRONTMATTER_RE);
  if (!match) return { frontmatter: "", body: markdown };
  const fm = match[0].endsWith("\n") ? match[0] : `${match[0]}\n`;
  return { frontmatter: fm, body: markdown.slice(match[0].length) };
}

export function joinFrontmatter(frontmatter: string, body: string): string {
  if (!frontmatter) return body;
  return `${frontmatter}${body}`;
}

/** Read simple `key: value` pairs from a frontmatter block. */
export function parseFrontmatter(frontmatter: string): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!frontmatter) return fields;
  const lines = frontmatter.replace(/\r\n/g, "\n").split("\n");
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === "---") break;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[match[1]] = value;
  }
  return fields;
}

/**
 * Set or remove top-level frontmatter fields while leaving unknown fields,
 * ordering, and the document body untouched. A `null` value removes a field.
 */
export function updateFrontmatter(
  markdown: string,
  updates: Record<string, string | null>,
): string {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const lines = frontmatter
    ? frontmatter.replace(/\r\n/g, "\n").split("\n").slice(1, -2)
    : [];
  // The slice above can keep a trailing empty line depending on ending.
  const inner = lines.filter((line, index) => !(line === "---" && index === lines.length - 1));
  for (const [key, rawValue] of Object.entries(updates)) {
    const clean = rawValue == null ? null : rawValue.replace(/\s*\n\s*/g, " ").trim();
    const value = clean ? clean : null;
    const pattern = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`);
    const existingIndex = inner.findIndex((line) => pattern.test(line));
    if (value == null) {
      if (existingIndex >= 0) inner.splice(existingIndex, 1);
    } else if (existingIndex >= 0) {
      inner[existingIndex] = `${key}: ${value}`;
    } else {
      inner.push(`${key}: ${value}`);
    }
  }
  if (inner.length === 0) return body;
  return `---\n${inner.join("\n")}\n---\n${body}`;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function encodeMarkdownAttribute(value: string): string {
  return escapeHtmlAttribute(encodeURIComponent(value));
}

function transformMarkdownSegment(segment: string): string {
  const codeSpans: string[] = [];
  let working = segment.replace(/(`+)([\s\S]*?)\1/g, (match) => {
    const token = `\uE000CODE${codeSpans.length}\uE001`;
    codeSpans.push(match);
    return token;
  });
  working = working
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (/^<div data-(columns-block|details-block|card-embed)\b/.test(trimmed)) return line;
      const card = /^\[([^\]]+)\]\((卡片\/[^)\s]+?\.md)(\?pair=1)?\)$/.exec(trimmed);
      if (card) {
        return `<div data-card-embed data-href="${encodeMarkdownAttribute(card[2])}" data-title="${encodeMarkdownAttribute(card[1])}"${card[3] ? ' data-pair="1"' : ""}></div>`;
      }
      const definition = /^\[\^([^\]\s]+)\]:\s*(.*)$/.exec(line);
      if (!definition) return line;
      return `<div data-footnote-def data-label="${escapeHtmlAttribute(definition[1])}" data-content="${encodeMarkdownAttribute(definition[2].trim())}"></div>`;
    })
    .join("\n");
  working = working.replace(/(?<!\\)\$\$([\s\S]+?)\$\$/g, (_match, latex: string) => {
    return `\n\n<div data-math-block data-latex="${encodeMarkdownAttribute(latex.trim())}"></div>\n\n`;
  });
  working = working.replace(
    /(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g,
    (_match, latex: string) =>
      `<span data-math-inline data-latex="${encodeMarkdownAttribute(latex.trim())}"></span>`,
  );
  working = working.replace(
    /(?<!\\)\[\^([^\]\s]+)\]/g,
    (_match, label: string) =>
      `<sup data-footnote-ref data-label="${escapeHtmlAttribute(label)}"></sup>`,
  );
  return working.replace(
    /\uE000CODE(\d+)\uE001/g,
    (_match, index: string) => codeSpans[Number(index)] ?? "",
  );
}

function countDivDelta(text: string): number {
  return (text.match(/<div\b/gi)?.length ?? 0) - (text.match(/<\/div>/gi)?.length ?? 0);
}

function countDetailsDelta(text: string): number {
  return (
    (text.match(/<details\b/gi)?.length ?? 0) -
    (text.match(/<\/details>/gi)?.length ?? 0)
  );
}

function parseColumnsBlockHtml(html: string): string | null {
  const outer =
    /^\s*<div\b[^>]*class=["'][^"']*\btome-columns\b[^"']*["'][^>]*>/i.exec(html);
  if (!outer) return null;
  let inner = html.slice(outer[0].length);
  const trailing = /<\/div>\s*$/i.exec(inner);
  if (!trailing) return null;
  inner = inner.slice(0, trailing.index);
  const columns: string[] = [];
  let index = 0;
  while (index < inner.length) {
    const rest = inner.slice(index);
    const open =
      /<div\b[^>]*class=["'][^"']*\btome-column\b[^"']*["'][^>]*>/i.exec(rest);
    if (!open) break;
    const contentStart = index + open.index + open[0].length;
    let depth = 1;
    let contentEnd = -1;
    let after = inner.length;
    const tagRe = /<\/?div\b[^>]*>/gi;
    tagRe.lastIndex = contentStart;
    let match: RegExpExecArray | null;
    while ((match = tagRe.exec(inner))) {
      if (match[0].startsWith("</")) {
        depth -= 1;
        if (depth === 0) {
          contentEnd = match.index;
          after = tagRe.lastIndex;
          break;
        }
      } else {
        depth += 1;
      }
    }
    if (contentEnd < 0) return null;
    columns.push(inner.slice(contentStart, contentEnd).trim());
    index = after;
  }
  if (columns.length !== 2) return null;
  return `<div data-columns-block data-left="${encodeMarkdownAttribute(columns[0])}" data-right="${encodeMarkdownAttribute(columns[1])}"></div>`;
}

function parseDetailsBlockHtml(html: string): string | null {
  const open = /^\s*<details(?:\s[^>]*)?>/i.exec(html);
  if (!open) return null;
  let inner = html.slice(open[0].length);
  const close = /<\/details>\s*$/i.exec(inner);
  if (!close) return null;
  inner = inner.slice(0, close.index);
  const summaryMatch = /<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i.exec(inner);
  const summaryRaw = summaryMatch ? summaryMatch[1].trim() : "折叠内容";
  const summary = summaryRaw.replace(/<[^>]+>/g, "").trim() || "折叠内容";
  const content = summaryMatch
    ? inner.slice(summaryMatch.index + summaryMatch[0].length).trim()
    : inner.trim();
  return `<div data-details-block data-summary="${encodeMarkdownAttribute(summary)}" data-content="${encodeMarkdownAttribute(content)}"></div>`;
}

function extractMarkdownHtmlBlocks(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const char = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = char;
      } else if (char === fenceChar) {
        inFence = false;
      }
      out.push(line);
      continue;
    }
    if (!inFence) {
      const trimmed = line.trim();
      const startsColumns =
        /^<div\b[^>]*class=["'][^"']*\btome-columns\b[^"']*["'][^>]*>/i.test(trimmed);
      const startsDetails = /^<details(?:\s[^>]*)?>/i.test(trimmed);
      if (startsColumns || startsDetails) {
        const blockLines = [line];
        let depth = startsColumns ? countDivDelta(line) : countDetailsDelta(line);
        let cursor = index + 1;
        while (cursor < lines.length && depth > 0) {
          const next = lines[cursor];
          blockLines.push(next);
          depth += startsColumns ? countDivDelta(next) : countDetailsDelta(next);
          cursor += 1;
        }
        if (depth <= 0) {
          const html = blockLines.join("\n");
          const placeholder = startsColumns
            ? parseColumnsBlockHtml(html)
            : parseDetailsBlockHtml(html);
          if (placeholder) {
            out.push("", placeholder, "");
            index = cursor - 1;
            continue;
          }
        }
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

/**
 * Convert math (`$...$`, `$$...$$`) and footnote syntax into HTML placeholder
 * elements understood by the editor's node parse rules. Fenced code blocks,
 * inline code and escaped markers are left untouched.
 */
export function prepareMarkdownForEditor(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = extractMarkdownHtmlBlocks(normalized).split("\n");
  const out: string[] = [];
  let buffer: string[] = [];
  let inFence = false;
  let fenceChar = "";
  const flush = () => {
    if (buffer.length === 0) return;
    out.push(transformMarkdownSegment(buffer.join("\n")));
    buffer = [];
  };
  for (const line of lines) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const char = fence[1][0];
      if (!inFence) {
        flush();
        inFence = true;
        fenceChar = char;
        out.push(line);
      } else if (char === fenceChar) {
        out.push(line);
        inFence = false;
      } else {
        out.push(line);
      }
      continue;
    }
    if (inFence) out.push(line);
    else buffer.push(line);
  }
  flush();
  return out.join("\n");
}

export function countWords(text: string): { cjk: number; words: number; total: number } {
  let cjk = 0;
  let words = 0;
  let inWord = false;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const isCjk =
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x20000 && cp <= 0x2a6df) ||
      (cp >= 0x2a700 && cp <= 0x2ebef) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af);
    if (isCjk) {
      cjk += 1;
      inWord = false;
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      if (!inWord) {
        words += 1;
        inWord = true;
      }
    } else {
      inWord = false;
    }
  }
  return { cjk, words, total: cjk + words };
}

export function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

export function displayName(path: string): string {
  return basename(path).replace(/\.(md|markdown)$/i, "");
}
