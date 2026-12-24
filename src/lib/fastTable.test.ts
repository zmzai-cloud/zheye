import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { TableWithFastMarkdown } from "./fastTable";

const extensions = [
  StarterKit,
  TableKit.configure({ table: false }),
  TableWithFastMarkdown.configure({ resizable: true }),
];
const schema = getSchema(extensions);
const manager = new MarkdownManager({ extensions });

describe("Table Markdown tokenizer", () => {
  it("parses GFM tables and header alignment", () => {
    const doc = schema.nodeFromJSON(
      manager.parse("| 名称 | 数量 |\n| --- | ---: |\n| 甲 | 2 |\n\n段落"),
    );
    const json = doc.toJSON();
    expect(json.content?.[0].type).toBe("table");
    expect(json.content?.[0].content?.length).toBe(2);
    expect(json.content?.[1].type).toBe("paragraph");
  });

  it("leaves normal paragraphs and pipe text alone", () => {
    const doc = schema.nodeFromJSON(manager.parse("a | b\n\n普通段落\n\n名称\n---"));
    expect(JSON.stringify(doc.toJSON())).not.toContain('"table"');
    expect(doc.textContent).toContain("a | b");
  });

  it("parses a large document without tables in linear time", () => {
    const body = Array.from(
      { length: 4000 },
      (_, i) => `段落 ${i}：折页是本地优先的个人知识库。`,
    ).join("\n\n");
    const started = Date.now();
    const json = manager.parse(body);
    expect(json.content?.length).toBe(4000);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
