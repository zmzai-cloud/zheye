import { describe, expect, it } from "vitest";

import {
  buildOrganizedPageContent,
  ensureTitleHeading,
  normalizeOrganizedMarkdown,
  pageCitations,
  titleFromMarkdown,
} from "./organize";

describe("organized Markdown helpers", () => {
  it("publishes paragraph references as ordinary page numbers only in prose", () => {
    const markdown = [
      "# 纪要", "", "条件 [1:2][2:1]、**决定 [2:3]**。", "",
      "- 待核对 [1:4]", "", "> 原文 [1:2]", "",
      "[1] [3:1] [[1:2]] [1:2](https://example.org) `[1:2]` [1:2]", "",
      "~~~md", "[1:2]", "~~~", "",
      "| 条件 | 结果 |", "| --- | --- |", "| 联调 [1:2] | 灰度 [2:2] |",
    ].join("\n");
    expect(pageCitations(markdown, 2)).toBe([
      "# 纪要", "", "条件 [1][2]、**决定 [2]**。", "",
      "- 待核对 [1]", "", "> 原文 [1]", "",
      "[1] [3:1] [[1:2]] [1:2](https://example.org) `[1:2]` [1]", "",
      "~~~md", "[1:2]", "~~~", "",
      "| 条件 | 结果 |", "| --- | --- |", "| 联调 [1] | 灰度 [2] |",
    ].join("\n"));
  });

  it("unwraps model code fences, frontmatter and derives the title", () => {
    const raw = "```markdown\n---\ntitle: 无关\n---\n# Agent 权限管理：思路整理\n\n正文 [1]。\n```";
    expect(normalizeOrganizedMarkdown(raw)).toBe("# Agent 权限管理：思路整理\n\n正文 [1]。");
    expect(titleFromMarkdown(raw)).toBe("Agent 权限管理：思路整理");
    expect(titleFromMarkdown("只有正文", "整理结果")).toBe("整理结果");
  });

  it("replaces or adds the H1 without duplicating it", () => {
    expect(ensureTitleHeading("# 旧标题\n\n正文", "新标题")).toBe("# 新标题\n\n正文");
    expect(ensureTitleHeading("# 原文", "报价 $&")).toBe("# 报价 $&");
    expect(ensureTitleHeading("正文内容", "新标题")).toBe("# 新标题\n\n正文内容");
  });

  it("saves provenance and visible source/footer metadata", () => {
    const content = buildOrganizedPageContent({
      markdown: "# 整理标题\n\n观点 [1]\n",
      title: "最终标题",
      sourcePaths: ["资料/一.md", "资料/二.md"],
      instruction: "帮我整理  这几页\n的思路",
      now: new Date("2026-12-24T01:30:00.000Z"),
    });
    expect(content.startsWith("---\nai-organized: true\norganized-at: 2026-12-24T01:30:00.000Z\n---\n")).toBe(true);
    expect(content).toContain("# 最终标题\n\n观点 [1]\n\n---");
    expect(content).toContain("来源：[1] 资料/一.md、[2] 资料/二.md");
    expect(content).toContain("要求：帮我整理 这几页 的思路");
    expect(content.match(/^# /gm)).toHaveLength(1);
  });
});
