import { describe, expect, it } from "vitest";
import { imageFilesFromData, tsvToTableHtml } from "./clipboard";

describe("clipboard helpers", () => {
  it("converts two-or-more-row TSV into a table and escapes cell text", () => {
    const html = tsvToTableHtml("名称\t数量\n甲 & <b>\t2\n丙\t3");
    expect(html).toContain("<table><tbody>");
    expect(html).toContain("<td><p>甲 &amp; &lt;b&gt;</p></td>");
    expect(html).toContain("<td><p>2</p></td>");
    expect(tsvToTableHtml("a\tb\nc\td")).toBe(
      "<table><tbody><tr><td><p>a</p></td><td><p>b</p></td></tr><tr><td><p>c</p></td><td><p>d</p></td></tr></tbody></table>",
    );
  });

  it("leaves ordinary prose, single rows and single columns alone", () => {
    expect(tsvToTableHtml("a\tb")).toBeNull();
    expect(tsvToTableHtml("a\nb\tc")).toBeNull();
    expect(tsvToTableHtml("第一行\t说明\n第二行")).toBeNull();
    expect(tsvToTableHtml("a\tb\n\n")).toBeNull();
  });

  it("collects image files from both files and items without duplicates", () => {
    const image = new File(["x"], "shot.png", { type: "image/png", lastModified: 7 });
    const second = new File(["y"], "photo.jpg", { type: "image/jpeg", lastModified: 9 });
    const text = new File(["hi"], "note.txt", { type: "text/plain" });
    const result = imageFilesFromData({
      files: [image, text],
      items: [
        { kind: "file", getAsFile: () => image },
        { kind: "file", getAsFile: () => second },
        { kind: "string", getAsFile: () => null },
        { kind: "file", getAsFile: () => { throw new Error("gone"); } },
      ],
    });
    expect(result).toEqual([image, second]);
    expect(imageFilesFromData(null)).toEqual([]);
  });
});
