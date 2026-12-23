import { useCallback, useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";

interface MinimapBlock {
  pos: number;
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
  editor.state.doc.forEach((node, offset) => {
    if (blocks.length >= 160) return;
    const text = node.textContent.replace(/\s+/g, " ").trim();
    const label = text || (node.type.name === "horizontalRule" ? "———" : node.type.name);
    blocks.push({
      pos: offset,
      kind: node.type.name,
      text: label.slice(0, 60),
      width: Math.min(100, Math.max(14, label.length * 4.4)),
    });
  });
  return blocks;
}

export function EditorMinimap({ editor }: { editor: Editor }) {
  const [blocks, setBlocks] = useState<MinimapBlock[]>(() => collectBlocks(editor));
  const [viewport, setViewport] = useState({ top: 0, height: 20 });

  const refresh = useCallback(() => {
    setBlocks(collectBlocks(editor));
  }, [editor]);

  useEffect(() => {
    refresh();
    editor.on("update", refresh);
    return () => {
      editor.off("update", refresh);
    };
  }, [editor, refresh]);

  useEffect(() => {
    const scroller = document.getElementById("editor-scroll");
    if (!scroller) return;
    const updateViewport = () => {
      const total = Math.max(1, scroller.scrollHeight);
      const ratio = scroller.clientHeight / total;
      setViewport({
        top: Math.min(100, Math.max(0, (scroller.scrollTop / total) * 100)),
        height: Math.min(100, Math.max(6, ratio * 100)),
      });
    };
    updateViewport();
    scroller.addEventListener("scroll", updateViewport, { passive: true });
    window.addEventListener("resize", updateViewport);
    return () => {
      scroller.removeEventListener("scroll", updateViewport);
      window.removeEventListener("resize", updateViewport);
    };
  }, [blocks.length]);

  const jump = (block: MinimapBlock) => {
    const maxPos = Math.max(0, editor.state.doc.content.size);
    const target = Math.min(block.pos + 1, maxPos);
    editor.chain().focus().setTextSelection(target).scrollIntoView().run();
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
        style={{ top: `${viewport.top}%`, height: `${viewport.height}%` }}
      />
      <div className="minimap-track">
        {blocks.length === 0 ? (
          <span className="minimap-empty">空文档</span>
        ) : (
          blocks.map((block, index) => (
            <button
              key={`${block.pos}-${index}`}
              type="button"
              className={`minimap-block ${kindClass(block.kind)}`}
              style={{ width: `${block.width}%` }}
              title={block.text}
              aria-label={block.text}
              onClick={() => jump(block)}
            />
          ))
        )}
      </div>
    </aside>
  );
}
