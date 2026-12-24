import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskListWithFastMarkdown } from "./fastTaskList";

const extensions = [
  StarterKit,
  TaskListWithFastMarkdown,
  TaskItem.configure({ nested: true }),
];
const schema = getSchema(extensions);
const manager = new MarkdownManager({ extensions });

describe("TaskList Markdown tokenizer", () => {
  it("still parses task lists and nested items", () => {
    const doc = schema.nodeFromJSON(
      manager.parse("- [ ] 待办\n- [x] 已完成\n  - [ ] 子项\n\n普通段落"),
    );
    const json = doc.toJSON();
    expect(json.content[0].type).toBe("taskList");
    expect(json.content[0].content?.length).toBe(2);
    expect(json.content[0].content?.[0].attrs?.checked).toBe(false);
    expect(json.content[0].content?.[1].attrs?.checked).toBe(true);
    expect(json.content[1].type).toBe("paragraph");
  });

  it("does not misclassify normal lists or prose as task lists", () => {
    const doc = schema.nodeFromJSON(
      manager.parse("- 普通条目\n- 含 [ ] 的文本\n\n1. 有序"),
    );
    const json = doc.toJSON();
    expect(JSON.stringify(json)).not.toContain('"taskList"');
    expect(doc.textContent).toContain("普通条目");
    expect(doc.textContent).toContain("含 [ ] 的文本");
  });

  it("parses a large document with no task list without quadratic scanning", () => {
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
