import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  EditorContent,
  Extension,
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type Editor,
  type NodeViewProps,
} from "@tiptap/react";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import Image from "@tiptap/extension-image";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Blockquote } from "@tiptap/extension-blockquote";
import { TaskItem } from "@tiptap/extension-task-item";
import { TableKit } from "@tiptap/extension-table";
import { diagramTemplates } from "./diagramTemplates";
import { SlashMenu, filteredCommands, type SlashCommand } from "./SlashMenu";
import { Select } from "./Select";
import { WebEmbed } from "./WebEmbed";
import { expandWebLinks, linkParagraph, pastedFrame, webTarget } from "../lib/webEmbed";
import { ImagePreview } from "./ImagePreview";
import { reducedMotion, settle, trackCaret } from "../lib/motion";
import { inlineMarks, serializeMarkdown } from "../lib/inlineMarks";
import { TaskListWithFastMarkdown } from "../lib/fastTaskList";
import { TableWithFastMarkdown } from "../lib/fastTable";
import { Placeholder } from "@tiptap/extension-placeholder";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  PenLine,
  GripVertical,
  Plus,
  Sparkles,
  Strikethrough,
  Underline,
} from "lucide-react";

import {
  clearEditorBridge,
  emitDocumentTreeChange,
  setEditorBridge,
} from "../lib/editorBridge";
import { buildMindMapTree } from "../lib/mindmap";
import {
  ANNOTATION_STYLES,
  annotationStyleLabel,
} from "../lib/annotations";
import { ipc, pickImageFiles } from "../lib/ipc";
import { imageFilesFromData, tsvToTableHtml } from "../lib/clipboard";
import { isImeComposing } from "../lib/keyboard";
import { handleNativeSelectStart, handleScopedSelectAll } from "../lib/selectAll";
import {
  countWords,
  displayName,
  joinFrontmatter,
  prepareMarkdownForEditor,
  splitFrontmatter,
} from "../lib/markdown";
import type { PageContent, TreeNode } from "../lib/types";
import { useAppStore, type MenuItem, type OutlineItem } from "../store/app";
import { MermaidDiagram } from "./MermaidDiagram";
import { EditorMinimap } from "./EditorMinimap";
import { boardPreview } from "./whiteboardPreview";
import { useDrawingTheme } from "./useDrawingTheme";
import { resolveAssetSpacePath } from "../lib/whiteboard";
import {
  ColumnsBlock,
  CardEmbed,
  DetailsBlock,
  FootnoteDef,
  FootnoteRef,
  MathBlock,
  MathInline,
} from "./ExtendedNodes";

const SourceEditor = lazy<typeof import("./SourceEditor").SourceEditor>(async () => {
  const { SourceEditor } = await import("./SourceEditor").catch(() => ({ SourceEditor: SourceLoadError }));
  return { default: SourceEditor };
});

function SourceLoadError() {
  useEffect(() => {
    const store = useAppStore.getState();
    if (!store.sourceMode) return;
    store.toggleSourceMode();
    store.toast("源码编辑器加载失败，已返回文档模式，请重新启动折页后再试", "error");
  }, []);
  return <></>;
}

function ImageNodeView({ node, selected, editor }: NodeViewProps) {
  const src = typeof node.attrs.src === "string" ? node.attrs.src : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const [resolved, setResolved] = useState<string | null>(null);
  const [preview, setPreview] = useState<HTMLImageElement | null>(null);
  const [assetTick, setAssetTick] = useState(0);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const attrs = editor.options.editorProps.attributes;
  const documentPath = typeof attrs === "function" ? undefined : attrs?.["data-page-path"];
  const pagePath = useAppStore((s) => documentPath ?? s.page?.path ?? null);
  const openWhiteboard = useAppStore((s) => s.openWhiteboard);
  const isWhiteboard = src.toLowerCase().endsWith(".excalidraw.svg");
  const darkBoard = useDrawingTheme(isWhiteboard) === "dark" && isWhiteboard;
  const boardPath = isWhiteboard && pagePath ? resolveAssetSpacePath(pagePath, src) : undefined;
  const editBoard = (el: HTMLElement) => {
    if (!boardPath || !editor.isEditable) return;
    void openWhiteboard(boardPath, el.closest<HTMLElement>(".is-whiteboard") ?? undefined);
  };

  useEffect(() => {
    if (!boardPath) return;
    const onUpdated = (e: Event) => {
      if ((e as CustomEvent).detail === boardPath) setAssetTick(value => value + 1);
    };
    window.addEventListener("tome-asset-updated", onUpdated);
    return () => window.removeEventListener("tome-asset-updated", onUpdated);
  }, [boardPath]);

  useEffect(() => {
    let cancelled = false;
    if (!src) {
      setResolved(null);
      return;
    }
    if (/^(https?:|data:)/.test(src)) {
      setResolved(src);
      return;
    }
    if (!activeSpaceId || !pagePath) {
      setResolved(null);
      return;
    }
    ipc
      .vaultReadAsset(activeSpaceId, pagePath, src)
      .then(url => isWhiteboard && !cancelled ? boardPreview(url, darkBoard) : url)
      .then((url) => {
        if (!cancelled) setResolved(url);
      })
      .catch(() => {
        if (!cancelled) setResolved(null);
      });
    return () => {
      cancelled = true;
    };
  }, [src, activeSpaceId, pagePath, assetTick, isWhiteboard, darkBoard]);

  return (
    <NodeViewWrapper
      className={`tome-image-node${selected ? " is-selected" : ""}${isWhiteboard ? " is-whiteboard" : ""}`}
      data-drag-handle
      data-board-path={boardPath}
      onDoubleClick={(event: React.MouseEvent) => {
        if (!isWhiteboard || !activeSpaceId || !pagePath) return;
        event.preventDefault();
        event.stopPropagation();
        editBoard(event.currentTarget as HTMLElement);
      }}
    >
      {resolved ? (
        <img src={resolved} alt={alt} draggable={false}
          role="button" tabIndex={0}
          aria-label={isWhiteboard ? "编辑手绘白板" : `放大查看${alt || "图片"}`}
          onClick={(event) => {
            if (!isWhiteboard && event.currentTarget.naturalWidth) setPreview(event.currentTarget);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              if (isWhiteboard) editBoard(event.currentTarget);
              else if (event.currentTarget.naturalHeight) setPreview(event.currentTarget);
            }
          }}
        />
      ) : (
        <div className="tome-image-fallback">{alt || src || "图片"}</div>
      )}
      {isWhiteboard && editor.isEditable && (
        <button type="button" className="wb-edit" onMouseDown={event => event.preventDefault()}
          onClick={event => editBoard(event.currentTarget)}>编辑白板</button>
      )}
      {preview && <ImagePreview source={preview} onClose={() => setPreview(null)} />}
      {alt && <figcaption>{alt}</figcaption>}
    </NodeViewWrapper>
  );
}

const 折页Image = Image.extend({
  addNodeView() {
    return ReactNodeViewRenderer(ImageNodeView);
  },
});

const CODE_LANGUAGES = [
  { value: "", label: "纯文本" },
  { value: "javascript", label: "JavaScript" },
  { value: "typescript", label: "TypeScript" },
  { value: "python", label: "Python" },
  { value: "rust", label: "Rust" },
  { value: "bash", label: "Bash" },
  { value: "json", label: "JSON" },
  { value: "html", label: "HTML" },
  { value: "css", label: "CSS" },
  { value: "sql", label: "SQL" },
  { value: "go", label: "Go" },
  { value: "yaml", label: "YAML" },
  { value: "markdown", label: "Markdown" },
  { value: "mermaid", label: "Mermaid" },
];

function parseEditorDocument(editor: Editor, markdown: string) {
  const manager = editor.markdown;
  if (!manager) throw new Error("markdown manager unavailable");
  return editor.schema.nodeFromJSON(expandWebLinks(manager.parse(markdown)));
}

/**
 * Replace the whole ProseMirror document from Markdown without polluting the
 * undo stack on page/source loads (`history: false`), or as one distinct undo
 * step for agent writes (`history: true`).
 */
function replaceEditorDocument(
  editor: Editor,
  markdown: string,
  options: { history: boolean; emitUpdate: boolean },
) {
  try {
    const doc = parseEditorDocument(editor, markdown);
    const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, doc.content);
    if (options.history) {
      closeHistory(tr);
    } else {
      tr.setMeta("addToHistory", false);
    }
    if (!options.emitUpdate) tr.setMeta("preventUpdate", true);
    editor.view.dispatch(tr);
  } catch {
    editor.commands.setContent(markdown, {
      contentType: "markdown",
      emitUpdate: options.emitUpdate,
    });
  }
}

