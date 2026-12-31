import { memo, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { subscribeDocumentTree } from "../lib/editorBridge";

interface MinimapBlock {
  kind: string;
  text: string;
  width: number;
}

function kindClass(kind: string): string {
  if (kind.startsWith("heading")) return `is-${kind}`;
  if (kind === "codeBlock") return "is-code";
  if (kind === "blockquote") return "is-quote";
  if (kind === "table") return "is-table";
  if (kind === "horizontalRule") return "is-rule";
  if (kind === "image") return "is-image";
  if (kind.includes("List")) return "is-list";
  return "is-paragraph";
}

function collectBlocks(editor: Editor): MinimapBlock[] {
  const blocks: MinimapBlock[] = [];
  const doc = editor.state.doc;
  for (let i = 0; i < Math.min(160, doc.childCount); i++) {
    const node = doc.child(i);
    const text = node.textContent.replace(/\s+/g, " ").trim();
    const label = text || (node.type.name === "horizontalRule" ? "———" : node.type.name);
    blocks.push({
      kind: node.type.name === "heading" ? "heading" + node.attrs.level : node.type.name,
      text: label.slice(0, 60),
      width: Math.min(100, Math.max(14, label.length * 4.4)),
    });
  }
  return blocks;
}

export const EditorMinimap = memo(function EditorMinimap({ editor }: { editor: Editor }) {
  const [blocks, setBlocks] = useState<MinimapBlock[]>([]);
  const viewport = useRef<HTMLDivElement>(null);

  // Share the outline's refresh cadence, including silent page loads.
  useLayoutEffect(() => {
    let last: Editor["state"]["doc"] | undefined;
    const refresh = () => {
      if (editor.isDestroyed || last === editor.state.doc) return;
      last = editor.state.doc;
      setBlocks(collectBlocks(editor));
    };
    refresh();
    return subscribeDocumentTree(refresh);
  }, [editor]);

  useLayoutEffect(() => {
    const scroller = editor.view.dom.closest<HTMLElement>(".editor-scroll");
    const marker = viewport.current;
    const track = marker?.parentElement;
    if (!scroller || !track || !marker) return;
    let frame = 0;
    const updateViewport = () => {
      frame = 0;
      const total = Math.max(1, scroller.scrollHeight);
      const visible = scroller.clientHeight;
      const height = Math.min(1, Math.max(.06, visible / total));
      const progress = Math.min(1, Math.max(0, scroller.scrollTop / Math.max(1, total - visible)));
      const y = track.clientHeight * (1 - height) * progress;
      marker.style.height = height * 100 + "%";
      marker.style.transform = `translate3d(0, ${y}px, 0)`;
    };
    // Only move the indicator while scrolling. Leave the block list alone.
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(updateViewport);
    };
    updateViewport();
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);
    observer.observe(editor.view.dom);
    observer.observe(track);
    scroller.addEventListener("scroll", schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scroller.removeEventListener("scroll", schedule);
    };
  }, [editor]);

  const jump = (index: number) => {
    // Resolve against the live document, even before the next outline refresh.
    const doc = editor.state.doc;
    if (index >= doc.childCount) return;
    let target = 1;
    for (let i = 0; i < index; i++) target += doc.child(i).nodeSize;
    editor.chain().setTextSelection(target).scrollIntoView().run();
    editor.view.focus();
  };

  return (
    <aside
      className="editor-minimap"
      aria-label="文档小地图"
      contentEditable={false}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div
        className="minimap-viewport"
        ref={viewport}
        style={{ top: 0 }}
      />
      <div className="minimap-track">
        {blocks.length === 0 ? (
          <span className="minimap-empty">空文档</span>
        ) : (
          blocks.map((block, index) => (
            <button
              key={index}
              type="button"
              className={`minimap-block ${kindClass(block.kind)}`}
              style={{ width: `${block.width}%` }}
              title={block.text}
              aria-label={block.text}
              onClick={() => jump(index)}
            />
          ))
        )}
      </div>
    </aside>
  );
});
