import type { MindMapNode } from "./mindmap";

export type MapMode = "single" | "both";
export interface Size { width: number; height: number }
interface Position { x: number; y: number; left: boolean }

const gap = 12;

// Sizes come from the rendered, wrapped labels. Hidden descendants have no size.
// Reserve the full height of a subtree before placing its neighbouring branches.
export function layoutMindMap(root: MindMapNode, sizes: Map<string, Size>, mode: MapMode, compact = false) {
  const branch = compact ? 26 : 36;
  const inset = compact ? 15 : 18;
  const positions = new Map<string, Position>();
  const paths: string[] = [];
  const groupHeight = (items: { height: number }[]) =>
    items.reduce((total, item) => total + item.height + gap, 0) - gap;

  interface Branch {
    node: MindMapNode;
    size: Size;
    children: Branch[];
    height: number;
  }
  const measure = (node: MindMapNode): Branch => {
    const size = sizes.get(node.id)!;
    const children = node.children.filter((child) => sizes.has(child.id)).map(measure);
    return { node, size, children, height: Math.max(size.height, groupHeight(children)) };
  };
  const tree = measure(root);
  const split = mode === "both" ? Math.ceil(tree.children.length / 2) : tree.children.length;
  const right = tree.children.slice(0, split);
  const left = tree.children.slice(split);
  const height = Math.max(tree.size.height, groupHeight(left), groupHeight(right));
  let minX = 0;
  let maxX = tree.size.width;
  const place = (items: Branch[], start: number, midY: number, onLeft: boolean) => {
    let top = midY - groupHeight(items) / 2;
    const step = onLeft ? -branch : branch;
    for (const item of items) {
      const { node, size } = item;
      const cy = top + item.height / 2;
      const end = start + step;
      const x = onLeft ? end - size.width : end;
      const y = cy - size.height / 2;
      positions.set(node.id, { x, y, left: onLeft });
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + size.width);
      const target = node.kind === "heading" ? cy : y + size.height - 0.5;
      paths.push(`M${start},${midY} C${start + step * 0.6},${midY} ${end - step * 0.6},${target} ${end},${target}`);
      place(item.children, onLeft ? x : x + size.width, cy, onLeft);
      top += item.height + gap;
    }
  };
  positions.set(root.id, { x: 0, y: (height - tree.size.height) / 2, left: false });
  place(right, maxX, height / 2, false);
  place(left, 0, height / 2, true);
  for (const pos of positions.values()) {
    pos.x += inset - minX;
    pos.y += inset;
  }
  return {
    width: maxX - minX + inset * 2,
    height: height + inset * 2,
    positions,
    paths,
    offset: `translate(${inset - minX} ${inset})`,
  };
}
