import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

// One short-lived map per pane. Keep coordinates only, never a document or DOM snapshot.
export function rememberPosition(editor: Editor, scroller: HTMLElement, hash: string) {
  const { selection, doc } = editor.state;
  const { top, left, width, height } = scroller.getBoundingClientRect();
  const scroll = scroller.scrollTop;
  const range = selection instanceof TextSelection
    ? { anchor: selection.anchor, head: selection.head } : null;
  const y = range ? editor.view.coordsAtPos(range.head).top - top : -1;
  const visible = y >= 0 && y < height;
  // When reading with the caret off-screen, follow a line of text instead.
  let line = null;
  if (scroll > 0) {
    const pos = visible ? range?.head : editor.view.posAtCoords({
      left: left + width / 2, top: top + height / 3,
    })?.pos;
    if (pos != null) line = { pos, offset: visible ? y : editor.view.coordsAtPos(pos).top - top };
  }
  return { hash, size: doc.content.size, range, visible, scroll, line };
}

export type ReadingPosition = ReturnType<typeof rememberPosition>;

export function savedSelection(doc: Editor["state"]["doc"], saved: ReadingPosition) {
  const { range, size } = saved;
  if (size !== doc.content.size || !range || !doc.resolve(range.anchor).parent.inlineContent ||
      !doc.resolve(range.head).parent.inlineContent) return;
  return TextSelection.create(doc, range.anchor, range.head);
}

export function resumePosition(editor: Editor, scroller: HTMLElement, saved: ReadingPosition) {
  const { line, visible } = saved;
  const { view } = editor;
  const { doc, tr } = editor.state;
  // A Markdown round trip may have normalised a paragraph. Don't guess a range.
  if (saved.size !== doc.content.size) {
    scroller.scrollTop = saved.scroll;
    return;
  }
  const target = savedSelection(doc, saved);
  if (target) {
    if (!target.eq(editor.state.selection)) view.dispatch(tr.setSelection(target));
    if (visible && editor.isEditable &&
        !document.activeElement?.closest("input, textarea, [role=dialog], dialog, .ai-panel")) {
      view.focus();
    }
  }
  // The closing board restores its own scroll offset in sync with the fold.
  if (scroller.querySelector("[data-wb-leaving]")) return;
  scroller.scrollTop = saved.scroll;
  if (!line) return;
  // Late image/diagram layout can shift a whole paragraph. Stop correcting as
  // soon as the reader takes over, even when an asset is still decoding.
  const align = () => {
    if (editor.isDestroyed || editor.state.doc !== doc) return;
    const dy = view.coordsAtPos(line.pos).top - scroller.getBoundingClientRect().top - line.offset;
    if (Math.abs(dy) >= 1) scroller.scrollTop += dy;
  };
  align();
  const observer = new ResizeObserver(align);
  observer.observe(view.dom);
  const events = new AbortController();
  const stop = () => {
    events.abort();
    observer.disconnect();
    clearTimeout(timer);
  };
  const timer = window.setTimeout(stop, 1800);
  for (const type of ["pointerdown", "keydown", "wheel", "beforeinput", "touchstart"]) {
    window.addEventListener(type, stop, { signal: events.signal, capture: true, passive: true });
  }
  return stop;
}
