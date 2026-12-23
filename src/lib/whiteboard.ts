export interface WhiteboardElement {
  id: string;
  type: "rectangle" | "ellipse" | "diamond" | "text" | "arrow" | "line";
  x: number;
  y: number;
  width: number;
  height: number;
  strokeColor?: string;
  backgroundColor?: string;
  strokeWidth?: number;
  opacity?: number;
  angle?: number;
  text?: string;
  fontSize?: number;
  points?: number[][];
}

export interface WhiteboardScene {
  type: "excalidraw";
  version: number;
  elements: WhiteboardElement[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
}

export interface WhiteboardData {
  src: string;
  spacePath: string;
  scene: WhiteboardScene;
  svg: string;
}

export function emptyWhiteboardScene(): WhiteboardScene {
  return {
    type: "excalidraw",
    version: 2,
    elements: [],
    appState: { viewBackgroundColor: "#ffffff", gridSize: 20 },
    files: {},
  };
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Browser-side SVG renderer mirroring Rust `whiteboard::render_whiteboard_svg`. */
export function renderWhiteboardSvg(scene: WhiteboardScene): string {
  const elements = scene.elements ?? [];
  let minX = 0;
  let minY = 0;
  let maxX = 800;
  let maxY = 600;
  let first = true;
  for (const element of elements) {
    let width = element.width ?? 0;
    let height = element.height ?? 0;
    if ((element.type === "arrow" || element.type === "line") && element.points?.length) {
      const xs = element.points.map((point) => point[0] ?? 0);
      const ys = element.points.map((point) => point[1] ?? 0);
      width = Math.max(width, Math.max(...xs) - Math.min(...xs));
      height = Math.max(height, Math.max(...ys) - Math.min(...ys));
    }
    if (element.type === "text" && width <= 0) {
      width = (element.text ?? "").length * (element.fontSize ?? 20) * 0.62;
    }
    const x = element.x ?? 0;
    const y = element.y ?? 0;
    if (first) {
      minX = x;
      minY = y;
      maxX = x + width;
      maxY = y + height;
      first = false;
    } else {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + width);
      maxY = Math.max(maxY, y + height);
    }
  }
  minX -= 40;
  minY -= 40;
  maxX += 40;
  maxY += 40;
  const width = Math.max(200, maxX - minX);
  const height = Math.max(120, maxY - minY);
  const parts: string[] = [];
  for (const element of elements) {
    const x = element.x ?? 0;
    const y = element.y ?? 0;
    const w = Math.max(1, element.width ?? 1);
    const h = Math.max(1, element.height ?? 1);
    const stroke = xmlEscape(element.strokeColor ?? "#1e1e1e");
    const fill = !element.backgroundColor || ["transparent", "none"].includes(element.backgroundColor)
      ? "none"
      : xmlEscape(element.backgroundColor);
    const strokeWidth = element.strokeWidth ?? 2;
    const opacity = element.opacity ?? 1;
    if (element.type === "rectangle") {
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" opacity="${opacity}"/>`);
    } else if (element.type === "ellipse") {
      parts.push(`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" opacity="${opacity}"/>`);
    } else if (element.type === "diamond") {
      parts.push(`<polygon points="${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" opacity="${opacity}"/>`);
    } else if (element.type === "text") {
      const size = element.fontSize ?? 20;
      parts.push(`<text x="${x}" y="${y + size * 0.86}" fill="${stroke}" font-size="${size}" font-family="-apple-system, 'PingFang SC', sans-serif" opacity="${opacity}">${xmlEscape(element.text ?? "")}</text>`);
    } else if (element.type === "arrow" || element.type === "line") {
      const points = element.points?.length ? element.points : [[0, 0], [w, h]];
      const attr = points.map((point) => `${point[0] ?? 0},${point[1] ?? 0}`).join(" ");
      parts.push(`<polyline points="${attr}" transform="translate(${x} ${y})" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"${element.type === "arrow" ? ' marker-end="url(#tome-arrow)"' : ""}/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${width} ${height}" width="${Math.round(width)}" height="${Math.round(height)}" data-tome-whiteboard="1">\n<metadata id="tome-excalidraw-scene">${xmlEscape(JSON.stringify(scene))}</metadata>\n<defs><marker id="tome-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke"/></marker></defs>\n${parts.join("\n")}\n</svg>\n`;
}

export function parseWhiteboardSvg(svg: string): WhiteboardScene {
  const match = /<metadata[^>]*id="tome-excalidraw-scene"[^>]*>([\s\S]*?)<\/metadata>/.exec(svg);
  if (!match) throw new Error("SVG 缺少 tome-excalidraw-scene 元数据");
  const decoded = match[1]
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
  const parsed = JSON.parse(decoded) as WhiteboardScene;
  if (parsed?.type !== "excalidraw" || !Array.isArray(parsed.elements)) {
    throw new Error("白板场景格式无效");
  }
  return parsed;
}

/** Resolve a page-relative asset src to a Space-relative path. */
export function resolveAssetSpacePath(pagePath: string, src: string): string {
  const base = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/")) : "";
  const parts = `${base}/${src}`.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

interface MermaidNode {
  id: string;
  label: string;
  shape: "rectangle" | "ellipse" | "diamond";
}

function parseNodeToken(token: string): { id: string; label?: string; shape: MermaidNode["shape"] } | null {
  const cleaned = token.trim().replace(/^\|[^|]*\|\s*/, "");
  const match = /^([A-Za-z0-9_\u4e00-\u9fff]+)\s*(\(\(.*?\)\)|\[.*?\]|\(.*?\)|\{.*?\})?$/.exec(cleaned);
  if (!match) return null;
  const id = match[1];
  const raw = match[2];
  let shape: MermaidNode["shape"] = "rectangle";
  let label = id;
  if (raw) {
    if (raw.startsWith("((")) {
      shape = "ellipse";
      label = raw.slice(2, -2).replace(/^"|"$/g, "");
    } else if (raw.startsWith("{")) {
      shape = "diamond";
      label = raw.slice(1, -1).replace(/^"|"$/g, "");
    } else if (raw.startsWith("[")) {
      // rectangle
      label = raw.slice(1, -1).replace(/^"|"$/g, "");
    } else {
      // (rounded) / ([stadium]) -> rectangle
      label = raw.replace(/^\(+/, "").replace(/\)+$/, "").replace(/^\[|\]$/g, "").replace(/^"|"$/g, "");
    }
  }
  return { id, label: label || id, shape };
}

function parseFlowchart(lines: string[]): WhiteboardElement[] {
  const header = lines[0] ?? "";
  const direction = /\b(LR|RL)\b/i.test(header) ? "LR" : "TD";
  const nodes = new Map<string, MermaidNode>();
  const edges: Array<{ from: string; to: string; label?: string }> = [];
  const ensure = (parsed: { id: string; label?: string; shape: MermaidNode["shape"] }) => {
    const existing = nodes.get(parsed.id);
    if (existing) {
      if (parsed.label && parsed.label !== parsed.id && parsed.label !== existing.label) existing.label = parsed.label;
      return existing;
    }
    const node: MermaidNode = { id: parsed.id, label: parsed.label ?? parsed.id, shape: parsed.shape };
    nodes.set(parsed.id, node);
    return node;
  };
  const statements = lines
    .slice(1)
    .join("\n")
    .split(/[;\n]/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const statement of statements) {
    if (/^(subgraph|end|classDef|class |style |click |linkStyle|%%|direction\s)/i.test(statement)) continue;
    if (/-->|---|-.->|==>/.test(statement)) {
      const parts = statement.split(/\s*(-->|---|-\.->|==>)\s*/);
      let index = 0;
      let previous: string | null = null;
      let pendingLabel: string | undefined;
      while (index < parts.length) {
        const part = parts[index].trim();
        if (["-->", "---", "-.->", "==>"].includes(part)) {
          index += 1;
          continue;
        }
        let labelPrefix: string | undefined;
        const labelMatch = /^\|([^|]*)\|\s*(.*)$/.exec(part);
        let nodePart = part;
        if (labelMatch) {
          labelPrefix = labelMatch[1].trim();
          nodePart = labelMatch[2];
        }
        const parsed = parseNodeToken(nodePart);
        if (parsed) {
          ensure(parsed);
          if (previous) {
            edges.push({ from: previous, to: parsed.id, label: labelPrefix ?? pendingLabel });
          }
          previous = parsed.id;
          pendingLabel = undefined;
        }
        index += 1;
      }
    } else {
      for (const token of statement.split(/\s+/)) {
        const parsed = parseNodeToken(token);
        if (parsed) ensure(parsed);
      }
    }
  }
  if (nodes.size === 0) return [];
  const ids = Array.from(nodes.keys());
  const level = new Map<string, number>();
  for (const id of ids) level.set(id, 0);
  const incoming = new Map<string, number>();
  for (const id of ids) incoming.set(id, 0);
  for (const edge of edges) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  const queue = ids.filter((id) => (incoming.get(id) ?? 0) === 0);
  for (const id of queue) level.set(id, 0);
  let guard = 0;
  while (queue.length > 0 && guard < ids.length * 4) {
    guard += 1;
    const current = queue.shift()!;
    for (const edge of edges.filter((item) => item.from === current)) {
      level.set(edge.to, Math.max(level.get(edge.to) ?? 0, (level.get(current) ?? 0) + 1));
      const nextIncoming = (incoming.get(edge.to) ?? 0) - 1;
      incoming.set(edge.to, nextIncoming);
      if (nextIncoming === 0) queue.push(edge.to);
    }
  }
  const byLevel = new Map<number, string[]>();
  for (const id of ids) {
    const levelValue = level.get(id) ?? 0;
    if (!byLevel.has(levelValue)) byLevel.set(levelValue, []);
    byLevel.get(levelValue)!.push(id);
  }
  const nodeWidth = 150;
  const nodeHeight = 64;
  const positions = new Map<string, { x: number; y: number }>();
  for (const [levelValue, levelIds] of byLevel) {
    levelIds.forEach((id, rowIndex) => {
      const x = direction === "LR" ? 80 + levelValue * 230 : 80 + rowIndex * 210;
      const y = direction === "LR" ? 80 + rowIndex * 130 : 60 + levelValue * 145;
      positions.set(id, { x, y });
    });
  }
  let seq = 0;
  const nextId = () => `el-${++seq}`;
  const elements: WhiteboardElement[] = [];
  for (const [id, node] of nodes) {
    const position = positions.get(id)!;
    elements.push({
      id: nextId(),
      type: node.shape,
      x: position.x,
      y: position.y,
      width: nodeWidth,
      height: nodeHeight,
      strokeColor: "#1e1e1e",
      backgroundColor: node.shape === "diamond" ? "#fff3bf" : "#e7f5ff",
      strokeWidth: 2,
    });
    elements.push({
      id: nextId(),
      type: "text",
      x: position.x + 12,
      y: position.y + 20,
      width: nodeWidth - 24,
      height: 24,
      text: node.label,
      fontSize: 16,
      strokeColor: "#1e1e1e",
    });
  }
  for (const edge of edges) {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (!from || !to) continue;
    const fromCenter = { x: from.x + nodeWidth / 2, y: from.y + nodeHeight / 2 };
    const toCenter = { x: to.x + nodeWidth / 2, y: to.y + nodeHeight / 2 };
    let startX = fromCenter.x;
    let startY = fromCenter.y;
    let endX = toCenter.x;
    let endY = toCenter.y;
    if (Math.abs(toCenter.x - fromCenter.x) >= Math.abs(toCenter.y - fromCenter.y)) {
      startX = toCenter.x >= fromCenter.x ? from.x + nodeWidth : from.x;
      startY = fromCenter.y;
      endX = toCenter.x >= fromCenter.x ? to.x : to.x + nodeWidth;
      endY = toCenter.y;
    } else {
      startX = fromCenter.x;
      startY = toCenter.y >= fromCenter.y ? from.y + nodeHeight : from.y;
      endX = toCenter.x;
      endY = toCenter.y >= fromCenter.y ? to.y : to.y + nodeHeight;
    }
    const dx = endX - startX;
    const dy = endY - startY;
    elements.push({
      id: nextId(),
      type: "arrow",
      x: startX,
      y: startY,
      width: dx,
      height: dy,
      points: [[0, 0], [dx, dy]],
      strokeColor: "#1e1e1e",
      strokeWidth: 2,
    });
    if (edge.label) {
      elements.push({
        id: nextId(),
        type: "text",
        x: (startX + endX) / 2 - 20,
        y: (startY + endY) / 2 - 24,
        width: 80,
        height: 20,
        text: edge.label,
        fontSize: 13,
        strokeColor: "#5f5a50",
      });
    }
  }
  return elements;
}

function parseSequence(lines: string[]): WhiteboardElement[] {
  const participants = new Map<string, string>();
  const messages: Array<{ from: string; to: string; text: string }> = [];
  const ensure = (id: string, label?: string) => {
    if (!participants.has(id)) participants.set(id, label ?? id);
    else if (label) participants.set(id, label);
  };
  for (const line of lines.slice(1)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;
    const participant = /^participant\s+(\S+)(?:\s+as\s+(.+))?$/i.exec(trimmed);
    if (participant) {
      ensure(participant[1], participant[2]?.trim());
      continue;
    }
    const message = /^(\S+?)\s*(-->>|->>|-->|->)\s*(\S+?)\s*:\s*(.*)$/.exec(trimmed);
    if (message) {
      ensure(message[1]);
      ensure(message[3]);
      messages.push({ from: message[1], to: message[3], text: message[4].trim() });
    }
  }
  if (participants.size === 0) return [];
  let seq = 0;
  const nextId = () => `el-${++seq}`;
  const elements: WhiteboardElement[] = [];
  const positions = new Map<string, number>();
  let index = 0;
  for (const id of participants.keys()) {
    positions.set(id, 90 + index * 200);
    index += 1;
  }
  const bottom = 170 + messages.length * 64;
  for (const [id, label] of participants) {
    const x = positions.get(id)!;
    elements.push({
      id: nextId(),
      type: "line",
      x: x + 60,
      y: 104,
      width: 0,
      height: bottom - 104,
      points: [[0, 0], [0, bottom - 104]],
      strokeColor: "#b8b0a0",
      strokeWidth: 1,
      opacity: 0.7,
    });
    elements.push({
      id: nextId(),
      type: "rectangle",
      x,
      y: 60,
      width: 120,
      height: 44,
      strokeColor: "#1971c2",
      backgroundColor: "#e7f5ff",
      strokeWidth: 2,
    });
    elements.push({
      id: nextId(),
      type: "text",
      x: x + 12,
      y: 71,
      width: 100,
      height: 22,
      text: label,
      fontSize: 15,
      strokeColor: "#1e1e1e",
    });
  }
  messages.forEach((message, msgIndex) => {
    const fromX = positions.get(message.from)! + 60;
    const toX = positions.get(message.to)! + 60;
    const y = 160 + msgIndex * 64;
    elements.push({
      id: nextId(),
      type: "arrow",
      x: fromX,
      y,
      width: toX - fromX,
      height: 0,
      points: [[0, 0], [toX - fromX, 0]],
      strokeColor: "#1e1e1e",
      strokeWidth: 2,
    });
    elements.push({
      id: nextId(),
      type: "text",
      x: Math.min(fromX, toX) + 8,
      y: y - 26,
      width: Math.abs(toX - fromX) - 16,
      height: 20,
      text: message.text,
      fontSize: 13,
      strokeColor: "#343a40",
    });
  });
  return elements;
}

/** Convert a Mermaid flowchart/graph/sequence diagram to whiteboard elements. */
export function mermaidToElements(source: string): { elements: WhiteboardElement[]; error?: string } {
  const text = source.replace(/\r\n/g, "\n").trim();
  if (!text) return { elements: [], error: "Mermaid 内容为空" };
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const header = lines[0];
  if (/^(sequenceDiagram)\b/i.test(header)) {
    return { elements: parseSequence(lines) };
  }
  if (/^(flowchart|graph)\b/i.test(header)) {
    const first = lines[0];
    // Support statements on the same line as the header.
    const rest = first.replace(/^(flowchart|graph)\s+\w*\s*/i, "").trim();
    const body = rest ? [header, rest, ...lines.slice(1)] : lines;
    return { elements: parseFlowchart(body) };
  }
  return { elements: [], error: "目前支持 flowchart / graph / sequenceDiagram" };
}
