import { linkParagraph } from "./webEmbed";
import { Extension, Mark, mergeAttributes, type Editor, type JSONContent } from "@tiptap/core";
import { Highlight } from "@tiptap/extension-highlight";
import { isAnnotationStyle } from "./annotations";

// Only consume a closing delimiter at the current inline level. In particular,
// an attribute's "=" isn't a highlight delimiter and code spans are opaque.
function closingIndex(src: string, from: number, close: "==" | "</span>") {
  const parts = /\\[\s\S]|`+|\]\((?:\\.|[^\\()\n]|\([^()\n]*\))*\)|<\/?span\b[^>]*>|==/gi;
  parts.lastIndex = from;
  let depth = 0;
  for (let token = parts.exec(src); token; token = parts.exec(src)) {
    const part = token[0].toLowerCase();
    if (part.startsWith("`")) {
      const runs = /`+/g;
      runs.lastIndex = parts.lastIndex;
      for (let end = runs.exec(src); end; end = runs.exec(src)) {
        if (end[0] === part) {
          parts.lastIndex = runs.lastIndex;
          break;
        }
      }
    } else if (part.startsWith("<span")) {
      depth++;
    } else if (part === "</span>" && depth > 0) {
      depth--;
    } else if (part === close && depth === 0) {
      return token.index;
    }
  }
  return -1;
}

const MarkdownHighlight = Highlight.extend({
  markdownTokenizer: {
    name: "highlight",
    level: "inline",
    start: "==",
    tokenize(src, _, lexer) {
      if (!/^==[^=\s]/.test(src)) return;
      const end = closingIndex(src, 2, "==");
      if (end <= 2 || /\s/.test(src[end - 1])) return;
      const text = src.slice(2, end);
      return { type: "highlight", raw: src.slice(0, end + 2), text, tokens: lexer.inlineTokens(text) };
    },
  },
});

// Tiptap escapes stars and tildes in text but not literal highlight delimiters.
// Protect only text, before rendering adds its own == pairs. A unique placeholder
// avoids double-escaping backslashes and never touches URLs, code or metadata.
export function serializeMarkdown(editor: Pick<Editor, "getJSON" | "markdown">): string {
  const doc = editor.getJSON();
  let placeholder = "";
  const wikiLinks: string[] = [];
  let wikiPrefix = "";
  function protect(node: JSONContent) {
    // Use the ordinary link writer even after dragging an embed into another block.
    if (node.type === "webEmbed" && node.attrs) {
      const { href, label, title } = node.attrs;
      delete node.attrs;
      Object.assign(node, linkParagraph(href, label, title));
    }
    if (node.type === "codeBlock" || node.marks?.some(m => m.type === "code")) return;
    // Escaped brackets break the disk indexer's [[page]] lookup.
    if (node.type === "text" && node.text?.includes("[[") && !node.marks?.some(m => m.type === "link")) {
      if (!wikiPrefix) {
        const source = JSON.stringify(doc);
        wikiPrefix = "\uE000WIKI";
        while (source.includes(wikiPrefix)) wikiPrefix += "_";
      }
      node.text = node.text.replace(/\[\[[^\[\]\n]+\]\]/g,
        link => wikiPrefix + (wikiLinks.push(link) - 1) + "\uE001");
    }
    if (node.type === "text" && node.text?.includes("=")) {
      const highlighted = node.marks?.some(m => m.type === "highlight");
      // Keep ordinary comparisons such as "a == b" readable in source mode.
      const delimiters = highlighted ? /={2,}|^=|=$/g : /={2,}(?=[^=\s])/g;
      if (!delimiters.test(node.text)) return;
      if (!placeholder) {
        const source = JSON.stringify(doc);
        placeholder = "\uE000EQ\uE001";
        while (source.includes(placeholder)) placeholder += "\uE001";
      }
      node.text = node.text.replace(delimiters, run => placeholder.repeat(run.length));
    }
    node.content?.forEach(protect);
  }
  protect(doc);
  if (!editor.markdown) throw new Error("Markdown manager unavailable");
  let result = editor.markdown.serialize(doc);
  if (wikiLinks.length) {
    result = result.replace(new RegExp(wikiPrefix + "(\\d+)\uE001", "g"), (_, i) => wikiLinks[Number(i)]);
  }
  return placeholder ? result.replaceAll(placeholder, "\\=") : result;
}

function decodeNote(raw = "") {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const Annotation = Mark.create({
  name: "tomeAnnotation",
  inclusive: false,
  // Parse only the format we write. Generic HTML parsing loses nested Markdown.
  markdownTokenizer: {
    name: "tomeAnnotation",
    level: "inline",
    start: "<span data-annotation-style=",
    tokenize(src, _, lexer) {
      const open = /^<span data-annotation-style="([a-z]+)"(?: data-annotation-note="([^"]*)")?>/.exec(src);
      if (!open || !isAnnotationStyle(open[1])) return;
      const end = closingIndex(src, open[0].length, "</span>");
      if (end <= open[0].length) return;
      const text = src.slice(open[0].length, end);
      return {
        type: "tomeAnnotation",
        raw: src.slice(0, end + "</span>".length),
        style: open[1],
        note: decodeNote(open[2]),
        tokens: lexer.inlineTokens(text),
      };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.applyMark(this.name, helpers.parseInline(token.tokens ?? []), {
      style: token.style, note: token.note,
    });
  },
  addAttributes() {
    return {
      style: {
        default: "yellow",
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-annotation-style") || "yellow",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-annotation-style": String(attributes.style ?? "yellow"),
        }),
      },
      note: {
        default: "",
        parseHTML: element => decodeNote(element.getAttribute("data-annotation-note") ?? ""),
        renderHTML: (attributes: Record<string, unknown>) => {
          const note = String(attributes.note ?? "");
          return note
            ? {
                "data-annotation-note": encodeURIComponent(note),
                title: note,
              }
            : {};
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-annotation-style]" }];
  },
  renderHTML({ HTMLAttributes }) {
    const style = String(HTMLAttributes["data-annotation-style"] ?? "yellow");
    const rawNote = HTMLAttributes["data-annotation-note"];
    const noteText = decodeNote(rawNote);
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: `tome-annotation annotation-${style}`,
        ...(noteText ? { "data-annotation-note-text": noteText } : {}),
      }),
      0,
    ];
  },
  renderMarkdown(node, helpers) {
    const style = String(node.attrs?.style ?? "yellow");
    const note = String(node.attrs?.note ?? "");
    const content = helpers.renderChildren(node.content ?? []);
    return `<span data-annotation-style="${style}"${
      note ? ` data-annotation-note="${encodeURIComponent(note)}"` : ""
    }>${content}</span>`;
  },
});

// CommonMark won't close emphasis after punctuation immediately before a CJK
// character. Handle that narrow case without redefining ordinary emphasis.
const InlineEmphasis = Extension.create({
  name: "inlineEmphasis",
  markdownTokenizer: {
    name: "inlineEmphasis",
    level: "inline",
    start: src => src.search(/\*|~~/),
    tokenize(src, tokens, lexer) {
      // Both ends share bold + italic. The inner delimiter identifies which
      // mark was removed in the middle, e.g. ***甲*乙*丙*** is bold throughout.
      const split = /^\*{3}([^*`\\\n]+)(\*{1,2})([^*`\\\n]+)\2([^*`\\\n]+)\*{3}(?!\*)/.exec(src);
      if (split && split.slice(1).every(part => part.trim() === part)) {
        const delimiter = split[2] === "*" ? "**" : "*";
        const text = split[0].slice(delimiter.length, -delimiter.length);
        return { type: "inlineEmphasis", raw: split[0], delimiter, tokens: lexer.inlineTokens(text) };
      }
      const match = /^(\*{1,3}|~~)(?!\s)((?:\\.|[^*~`\\\n])+?)\1/.exec(src);
      if (!match) return;
      const [raw, delimiter, text] = match;
      if (/\s$/.test(text)) return;
      const previous = tokens.at(-1)?.raw ?? "";
      const next = src[raw.length] ?? "";
      const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
      if (!(cjk.test(previous.slice(-1)) && /^\p{P}/u.test(text)) &&
          !(cjk.test(next) && /\p{P}$/u.test(text))) return;
      return { type: "inlineEmphasis", raw, delimiter, tokens: lexer.inlineTokens(text) };
    },
  },
  parseMarkdown(token, helpers) {
    if (token.delimiter === "***") {
      const inner = helpers.parseInline(token.tokens ?? []);
      return helpers.applyMark("bold", inner.map(node => ({
        ...node, marks: [...(node.marks ?? []), { type: "italic" }],
      })));
    }
    const type = token.delimiter === "**" ? "bold" : token.delimiter === "*" ? "italic" : "strike";
    return helpers.applyMark(type, helpers.parseInline(token.tokens ?? []));
  },
});

export const inlineMarks = [MarkdownHighlight, Annotation, InlineEmphasis];
