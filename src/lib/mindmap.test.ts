import { describe, expect, it } from "vitest";

import { buildMindMapTree } from "./mindmap";

describe("buildMindMapTree", () => {
  it("nests blocks under headings and summarizes code, tables, lists and images", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "一" }] },
        { type: "paragraph", content: [{ type: "text", text: "段落内容" }] },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "二" }] },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [{ type: "text", text: "const a = 1;\nconsole.log(a)" }],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }] },
                { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "B" }] }] },
              ],
            },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "列表项" }] }],
            },
          ],
        },
        { type: "paragraph", content: [{ type: "image", attrs: { alt: "示意图" } }] },
      ],
    };
    const tree = buildMindMapTree(doc, "文档标题");
    expect(tree.kind).toBe("root");
    expect(tree.text).toBe("文档标题");
    expect(tree.children).toHaveLength(1);
    const h1 = tree.children[0];
    expect(h1.level).toBe(1);
    expect(h1.text).toBe("一");
    expect(h1.children.map((node) => node.kind)).toEqual(["paragraph", "heading"]);
    const h2 = h1.children[1];
    expect(h2.text).toBe("二");
    expect(h2.children.map((node) => node.kind)).toEqual(["code", "table", "list", "image"]);
    expect(h2.children[0].text).toBe("ts · const a = 1;");
    expect(h2.children[0].preview).toContain("console.log(a)");
    expect(h2.children[1].text).toBe("表格 1×2");
    expect(h2.children[1].preview).toContain("A");
    expect(h2.children[2].preview).toContain("列表项");
    expect(h2.children[3].text).toContain("示意图");
    expect(new Set(tree.children.map((node) => node.id)).size).toBe(1);
  });

  it("returns a root-only tree for an empty document", () => {
    const tree = buildMindMapTree({ type: "doc", content: [] }, "   ");
    expect(tree.text).toBe("未命名文档");
    expect(tree.children).toEqual([]);
  });
});