function CodeBlockView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const [copied, setCopied] = useState(false);
  const [mermaidEditing, setMermaidEditing] = useState(false);
  const language = typeof node.attrs.language === "string" ? node.attrs.language : "";
  const known = CODE_LANGUAGES.some((item) => item.value === language);
  const isMermaid = language === "mermaid";
  const [showHtml, setShowHtml] = useState(false);
  const htmlPreview = language === "html" && showHtml;
  const hideSource = (isMermaid && !mermaidEditing) || htmlPreview;
  const focusSource = useRef(false);
  useLayoutEffect(() => {
    if (!focusSource.current || hideSource) return;
    focusSource.current = false;
    const pos = getPos();
    if (pos == null || editor.isDestroyed || !editor.isEditable) return;
    // The toolbar prevents mousedown focus. Move the caret into the newly
    // visible source before a keyboard command can reach the previous block.
    editor.commands.setTextSelection(pos + 1);
    editor.view.focus();
  }, [hideSource, editor, getPos]);
  const previewDoc = useMemo(() => {
    if (!htmlPreview) return "";
    const template = document.createElement("template");
    template.innerHTML = node.textContent;
    template.content.querySelectorAll("base,meta,script,iframe,object,embed,link,form").forEach(el => el.remove());
    template.content.querySelectorAll("a,area").forEach(el => el.removeAttribute("href"));
    return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">${template.innerHTML}`;
  }, [htmlPreview, node]);

  const copyCode = async () => {
    const text = node.textContent;
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      area.remove();
    }
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } else {
      useAppStore.getState().toast("复制代码失败", "error");
    }
  };

  return (
    <NodeViewWrapper className="tome-code-block">
      <div className="code-block-toolbar" contentEditable={false}>
        <Select
          className="code-lang-select"
          variant="code"
          ariaLabel="代码语言"
          value={language}
          options={[
            ...CODE_LANGUAGES.map((item) => ({ value: item.value, label: item.label })),
            ...(language && !known ? [{ value: language, label: language }] : []),
          ]}
          onChange={(next) => updateAttributes({ language: next || null })}
        />
        <button
          type="button"
          className="code-copy-btn"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void copyCode()}
        >
          {copied ? "已复制" : "复制"}
        </button>
        {language === "html" && (
          <button type="button" className="code-mermaid-btn" onMouseDown={event => event.preventDefault()}
            onClick={() => {
              focusSource.current = htmlPreview;
              setShowHtml(value => !value);
            }}>
            {htmlPreview ? "编辑源码" : "预览 HTML"}
          </button>
        )}
        {isMermaid && (
          <button
            type="button"
            className="code-mermaid-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              focusSource.current = !mermaidEditing;
              setMermaidEditing((value) => !value);
            }}
          >
            {mermaidEditing ? "完成预览" : "编辑源码"}
          </button>
        )}
      </div>
      {htmlPreview && <div contentEditable={false}>
        <iframe className="html-preview" title="HTML 静态预览" sandbox="" referrerPolicy="no-referrer" srcDoc={previewDoc} />
      </div>}
      {isMermaid && !mermaidEditing && (
        <div className="mermaid-preview-wrap" contentEditable={false}>
          <MermaidDiagram code={node.textContent} />
        </div>
      )}
      <pre className={hideSource ? "is-mermaid-hidden" : undefined}>
        <NodeViewContent className="code-block-content" />
      </pre>
    </NodeViewWrapper>
  );
}

const 折页CodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
});

const 折页Blockquote = Blockquote.extend({
  renderMarkdown(node: any, helpers: any) {
    if (!node.content) return "";
    const result: string[] = [];
    let first = true;
    node.content.forEach((child: any, index: number) => {
      let rendered = String(
        helpers.renderChild?.(child, index) ?? helpers.renderChildren([child]) ?? "",
      );
      if (first) {
        first = false;
        rendered = rendered.replace(
          /^\\\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\\\]/i,
          (marker: string) => marker.replace(/\\/g, ""),
        );
      }
      result.push(
        rendered
          .split("\n")
          .map((line: string) => (line.trim() === "" ? ">" : `> ${line}`))
          .join("\n"),
      );
    });
    return result.join("\n>\n");
  },
});

function flattenPagePaths(nodes: TreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.kind === "page") out.push(node.path);
    if (node.children?.length) flattenPagePaths(node.children, out);
  }
  return out;
}

const 折页Links = Extension.create({
  name: "tomeLinks",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("tomeLinks"),
        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos, parent) => {
              if (!node.isText) return;
              if (parent?.type.name === "codeBlock") return;
              if (node.marks.some((mark) => mark.type.name === "code")) return;
              const text = node.text ?? "";
              const wikiRe = /\[\[([^\]\n]+)\]\]/g;
              let match: RegExpExecArray | null;
              while ((match = wikiRe.exec(text))) {
                const target = match[1].split("|")[0].split("#")[0].trim();
                if (!target) continue;
                decorations.push(
                  Decoration.inline(pos + match.index, pos + match.index + match[0].length, {
                    class: "tome-wikilink",
                    "data-wikilink": target,
                  }),
                );
              }
              const tagRe = /(^|\s)(#[\p{L}\p{N}_/-]+)/gu;
              while ((match = tagRe.exec(text))) {
                const full = match[2];
                const tag = full.slice(1).replace(/\/+$/, "");
                if (!tag) continue;
                const start = match.index + match[1].length;
                decorations.push(
                  Decoration.inline(pos + start, pos + start + tag.length + 1, {
                    class: "tome-tag",
                    "data-tag": tag,
                  }),
                );
              }
            });
            return DecorationSet.create(state.doc, decorations);
          },
          handleClick(_view, _pos, event) {
            const target = event.target as HTMLElement | null;
            const wikiElement = target?.closest?.("[data-wikilink]") as HTMLElement | null;
            if (wikiElement) {
              const raw = wikiElement.getAttribute("data-wikilink") ?? "";
              const store = useAppStore.getState();
              const paths = flattenPagePaths(store.tree);
              const normalize = (value: string) =>
                value.toLowerCase().replace(/\.(md|markdown)$/, "");
              const wanted = normalize(raw);
              const wantedBase = wanted.split("/").pop() ?? wanted;
              // A saved comparison may link to two notes with the same basename.
              const found = paths.find((path) => path === raw)
                ?? paths.find((path) => normalize(path) === wanted)
                ?? (!wanted.includes("/") && paths.find((path) => normalize(path).split("/").pop() === wantedBase));
              if (found) {
                event.preventDefault();
                void store.openPage(found);
                return true;
              }
              store.toast(`找不到双链目标「${raw}」`, "info");
              return true;
            }
            const tagElement = target?.closest?.("[data-tag]") as HTMLElement | null;
            if (tagElement) {
              const tag = tagElement.getAttribute("data-tag") ?? "";
              event.preventDefault();
              useAppStore.getState().openPaletteWithQuery(`#${tag}`);
              return true;
            }
            return false;
          },
        },
      }),
    ];
  },
});

const CALLOUT_TYPES = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"] as const;

const 折页Callouts = Extension.create({
  name: "tomeCallouts",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("tomeCallouts"),
        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== "blockquote") return;
              const first = node.firstChild;
              if (!first || !first.isTextblock) return;
              const text = first.textContent;
              const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.exec(text);
              if (!match) return;
              const type = match[1].toUpperCase();
              if (!CALLOUT_TYPES.includes(type as (typeof CALLOUT_TYPES)[number])) return;
              decorations.push(
                Decoration.node(pos, pos + node.nodeSize, {
                  class: `tome-callout callout-${type.toLowerCase()}`,
                }),
              );
              const markerStart = pos + 2;
              decorations.push(
                Decoration.inline(markerStart, markerStart + match[0].length, {
                  class: "tome-callout-tag",
                }),
              );
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

const inkAnimKey = new PluginKey<DecorationSet>("tomeInkAnim");

const InkAnim = Extension.create({
  name: "tomeInkAnim",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: inkAnimKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, current) {
            const meta = tr.getMeta(inkAnimKey) as
              | { from?: number; to?: number; clear?: boolean }
              | undefined;
            if (meta?.clear) return DecorationSet.empty;
            if (
              meta &&
              typeof meta.from === "number" &&
              typeof meta.to === "number" &&
              meta.to > meta.from
            ) {
              return DecorationSet.create(tr.doc, [
                Decoration.inline(meta.from, meta.to, { class: "is-ink-anim" }),
              ]);
            }
            return current.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations(state) {
            return inkAnimKey.getState(state);
          },
        },
      }),
    ];
  },
});

export const editorExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: { openOnClick: false, autolink: true },
    codeBlock: false,
    blockquote: false,
  }),
  ...inlineMarks,
  TaskListWithFastMarkdown,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: false }),
  TableWithFastMarkdown.configure({ resizable: true }),
  折页Image,
  折页Links,
  折页Callouts,
  折页CodeBlock,
  折页Blockquote,
  MathInline,
  MathBlock,
  FootnoteRef,
  FootnoteDef,
  ColumnsBlock,
  CardEmbed,
  WebEmbed,
  DetailsBlock,
  InkAnim,
  Placeholder.configure({ placeholder: "输入 / 插入内容" }),
  Markdown,
];

interface SlashState {
  commands: SlashCommand[];
  child: number | null;
  from: number;
  to: number;
  query: string;
  index: number;
}

