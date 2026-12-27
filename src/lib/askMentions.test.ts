import { describe, expect, it } from "vitest";
import { askMentionAt, askPageIndex } from "./askMentions";

describe("AI page picker", () => {
  it("finds the last @ reference and preserves content after the caret", () => {
    const text = "比较 @纪要 和＠计划 B 的差异";
    const caret = text.indexOf(" 的差异");
    const mention = askMentionAt(text, caret)!;
    expect(mention.query).toBe("计划 B");
    expect(text.slice(0, mention.start) + text.slice(mention.end)).toBe("比较 @纪要 和 的差异");
    expect(askMentionAt("@", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  it("does not turn emails and completed sentences into searches", () => {
    for (const text of ["a.b+notes@example.com", "查 @总结，建议", "查 @总结\n下一步", "查阅"]) {
      expect(askMentionAt(text, text.length)).toBeNull();
    }
  });

  it("keeps folders in duplicate names and indexes only regular Markdown pages", () => {
    const index = askPageIndex([
      { name: "计划", path: "计划", kind: "folder", children: [
        { name: "纪要", path: "计划/纪要.md", kind: "page" },
        { name: "DB", path: "计划/tasks.DB.md", kind: "page" },
        { name: "小结", path: "计划/Q1 小结.markdown", kind: "page" },
      ] },
      { name: "纪要", path: "纪要.md", kind: "page" },
      { name: "图片", path: "photo.jpg", kind: "page" },
    ]);
    expect(index.search("")).toEqual(["计划/纪要.md", "计划/Q1 小结.markdown", "纪要.md"]);
    expect(index.search("q1 计划")).toEqual(["计划/Q1 小结.markdown"]);
    expect(index.label("计划/纪要.md")).toBe("计划/纪要.md");
    expect(index.label("纪要.md")).toBe("纪要.md");
    expect(index.label("计划/Q1 小结.markdown")).toBe("Q1 小结");
  });
});
