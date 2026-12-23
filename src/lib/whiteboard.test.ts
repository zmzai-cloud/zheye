import { describe, expect, it } from "vitest";

import { mermaidToElements, parseWhiteboardSvg, renderWhiteboardSvg, resolveAssetSpacePath } from "./whiteboard";

describe("whiteboard scene helpers", () => {
  it("renders SVG with embedded scene metadata and roundtrips", () => {
    const scene = {
      type: "excalidraw" as const,
      version: 2,
      elements: [
        { id: "r", type: "rectangle" as const, x: 10, y: 20, width: 120, height: 60, backgroundColor: "#fff3bf", text: undefined },
        { id: "t", type: "text" as const, x: 20, y: 30, width: 80, height: 20, text: "你好 <白板> & ok" },
        { id: "a", type: "arrow" as const, x: 130, y: 50, width: 100, height: 0, points: [[0, 0], [100, 0]] },
      ],
      appState: {},
      files: {},
    };
    const svg = renderWhiteboardSvg(scene);
    expect(svg).toContain('id="tome-excalidraw-scene"');
    expect(svg).toContain("你好 &lt;白板&gt; &amp; ok");
    expect(svg).toContain("marker-end");
    expect(parseWhiteboardSvg(svg)).toEqual(scene);
    expect(() => parseWhiteboardSvg("<svg/>")).toThrow();
  });

  it("converts flowchart nodes, shapes and labeled edges", () => {
    const result = mermaidToElements("flowchart TD\nA[开始] --> B{判断}\nB -->|是| C(结束)\nB -->|否| D((循环))");
    expect(result.error).toBeUndefined();
    const types = result.elements.map((el) => el.type);
    expect(types.filter((type) => type === "rectangle").length).toBeGreaterThanOrEqual(2);
    expect(types.filter((type) => type === "diamond").length).toBe(1);
    expect(types.filter((type) => type === "ellipse").length).toBe(1);
    expect(types.filter((type) => type === "arrow").length).toBe(3);
    expect(result.elements.some((el) => el.type === "text" && el.text === "开始")).toBe(true);
    expect(result.elements.some((el) => el.type === "text" && el.text === "是")).toBe(true);
  });

  it("converts sequence diagrams and rejects unsupported types", () => {
    const result = mermaidToElements("sequenceDiagram\nparticipant A as 客户端\nparticipant B as 服务端\nA->>B: 请求\nB-->>A: 响应");
    expect(result.error).toBeUndefined();
    expect(result.elements.filter((el) => el.type === "rectangle")).toHaveLength(2);
    expect(result.elements.filter((el) => el.type === "arrow")).toHaveLength(2);
    expect(result.elements.some((el) => el.text === "请求")).toBe(true);
    expect(mermaidToElements("pie\nA: 1").error).toContain("支持");
  });

  it("resolves page-relative asset paths", () => {
    expect(resolveAssetSpacePath("Notes/A.md", "assets/w.excalidraw.svg")).toBe("Notes/assets/w.excalidraw.svg");
    expect(resolveAssetSpacePath("A.md", "../assets/w.excalidraw.svg")).toBe("assets/w.excalidraw.svg");
  });
});
