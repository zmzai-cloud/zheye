import { describe, expect, it } from "vitest";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { expandWebLinks, linkParagraph, webTarget } from "./webEmbed";
import { serializeMarkdown } from "./inlineMarks";

const board = "https://www.tldraw.com/f/a_b?d=v-24.71.11.4.p9&mode=view";
const manager = new MarkdownManager({ extensions: [StarterKit] });

describe("web embeds", () => {
  it("recognizes a whole board URL and preserves its viewport on reopen", () => {
    const doc = expandWebLinks(manager.parse(board));
    expect(doc.content?.[0].type).toBe("webEmbed");
    const saved = serializeMarkdown({ markdown: manager, getJSON: () => structuredClone(doc) as ReturnType<import("@tiptap/core").Editor["getJSON"]> });
    expect(saved).toContain(board);
    expect(expandWebLinks(manager.parse(saved))).toEqual(doc);
  });
  it("keeps prose, labels, lists, code and ordinary sites as written", () => {
    for (const source of ["参考 " + board, "[画布](" + board + ")", "- " + board,
      "`" + board + "`", "https://example.org", "https://www.tldraw.com.evil.example/f/123"]) {
      const parsed = manager.parse(source);
      expect(expandWebLinks(structuredClone(parsed))).toEqual(parsed);
    }
  });
  it("respects manual display choices", () => {
    const site = "https://example.org/report.html";
    const blocks = expandWebLinks({ type: "doc", content: [
      linkParagraph(site, site, "zheye:embed"), linkParagraph(board, board, "zheye:link"),
    ] });
    expect(blocks.content?.map(block => block.type)).toEqual(["webEmbed", "paragraph"]);
  });
  it("rejects invalid, credentialed and non-HTTPS sources", () => {
    for (const raw of ["file:///a", "data:text/html,hello", "javascript:void(0)", "http://example.org",
      "https://me@example.org", "https://a b", "https://", null]) expect(webTarget(raw)).toBeNull();
  });
});
