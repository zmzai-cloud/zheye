import { afterEach, describe, expect, it, vi } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TaskItem } from "@tiptap/extension-task-item";
import { TableKit } from "@tiptap/extension-table";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { Node } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

import { TaskListWithFastMarkdown } from "./fastTaskList";
import { containerSelection, handleScopedSelectAll } from "./selectAll";
import { findShortcutConflict, resolvedBindings, SHORTCUT_ACTIONS } from "./shortcuts";

const schema = getSchema([StarterKit, TableKit, TaskListWithFastMarkdown, TaskItem.configure({ nested: true })]);
const paragraph = (text: string) => schema.node("paragraph", null, schema.text(text));
const note = (block: Node) => schema.node("doc", null, [paragraph("前文"), block, paragraph("后文")]);

function locate(doc: Node, name: string, index = 0) {
  let position = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === name && index-- === 0) position = pos;
  });
  if (position < 0) throw Error(`No ${name} found`);
  return position;
}

describe("container selection", () => {
  it.each(["mermaid", "html", "typescript", ""])("replaces only the code, retaining the %s fence", language => {
    const code = schema.node("codeBlock", { language }, schema.text("one\ntwo\nthree"));
    const doc = note(schema.node("blockquote", null, [paragraph("说明"), code]));
    const start = locate(doc, "codeBlock") + 1;
    const selection = containerSelection(TextSelection.create(doc, start + 4, start + 1))!;
    expect([selection.from, selection.to]).toEqual([start, start + code.content.size]);
    expect(containerSelection(selection)?.eq(selection)).toBe(true);
    const replaced = EditorState.create({ doc, selection }).tr.insertText("替换").doc;
    expect(replaced.textContent).toBe("前文说明替换后文");
    expect(replaced.nodeAt(start - 1)?.attrs.language).toBe(language);
  });

  it("does not expand a caret in an empty code block", () => {
    const doc = note(schema.node("codeBlock"));
    const caret = TextSelection.create(doc, locate(doc, "codeBlock") + 1);
    expect(containerSelection(caret)?.eq(caret)).toBe(true);
  });

  it.each([["bulletList", "listItem"], ["orderedList", "listItem"], ["taskList", "taskItem"]])(
    "keeps a selection inside an item in a %s", (list, item) => {
      const doc = note(schema.node(list, null, ["甲", "乙"].map(text =>
        schema.node(item, null, paragraph(text)))));
      const selection = containerSelection(TextSelection.create(doc, locate(doc, item, 1) + 2))!;
      expect(doc.textBetween(selection.from, selection.to)).toBe("乙");
    });

  it("selects multiple quoted paragraphs but lets prose and cross-block selections use the document", () => {
    const doc = note(schema.node("blockquote", null, [paragraph("甲"), paragraph("乙")]));
    const caret = locate(doc, "paragraph", 2) + 1;
    const selection = containerSelection(TextSelection.create(doc, caret))!;
    expect(doc.textBetween(selection.from, selection.to, "|")).toBe("甲|乙");
    expect(containerSelection(TextSelection.create(doc, 1))).toBeNull();
    expect(containerSelection(TextSelection.create(doc, 1, caret))).toBeNull();
  });

  it("keeps a single selected cell scoped even when WebKit selected the cell instead of its text", () => {
    const row = schema.node("tableRow", null, ["甲", "乙"].map(text =>
      schema.node("tableCell", null, paragraph(text))));
    const doc = note(schema.node("table", null, row));
    const one = CellSelection.create(doc, locate(doc, "tableCell"));
    const selection = containerSelection(one)!;
    expect(selection).toBeInstanceOf(TextSelection);
    const replaced = EditorState.create({ doc, selection }).tr.insertText("新").doc;
    expect(replaced.textContent).toBe("前文新乙后文");
  });

  it("selects one header or cell for a caret, and uses a cell range for an existing grid selection", () => {
    const row = (type: string) => schema.node("tableRow", null, ["甲", "乙"].map(text =>
      schema.node(type, null, paragraph(text))));
    const doc = note(schema.node("table", null, [row("tableHeader"), row("tableCell")]));
    for (const type of ["tableHeader", "tableCell"]) {
      const selection = containerSelection(TextSelection.create(doc, locate(doc, type) + 2))!;
      expect(doc.textBetween(selection.from, selection.to)).toBe("甲");
    }
    const cells = CellSelection.create(doc, locate(doc, "tableCell"), locate(doc, "tableCell", 1));
    const selected = containerSelection(cells) as CellSelection;
    const positions: number[] = [];
    selected.forEachCell((_, pos) => positions.push(pos));
    expect(positions).toHaveLength(4);
    expect(containerSelection(selected)?.eq(selected)).toBe(true);
  });
});

describe("select-all shortcut ownership", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each(["MacIntel", "Win32", "Linux x86_64"])("respects %s, nested controls and composing text", platform => {
    vi.stubGlobal("navigator", { platform });
    const mac = platform === "MacIntel";
    const doc = note(schema.node("codeBlock", null, schema.text("code")));
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, locate(doc, "codeBlock") + 2) });
    const view = { state, dom: {}, dispatch: vi.fn() } as unknown as EditorView;
    const event: Partial<KeyboardEvent> = {
      code: "KeyA", key: "a", metaKey: mac, ctrlKey: !mac, altKey: false, shiftKey: false,
      target: view.dom, defaultPrevented: false, isComposing: false, keyCode: 65,
      preventDefault: vi.fn(),
    };
    expect(handleScopedSelectAll(view, event as KeyboardEvent)).toBe(true);
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }, { shiftKey: true },
      { target: {} }, { defaultPrevented: true }, { ctrlKey: mac, metaKey: !mac }]) {
      expect(handleScopedSelectAll(view, { ...event, ...extra } as KeyboardEvent)).toBe(false);
    }
    expect(view.dispatch).toHaveBeenCalledTimes(1);
    expect(findShortcutConflict({}, "palette", "Mod+A")?.label).toBe("全选");
    expect(resolvedBindings(SHORTCUT_ACTIONS[0], { palette: "Mod+A" })).toContain("Mod+K");
  });
});
