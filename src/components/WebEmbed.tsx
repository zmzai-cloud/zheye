import { Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowUpRight, Copy, Globe, Link2, Maximize2, Minimize2, PanelsTopLeft, RefreshCw } from "lucide-react";
import { useState } from "react";
import { linkParagraph, webTarget } from "../lib/webEmbed";
import { useAppStore } from "../store/app";

function WebEmbedView({ node, editor, getPos }: NodeViewProps) {
  const [large, setLarge] = useState(false);
  const [reload, setReload] = useState(0);
  const target = webTarget(node.attrs.href);
  if (!target) return <NodeViewWrapper>无法嵌入此地址</NodeViewWrapper>;
  const { board, host, href } = target;
  const label = board ? "tldraw 白板" : host;
  const open = async () => {
    try {
      if (isTauri()) await invoke("plugin:opener|open_url", { url: href });
      else window.open(href, "_blank", "noopener,noreferrer");
    } catch {
      useAppStore.getState().toast("无法打开网页，请复制链接到浏览器", "error");
    }
  };
  const asLink = () => {
    const from = getPos();
    if (from === undefined || !editor.isEditable) return;
    editor.chain().focus().insertContentAt({ from, to: from + node.nodeSize },
      linkParagraph(href, node.attrs.label, board ? "zheye:link" : null)).run();
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(href);
      useAppStore.getState().toast("已复制链接", "success");
    } catch {
      useAppStore.getState().toast("无法复制链接", "error");
    }
  };
  return (
    <NodeViewWrapper
      className="web-embed"
      contentEditable={false}
      data-embed-href={href}
      data-embed-label={label}
    >
      <div className="web-embed-bar" onMouseDown={event => event.preventDefault()}>
        {board ? <PanelsTopLeft size={15} /> : <Globe size={15} />}
        <span title={href}>{label}</span>
        <button type="button" title="重新加载" onClick={() => setReload(n => n + 1)}><RefreshCw size={14} /></button>
        <button type="button" title="复制链接" onClick={copy}><Copy size={14} /></button>
        {editor.isEditable && <button type="button" title="转为链接" onClick={asLink}><Link2 size={15} /></button>}
        <button type="button" title={large ? "恢复高度" : "展开预览"} onClick={() => setLarge(!large)}>
          {large ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        <button type="button" title="在浏览器打开" onClick={open}><ArrowUpRight size={17} /></button>
      </div>
      <iframe key={href + reload} title={label} src={href} loading="lazy" referrerPolicy="no-referrer"
        className={large ? "is-large" : ""}
        sandbox={board ? "allow-scripts allow-same-origin" : "allow-scripts"} />
      {!board && <button type="button" className="web-fallback" onClick={open}>网页无法显示？在浏览器打开 ↗</button>}
    </NodeViewWrapper>
  );
}

export const WebEmbed = Node.create({
  name: "webEmbed",
  group: "block",
  atom: true,
  addAttributes: () => ({ href: { default: "" }, label: { default: "" }, title: { default: null } }),
  renderHTML: ({ node }) => ["p", {}, node.attrs.href],
  renderText: ({ node }) => node.attrs.href,
  addNodeView: () => ReactNodeViewRenderer(WebEmbedView),
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin({
      props: {
        decorations({ doc }) {
          if (!editor.isEditable) return null;
          const buttons: Decoration[] = [];
          doc.forEach((block, pos) => {
            const text = block.firstChild;
            if (block.type.name !== "paragraph" || block.childCount !== 1 || !text?.isText ||
                text.marks.length > 1 || (text.marks.length && text.marks[0].type.name !== "link")) return;
            const mark = text.marks[0];
            const href = mark?.attrs.href ?? text.textContent;
            if (href !== text.textContent || !webTarget(href) ||
                (mark?.attrs.title && mark.attrs.title !== "zheye:link")) return;
            buttons.push(Decoration.widget(pos + block.nodeSize - 1, (view, getPos) => {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "embed-action";
              button.textContent = "嵌入";
              button.onmousedown = event => event.preventDefault();
              button.onclick = () => {
                const end = getPos();
                if (end === undefined || !view.editable) return;
                const start = view.state.doc.resolve(end).before();
                editor.chain().focus().insertContentAt({ from: start, to: end + 1 }, {
                  type: "webEmbed", attrs: { href, label: href, title: "zheye:embed" },
                }).run();
              };
              return button;
            }, { key: href, marks: [], stopEvent: () => true }));
          });
          return DecorationSet.create(doc, buttons);
        },
      },
    })];
  },
});