function executeSlashCommand(
  editor: Editor,
  command: SlashCommand,
  from: number,
  to: number,
) {
  const chain = editor.chain().focus().deleteRange({ from, to });
  const template = diagramTemplates.get(command.id);
  if (template) {
    chain.insertContent([
      { type: "codeBlock", attrs: { language: "mermaid" }, content: [{ type: "text", text: template }] },
      { type: "paragraph" },
    ]).run();
    return;
  }
  switch (command.id) {
    case "whiteboard":
      chain.run();
      void useAppStore.getState().newWhiteboard();
      return;
    case "h1":
      chain.setHeading({ level: 1 }).run();
      break;
    case "h2":
      chain.setHeading({ level: 2 }).run();
      break;
    case "h3":
      chain.setHeading({ level: 3 }).run();
      break;
    case "bullet":
      chain.toggleBulletList().run();
      break;
    case "ordered":
      chain.toggleOrderedList().run();
      break;
    case "task":
      chain.toggleTaskList().run();
      break;
    case "quote":
      chain.toggleBlockquote().run();
      break;
    case "callout":
    case "tip":
    case "important":
    case "warning":
    case "caution": {
      const type = command.id === "callout" ? "NOTE" : command.id.toUpperCase();
      chain.setBlockquote().insertContent(`[!${type}] `).run();
      break;
    }
    case "html":
      chain.setCodeBlock({ language: "html" }).run();
      break;
    case "date":
    case "time": {
      const now = new Date();
      const pad = (value: number) => String(value).padStart(2, "0");
      chain.insertContent(command.id === "date"
        ? `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
        : `${pad(now.getHours())}:${pad(now.getMinutes())}`).run();
      break;
    }
    case "wiki":
    case "link":
    case "embed": {
      chain.run();
      const { id } = command;
      const doc = editor.state.doc;
      useAppStore.getState().askText({
        title: id === "wiki" ? "插入页面双链" : id === "link" ? "插入网页链接" : "嵌入网页",
        initial: "",
        confirmLabel: "插入",
        placeholder: id === "wiki" ? "页面名或相对路径" : id === "link" ? "https://" : "HTTPS 地址或 iframe 嵌入代码",
        onSubmit: value => {
          if (editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc) return;
          if (id === "wiki") {
            const name = value.replace(/^\[\[|\]\]$/g, "").trim();
            if (!name || /[\[\]\n]/.test(name)) {
              useAppStore.getState().toast("请输入有效的页面名", "error");
              return;
            }
            editor.chain().focus().insertContent({ type: "text", text: `[[${name}]]` }).run();
            return;
          }
          const target = webTarget(value) ?? (id === "embed" ? pastedFrame(value) : null);
          if (!target) {
            useAppStore.getState().toast("请输入有效的 HTTPS 地址", "error");
            return;
          }
          const { href, board } = target;
          editor.chain().focus().insertContent(id === "link"
            ? linkParagraph(href, href, board ? "zheye:link" : null).content!
            : [{ type: "webEmbed", attrs: { href, label: href, title: board ? null : "zheye:embed" } },
              { type: "paragraph" }]).run();
        },
      });
      return;
    }
    case "code":
      chain.toggleCodeBlock().run();
      break;
    case "mermaid":
      chain.setCodeBlock({ language: "mermaid" }).run();
      break;
    case "table":
      chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      break;
    case "image":
      chain.run();
      void importImagesFromPicker(editor);
      return;
    case "formula":
      chain.run();
      useAppStore.getState().askText({
        title: "插入块级公式（LaTeX）",
        initial: "",
        confirmLabel: "插入",
        placeholder: "例如 E = mc^2",
        onSubmit: async (value) => {
          const latex = value.trim();
          if (!latex) return;
          const active = editor;
          if (!active || active.isDestroyed) return;
          active.chain().focus().insertContent({ type: "mathBlock", attrs: { latex } }).run();
        },
      });
      return;
    case "inline-formula":
      chain.run();
      useAppStore.getState().askText({
        title: "插入行内公式（LaTeX）",
        initial: "",
        confirmLabel: "插入",
        placeholder: "例如 a^2 + b^2 = c^2",
        onSubmit: async (value) => {
          const latex = value.trim();
          if (!latex) return;
          const active = editor;
          if (!active || active.isDestroyed) return;
          active.chain().focus().insertContent({ type: "mathInline", attrs: { latex } }).run();
        },
      });
      return;
    case "footnote":
      chain.run();
      useAppStore.getState().askText({
        title: "插入脚注",
        initial: "",
        confirmLabel: "插入",
        placeholder: "脚注内容",
        onSubmit: async (value) => {
          const content = value.trim();
          if (!content) return;
          const active = editor;
          if (!active || active.isDestroyed) return;
          let max = 0;
          active.state.doc.descendants((node) => {
            if (node.type.name === "footnoteDef") {
              const match = /^(\d+)$/.exec(String(node.attrs.label ?? ""));
              if (match) max = Math.max(max, Number(match[1]));
            }
          });
          const label = String(max + 1);
          active.chain().focus().insertContent({ type: "footnoteRef", attrs: { label } }).run();
          const end = active.state.doc.content.size;
          active
            .chain()
            .focus()
            .insertContentAt(end, { type: "footnoteDef", attrs: { label, content } })
            .run();
        },
      });
      return;
    case "columns":
      chain.run();
      editor
        .chain()
        .focus()
        .insertContent([
          { type: "columnsBlock", attrs: { left: "", right: "" } },
          { type: "paragraph" },
        ])
        .run();
      return;
    case "details":
      chain.run();
      editor
        .chain()
        .focus()
        .insertContent([
          {
            type: "detailsBlock",
            attrs: { summary: "折叠内容", content: "" },
          },
          { type: "paragraph" },
        ])
        .run();
      return;
    case "divider":
      chain.setHorizontalRule().run();
      break;
    default:
      chain.setParagraph().run();
  }
}

function imageExtensionFromMime(type: string): string | null {
  switch (type) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "image/svg+xml":
      return "svg";
    case "image/bmp":
      return "bmp";
    case "image/avif":
      return "avif";
    default:
      return null;
  }
}

function convertCallout(editor: Editor, topPos: number) {
  editor.chain().focus().setTextSelection(topPos + 1).setBlockquote().run();
  const { $from } = editor.state.selection;
  let blockquotePos: number | null = null;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === "blockquote") {
      blockquotePos = $from.before(depth);
      break;
    }
  }
  if (blockquotePos == null) return;
  const node = editor.state.doc.nodeAt(blockquotePos);
  if (!node || node.textContent.trimStart().startsWith("[!")) return;
  editor.chain().focus().insertContentAt(blockquotePos + 2, "[!NOTE] ").run();
}

function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  });
}

function imageAltFromName(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}

async function insertImageFiles(editor: Editor, files: File[], dropPos?: number) {
  const { activeSpaceId, page } = useAppStore.getState();
  if (!activeSpaceId || !page) return;
  const nodes: Array<Record<string, unknown>> = [];
  for (const file of files) {
    try {
      const base64 = await fileToBase64(file);
      const ext = imageExtensionFromMime(file.type) ?? "png";
      const name =
        file.name && file.name.includes(".")
          ? file.name
          : `image-${Date.now()}.${ext}`;
      const saved = await ipc.vaultSaveAsset(activeSpaceId, page.path, name, base64);
      nodes.push({
        type: "image",
        attrs: { src: saved.src, alt: imageAltFromName(name) },
      });
    } catch {
      useAppStore.getState().toast("插入图片失败", "error");
    }
  }
  if (nodes.length === 0) return;
  if (dropPos !== undefined) {
    editor.chain().focus().insertContentAt(dropPos, nodes).run();
  } else {
    editor.chain().focus().insertContent(nodes).run();
  }
}

async function importImagesFromPicker(editor: Editor) {
  const paths = await pickImageFiles();
  if (paths.length === 0) return;
  const { activeSpaceId, page } = useAppStore.getState();
  if (!activeSpaceId || !page) return;
  for (const source of paths) {
    try {
      const saved = await ipc.vaultImportImage(activeSpaceId, page.path, source);
      const name = source.split("/").pop() ?? "image";
      editor
        .chain()
        .focus()
        .setImage({ src: saved.src, alt: imageAltFromName(name) })
        .run();
    } catch {
      useAppStore.getState().toast("导入图片失败", "error");
    }
  }
}

function computeDocInfo(editor: Editor, fallbackTitle: string) {
  const text = editor.getText({ blockSeparator: "\n" });
  const wordCount = countWords(text);
  let title = "";
  const outline: OutlineItem[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      const level = Number(node.attrs.level ?? 1);
      const value = node.textContent.trim();
      if (level === 1 && !title && value) title = value;
      if (value && level <= 3) outline.push({ level, text: value, pos });
    }
  });
  return { title: title || fallbackTitle, wordCount, outline };
}

interface BlockHandleState {
  topPos: number;
  nodeSize: number;
  isText: boolean;
  left: number;
  top: number;
  nodeType: string;
}

function addParagraphBelow(editor: Editor, topPos: number, nodeSize: number) {
  const after = topPos + nodeSize;
  editor
    .chain()
    .focus()
    .insertContentAt(after, { type: "paragraph" })
    .setTextSelection(after + 1)
    .run();
}

function convertBlock(editor: Editor, topPos: number, kind: string) {
  const chain = editor.chain().focus().setTextSelection(topPos + 1);
  switch (kind) {
    case "h1":
      chain.setHeading({ level: 1 }).run();
      break;
    case "h2":
      chain.setHeading({ level: 2 }).run();
      break;
    case "h3":
      chain.setHeading({ level: 3 }).run();
      break;
    case "bullet":
      chain.setParagraph().toggleBulletList().run();
      break;
    case "ordered":
      chain.setParagraph().toggleOrderedList().run();
      break;
    case "task":
      chain.setParagraph().toggleTaskList().run();
      break;
    case "quote":
      chain.setParagraph().toggleBlockquote().run();
      break;
    case "code":
      chain.setCodeBlock().run();
      break;
    case "mermaid":
      chain.setCodeBlock({ language: "mermaid" }).run();
      break;
    default:
      chain.setParagraph().run();
  }
}

export function PageEditor({ preview, onActivate }: {
  preview?: Pick<PageContent, "content" | "hash" | "path">;
  onActivate?: () => void;
}) {
  const inactive = Boolean(preview);
  const pageVersion = useAppStore((s) => inactive ? -1 : s.page?.version ?? -1);
  const pagePath = useAppStore((s) => preview?.path ?? s.page?.path ?? "");
  const pageHash = useAppStore((s) => preview?.hash ?? s.page?.hash);
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const readOnly = useAppStore((s) => inactive || Boolean(s.readonlyPaths[pagePath]));
  const writing = useAppStore((s) => Boolean(s.aiWrite || s.whiteboard));
  const sourceMode = useAppStore((s) => !inactive && s.sourceMode);
  const minimap = useAppStore((s) => s.prefs.minimap);
  const markDirty = useAppStore((s) => s.markDirty);
  const setStats = useAppStore((s) => s.setStats);
  const setOutline = useAppStore((s) => s.setOutline);
  const openMenu = useAppStore((s) => s.openMenu);

  const frontmatterRef = useRef("");
  const loadedVersionRef = useRef(-1);
  const loadedFile = useRef<{ spaceId: string | null; path: string; hash: string } | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const statsTimerRef = useRef<number | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const slashRef = useRef<SlashState | null>(null);
  const sourceModeRef = useRef(false);
  const sourceTextRef = useRef("");
  const [sourceText, setSourceText] = useState("");
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [bubble, setBubble] = useState<{
    left: number;
    top: number;
    below: boolean;
  } | null>(null);
  const [tick, setTick] = useState(0);
  const [blockHandle, setBlockHandle] = useState<BlockHandleState | null>(null);
  const [blockDrop, setBlockDrop] = useState<{
    topPos: number;
    side: "before" | "after";
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const blockDragRef = useRef<{ topPos: number; nodeSize: number } | null>(null);
  const hideHandleTimer = useRef<number | null>(null);

  const cancelHideHandle = useCallback(() => {
    if (hideHandleTimer.current) {
      window.clearTimeout(hideHandleTimer.current);
      hideHandleTimer.current = null;
    }
  }, []);

  const scheduleHideHandle = useCallback(() => {
    cancelHideHandle();
    hideHandleTimer.current = window.setTimeout(() => {
      hideHandleTimer.current = null;
      setBlockHandle(null);
    }, 180);
  }, [cancelHideHandle]);

  const updateBlockHandle = useCallback((clientX: number, clientY: number) => {
    const active = editorRef.current;
    if (!active || slashRef.current) {
      setBlockHandle(null);
      return;
    }
    const view = active.view;
    const posInfo = view.posAtCoords({ left: clientX, top: clientY });
    if (!posInfo) {
      setBlockHandle(null);
      return;
    }
    const $pos = view.state.doc.resolve(posInfo.pos);
    if ($pos.depth < 1) {
      setBlockHandle(null);
      return;
    }
    const topPos = $pos.before(1);
    const node = view.state.doc.nodeAt(topPos);
    if (!node) {
      setBlockHandle(null);
      return;
    }
    const dom = view.nodeDOM(topPos);
    if (!(dom instanceof HTMLElement)) {
      setBlockHandle(null);
      return;
    }
    const rect = dom.getBoundingClientRect();
    const next: BlockHandleState = {
      topPos,
      nodeSize: node.nodeSize,
      isText: node.isTextblock,
      left: rect.left - 58,
      top: rect.top + (node.isTextblock ? 2 : 5),
      nodeType: node.type.name,
    };
    setBlockHandle((prev) =>
      prev &&
      prev.topPos === next.topPos &&
      prev.nodeType === next.nodeType &&
      Math.abs(prev.left - next.left) < 1 &&
      Math.abs(prev.top - next.top) < 1
        ? prev
        : next,
    );
  }, []);

  const openBlockMenu = useCallback(
    (event: React.MouseEvent, handle: BlockHandleState) => {
      const active = editorRef.current;
      if (!active) return;
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      const items: MenuItem[] = [];
      if (active.isActive("table")) {
        const tableStart = handle.topPos + 2;
        items.push(
          {
            label: "下方插入行",
            onSelect: () => {
              active.chain().focus().setTextSelection(tableStart).addRowAfter().run();
            },
          },
          {
            label: "右侧插入列",
            onSelect: () => {
              active.chain().focus().setTextSelection(tableStart).addColumnAfter().run();
            },
          },
          {
            label: "合并单元格",
            onSelect: () => {
              active.chain().focus().setTextSelection(tableStart).mergeCells().run();
            },
          },
          {
            label: "拆分单元格",
            onSelect: () => {
              active.chain().focus().setTextSelection(tableStart).splitCell().run();
            },
          },
          {
            label: "删除表格",
            danger: true,
            onSelect: () => {
              active.chain().focus().setTextSelection(tableStart).deleteTable().run();
            },
          },
          { label: "", separator: true },
        );
      }
      if (handle.isText) {
        items.push(
          { label: "正文", onSelect: () => convertBlock(active, handle.topPos, "paragraph") },
          { label: "标题 1", onSelect: () => convertBlock(active, handle.topPos, "h1") },
          { label: "标题 2", onSelect: () => convertBlock(active, handle.topPos, "h2") },
          { label: "标题 3", onSelect: () => convertBlock(active, handle.topPos, "h3") },
          { label: "无序列表", onSelect: () => convertBlock(active, handle.topPos, "bullet") },
          { label: "有序列表", onSelect: () => convertBlock(active, handle.topPos, "ordered") },
          { label: "任务列表", onSelect: () => convertBlock(active, handle.topPos, "task") },
          { label: "引用", onSelect: () => convertBlock(active, handle.topPos, "quote") },
          { label: "代码块", onSelect: () => convertBlock(active, handle.topPos, "code") },
          { label: "Mermaid 图", onSelect: () => convertBlock(active, handle.topPos, "mermaid") },
          {
            label: "高亮块 (Alert)",
            onSelect: () => {
              convertCallout(active, handle.topPos);
              setBlockHandle(null);
            },
          },
          { label: "", separator: true },
        );
      }
      items.push(
        {
          label: "在下方添加段落",
          onSelect: () => {
            addParagraphBelow(active, handle.topPos, handle.nodeSize);
            setBlockHandle(null);
          },
        },
        {
          label: "创建副本",
          onSelect: () => {
            const node = active.state.doc.nodeAt(handle.topPos);
            if (node) {
              active
                .chain()
                .focus()
                .insertContentAt(handle.topPos + handle.nodeSize, node.toJSON())
                .run();
            }
            setBlockHandle(null);
          },
        },
        { label: "", separator: true },
        {
          label: "删除",
          danger: true,
          onSelect: () => {
            active
              .chain()
              .focus()
              .deleteRange({ from: handle.topPos, to: handle.topPos + handle.nodeSize })
              .run();
            setBlockHandle(null);
          },
        },
      );
      openMenu(rect.left - 210, rect.top + 4, items);
    },
    [openMenu],
  );

  const resolveBlockDrop = (
    clientX: number,
    clientY: number,
  ): {
    topPos: number;
    nodeSize: number;
    side: "before" | "after";
    top: number;
    left: number;
    width: number;
  } | null => {
    const active = editorRef.current;
    if (!active) return null;
    const view = active.view;
    const posInfo = view.posAtCoords({ left: clientX, top: clientY });
    if (!posInfo) return null;
    const $pos = view.state.doc.resolve(posInfo.pos);
    let topPos: number | null = null;
    if ($pos.depth >= 1) {
      topPos = $pos.before(1);
    } else if ($pos.parent.type.name === "doc" && $pos.parent.childCount > 0) {
      let lastPos = 0;
      let lastSize = 0;
      $pos.parent.forEach((node, offset) => {
        lastPos = offset;
        lastSize = node.nodeSize;
      });
      const dom = view.nodeDOM(lastPos);
      if (dom instanceof HTMLElement) {
        const rect = dom.getBoundingClientRect();
        return {
          topPos: lastPos,
          nodeSize: lastSize,
          side: "after",
          top: rect.bottom,
          left: rect.left,
          width: rect.width,
        };
      }
      return null;
    }
    if (topPos == null) return null;
    const node = view.state.doc.nodeAt(topPos);
    if (!node) return null;
    const dom = view.nodeDOM(topPos);
    if (!(dom instanceof HTMLElement)) return null;
    const rect = dom.getBoundingClientRect();
    const side: "before" | "after" =
      clientY < rect.top + rect.height / 2 ? "before" : "after";
    return {
      topPos,
      nodeSize: node.nodeSize,
      side,
      top: side === "before" ? rect.top - 1 : rect.bottom - 1,
      left: rect.left,
      width: rect.width,
    };
  };

  const clearBlockDrag = () => {
    blockDragRef.current = null;
    setBlockDrop(null);
    if (editorRef.current) {
      editorRef.current.view.dom
        .querySelectorAll(".is-block-dragging")
        .forEach((el) => el.classList.remove("is-block-dragging"));
    }
  };

  const handleBlockDragOver = (event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes("application/x-tome-block")) return;
    const source = blockDragRef.current;
    if (!source) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const drop = resolveBlockDrop(event.clientX, event.clientY);
    if (!drop || drop.topPos === source.topPos) {
      setBlockDrop(null);
      return;
    }
    const insertPos = drop.side === "before" ? drop.topPos : drop.topPos + drop.nodeSize;
    if (insertPos >= source.topPos && insertPos <= source.topPos + source.nodeSize) {
      setBlockDrop(null);
      return;
    }
    setBlockDrop({
      topPos: drop.topPos,
      side: drop.side,
      top: drop.top,
      left: drop.left,
      width: drop.width,
    });
  };

  const handleBlockDragLeave = (event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes("application/x-tome-block")) return;
    const root = event.currentTarget as HTMLElement;
    const related = event.relatedTarget as Node | null;
    if (!related || !root.contains(related)) setBlockDrop(null);
  };

  const handleBlockDrop = (event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes("application/x-tome-block")) return;
    event.preventDefault();
    event.stopPropagation();
    const source = blockDragRef.current;
    const drop = resolveBlockDrop(event.clientX, event.clientY);
    const active = editorRef.current;
    clearBlockDrag();
    if (!source || !drop || !active || drop.topPos === source.topPos) return;
    const insertPos = drop.side === "before" ? drop.topPos : drop.topPos + drop.nodeSize;
    if (insertPos >= source.topPos && insertPos <= source.topPos + source.nodeSize) {
      return;
    }
    const node = active.state.doc.nodeAt(source.topPos);
    if (!node) return;
    const tr = active.state.tr.delete(source.topPos, source.topPos + source.nodeSize);
    const mapped = insertPos > source.topPos ? insertPos - source.nodeSize : insertPos;
    tr.insert(mapped, node);
    active.view.dispatch(tr);
    active.commands.focus();
  };

  const refreshStats = useCallback(
    (editor: Editor, immediate = false) => {
      const path = useAppStore.getState().page?.path;
      if (!path) return;
      const run = () => {
        statsTimerRef.current = null;
        if (editor.isDestroyed || editorRef.current !== editor || (sourceModeRef.current && !immediate)) return;
        const info = computeDocInfo(editor, displayName(path));
        setStats(info.title, info.wordCount);
        setOutline(info.outline);
        // Rebuild a visible map on the same cadence as the outline. Page loads
        // and exiting source mode bypass this debounce and emit no Tiptap update.
        emitDocumentTreeChange();
      };
      if (statsTimerRef.current) window.clearTimeout(statsTimerRef.current);
      if (immediate) run();
      else statsTimerRef.current = window.setTimeout(run, 120);
    },
    [setOutline, setStats],
  );

  const updateSlash = useCallback((editor: Editor) => {
    const { selection } = editor.state;
    const $from = selection.$from;
    if (!selection.empty || $from.parent.type.name !== "paragraph") {
      slashRef.current = null;
      setSlash(null);
      return;
    }
    const text = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
    const match = /^\/([\p{L}\p{N}_-]*)$/u.exec(text);
    if (!match) {
      slashRef.current = null;
      setSlash(null);
      return;
    }
    const commands = filteredCommands(match[1]);
    const next: SlashState = {
      child: null,
      commands,
      from: $from.start(),
      to: selection.from,
      query: match[1],
      index: 0,
    };
    slashRef.current = next;
    setSlash(next);
  }, []);

  const updateBubble = useCallback((editor: Editor) => {
    const { selection } = editor.state;
    const inSource = selection.$from.sameParent(selection.$to) && selection.$from.parent.type.name === "codeBlock";
    if (selection.empty || inSource || ("node" in selection && selection.$from.nodeAfter?.type.name === "image")) {
      setBubble(null);
      return;
    }
    const domSelection = window.getSelection();
    if (!domSelection || domSelection.rangeCount === 0) {
      setBubble(null);
      return;
    }
    const scroller = document.getElementById("editor-scroll")?.getBoundingClientRect();
    const rects = Array.from(domSelection.getRangeAt(0).getClientRects()).filter(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    // A wrapped or multi-paragraph selection has many rects; anchor to the
    // first part that is actually on screen instead of the bounding box.
    const anchor = rects.find((rect) =>
      scroller ? rect.bottom > scroller.top + 4 && rect.top < scroller.bottom - 4 : true,
    );
    if (!anchor) {
      setBubble(null);
      return;
    }
    const below = anchor.top < (scroller?.top ?? 0) + 96;
    const left = Math.min(
      Math.max(anchor.left + anchor.width / 2, 190),
      window.innerWidth - 190,
    );
    const top = below ? anchor.bottom + 10 : anchor.top - 10;
    setBubble((previous) =>
      previous && previous.left === left && previous.top === top && previous.below === below
        ? previous
        : { left, top, below },
    );
  }, []);

  const editor = useEditor({
    extensions: editorExtensions,
    editable: !readOnly,
    editorProps: {
      attributes: {
        class: inactive ? "tome-prose pane-preview-prose" : "tome-prose",
        "data-page-path": pagePath,
        spellcheck: "false",
      },
      handleDOMEvents: { selectstart: handleNativeSelectStart },
      handleKeyDown: (view, event) => {
        if (isImeComposing(event)) return false;
        if (handleScopedSelectAll(view, event)) return true;
        const current = slashRef.current;
        if (current && current.commands.length) {
          const { commands, index, child } = current;
          const parent = commands[index];
          const rows = child === null ? commands : parent.children!;
          const select = (next: SlashState | null) => {
            event.preventDefault();
            slashRef.current = next;
            setSlash(next);
            return true;
          };
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const delta = event.key === "ArrowDown" ? 1 : -1;
            const i = ((child ?? index) + delta + rows.length) % rows.length;
            return select(child === null ? { ...current, index: i } : { ...current, child: i });
          }
          // Consume Escape here before the window's focus-mode shortcut.
          if (event.key === "Escape") event.stopPropagation();
          if (child !== null && (event.key === "ArrowLeft" || event.key === "Escape"))
            return select({ ...current, child: null });
          if (event.key === "Escape") return select(null);
          if (child === null && parent.children && (event.key === "ArrowRight" || event.key === "Enter"))
            return select({ ...current, child: 0 });
          if (event.key === "Enter") {
            executeSlashCommand(editorRef.current!, rows[child ?? index], current.from, current.to);
            return select(null);
          }
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const files = imageFilesFromData(event.clipboardData);
        if (files.length > 0 && editorRef.current) {
          event.preventDefault();
          void insertImageFiles(editorRef.current, files);
          return true;
        }
        const active = editorRef.current;
        if (!active || active.isActive("table") || active.isActive("codeBlock")) return false;
        const text = event.clipboardData?.getData("text/plain") ?? "";
        const { $from, empty } = active.state.selection;
        const frame = pastedFrame(text.trim());
        const target = frame ?? webTarget(text.trim());
        if (target && active.isEditable && empty && $from.depth === 1 &&
            $from.parent.type.name === "paragraph" && !$from.parent.content.size) {
          event.preventDefault();
          const { href, board } = target;
          return active.commands.insertContentAt({ from: $from.before(), to: $from.after() },
            board || frame ? [{ type: "webEmbed", attrs: { href, label: href, title: board ? null : "zheye:embed" } }, { type: "paragraph" }]
              : linkParagraph(href, href, null));
        }
        if (!text.includes("\t")) return false;
        const html = tsvToTableHtml(text);
        if (!html) return false;
        event.preventDefault();
        active.chain().focus().insertContent(html).run();
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !view.editable) return false;
        const files = imageFilesFromData(event.dataTransfer);
        if (files.length === 0 || !editorRef.current) return false;
        event.preventDefault();
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        void insertImageFiles(editorRef.current, files, coords?.pos);
        return true;
      },
    },
  });

  editorRef.current = inactive ? null : editor;

  useLayoutEffect(() => {
    if (!editor || inactive) return;
    let mappedDocument: Editor["state"]["doc"] | undefined;
    let mapHighlight: Animation | undefined;
    setEditorBridge({
      getMarkdown: () =>
        sourceModeRef.current
          ? sourceTextRef.current
          : joinFrontmatter(frontmatterRef.current, serializeMarkdown(editor)),
      findParagraph: (version, markdown) => {
        if (editor.isDestroyed || loadedVersionRef.current !== version) return "loading";
        if (sourceModeRef.current) return "unsupported";
        // Compare whole top-level paragraphs, including marks and link targets.
        // A prefix or a nested paragraph in a list is not the same evidence.
        try {
          const parsed = parseEditorDocument(editor, prepareMarkdownForEditor(markdown));
          const expected = parsed.firstChild;
          if (parsed.childCount !== 1 || expected?.type.name !== "paragraph" || !expected.textContent.trim()) {
            return "unsupported";
          }
          const matches: number[] = [];
          editor.state.doc.forEach((node, pos) => {
            if (node.eq(expected)) matches.push(pos);
          });
          if (!matches.length) return "changed";
          if (matches.length > 1) return "ambiguous";
          const target = editor.view.nodeDOM(matches[0]);
          return target instanceof HTMLElement && target.isConnected ? target : "loading";
        } catch {
          return "unsupported";
        }
      },
      scrollToHeading: (pos) => {
        const doc = editor.state.doc;
        if (pos < 0 || pos > doc.content.size) return;
        editor.chain().focus().setTextSelection(pos + 1).run();
        const dom = editor.view.nodeDOM(pos);
        if (dom instanceof HTMLElement) {
          const reduce = reducedMotion().matches;
          dom.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
          if (!reduce) dom.animate([
            { backgroundColor: "var(--accent-soft)", offset: 0 },
            { backgroundColor: "var(--accent-soft)", offset: 0.55 },
            { backgroundColor: "transparent" },
          ], { duration: 1300, id: "heading-target" });
        }
      },
      getBlockSnippet: () => {
        if (sourceModeRef.current) return null;
        const { state } = editor;
        const { from, to, empty, $from } = state.selection;
        if (!empty) {
          const selected = state.doc
            .textBetween(from, to, " ")
            .replace(/\s+/g, " ")
            .trim();
          return selected ? selected.slice(0, 160) : null;
        }
        for (let depth = $from.depth; depth > 0; depth -= 1) {
          const node = $from.node(depth);
          if (node.isTextblock) {
            const text = node.textContent.replace(/\s+/g, " ").trim();
            if (text) return text.slice(0, 160);
          }
        }
        return null;
      },
      replaceInPage: (query, replacement, all) => {
        if (sourceModeRef.current) return 0;
        if (!query) return 0;
        const matches: Array<{ from: number; to: number }> = [];
        editor.state.doc.descendants((node, pos) => {
          if (!node.isText) return;
          const text = node.text ?? "";
          let index = text.indexOf(query);
          while (index >= 0) {
            matches.push({ from: pos + index, to: pos + index + query.length });
            index = text.indexOf(query, index + query.length);
          }
        });
        if (matches.length === 0) return 0;
        const selected = all
          ? matches
          : [
              matches.find((match) => match.from >= editor.state.selection.from) ??
                matches[0],
            ];
        const tr = editor.state.tr;
        for (let i = selected.length - 1; i >= 0; i -= 1) {
          tr.insertText(replacement, selected[i].from, selected[i].to);
        }
        editor.view.dispatch(tr);
        return selected.length;
      },
      getSelection: () => {
        if (sourceModeRef.current) return null;
        const { state } = editor;
        const { from, to, empty, $from } = state.selection;
        let context = "";
        try {
          context =
            $from.depth > 0
              ? state.doc.textBetween($from.before(1), $from.after(1), "\n")
              : state.doc.textBetween(0, state.doc.content.size, "\n");
        } catch {
          context = "";
        }
        let domRange: Range | null = null;
        if (!empty && !editor.isDestroyed) {
          const start = editor.view.domAtPos(from, 1);
          const end = editor.view.domAtPos(to, -1);
          domRange = document.createRange();
          domRange.setStart(start.node, start.offset);
          domRange.setEnd(end.node, end.offset);
        }
        return {
          domRange,
          text: empty ? "" : state.doc.textBetween(from, to, "\n"),
          from,
          to,
          context: context.slice(0, 4000),
        };
      },
      applyAiResult: (from, to, text, mode, expected) => {
        if (!editor.isEditable || sourceModeRef.current) return false;
        try {
          const { state } = editor;
          const { schema } = state;
          const max = state.doc.content.size;
          const start =
            from == null ? state.selection.from : Math.max(0, Math.min(from, max));
          const end =
            to == null
              ? Math.max(start, state.selection.to)
              : Math.max(start, Math.min(to, max));
          if (state.doc.textBetween(start, end, "\n") !== expected) return false;
          const tr = closeHistory(state.tr);
          if (mode === "replace") {
            tr.insertText(text, start, end);
          } else {
            let insertPos = max;
            if (from != null && to != null) {
              try {
                const $to = state.doc.resolve(end);
                if ($to.depth > 0) insertPos = $to.after(1);
              } catch {
                insertPos = max;
              }
            }
            const lines = text.split(/\r?\n/);
            const nodes = lines.map((line) =>
              schema.nodes.paragraph.create(null, line ? schema.text(line) : undefined),
            );
            if (nodes.length > 0) tr.insert(insertPos, nodes);
          }
          editor.view.dispatch(tr.scrollIntoView());
          editor.commands.focus();
          // Highlighting must never change the outcome of an already applied edit.
          if (CSS.highlights && typeof Highlight !== "undefined") {
            const applied = editor.state.doc;
            requestAnimationFrame(() => {
              if (editor.isDestroyed || editor.state.doc !== applied) return;
              tr.mapping.maps[0]?.forEach((_oldFrom, _oldTo, first, last) => {
                if (last <= first || last > applied.content.size) return;
                const a = editor.view.domAtPos(first);
                const b = editor.view.domAtPos(last);
                const range = document.createRange();
                range.setStart(a.node, a.offset);
                range.setEnd(b.node, b.offset);
                const highlight = new Highlight(range);
                CSS.highlights.set("zheye-applied", highlight);
                window.setTimeout(() => {
                  if (CSS.highlights.get("zheye-applied") === highlight) CSS.highlights.delete("zheye-applied");
                }, 1150);
              });
            });
          }
          return true;
        } catch {
          return false;
        }
      },
      applyAgentWrite: (content, mode) => {
        if (sourceModeRef.current) return false;
        try {
          if (mode === "overwrite") {
            const { frontmatter, body } = splitFrontmatter(content);
            frontmatterRef.current = frontmatter;
            const prepared = body.length > 0 ? prepareMarkdownForEditor(body) : "";
            replaceEditorDocument(editor, prepared, { history: true, emitUpdate: true });
            return true;
          }
          const { body: appendBody } = splitFrontmatter(content);
          if (!appendBody.trim()) return true;
          const currentBody = serializeMarkdown(editor);
          const combined = `${currentBody.trimEnd()}\n\n${appendBody}`;
          replaceEditorDocument(editor, prepareMarkdownForEditor(combined), {
            history: true,
            emitUpdate: true,
          });
          return true;
        } catch {
          return false;
        }
      },
      getDocumentTree: () => {
        const { page } = useAppStore.getState();
        if (editor.isDestroyed || sourceModeRef.current || loadedVersionRef.current !== page?.version) return null;
        mappedDocument = editor.state.doc;
        return buildMindMapTree(editor.getJSON(), displayName(page.path));
      },
      revealMindMapNode: ({ blockIndex }) => {
        if (editor.isDestroyed || sourceModeRef.current ||
            loadedVersionRef.current !== useAppStore.getState().page?.version) return;
        const { doc } = editor.state;
        const reduce = reducedMotion().matches;
        const behavior = reduce ? "instant" : "smooth";
        const scroller = editor.view.dom.closest<HTMLElement>(".editor-scroll");
        mapHighlight?.cancel();
        if (blockIndex === undefined) {
          scroller?.scrollTo({ top: 0, behavior });
          return;
        }
        // Do not move the selection or guess by text. Ignore a stale block if an
        // edit changed its position while the next tree update was pending.
        const block = doc.maybeChild(blockIndex);
        if (!block || block !== mappedDocument?.maybeChild(blockIndex)) return;
        const pos = doc.resolve(0).posAtIndex(blockIndex);
        const target = editor.view.nodeDOM(pos);
        if (!(target instanceof HTMLElement) || !target.isConnected) return;
        const tall = scroller && target.offsetHeight > scroller.clientHeight;
        target.scrollIntoView({ block: tall ? "start" : "center", inline: "nearest", behavior });
        mapHighlight = target.animate([
          { backgroundColor: "var(--accent-soft)" },
          { backgroundColor: "var(--accent-soft)", offset: 0.6 },
          { backgroundColor: reduce ? "var(--accent-soft)" : "transparent" },
        ], { duration: 1350, id: "mindmap-target" });
      },
      getEditorJson: () => editor.getJSON(),
      insertQuote: (excerpt, attribution) => {
        if (sourceModeRef.current || !editor.isEditable || !excerpt.trim()) return false;
        // Never parse a cloud excerpt as markup or replace the current selection.
        const { schema, doc, tr } = editor.state;
        const quote = schema.nodes.blockquote.create(null, [excerpt, attribution].map(text =>
          schema.nodes.paragraph.create(null, schema.text(text)),
        ));
        editor.view.dispatch(closeHistory(tr).insert(doc.content.size, quote).scrollIntoView());
        return true;
      },
      insertImage: (src, alt) => {
        try {
          editor.chain().focus().insertContent({ type: "image", attrs: { src, alt } }).run();
          return true;
        } catch {
          return false;
        }
      },
    });
    return () => {
      mapHighlight?.cancel();
      clearEditorBridge();
    };
  }, [editor, inactive]);

  useLayoutEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly, false);
    if (readOnly) {
      slashRef.current = null;
      setSlash(null);
      setBubble(null);
      setBlockHandle(null);
    }
  }, [editor, readOnly]);

  const handleSourceChange = useCallback(
    (text: string) => {
      // CodeMirror echoes programmatic value replacements during pane switches.
      if (text === sourceTextRef.current || loadedVersionRef.current !== useAppStore.getState().page?.version) return;
      sourceTextRef.current = text;
      setSourceText(text);
      markDirty();
      const state = useAppStore.getState();
      const path = state.page?.path ?? "";
      const { body } = splitFrontmatter(text);
      const titleMatch = /^#\s+(.+)$/m.exec(body);
      const title = titleMatch
        ? titleMatch[1].replace(/[*_`~]/g, "").trim()
        : "";
      setStats(title || displayName(path), countWords(body));
      setOutline([]);
    },
    [markDirty, setOutline, setStats],
  );

  useLayoutEffect(() => {
    if (!editor || inactive) return;
    if (sourceMode) {
      const markdown = joinFrontmatter(frontmatterRef.current, serializeMarkdown(editor));
      sourceModeRef.current = true;
      emitDocumentTreeChange();
      sourceTextRef.current = markdown;
      setSourceText(markdown);
      setSlash(null);
      slashRef.current = null;
      setBubble(null);
      setBlockHandle(null);
    } else if (sourceModeRef.current) {
      sourceModeRef.current = false;
      const { frontmatter, body } = splitFrontmatter(sourceTextRef.current);
      frontmatterRef.current = frontmatter;
      replaceEditorDocument(editor, body.length > 0 ? prepareMarkdownForEditor(body) : "", {
        history: false,
        emitUpdate: false,
      });
      try {
        editor.commands.setTextSelection(1);
      } catch {
        // keep default selection
      }
      refreshStats(editor, true);
    }
  }, [editor, inactive, sourceMode, refreshStats]);

  useEffect(() => {
    if (!editor || sourceMode || readOnly || writing) return;
    return trackCaret(editor.view.dom);
  }, [editor, sourceMode, readOnly, writing, pageVersion]);

  // Each pane owns one live ProseMirror view. A focus change must not parse or
  // replace an unchanged document, or it loses its scroll anchor, images and undo.
  useLayoutEffect(() => {
    if (!editor) return;
    const state = useAppStore.getState();
    const page = preview ?? state.page;
    if (!page || (!preview && state.page?.version !== pageVersion)) return;
    const previous = loadedFile.current;
    const sameFile = previous?.spaceId === spaceId && previous.path === page.path;
    const entering = loadedVersionRef.current < 0;
    loadedFile.current = { spaceId, path: page.path, hash: page.hash };

    // A save can change the hash or follow a renamed title without changing
    // the editable document. The store bumps version only on a real load.
    if (!preview && loadedVersionRef.current === pageVersion) return;
    const fromSource = Boolean(preview && sourceModeRef.current);
    if (preview) sourceModeRef.current = false;
    loadedVersionRef.current = pageVersion;
    const keepView = sameFile && previous.hash === page.hash && !fromSource && (entering || inactive);
    const scroller = editor.view.dom.closest<HTMLElement>(".editor-scroll, .pane-preview-scroll");
    const atTop = scroller?.scrollTop === 0;
    if (!keepView) {
      pendingCaret.current = null;
      const { frontmatter, body } = splitFrontmatter(page.content);
      frontmatterRef.current = frontmatter;
      replaceEditorDocument(editor, body ? prepareMarkdownForEditor(body) : "", {
        history: false,
        emitUpdate: false,
      });
      if (atTop && scroller) scroller.scrollTop = 0;
    }
    if (preview) return;

    const selectTitle = state.selectNewTitle;
    if (selectTitle) useAppStore.setState({ selectNewTitle: false });
    const caret = pendingCaret.current;
    pendingCaret.current = null;
    const first = editor.state.doc.firstChild;
    if (selectTitle && !sourceModeRef.current && editor.isEditable && first?.type.name === "heading") {
      editor.commands.setTextSelection({ from: 1, to: 1 + first.content.size });
      editor.view.focus();
    } else if (keepView && editor.isEditable && !sourceModeRef.current) {
      if (caret != null) {
        const { doc, tr } = editor.state;
        editor.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(caret))));
      }
      editor.view.focus();
    } else if (!keepView && first?.inlineContent) {
      editor.commands.setTextSelection(1);
    }
    if (sourceModeRef.current) {
      sourceTextRef.current = page.content;
      setSourceText(page.content);
    }
    refreshStats(editor, true);
  }, [editor, pageVersion, pagePath, pageHash, spaceId, preview, inactive, refreshStats]);

  useLayoutEffect(() => {
    if (!editor || inactive) return;
    const handleUpdate = () => {
      if (!editor.isEditable || editorRef.current !== editor) return;
      markDirty();
      refreshStats(editor);
      updateSlash(editor);
    };
    const handleSelection = () => {
      updateSlash(editor);
      updateBubble(editor);
      setTick((n) => n + 1);
      if (useAppStore.getState().typewriterMode) {
        try {
          const coords = editor.view.coordsAtPos(editor.state.selection.from);
          const scroller = document.getElementById("editor-scroll");
          if (scroller) {
            const rect = scroller.getBoundingClientRect();
            const targetY = rect.top + rect.height * 0.42;
            if (Math.abs(coords.top - targetY) > rect.height * 0.18) {
              scroller.scrollTop += coords.top - targetY;
            }
          }
        } catch {
          // selection at an invalid position during load
        }
      }
    };
    const handleBlur = () => {
      slashRef.current = null;
      setSlash(null);
      // Delay so clicking a bubble toolbar button keeps the selection.
      window.setTimeout(() => {
        if ((document.activeElement as HTMLElement | null)?.closest?.(".bubble-toolbar")) {
          return;
        }
        const domSelection = window.getSelection();
        if (!domSelection || domSelection.isCollapsed) setBubble(null);
      }, 120);
    };
    editor.on("update", handleUpdate);
    editor.on("selectionUpdate", handleSelection);
    editor.on("blur", handleBlur);
    return () => {
      editor.off("update", handleUpdate);
      editor.off("selectionUpdate", handleSelection);
      editor.off("blur", handleBlur);
    };
  }, [editor, inactive, markDirty, refreshStats, updateBubble, updateSlash]);

  useEffect(() => {
    return () => {
      if (statsTimerRef.current) window.clearTimeout(statsTimerRef.current);
      if (hideHandleTimer.current) window.clearTimeout(hideHandleTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!editor || inactive) return;
    const scrollEl = document.getElementById("editor-scroll");
    const onScroll = () => {
      setBlockHandle(null);
      updateBubble(editor);
    };
    scrollEl?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      scrollEl?.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [editor, inactive, updateBubble]);

  useEffect(() => {
    const onDragEnd = () => {
      blockDragRef.current = null;
      setBlockDrop(null);
      editorRef.current?.view.dom
        .querySelectorAll(".is-block-dragging")
        .forEach((el) => el.classList.remove("is-block-dragging"));
    };
    window.addEventListener("dragend", onDragEnd);
    return () => window.removeEventListener("dragend", onDragEnd);
  }, []);

  useEffect(() => {
    setBlockHandle(null);
    slashRef.current = null;
    setSlash(null);
  }, [pageVersion]);

  if (!editor) {
    return <div className="editor-loading">正在加载编辑器…</div>;
  }

  return (
    <div
      className={inactive ? "pane-preview-editor" : `editor-root${readOnly ? " is-readonly" : ""}${sourceMode ? " is-source-mode" : ""}`}
      onMouseDownCapture={inactive ? (event) => {
        event.preventDefault();
        event.stopPropagation();
      } : undefined}
      onClickCapture={inactive ? (event) => {
        // Consume the first click before a link or checkbox can act in another file.
        event.preventDefault();
        event.stopPropagation();
        pendingCaret.current = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        onActivate?.();
      } : undefined}
      onKeyDownCapture={(event) => {
        if (event.key !== " " || isImeComposing(event) || readOnly || sourceMode || reducedMotion().matches) return;
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.parent.type.name !== "paragraph" ||
            !/^(#{1,4}|>|[-*+]|1[.)])$/.test($from.parent.textContent)) return;
        requestAnimationFrame(() => {
          if (editor.isDestroyed) return;
          const { $from: cursor } = editor.state.selection;
          if (cursor.depth < 1) return;
          const block = editor.view.nodeDOM(cursor.before(1));
          if (block instanceof HTMLElement && block.matches("h1,h2,h3,h4,blockquote,ul,ol")) {
            block.animate([{ opacity: 0.6, translate: "-4px 0" }, { opacity: 1, translate: "0 0" }],
              { duration: 140, easing: settle, id: "markdown-format" });
          }
        });
      }}
      onMouseMove={(event) => {
        if (readOnly || sourceMode) return;
        if ((event.target as HTMLElement).closest(".block-handle")) return;
        cancelHideHandle();
        updateBlockHandle(event.clientX, event.clientY);
      }}
      onMouseLeave={scheduleHideHandle}
      onDragOverCapture={handleBlockDragOver}
      onDragLeaveCapture={handleBlockDragLeave}
      onDropCapture={handleBlockDrop}
    >
      <EditorContent editor={editor} />
      {minimap && !sourceMode && !inactive && <EditorMinimap editor={editor} />}
      {sourceMode && (
        <Suspense fallback={<div className="editor-loading" role="status">正在加载源码编辑器…</div>}>
          <SourceEditor
            key={`${pagePath}-${readOnly}`}
            value={sourceText}
            readOnly={readOnly}
            onChange={handleSourceChange}
          />
        </Suspense>
      )}
      {blockHandle && !readOnly && !sourceMode && (
        <div
          className="block-handle"
          style={{ left: blockHandle.left, top: blockHandle.top }}
          onMouseEnter={cancelHideHandle}
          onMouseLeave={scheduleHideHandle}
        >
          <button
            type="button"
            className="block-handle-btn"
            title="在下方新建段落"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              addParagraphBelow(editor, blockHandle.topPos, blockHandle.nodeSize);
              setBlockHandle(null);
            }}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="block-handle-btn"
            title="拖动重排或点击块操作"
            draggable
            onDragStart={(event) => {
              if (!blockHandle) return;
              const active = editorRef.current;
              if (!active) return;
              const node = active.state.doc.nodeAt(blockHandle.topPos);
              if (!node) return;
              blockDragRef.current = {
                topPos: blockHandle.topPos,
                nodeSize: blockHandle.nodeSize,
              };
              event.dataTransfer.setData(
                "application/x-tome-block",
                JSON.stringify({ topPos: blockHandle.topPos }),
              );
              event.dataTransfer.effectAllowed = "move";
              const dom = active.view.nodeDOM(blockHandle.topPos);
              if (dom instanceof HTMLElement) {
                const rect = dom.getBoundingClientRect();
                event.dataTransfer.setDragImage(
                  dom,
                  Math.max(0, Math.min(event.clientX - rect.left, rect.width)),
                  Math.max(0, Math.min(event.clientY - rect.top, rect.height)),
                );
                dom.classList.add("is-block-dragging");
              }
            }}
            onDragEnd={clearBlockDrag}
            onClick={(event) => openBlockMenu(event, blockHandle)}
          >
            <GripVertical size={15} />
          </button>
        </div>
      )}
      {blockDrop && (
        <div
          className={`block-drop-indicator is-${blockDrop.side}`}
          style={{
            top: blockDrop.top,
            left: blockDrop.left,
            width: blockDrop.width,
          }}
        />
      )}
      {slash && !readOnly && !sourceMode && slash.commands.length > 0 && (
        <SlashMenu editor={editor} from={slash.from} query={slash.query}
          index={slash.index} child={slash.child} commands={slash.commands}
          onSelect={(index, child) => {
            const next = { ...slash, index, child };
            slashRef.current = next;
            setSlash(next);
          }}
          onPick={cmd => {
            executeSlashCommand(editor, cmd, slash.from, slash.to);
            slashRef.current = null;
            setSlash(null);
          }}
        />
      )}
      {bubble && !writing && !readOnly && !sourceMode && (
        <div
          className={`bubble-toolbar${bubble.below ? " is-below" : ""}${bubble.top > window.innerHeight * 0.55 ? " menu-above" : ""}`}
          style={{ left: bubble.left, top: bubble.top }}
          data-tick={tick}
          onMouseDown={(event) => {
            if ((event.target as HTMLElement).closest("input, textarea, select")) return;
            event.preventDefault();
          }}
        >
          <ToolbarButton
            active={editor.isActive("heading", { level: 1 })}
            label="标题 1"
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          >
            <Heading1 size={15} />
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive("heading", { level: 2 })}
            label="标题 2"
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 size={15} />
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive("heading", { level: 3 })}
            label="标题 3"
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            <Heading3 size={15} />
          </ToolbarButton>
          <span className="bubble-sep" />
          <ToolbarButton
            active={editor.isActive("bold")}
            label="粗体"
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold size={15} />
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive("italic")}
            label="斜体"
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic size={15} />
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive("underline")}
            label="下划线"
            onClick={() => editor.chain().focus().toggleUnderline().run()}
          >
            <Underline size={15} />
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive("strike")}
            label="删除线"
            onClick={() => editor.chain().focus().toggleStrike().run()}
          >
            <Strikethrough size={15} />
          </ToolbarButton>
          <span className="bubble-sep" />
          <ToolbarButton
            active={editor.isActive("code")}
            label="行内代码"
            onClick={() => editor.chain().focus().toggleCode().run()}
          >
            <Code size={15} />
          </ToolbarButton>
          <ToolbarButton
            active={editor.isActive("highlight")}
            label="高亮"
            onClick={() => editor.chain().focus().toggleHighlight().run()}
          >
            <Highlighter size={15} />
          </ToolbarButton>
          <span className="bubble-sep" />
          <AnnotationControls editor={editor} />
          <AiWriteControls editor={editor} />
        </div>
      )}
    </div>
  );
}

function ToolbarButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`bubble-btn${active ? " is-active" : ""}`}
      title={label}
      aria-label={label}
      data-tip={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function editorFallbackTitle(path: string | null): string {
  return path ? displayName(path) : "未命名";
}

function AnnotationControls({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  const active = editor.isActive("tomeAnnotation");
  const attrs = active ? editor.getAttributes("tomeAnnotation") : {};
  const activeStyle = typeof attrs.style === "string" ? attrs.style : "yellow";
  const activeNote = typeof attrs.note === "string" ? attrs.note : "";
  const [noteDraft, setNoteDraft] = useState(activeNote);

  useEffect(() => {
    setNoteDraft(activeNote);
  }, [activeNote, activeStyle, active]);

  const animateInk = (style: string) => {
    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    // Wait for the mark DOM and selection to settle after the toolbar click.
    window.setTimeout(() => {
      if (editor.isDestroyed) return;
      const { from, to, empty } = editor.state.selection;
      if (empty || to <= from) return;
      const { state, view } = editor;
      const nodeAt = state.doc.nodeAt(from);
      const markAt = nodeAt?.marks.find(
        (mark) => mark.type.name === "tomeAnnotation",
      );
      if (!markAt) return;
      const markStyle = String(markAt.attrs.style ?? "yellow");
      if (markStyle !== style) return;
      view.dispatch(state.tr.setMeta(inkAnimKey, { from, to }));
      window.setTimeout(() => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(editor.state.tr.setMeta(inkAnimKey, { clear: true }));
      }, 420);
    }, 24);
  };

  const applyStyle = (style: string, note = "") => {
    editor.chain().focus().setMark("tomeAnnotation", { style, note }).run();
    setOpen(false);
    animateInk(style);
  };

  const saveNote = () => {
    editor
      .chain()
      .focus()
      .setMark("tomeAnnotation", { style: activeStyle, note: noteDraft.trim() })
      .run();
    animateInk(activeStyle);
  };

  return (
    <div className="annotation-controls">
      <ToolbarButton
        active={active}
        label="手绘标注"
        onClick={() => {
          if (!active) setOpen((value) => !value);
        }}
      >
        <PenLine size={15} />
      </ToolbarButton>
      {!active && open && (
        <div className="annotation-style-panel" role="menu" aria-label="标注样式">
          {ANNOTATION_STYLES.map((style) => (
            <button
              key={style.id}
              type="button"
              role="menuitem"
              className={`annotation-style-btn style-${style.id}`}
              title={style.label}
              onClick={() => applyStyle(style.id, "")}
            >
              <span className="annotation-swatch" style={{ background: style.color }} />
              <span>{style.label}</span>
            </button>
          ))}
        </div>
      )}
      {active && (
        <div className="annotation-edit-bar" role="group" aria-label="标注编辑条">
          <span className="annotation-edit-label">{annotationStyleLabel(activeStyle)}</span>
          <div className="annotation-edit-styles">
            {ANNOTATION_STYLES.map((style) => (
              <button
                key={style.id}
                type="button"
                title={style.label}
                aria-label={style.label}
                className={`annotation-mini-btn${style.id === activeStyle ? " is-active" : ""}`}
                style={{ background: style.color }}
                onClick={() => applyStyle(style.id, noteDraft)}
              />
            ))}
          </div>
          <input
            className="annotation-note-input"
            value={noteDraft}
            placeholder="旁注…"
            aria-label="标注旁注"
            onChange={(event) => setNoteDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                saveNote();
              }
            }}
          />
          <button type="button" className="annotation-action-btn" onClick={saveNote}>
            保存
          </button>
          <button
            type="button"
            className="annotation-action-btn"
            onClick={() => {
              editor.chain().focus().unsetMark("tomeAnnotation").run();
              setOpen(false);
            }}
          >
            移除
          </button>
        </div>
      )}
    </div>
  );
}

function AiWriteControls({ editor }: { editor: Editor }) {
  const open = () => {
    const { doc, selection: { from, to, empty, $from } } = editor.state;
    if (empty) return;
    const text = doc.textBetween(from, to, "\n");
    if (!text.trim()) return;
    const context = $from.depth ? doc.textBetween($from.before(1), $from.after(1), "\n") : "";
    useAppStore.getState().openAiWrite("rewrite", text, { from, to }, context.slice(0, 4000));
  };

  return (
    <ToolbarButton active={false} label="AI 写作" onClick={open}>
      <Sparkles size={15} />
    </ToolbarButton>
  );
}
