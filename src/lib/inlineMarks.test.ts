import { describe, expect, it } from "vitest";
import { getSchema, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { inlineMarks, serializeMarkdown } from "./inlineMarks";
import { prepareMarkdownForEditor } from "./markdown";
import { ANNOTATION_STYLES } from "./annotations";

const extensions = [StarterKit, ...inlineMarks];
const schema = getSchema(extensions);
const manager = new MarkdownManager({ extensions });
const read = (body: string) => schema.nodeFromJSON(manager.parse(prepareMarkdownForEditor(body)));
const marks = (node: JSONContent) => node.marks?.map(mark => mark.type).sort() ?? [];
function roundTrip(source: string) {
  const doc = read(source);
  const save = (node: typeof doc) => serializeMarkdown({ markdown: manager, getJSON: () => node.toJSON() });
  const saved = save(doc);
  const reopened = read(saved);
  expect(reopened.toJSON(), saved).toEqual(doc.toJSON());
  expect(save(reopened)).toBe(saved);
  return doc;
}

describe("inline Markdown after reopening", () => {
  it("reads the overlapping highlights and wavy annotations written by 0.1.1", () => {
    const span = '<span data-annotation-style="wavy">';
    const doc = roundTrip('==折页是一个**本地优先**的个人 ' + span + 'wiki：</span>==' +
      span + '页面就是磁盘上的普通 Markdown 文==件。==</span>');
    expect(doc.textContent).toBe("折页是一个本地优先的个人 wiki：页面就是磁盘上的普通 Markdown 文件。");
    expect(doc.toJSON().content[0].content.map(marks)).toEqual([
      ["highlight"], ["bold", "highlight"], ["highlight"], ["highlight", "tomeAnnotation"],
      ["tomeAnnotation"], ["highlight", "tomeAnnotation"],
    ]);
  });

  it.each(ANNOTATION_STYLES)("parses Markdown inside $id and keeps its note", ({id}) => {
    const note = '重点 = "西湖" & 100%';
    const doc = roundTrip(`<span data-annotation-style="${id}" data-annotation-note="${encodeURIComponent(note)}">甲**粗** *斜* ~~删~~ <u>线</u> ==亮== [页](https://example.org/a?q=1) 乙</span>`);
    expect(doc.textContent).toBe("甲粗 斜 删 线 亮 页 乙");
    const parts = doc.toJSON().content[0].content as JSONContent[];
    for (const part of parts) {
      expect(part.marks?.find(m => m.type === "tomeAnnotation")?.attrs).toEqual({ style: id, note });
    }
    expect(parts.flatMap(marks)).toEqual(expect.arrayContaining(["bold", "italic", "strike", "underline", "highlight", "link"]));
  });

  it("allows equals, links and multiple distinct highlights", () => {
    const doc = roundTrip("==1 + 2 = 3==和==看[路线](https://example.org/?a=1&b=2)吧==");
    expect(doc.textContent).toBe("1 + 2 = 3和看路线吧");
    expect(marks(doc.toJSON().content[0].content[3])).toEqual(["highlight", "link"]);
  });

  it.each([["**", "bold"], ["*", "italic"], ["~~", "strike"]])("keeps %s around Chinese punctuation", (delimiter, type) => {
    for (const value of ["西湖。", "「西湖」", "，"]) {
      const doc = roundTrip("前" + delimiter + value + delimiter + "后");
      expect(doc.textContent).toBe("前" + value + "后");
      expect(marks(doc.toJSON().content[0].content[1])).toEqual([type]);
    }
  });

  it.each([["*", "bold"], ["**", "italic"]])("keeps %s split inside combined bold and italic", (inner, outer) => {
    const doc = roundTrip(`***甲${inner}乙${inner}丙***`);
    expect(doc.textContent).toBe("甲乙丙");
    expect(doc.toJSON().content[0].content.map(marks)).toEqual([
      ["bold", "italic"], [outer], ["bold", "italic"],
    ]);
  });

  it("keeps escaped delimiters, code and URL padding apart from highlight boundaries", () => {
    const doc = roundTrip("==看[路线](https://example.org/?key=abc==)吧== 和 ==甲 `a == b` 乙==");
    expect(doc.textContent).toBe("看路线吧 和 甲 a == b 乙");
    expect(doc.toJSON().content[0].content[1].marks[0].attrs.href).toBe("https://example.org/?key=abc==");
    expect(roundTrip("==a\\=\\=b==").textContent).toBe("a==b");
    const both = roundTrip("前***粗斜。***后");
    expect(both.textContent).toBe("前粗斜。后");
    expect(marks(both.toJSON().content[0].content[1])).toEqual(["bold", "italic"]);
    expect(roundTrip("==\\=比较\\===").textContent).toBe("=比较=");
  });

  it("preserves comparison text, inline code and code blocks in source", () => {
    const source = "a == b\n\n`a==b`\n\n```txt\n==literal==\n```";
    const doc = read(source);
    expect(serializeMarkdown({ markdown: manager, getJSON: () => doc.toJSON() })).toBe(source);
  });

  it("doesn't format comparisons, unclosed markers or code", () => {
    const doc = roundTrip("a == b 与 ==未闭合\n\n`==代码==`\n\n```txt\n==甲== **乙**\n```");
    expect(doc.textContent).toContain("a == b 与 ==未闭合");
    expect(doc.textContent).toContain("==代码==");
    expect(doc.textContent).toContain("==甲== **乙**");
    expect(roundTrip("\\==普通文字\\==").textContent).toBe("==普通文字==");
  });
});

it("keeps wiki links readable on disk without changing code or ordinary brackets", () => {
  const doc = read("参考 [[项目/计划]] 和 [[周记|本周]]，`[[示例]]`，普通 [文字]");
  const saved = serializeMarkdown({ markdown: manager, getJSON: () => doc.toJSON() });
  expect(saved).toContain("[[项目/计划]] 和 [[周记|本周]]");
  expect(saved).toContain("`[[示例]]`");
  expect(read(saved).toJSON()).toEqual(doc.toJSON());
});
