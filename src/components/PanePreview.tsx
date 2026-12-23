import { useEffect, useMemo, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { FileText, X } from "lucide-react";

import { ipc } from "../lib/ipc";
import { displayName, prepareMarkdownForEditor, splitFrontmatter } from "../lib/markdown";
import type { PaneInfo } from "../lib/types";
import { useAppStore } from "../store/app";
import { editorExtensions } from "./Editor";

function PreviewDocument({ markdown }: { markdown: string }) {
  const body = useMemo(
    () => prepareMarkdownForEditor(splitFrontmatter(markdown).body),
    [markdown],
  );
  const editor = useEditor({
    extensions: editorExtensions,
    editable: false,
    editorProps: {
      attributes: {
        class: "tome-prose pane-preview-prose",
        spellcheck: "false",
      },
    },
    content: "",
  });

  useEffect(() => {
    if (!editor) return;
    editor.commands.setContent(body.length > 0 ? body : "", {
      contentType: "markdown",
      emitUpdate: false,
    });
    editor.setEditable(false, false);
  }, [editor, body]);

  if (!editor) {
    return <div className="pane-preview-empty">正在加载预览…</div>;
  }
  return (
    <div className="pane-preview-editor" aria-hidden="true">
      <EditorContent editor={editor} />
    </div>
  );
}

export function PanePreviewCard({
  pane,
  panesCount,
  onActivate,
  onClose,
}: {
  pane: PaneInfo;
  panesCount: number;
  onActivate: () => void;
  onClose: () => void;
}) {
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const vaultTick = useAppStore((s) => s.vaultTick);
  const activePage = useAppStore((s) => s.page);
  const [content, setContent] = useState<string | null>(null);
  const path = pane.path;
  const liveContent =
    activePage && path && activePage.path === path ? activePage.content : null;

  useEffect(() => {
    let cancelled = false;
    if (!path || !spaceId) {
      setContent(null);
      return;
    }
    ipc
      .vaultRead(spaceId, path)
      .then((page) => {
        if (!cancelled) setContent(page.content);
      })
      .catch(() => {
        if (!cancelled) setContent(null);
      });
    return () => {
      cancelled = true;
    };
  }, [path, spaceId, vaultTick]);

  const body = liveContent ?? content;

  return (
    <section
      className={`content-card pane-preview-card${panesCount > 1 ? " is-split-active" : ""}`}
      role="button"
      tabIndex={0}
      title={path ? `点击编辑 · ${path}` : "空面板"}
      onClick={onActivate}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onActivate();
        }
      }}
    >
      <header className="pane-preview-head">
        <span className="pane-preview-title">
          <FileText size={14} />
          <span>{path ? displayName(path) : "空面板"}</span>
        </span>
        {path && <span className="pane-preview-hint">点击编辑</span>}
        <button
          type="button"
          className="icon-btn pane-close-btn"
          title="关闭面板 (⌃⇧−)"
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          <X size={14} />
        </button>
      </header>
      <div className="pane-preview-scroll">
        {!path ? (
          <div className="pane-preview-empty">
            从侧栏拖动页面到这里，或点击此面板后在侧栏选择页面。
          </div>
        ) : body == null ? (
          <div className="pane-preview-empty">正在加载…</div>
        ) : (
          <PreviewDocument markdown={body} />
        )}
      </div>
    </section>
  );
}
