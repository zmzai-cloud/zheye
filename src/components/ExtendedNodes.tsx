import { useEffect, useMemo, useRef, useState } from "react";
import { Mark, mergeAttributes, Node } from "@tiptap/core";
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type NodeViewProps,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { Highlight } from "@tiptap/extension-highlight";
import katex from "katex";
import { ChevronDown, ChevronRight } from "lucide-react";

import "katex/dist/katex.min.css";

import { prepareMarkdownForEditor } from "../lib/markdown";
import { useAppStore } from "../store/app";
import { CardEmbedView } from "./CardEmbed";

function decodeAttr(value: string | null): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function encodeAttr(value: string): string {
  return encodeURIComponent(value);
}

function MathView({ node, updateAttributes }: NodeViewProps) {
  const latex = String(node.attrs.latex ?? "");
  const display = node.type.name === "mathBlock";
  const html = useMemo(() => {
    if (!latex.trim()) return "";
    try {
      return katex.renderToString(latex, {
        displayMode: display,
        throwOnError: false,
        strict: false,
      });
    } catch {
      return "";
    }
  }, [latex, display]);

  const edit = () => {
    useAppStore.getState().askText({
      title: display ? "编辑块级公式（LaTeX）" : "编辑行内公式（LaTeX）",
      initial: latex,
      confirmLabel: "保存",
      placeholder: "例如 E = mc^2",
      onSubmit: async (value) => {
        const next = value.trim();
        if (next) updateAttributes({ latex: next });
      },
    });
  };

  return (
    <NodeViewWrapper
      as={display ? "div" : "span"}
      className={`tome-math ${display ? "is-block" : "is-inline"}`}
      data-latex={latex}
      contentEditable={false}
    >
      {html ? (
        <span
          className="tome-math-render"
          title="双击编辑公式"
          onDoubleClick={edit}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <button
          type="button"
          className="tome-math-empty"
          title="输入 LaTeX 公式"
          onClick={edit}
        >
          输入公式
        </button>
      )}
    </NodeViewWrapper>
  );
}

export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-latex")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-latex": encodeAttr(String(attributes.latex ?? "")),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-math-inline]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-math-inline": "",
        class: "tome-math is-inline",
      }),
    ];
  },
  renderMarkdown(node: any) {
    return `$${String(node.attrs?.latex ?? "")}$`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathView);
  },
} as any);

export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-latex")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-latex": encodeAttr(String(attributes.latex ?? "")),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-math-block]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-math-block": "",
        class: "tome-math is-block",
      }),
    ];
  },
  renderMarkdown(node: any) {
    return `$$\n${String(node.attrs?.latex ?? "")}\n$$`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathView);
  },
} as any);

function FootnoteRefView({ node, updateAttributes }: NodeViewProps) {
  const label = String(node.attrs.label ?? "");
  const edit = () => {
    useAppStore.getState().askText({
      title: "编辑脚注编号",
      initial: label,
      confirmLabel: "保存",
      onSubmit: async (value) => {
        const next = value.trim();
        if (next) updateAttributes({ label: next });
      },
    });
  };
  return (
    <NodeViewWrapper
      as="sup"
      className="tome-footnote-ref"
      data-label={label}
      contentEditable={false}
    >
      <button
        type="button"
        className="footnote-ref-btn"
        title={`脚注 ${label}（点击编辑编号）`}
        onClick={edit}
      >
        {label}
      </button>
    </NodeViewWrapper>
  );
}

export const FootnoteRef = Node.create({
  name: "footnoteRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      label: {
        default: "1",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-label") ?? "1",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-label": String(attributes.label ?? "1"),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "sup[data-footnote-ref]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return [
      "sup",
      mergeAttributes(HTMLAttributes, {
        "data-footnote-ref": "",
        class: "tome-footnote-ref",
      }),
    ];
  },
  renderMarkdown(node: any) {
    return `[^${String(node.attrs?.label ?? "")}]`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(FootnoteRefView);
  },
} as any);

function FootnoteDefView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const label = String(node.attrs.label ?? "");
  const content = String(node.attrs.content ?? "");
  const edit = () => {
    useAppStore.getState().askText({
      title: `编辑脚注 [^${label}]`,
      initial: content,
      confirmLabel: "保存",
      onSubmit: async (value) => {
        const next = value.trim();
        if (next) {
          updateAttributes({ content: next });
          return;
        }
        const pos = getPos?.();
        if (typeof pos === "number") {
          editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
        }
      },
    });
  };
  return (
    <NodeViewWrapper as="div" className="tome-footnote-def" contentEditable={false}>
      <button
        type="button"
        className="footnote-def-row"
        title="点击编辑脚注内容"
        onClick={edit}
      >
        <span className="footnote-def-label">[^{label}]</span>
        <span className="footnote-def-content">{content || "（空脚注）"}</span>
      </button>
    </NodeViewWrapper>
  );
}

