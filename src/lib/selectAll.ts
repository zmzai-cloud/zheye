import { TextSelection, type Selection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

import { isImeComposing } from "./keyboard";
import { matchesBinding } from "./shortcuts";

// Paragraphs and headings belong to the document. In structured content,
// select the innermost container shared by both ends, even on repeated presses.
const containers = new Set([
  "codeBlock", "blockquote", "tableCell", "tableHeader",
  "listItem", "taskItem", "bulletList", "orderedList", "taskList",
]);

export function containerSelection(selection: Selection): Selection | null {
  if (!(selection instanceof CellSelection || selection instanceof TextSelection)) return null;
  // A single cell's range is inside the cell. Its anchorCell, in contrast,
  // points before the cell and would make the table the nearest container.
  const grid = selection instanceof CellSelection && selection.ranges.length > 1;
  const $from = grid ? selection.$anchorCell : selection.$from;
  const $to = grid ? selection.$headCell : selection.$to;
  const doc = $from.doc;
  for (let depth = $from.sharedDepth($to.pos); depth > 0; depth--) {
    const node = $from.node(depth);
    const start = $from.start(depth);
    if (node.type.name === "table") {
      // Multiple selected cells have independent ranges. A continuous text
      // selection could remove row boundaries on replacement.
      const { map } = TableMap.get(node);
      return CellSelection.create(doc, start + map[0], start + map[map.length - 1]);
    }
    if (!containers.has(node.type.name)) continue;
    const end = $from.end(depth);
    const range = TextSelection.between(doc.resolve(start), doc.resolve(end));
    // TextSelection.between can look outside an atom-only block for a cursor.
    // Consume the shortcut without expanding beyond that block in this case.
    return range.from >= start && range.to <= end ? range : selection;
  }
  return null;
}

function selectContainer(view: EditorView, event: Event): boolean {
  if (event.defaultPrevented || view.composing || event.target !== view.dom) return false;
  const selection = containerSelection(view.state.selection);
  if (!selection) return false;
  event.preventDefault();
  if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection));
  // Returning true also consumes an empty code block and a repeated select-all.
  return true;
}

export function handleScopedSelectAll(view: EditorView, event: KeyboardEvent): boolean {
  return !isImeComposing(event) && matchesBinding(event, "Mod+A") && selectContainer(view, event);
}

// WebKit's Edit → Select All skips keydown and sends selectstart to the
// editing host. Shift+arrows target text nodes. Leave pointer drags alone,
// including drags that start on padding rather than on text.
export function handleNativeSelectStart(view: EditorView, event: Event): boolean {
  if (!event.cancelable || !view.hasFocus() || view.dom.matches(":active")) return false;
  return selectContainer(view, event);
}
