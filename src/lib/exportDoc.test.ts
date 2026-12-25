import { describe, expect, it } from "vitest";

import { buildExportBlocks, buildExportHtml } from "./exportDoc";

describe("export document builder", () => {
  it("maps Tiptap blocks including tables, code, callouts and images", async () => {
    const json = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "标题" }] },
        { type: "paragraph", content: [{ type: "text", text: "正文 " }, { type: "text", text: "高亮" }] },
        {
          type: "blockquote",
          attrs: { alert: "NOTE" },
          content: [{ type: "paragraph", content: [{ type: "text", text: "[!NOTE] 重要提醒" }] }],
        },
        { type: "codeBlock", attrs: { language: "rust" }, content: [{ type: "text", text: "let x = 1;" }] },
        { type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "第一项" }] }] }] },
        {
          type: "table",
          content: [
            { type: "tableRow", content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "列 A" }] }] }, { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "列 B" }] }] }] },
            { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "1" }] }] }, { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "2" }] }] }] },
          ],
        },
        { type: "paragraph", content: [{ type: "image", attrs: { src: "assets/demo.svg", alt: "示意图" } }] },
        { type: "horizontalRule" },
      ],
    };
    const blocks = await buildExportBlocks(json, async (src) =>
      src === "assets/demo.svg"
        ? { dataUrl: "data:image/png;base64,AAAA", width: 320, height: 180 }
        : null,
    );
    expect(blocks.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "code",
      "list",
      "table",
      "image",
      "divider",
    ]);
    const callout = blocks[2];
    expect(callout.type === "paragraph" && callout.style).toBe("callout");
    const table = blocks[5];
    expect(table.type === "table" && table.rows).toEqual([["列 A", "列 B"], ["1", "2"]]);
    const image = blocks[6];
    expect(image.type === "image" && image.width).toBe(320);
  });

  it("wraps HTML with print CSS and escapes title", () => {
    const html = buildExportHtml("报告 <A>", '<h1>标题</h1><img src="data:image/png;base64,AAAA">', ".katex{}");
    expect(html).toContain("<title>报告 &lt;A&gt;</title>");
    expect(html).toContain("@page");
    expect(html).toContain(".katex{}");
    expect(html).toContain('class="tome-export"');
    expect(html).toContain("data:image/png;base64,AAAA");
  });

  it("keeps embedded web pages as readable links for DOCX export", async () => {
    const blocks = await buildExportBlocks(
      {
        type: "doc",
        content: [
          {
            type: "webEmbed",
            attrs: { href: "https://www.tldraw.com/f/board-1", label: "tldraw 白板" },
          },
          {
            type: "webEmbed",
            attrs: { href: "https://example.org/report.html", label: "example.org" },
          },
          { type: "webEmbed", attrs: { href: "file:///private.txt", label: "附件" } },
        ],
      },
      async () => null,
    );
    expect(blocks).toEqual([
      {
        type: "paragraph",
        text: "tldraw 白板\nhttps://www.tldraw.com/f/board-1",
      },
      {
        type: "paragraph",
        text: "example.org\nhttps://example.org/report.html",
      },
    ]);
  });
});
