export type MindMapKind =
  | "root"
  | "heading"
  | "paragraph"
  | "code"
  | "table"
  | "image"
  | "list"
  | "quote"
  | "other";

export interface MindMapNode {
  id: string;
  kind: MindMapKind;
  text: string;
  preview: string;
  level?: number;
  /** Top-level ProseMirror index, including blocks omitted from the map. */
  blockIndex?: number;
  children: MindMapNode[];
}

interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
}

function truncate(value: string, max: number): string {
  const single = value.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

function safeDecode(value: unknown): string {
  const raw = String(value ?? "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function nodeText(node: JsonNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "image") return String(node.attrs?.alt ?? "");
  return (node.content ?? []).map(nodeText).join("");
}

function hasImage(node: JsonNode): boolean {
  if (node.type === "image") return true;
  return (node.content ?? []).some(hasImage);
}

function listItems(node: JsonNode): string[] {
  return (node.content ?? [])
    .map((item) => truncate(nodeText(item), 120))
    .filter(Boolean);
}

/**
 * Build a mind-map tree from a Tiptap JSON document. Headings define sections
 * (nested by level); other top-level blocks attach to the active section.
 */
export function buildMindMapTree(json: unknown, fallbackTitle: string): MindMapNode {
  const blocks = (json as JsonNode | null)?.content ?? [];
  // Promote the title only when the other sections all belong under it.
  // Multiple H1s must remain siblings even when the first matches the filename.
  const isH1 = (block: JsonNode) => block.type === "heading" && Number(block.attrs?.level ?? 1) === 1;
  const heading = blocks.length && isH1(blocks[0]) &&
    !blocks.some((block, index) => index > 0 && isH1(block) && nodeText(block).trim())
    ? nodeText(blocks[0]).trim() : "";
  const title = heading || fallbackTitle.trim() || "未命名文档";
  const root: MindMapNode = {
    id: "root",
    kind: "root",
    text: title,
    preview: title,
    blockIndex: heading ? 0 : undefined,
    children: [],
  };
  const stack: MindMapNode[] = [];
  const parentFor = () => (stack.length > 0 ? stack[stack.length - 1] : root);

  for (let blockIndex = heading ? 1 : 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex];
    const source = { id: `mm-${blockIndex + 1}`, blockIndex };
    const type = block.type ?? "";
    if (type === "heading") {
      const level = Math.min(3, Math.max(1, Number(block.attrs?.level ?? 1)));
      const text = nodeText(block).trim();
      if (!text) continue;
      const node: MindMapNode = {
        ...source,
        kind: "heading",
        text,
        preview: text,
        level,
        children: [],
      };
      while (stack.length > 0 && (stack[stack.length - 1].level ?? 1) >= level) {
        stack.pop();
      }
      parentFor().children.push(node);
      stack.push(node);
      continue;
    }
    if (type === "paragraph") {
      const text = nodeText(block).trim();
      if (!text) continue;
      const node: MindMapNode = {
        ...source,
        kind: hasImage(block) ? "image" : "paragraph",
        text: truncate(text, 56),
        preview: text,
        children: [],
      };
      parentFor().children.push(node);
      continue;
    }
    if (type === "codeBlock") {
      const text = nodeText(block).trim();
      if (!text) continue;
      const language = String(block.attrs?.language ?? "").trim();
      const first = text.split("\n")[0] ?? "";
      parentFor().children.push({
        ...source,
        kind: "code",
        text: `${language ? `${language} · ` : ""}${truncate(first, 40)}`,
        preview: text,
        children: [],
      });
      continue;
    }
    if (type === "table") {
      const rows = (block.content ?? []).filter((row) => row.type === "tableRow");
      const cols = (rows[0]?.content ?? []).length;
      const cells = rows
        .flatMap((row) => (row.content ?? []).map((cell) => truncate(nodeText(cell), 40)))
        .filter(Boolean);
      parentFor().children.push({
        ...source,
        kind: "table",
        text: `表格 ${rows.length}×${cols}`,
        preview: cells.join(" · "),
        children: [],
      });
      continue;
    }
    if (type === "bulletList" || type === "orderedList" || type === "taskList") {
      const items = listItems(block);
      if (items.length === 0) continue;
      parentFor().children.push({
        ...source,
        kind: "list",
        text: truncate(`列表 · ${items[0]}`, 52),
        preview: items.map((item, index) => `${index + 1}. ${item}`).join("\n"),
        children: [],
      });
      continue;
    }
    if (type === "blockquote") {
      const text = nodeText(block).trim();
      if (!text) continue;
      parentFor().children.push({
        ...source,
        kind: "quote",
        text: truncate(text, 52),
        preview: text,
        children: [],
      });
      continue;
    }
    if (type === "detailsBlock") {
      const summary = String(block.attrs?.summary ?? "折叠内容");
      parentFor().children.push({
        ...source,
        kind: "other",
        text: truncate(summary, 52),
        preview: `${summary}\n\n${safeDecode(block.attrs?.content)}`,
        children: [],
      });
      continue;
    }
    if (type === "columnsBlock") {
      parentFor().children.push({
        ...source,
        kind: "other",
        text: "分栏",
        preview: `${safeDecode(block.attrs?.left)}\n\n${safeDecode(block.attrs?.right)}`,
        children: [],
      });
      continue;
    }
    if (type === "horizontalRule" || type === "tomeBlock") continue;
    const text = nodeText(block).trim();
    if (!text) continue;
    parentFor().children.push({
      ...source,
      kind: type === "image" ? "image" : "other",
      text: truncate(text, 52),
      preview: text,
      children: [],
    });
  }
  return root;
}

export function collectMindMapIds(node: MindMapNode, out: string[] = []): string[] {
  out.push(node.id);
  node.children.forEach((child) => collectMindMapIds(child, out));
  return out;
}
