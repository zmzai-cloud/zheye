import { describe, expect, it } from "vitest";

import {
  countWords,
  displayName,
  joinFrontmatter,
  parseFrontmatter,
  prepareMarkdownForEditor,
  splitFrontmatter,
  updateFrontmatter,
} from "./markdown";

describe("splitFrontmatter", () => {
  it("keeps frontmatter intact and returns the body", () => {
    const input = "---\nicon: 📘\ntitle: Hello\n---\n# Hello\n\nbody\n";
    const { frontmatter, body } = splitFrontmatter(input);
    expect(frontmatter).toBe("---\nicon: 📘\ntitle: Hello\n---\n");
    expect(body).toBe("# Hello\n\nbody\n");
    expect(joinFrontmatter(frontmatter, body)).toBe(input);
  });

  it("leaves documents without frontmatter untouched", () => {
    const input = "# Plain\n\ntext";
    const { frontmatter, body } = splitFrontmatter(input);
    expect(frontmatter).toBe("");
    expect(body).toBe(input);
  });

  it("does not treat a horizontal rule at the top as frontmatter", () => {
    const input = "---\n\n# Heading\n";
    expect(splitFrontmatter(input).frontmatter).toBe("");
  });
});

describe("countWords", () => {
  it("counts CJK characters and latin words", () => {
    expect(countWords("Hello world 你好，世界 123")).toEqual({
      cjk: 4,
      words: 3,
      total: 7,
    });
  });
});

describe("displayName", () => {
  it("strips markdown extensions and folders", () => {
    expect(displayName("Notes/Hello World.md")).toBe("Hello World");
    expect(displayName("a.markdown")).toBe("a");
  });
});

describe("frontmatter fields", () => {
  it("parses quoted and plain values", () => {
    const fields = parseFrontmatter('---\nicon: "📘"\ncover: dawn\ntitle: Hello: world\n---\n');
    expect(fields.icon).toBe("📘");
    expect(fields.cover).toBe("dawn");
    expect(fields.title).toBe("Hello: world");
  });

  it("updates, adds and removes fields without touching the body", () => {
    const input = "---\ntitle: Keep\nicon: 📘\n---\n# Note\n\nbody\n";
    const updated = updateFrontmatter(input, { icon: "🌿", cover: "dawn" });
    expect(updated).toBe("---\ntitle: Keep\nicon: 🌿\ncover: dawn\n---\n# Note\n\nbody\n");
    const removed = updateFrontmatter(updated, { icon: null, cover: null });
    expect(removed).toBe("---\ntitle: Keep\n---\n# Note\n\nbody\n");
    expect(updateFrontmatter("# Plain\n", { icon: "📘" })).toBe(
      "---\nicon: 📘\n---\n# Plain\n",
    );
    expect(updateFrontmatter("# Plain\n", { icon: null })).toBe("# Plain\n");
    const onlyIcon = updateFrontmatter("# Plain\n", { icon: "📘" });
    expect(updateFrontmatter(onlyIcon, { icon: null })).toBe("# Plain\n");
  });
});

describe("prepareMarkdownForEditor", () => {
  it("converts inline and block math into node placeholders", () => {
    const inline = prepareMarkdownForEditor("公式 $E = mc^2$ 结束");
    expect(inline).toContain(
      `<span data-math-inline data-latex="${encodeURIComponent("E = mc^2")}"></span>`,
    );
    const block = prepareMarkdownForEditor("$$\na^2 + b^2 = c^2\n$$");
    expect(block).toContain(
      `<div data-math-block data-latex="${encodeURIComponent("a^2 + b^2 = c^2")}"></div>`,
    );
  });

  it("converts footnote refs and definitions", () => {
    const out = prepareMarkdownForEditor("正文[^1]。\n\n[^1]: 脚注内容");
    expect(out).toContain(`<sup data-footnote-ref data-label="1"></sup>`);
    expect(out).toContain(
      `<div data-footnote-def data-label="1" data-content="${encodeURIComponent("脚注内容")}"></div>`,
    );
  });

  it("skips fenced code, inline code and escaped dollars", () => {
    const input = "`$x$`\n\n```\n$$y$$\n[^1]\n```\n\n\\$z\\$ [^2]";
    const out = prepareMarkdownForEditor(input);
    expect(out).toContain("`$x$`");
    expect(out).toContain("```\n$$y$$\n[^1]\n```");
    expect(out).not.toContain("data-math-inline");
    expect(out).toContain('<sup data-footnote-ref data-label="2"></sup>');
  });

  it("converts columns and details HTML into placeholders", () => {
    const columns = prepareMarkdownForEditor(
      '<div class="tome-columns">\n<div class="tome-column">\n\n左栏\n\n</div>\n<div class="tome-column">\n\n右栏\n\n</div>\n</div>',
    );
    expect(columns).toContain(
      `<div data-columns-block data-left="${encodeURIComponent("左栏")}" data-right="${encodeURIComponent("右栏")}"></div>`,
    );
    const details = prepareMarkdownForEditor(
      "<details>\n<summary>更多</summary>\n\n隐藏内容\n\n</details>",
    );
    expect(details).toContain(
      `<div data-details-block data-summary="${encodeURIComponent("更多")}" data-content="${encodeURIComponent("隐藏内容")}"></div>`,
    );
  });
});
