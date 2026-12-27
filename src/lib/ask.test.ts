import { describe, expect, it } from "vitest";
import { answerMarkdown, isAskPage, sameAskScope, scopeError, sourcesForHistory, SPACE_SCOPE } from "./ask";
import type { AskScope, AskSource } from "./types";

const pair: AskScope = { kind: "selected", paths: ["甲/纪要.md", "乙/纪要.md"], compare: true };

describe("question boundaries", () => {
  it("only offers ordinary Markdown pages under the opened space", () => {
    expect(isAskPage("工作/会议.MARKDOWN")).toBe(true);
    for (const path of ["a.db.md", "a.db.markdown", "a.assets/a.md", "assets/a.md", "../a.md",
      "C:/a.md", "//other/a.md", "a/.tome/old.md", "a//b.md", "folder", "a.pdf"]) {
      expect(isAskPage(path), path).toBe(false);
    }
  });

  it("rejects unsupported scopes instead of falling back", () => {
    expect(scopeError(SPACE_SCOPE, false)).toBeNull();
    expect(scopeError(pair, true)).toBeNull();
    expect(scopeError(pair, false)).toBeTruthy();
    expect(scopeError({ ...pair, kind: "space" }, true)).toBeTruthy();
    expect(scopeError({ ...pair, kind: "current" }, true)).toBeTruthy();
    for (const paths of [[], ["a.md"], ["a.md", "a.md"], Array.from({ length: 7 }, (_, i) => i + ".md")]) {
      expect(scopeError({ ...pair, paths }, true)).toBeTruthy();
    }
    expect(sameAskScope(undefined, SPACE_SCOPE)).toBe(true);
    expect(sameAskScope(pair, { ...pair, paths: [...pair.paths].reverse() })).toBe(false);
  });

  it("retains only cited paragraphs and their duplicates in local chat history", () => {
    const source: AskSource = {
      index: 1, bankId: "local", bankName: "", path: "会议.md", text: "未引用的摘要",
      paragraphs: ["代码", "重复段", "链接", "重复段", "其他"], documentId: null, link: "", score: null, type: "page",
    };
    const [saved] = sourcesForHistory("示例 `[1:1]` 和 [1:2] 以及 [1:3](https://example.org)", [source]);
    expect(saved.paragraphs).toEqual(["", "重复段", "", "重复段", ""]);
    expect(saved.text).toBe("重复段");
    expect(source.text).toBe("未引用的摘要");
  });

  it("saves full relative wiki links, not old paragraph ordinals or entire source text", () => {
    const sources: AskSource[] = pair.paths.map((path, i) => ({
      index: i + 1, bankId: "local", bankName: "Personal", text: "未引用的私密段落",
      path, truncated: i === 1, documentId: null, link: "", score: null, type: "page",
    }));
    const content = answerMarkdown("文档对比", "有差异 [1:2][2:1]。示例 `[1:1]`", sources);
    expect(content).toContain("有差异 [1][2]。示例 `[1:1]`");
    expect(content).toContain("[1] [[甲/纪要.md]]");
    expect(content).toContain("[2] [[乙/纪要.md]]（仅节选）");
    expect(content).not.toContain("未引用的私密段落");
  });
});
