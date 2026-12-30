import { describe, expect, it } from "vitest";
import type { MindMapNode } from "./mindmap";
import { layoutMindMap } from "./mindmapLayout";

function branch(id: string, ...children: MindMapNode[]): MindMapNode {
  return { id, kind: "heading", text: id, preview: id, children };
}

const root = branch("doc", branch("a", branch("a1"), branch("a2")), branch("b"));
const sizes = new Map([
  ["doc", { width: 125, height: 40 }],
  ["a", { width: 64, height: 32 }],
  ["a1", { width: 180, height: 110 }],
  ["a2", { width: 95, height: 26 }],
  ["b", { width: 112, height: 52 }],
]);

describe("mind map layout", () => {
  it("keeps wrapped nodes and adjacent branches inside the canvas without overlap", () => {
    const { positions, height, width, paths } = layoutMindMap(root, sizes, "single");
    expect(paths).toHaveLength(4);
    for (const [id, point] of positions) {
      expect(point.x).toBeGreaterThan(0);
      expect(point.y).toBeGreaterThan(0);
      expect(point.x + sizes.get(id)!.width).toBeLessThan(width);
      expect(point.y + sizes.get(id)!.height).toBeLessThan(height);
    }
    expect(positions.get("a2")!.y).toBeGreaterThan(positions.get("a1")!.y + 110);
    expect(positions.get("b")!.y).toBeGreaterThan(positions.get("a2")!.y + 26);
  });

  it("centres the shorter branch on the other side of the root", () => {
    const { positions } = layoutMindMap(root, sizes, "both");
    const centre = positions.get("doc")!;
    const b = positions.get("b")!;
    expect(b.x + 112).toBeLessThan(centre.x);
    expect(b.y + 26).toBe(centre.y + 20);
    expect(positions.get("a")!.x).toBeGreaterThan(centre.x + 125);
  });

  it("reserves no space for collapsed descendants or their edges", () => {
    const visible = new Map(sizes);
    visible.delete("a1");
    visible.delete("a2");
    const folded = layoutMindMap(root, visible, "single", true);
    expect(folded.paths).toHaveLength(2);
    expect(folded.positions.size).toBe(3);
    expect(folded.height).toBeLessThan(layoutMindMap(root, sizes, "single", true).height);
  });
});
