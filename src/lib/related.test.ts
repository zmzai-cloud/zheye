import { describe, expect, test } from "vitest";
import { pageWikiLink } from "./markdown";
import { previewRelated, type PreviewNote } from "./related";

const note = (path: string, tags: string[] = [], targets: string[] = []): PreviewNote => ({
  path, tags, targets, content: "# 西湖散步",
});

describe("page recommendations", () => {
  test("uses the full path and refuses to create an ambiguous wiki link", () => {
    expect(pageWikiLink("项目/会议纪要.md")).toBe("[[项目/会议纪要.md]]");
    for (const path of ["x#y.md", "a[b].md", "a|b.md", "x\ny.md", "x\\y.md"]) {
      expect(pageWikiLink(path)).toBeNull();
    }
  });

  test("preview keeps existing links, hidden files, and databases out of suggestions", () => {
    const current = note("start.md", ["杭州"], ["地图.md"]);
    const related = previewRelated(current, [
      current, note("地图.md"), note("other.md", [], ["start.md"]), note("assets/private.md"),
      note("secret.db.md"), note(".config/test.md"), note("image.png"), note("hidden.assets/note.md"),
      note("c.md"), note("b.md", [], ["地图.md"]), note("a.md", ["杭州"], ["地图.md"]),
    ]);
    expect(related.map((item) => item.path)).toEqual(["a.md", "b.md", "c.md"]);
    expect(related[0]).toMatchObject({ sharedTag: "杭州", sharedTarget: "地图.md", titleMatch: true });
  });
});