export const FootnoteDef = Node.create({
  name: "footnoteDef",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      label: {
        default: "1",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-label") ?? "1",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-label": String(attributes.label ?? "1"),
        }),
      },
      content: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-content")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-content": encodeAttr(String(attributes.content ?? "")),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-footnote-def]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-footnote-def": "",
        class: "tome-footnote-def",
      }),
    ];
  },
  renderMarkdown(node: any) {
    return `[^${String(node.attrs?.label ?? "")}]: ${String(node.attrs?.content ?? "")}`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(FootnoteDefView);
  },
} as any);

const nestedExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: { openOnClick: false, autolink: true },
  }),
  Highlight,
  Markdown,
];

function NestedMarkdownEditor({
  value,
  onChange,
  onBlur,
  label,
}: {
  value: string;
  onChange: (markdown: string) => void;
  onBlur?: () => void;
  label: string;
}) {
  const onChangeRef = useRef(onChange);
  const onBlurRef = useRef(onBlur);
  onChangeRef.current = onChange;
  onBlurRef.current = onBlur;
  const lastRef = useRef(value);
  const editor = useEditor({
    extensions: nestedExtensions,
    editorProps: {
      attributes: {
        class: "tome-prose nested-prose",
        "aria-label": label,
        spellcheck: "false",
      },
    },
    content: "",
  });

  useEffect(() => {
    if (!editor) return;
    lastRef.current = value;
    editor.commands.setContent(value ? prepareMarkdownForEditor(value) : "", {
      contentType: "markdown",
      emitUpdate: false,
    });
    const onUpdate = () => {
      const markdown = editor.getMarkdown();
      lastRef.current = markdown;
      onChangeRef.current(markdown);
    };
    const onBlurEvent = () => onBlurRef.current?.();
    const dom = editor.view.dom;
    const stopPropagation = (event: Event) => event.stopPropagation();
    const isolatedEvents = [
      "mousedown",
      "click",
      "keydown",
      "keyup",
      "beforeinput",
      "input",
      "paste",
      "copy",
      "cut",
      "drop",
    ];
    for (const type of isolatedEvents) dom.addEventListener(type, stopPropagation);
    editor.on("update", onUpdate);
    editor.on("blur", onBlurEvent);
    return () => {
      for (const type of isolatedEvents) dom.removeEventListener(type, stopPropagation);
      editor.off("update", onUpdate);
      editor.off("blur", onBlurEvent);
    };
    // Editor instance is stable for the lifetime of this node view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    if (value === lastRef.current) return;
    lastRef.current = value;
    editor.commands.setContent(value ? prepareMarkdownForEditor(value) : "", {
      contentType: "markdown",
      emitUpdate: false,
    });
  }, [editor, value]);

  if (!editor) {
    return <div className="nested-loading">正在加载…</div>;
  }
  return (
    <div className="nested-editor">
      <EditorContent editor={editor} />
    </div>
  );
}

function ColumnsView({ node, updateAttributes }: NodeViewProps) {
  const left = String(node.attrs.left ?? "");
  const right = String(node.attrs.right ?? "");
  const committed = useRef({ left, right });
  const pending = useRef<{ left?: string; right?: string }>({});
  const timer = useRef<number | null>(null);

  useEffect(() => {
    committed.current = { left, right };
  }, [left, right]);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const flush = () => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const updates = pending.current;
    pending.current = {};
    const nextLeft = updates.left ?? committed.current.left;
    const nextRight = updates.right ?? committed.current.right;
    if (
      nextLeft === committed.current.left &&
      nextRight === committed.current.right
    ) {
      return;
    }
    committed.current = { left: nextLeft, right: nextRight };
    updateAttributes({ left: nextLeft, right: nextRight });
  };

  const schedule = (side: "left" | "right", markdown: string) => {
    pending.current[side] = markdown;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      flush();
    }, 250);
  };

  return (
    <NodeViewWrapper
      as="div"
      className="tome-columns-block"
      contentEditable={false}
      data-columns-block=""
    >
      <div className="tome-columns" data-columns="2">
        <div className="tome-column" data-column="left">
          <NestedMarkdownEditor
            value={left}
            onChange={(markdown) => schedule("left", markdown)}
            onBlur={flush}
            label="左栏内容"
          />
        </div>
        <div className="tome-column" data-column="right">
          <NestedMarkdownEditor
            value={right}
            onChange={(markdown) => schedule("right", markdown)}
            onBlur={flush}
            label="右栏内容"
          />
        </div>
      </div>
    </NodeViewWrapper>
  );
}

export const ColumnsBlock = Node.create({
  name: "columnsBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      left: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-left")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-left": encodeAttr(String(attributes.left ?? "")),
        }),
      },
      right: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-right")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-right": encodeAttr(String(attributes.right ?? "")),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-columns-block]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-columns-block": "",
        class: "tome-columns-block",
      }),
    ];
  },
  renderMarkdown(node: any) {
    const left = String(node.attrs?.left ?? "");
    const right = String(node.attrs?.right ?? "");
    return `<div class="tome-columns">\n<div class="tome-column">\n\n${left}\n\n</div>\n<div class="tome-column">\n\n${right}\n\n</div>\n</div>`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(ColumnsView);
  },
} as any);

