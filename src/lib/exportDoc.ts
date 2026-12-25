import { webTarget } from "./webEmbed";

export type ExportBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string; style?: string }
  | { type: "quote"; text: string }
  | { type: "code"; language?: string; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; rows: string[][] }
  | { type: "image"; dataUrl: string; alt?: string; width?: number; height?: number }
  | { type: "divider" };

export interface ExportDocModel {
  title: string;
  blocks: ExportBlock[];
}

export interface ResolvedExportImage {
  dataUrl: string;
  width: number;
  height: number;
}

interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
}

export function nodeText(node: JsonNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "image") return String(node.attrs?.alt ?? "");
  const childText = (node.content ?? []).map(nodeText).join("");
  return childText;
}

function collectImages(node: JsonNode, out: JsonNode[]): void {
  if (node.type === "image") out.push(node);
  (node.content ?? []).forEach((child) => collectImages(child, out));
}

/** Convert a Tiptap JSON document into the normalized export document model. */
export async function buildExportBlocks(
  json: unknown,
  resolveImage: (src: string) => Promise<ResolvedExportImage | null>,
): Promise<ExportBlock[]> {
  const doc = (json ?? {}) as JsonNode;
  const blocks: ExportBlock[] = [];
  for (const node of doc.content ?? []) {
    const type = node.type ?? "";
    if (type === "heading") {
      const text = nodeText(node).trim();
      if (text) blocks.push({ type: "heading", level: Math.min(3, Math.max(1, Number(node.attrs?.level ?? 1))), text });
    } else if (type === "paragraph") {
      const images: JsonNode[] = [];
      collectImages(node, images);
      const text = (node.content ?? [])
        .map((child) => (child.type === "image" ? "" : nodeText(child)))
        .join("")
        .trim();
      if (text) blocks.push({ type: "paragraph", text });
      for (const image of images) {
        const src = String(image.attrs?.src ?? "");
        if (!src) continue;
        const resolved = await resolveImage(src);
        if (resolved) {
          blocks.push({
            type: "image",
            dataUrl: resolved.dataUrl,
            alt: String(image.attrs?.alt ?? ""),
            width: resolved.width,
            height: resolved.height,
          });
        }
      }
    } else if (type === "blockquote") {
      const text = nodeText(node).trim();
      if (!text) continue;
      if (node.attrs?.alert || node.attrs?.callout || /^\[!/.test(text)) {
        blocks.push({ type: "paragraph", text: text.replace(/^\[![A-Z]+\]\s*/i, ""), style: "callout" });
      } else {
        blocks.push({ type: "quote", text });
      }
    } else if (type === "codeBlock") {
      blocks.push({
        type: "code",
        language: String(node.attrs?.language ?? "") || undefined,
        text: nodeText(node),
      });
    } else if (type === "bulletList" || type === "orderedList" || type === "taskList") {
      const items = (node.content ?? [])
        .map((item) => nodeText(item).trim().replace(/\s+/g, " "))
        .filter(Boolean);
      if (items.length) blocks.push({ type: "list", ordered: type === "orderedList", items });
    } else if (type === "table") {
      const rows = (node.content ?? [])
        .filter((row) => row.type === "tableRow")
        .map((row) => (row.content ?? []).map((cell) => nodeText(cell).trim()));
      if (rows.length) blocks.push({ type: "table", rows });
    } else if (type === "horizontalRule") {
      blocks.push({ type: "divider" });
    } else if (type === "image") {
      const src = String(node.attrs?.src ?? "");
      if (!src) continue;
      const resolved = await resolveImage(src);
      if (resolved) {
        blocks.push({
          type: "image",
          dataUrl: resolved.dataUrl,
          alt: String(node.attrs?.alt ?? ""),
          width: resolved.width,
          height: resolved.height,
        });
      }
    } else if (type === "webEmbed") {
      // Embedded pages cannot survive DOCX export; keep a readable link instead.
      const target = webTarget(node.attrs?.href);
      if (!target) continue;
      const label = String(node.attrs?.label ?? "").trim();
      blocks.push({
        type: "paragraph",
        text: label && label !== target.href ? `${label}\n${target.href}` : target.href,
      });
    } else if (type === "detailsBlock") {
      const summary = String(node.attrs?.summary ?? "折叠内容");
      const inner = String(node.attrs?.content ?? "");
      blocks.push({ type: "paragraph", text: `${summary}\n${inner}`, style: "callout" });
    } else if (type === "columnsBlock") {
      const left = String(node.attrs?.left ?? "");
      const right = String(node.attrs?.right ?? "");
      blocks.push({ type: "paragraph", text: `${left}\n${right}` });
    } else {
      const text = nodeText(node).trim();
      if (text) blocks.push({ type: "paragraph", text });
    }
  }
  return blocks;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const EXPORT_PRINT_CSS = `
@page { size: A4; margin: 18mm 16mm 20mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; background: #fff; color: #24211b; font-family: "New York", "Songti SC", Georgia, "PingFang SC", serif; font-size: 15px; line-height: 1.7; }
.tome-export { max-width: 780px; margin: 0 auto; padding: 32px 24px 60px; }
.tome-export h1 { font-size: 28px; margin: 0 0 18px; }
.tome-export h2 { font-size: 21px; margin: 26px 0 10px; }
.tome-export h3 { font-size: 17px; margin: 20px 0 8px; }
.tome-export p { margin: 0 0 12px; }
.tome-export a { color: #a8552f; text-decoration: underline; }
.tome-export blockquote { margin: 12px 0; padding: 8px 14px; border-left: 3px solid #cb743c; background: #f8f4ec; }
.tome-export pre { background: #f6f3ec; border: 1px solid #e5decf; border-radius: 8px; padding: 12px 14px; overflow-x: auto; font-family: Menlo, Consolas, monospace; font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.tome-export code { font-family: Menlo, Consolas, monospace; font-size: 0.9em; background: rgba(40,36,25,0.06); padding: 1px 4px; border-radius: 4px; }
.tome-export pre code { background: transparent; padding: 0; }
.tome-export table { border-collapse: collapse; width: 100%; margin: 12px 0; font-size: 13.5px; }
.tome-export th, .tome-export td { border: 1px solid #d8cfbf; padding: 6px 9px; text-align: left; vertical-align: top; }
.tome-export th { background: #f4efe4; }
.tome-export img { max-width: 100%; height: auto; border-radius: 6px; }
.tome-export figure { margin: 12px 0; }
.tome-export figcaption { font-size: 12px; color: #7a7468; text-align: center; }
.tome-export hr { border: 0; border-top: 1px solid #d8cfbf; margin: 18px 0; }
.tome-export .tome-callout { border: 1px solid #e8d6ae; background: #fff8e8; border-radius: 8px; padding: 10px 14px; margin: 12px 0; }
.tome-export .tome-highlight, .tome-export mark { background: #fff0a8; padding: 0 2px; border-radius: 2px; }
.tome-export .tome-math { display: inline-block; }
.tome-export .tome-image-node { display: block; }
@media print {
  body { font-size: 11pt; }
  .tome-export { max-width: none; padding: 0; margin: 0; }
  .tome-export pre, .tome-export table, .tome-export img, .tome-export .tome-callout { break-inside: avoid; }
  .tome-export h1, .tome-export h2, .tome-export h3 { break-after: avoid; }
}
`;

export function buildExportHtml(title: string, contentHtml: string, katexCss: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${katexCss}\n${EXPORT_PRINT_CSS}</style>
</head>
<body>
<article class="tome-export">
${contentHtml}
</article>
</body>
</html>
`;
}