function DetailsView({ node, updateAttributes }: NodeViewProps) {
  const summary = String(node.attrs.summary ?? "折叠内容");
  const content = String(node.attrs.content ?? "");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(summary);
  const committed = useRef(content);
  const pending = useRef<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setDraft(summary);
  }, [summary]);

  useEffect(() => {
    committed.current = content;
  }, [content]);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const flushContent = () => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const next = pending.current;
    pending.current = null;
    if (next == null || next === committed.current) return;
    committed.current = next;
    updateAttributes({ content: next });
  };

  const scheduleContent = (markdown: string) => {
    pending.current = markdown;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      flushContent();
    }, 250);
  };

  const commitSummary = () => {
    const next = draft.trim() || "折叠内容";
    if (next !== summary) updateAttributes({ summary: next });
    if (next === "折叠内容") setDraft(next);
  };

  return (
    <NodeViewWrapper
      as="div"
      className={`tome-details-block${open ? " is-open" : ""}`}
      contentEditable={false}
      data-details-block=""
    >
      <div className="tome-details-head">
        <button
          type="button"
          className="details-toggle"
          title={open ? "收起折叠块" : "展开折叠块"}
          onClick={() => {
            if (open) flushContent();
            setOpen((value) => !value);
          }}
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <input
          className="details-summary-input"
          value={draft}
          aria-label="折叠块摘要"
          placeholder="折叠块摘要"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitSummary}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              setDraft(summary);
              event.currentTarget.blur();
            }
          }}
        />
      </div>
      {open && (
        <div className="tome-details-content">
          <NestedMarkdownEditor
            value={content}
            onChange={scheduleContent}
            onBlur={flushContent}
            label="折叠内容"
          />
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const DetailsBlock = Node.create({
  name: "detailsBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      summary: {
        default: "折叠内容",
        parseHTML: (element: HTMLElement) =>
          decodeAttr(element.getAttribute("data-summary")) || "折叠内容",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-summary": encodeAttr(String(attributes.summary ?? "折叠内容")),
        }),
      },
      content: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-content")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-content": encodeAttr(String(attributes.content ?? "")),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-details-block]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-details-block": "",
        class: "tome-details-block",
      }),
    ];
  },
  renderMarkdown(node: any) {
    const summary = String(node.attrs?.summary ?? "折叠内容");
    const content = String(node.attrs?.content ?? "");
    return `<details>\n<summary>${summary}</summary>\n\n${content}\n\n</details>`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(DetailsView);
  },
} as any);

export const CardEmbed = Node.create({
  name: "cardEmbed",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      href: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-href")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-href": encodeAttr(String(attributes.href ?? "")),
        }),
      },
      title: {
        default: "",
        parseHTML: (element: HTMLElement) => decodeAttr(element.getAttribute("data-title")),
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-title": encodeAttr(String(attributes.title ?? "")),
        }),
      },
      pair: {
        default: false,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-pair") === "1",
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.pair ? { "data-pair": "1" } : {},
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-card-embed]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    return [
      "div",
      mergeAttributes(
        { "data-card-embed": "", class: "tome-card-embed" },
        HTMLAttributes,
      ),
    ];
  },
  renderMarkdown(node: { attrs?: Record<string, unknown> }) {
    const href = String(node.attrs?.href ?? "");
    const title = String(node.attrs?.title ?? href);
    const pair = Boolean(node.attrs?.pair);
    return `[${title}](${href}${pair ? "?pair=1" : ""})`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(CardEmbedView);
  },
} as any);

export const 折页Annotation = Mark.create({
  name: "tomeAnnotation",
  inclusive: false,
  addAttributes() {
    return {
      style: {
        default: "yellow",
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-annotation-style") || "yellow",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-annotation-style": String(attributes.style ?? "yellow"),
        }),
      },
      note: {
        default: "",
        parseHTML: (element: HTMLElement) => {
          const raw = element.getAttribute("data-annotation-note");
          if (!raw) return "";
          try {
            return decodeURIComponent(raw);
          } catch {
            return raw;
          }
        },
        renderHTML: (attributes: Record<string, unknown>) => {
          const note = String(attributes.note ?? "");
          return note
            ? {
                "data-annotation-note": encodeURIComponent(note),
                title: note,
              }
            : {};
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-annotation-style]" }];
  },
  renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
    const style = String(HTMLAttributes["data-annotation-style"] ?? "yellow");
    const rawNote = HTMLAttributes["data-annotation-note"];
    let noteText = "";
    if (typeof rawNote === "string" && rawNote) {
      try {
        noteText = decodeURIComponent(rawNote);
      } catch {
        noteText = rawNote;
      }
    }
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: `tome-annotation annotation-${style}`,
        ...(noteText ? { "data-annotation-note-text": noteText } : {}),
      }),
      0,
    ];
  },
  renderMarkdown(node: any, helpers: any) {
    const style = String(node.attrs?.style ?? "yellow");
    const note = String(node.attrs?.note ?? "");
    const content =
      helpers?.renderChildren?.(node.content) ??
      helpers?.renderChild?.(node.content?.[0], 0) ??
      "";
    return `<span data-annotation-style="${style}"${
      note ? ` data-annotation-note="${encodeURIComponent(note)}"` : ""
    }>${content}</span>`;
  },
} as any);
