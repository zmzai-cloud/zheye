import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitBranch, Maximize2, Minimize2, X } from "lucide-react";

import { getDocumentTree, subscribeDocumentTree } from "../lib/editorBridge";
import type { MindMapNode } from "../lib/mindmap";
import { useAppStore } from "../store/app";

const NODE_W = 178;
const NODE_H = 34;
const GAP_X = 54;
const GAP_Y = 10;
const MARGIN = 24;

type Side = "root" | "left" | "right";
type LayoutMode = "single" | "both";

interface PositionedNode {
  node: MindMapNode;
  x: number;
  y: number;
  depth: number;
  side: Side;
  parentId: string | null;
}

interface LayoutResult {
  nodes: PositionedNode[];
  byId: Map<string, PositionedNode>;
  width: number;
  height: number;
}

function layoutMindMap(root: MindMapNode, mode: LayoutMode, collapsed: Set<string>): LayoutResult {
  const positions = new Map<string, PositionedNode>();

  const layoutSide = (
    node: MindMapNode,
    depth: number,
    side: Side,
    parentId: string | null,
    cursor: { y: number },
  ): number => {
    const children = collapsed.has(node.id) ? [] : node.children;
    if (children.length === 0) {
      const y = cursor.y;
      cursor.y += NODE_H + GAP_Y;
      positions.set(node.id, {
        node,
        x: side === "left" ? -depth * (NODE_W + GAP_X) - NODE_W : depth * (NODE_W + GAP_X),
        y,
        depth,
        side,
        parentId,
      });
      return y + NODE_H / 2;
    }
    let sum = 0;
    for (const child of children) {
      sum += layoutSide(child, depth + 1, side, node.id, cursor);
    }
    const centerY = sum / children.length;
    positions.set(node.id, {
      node,
      x: side === "left" ? -depth * (NODE_W + GAP_X) - NODE_W : depth * (NODE_W + GAP_X),
      y: centerY - NODE_H / 2,
      depth,
      side,
      parentId,
    });
    return centerY;
  };

  const visibleChildren = collapsed.has(root.id) ? [] : root.children;
  if (mode === "both" && visibleChildren.length > 0) {
    const right = visibleChildren.slice(0, Math.ceil(visibleChildren.length / 2));
    const left = visibleChildren.slice(Math.ceil(visibleChildren.length / 2));
    const rightCursor = { y: 0 };
    const leftCursor = { y: 0 };
    let rightHeight = 0;
    let leftHeight = 0;
    if (right.length > 0) {
      for (const child of right) {
        layoutSide(child, 1, "right", root.id, rightCursor);
      }
      rightHeight = rightCursor.y - GAP_Y;
    }
    if (left.length > 0) {
      for (const child of left) {
        layoutSide(child, 1, "left", root.id, leftCursor);
      }
      leftHeight = leftCursor.y - GAP_Y;
    }
    const height = Math.max(rightHeight, leftHeight);
    positions.set(root.id, {
      node: root,
      x: 0,
      y: Math.max(0, height / 2 - NODE_H / 2),
      depth: 0,
      side: "root",
      parentId: null,
    });
  } else {
    const cursor = { y: 0 };
    for (const child of visibleChildren) {
      layoutSide(child, 1, "right", root.id, cursor);
    }
    const contentHeight = cursor.y - GAP_Y;
    positions.set(root.id, {
      node: root,
      x: 0,
      y: Math.max(0, contentHeight / 2 - NODE_H / 2),
      depth: 0,
      side: "root",
      parentId: null,
    });
  }

  const list = Array.from(positions.values());
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const item of list) {
    minX = Math.min(minX, item.x);
    maxX = Math.max(maxX, item.x + NODE_W);
    minY = Math.min(minY, item.y);
    maxY = Math.max(maxY, item.y + NODE_H);
  }
  const dx = MARGIN - minX;
  const dy = MARGIN - minY;
  for (const item of list) {
    item.x += dx;
    item.y += dy;
  }
  return {
    nodes: list.sort((a, b) => a.depth - b.depth || a.y - b.y),
    byId: positions,
    width: Math.max(1, maxX - minX + MARGIN * 2),
    height: Math.max(1, maxY - minY + MARGIN * 2),
  };
}

function nodeKindLabel(kind: string): string {
  switch (kind) {
    case "root":
      return "文档";
    case "heading":
      return "标题";
    case "code":
      return "代码";
    case "table":
      return "表格";
    case "image":
      return "图片";
    case "list":
      return "列表";
    case "quote":
      return "引用";
    case "paragraph":
      return "段落";
    default:
      return "块";
  }
}

export function MindMapDialog() {
  const open = useAppStore((s) => s.mindMapOpen);
  const setOpen = useAppStore((s) => s.setMindMapOpen);
  const pagePath = useAppStore((s) => s.page?.path ?? "");
  const [tree, setTree] = useState<MindMapNode | null>(null);
  const [mode, setMode] = useState<LayoutMode>("single");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState("root");
  const modalRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setTree(getDocumentTree());
    setSelectedId("root");
    setCollapsed(new Set());
    return subscribeDocumentTree(() => {
      setTree(getDocumentTree());
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setCollapsed(new Set());
    setSelectedId("root");
  }, [open, pagePath]);

  const layout = useMemo(
    () => (tree ? layoutMindMap(tree, mode, collapsed) : null),
    [tree, mode, collapsed],
  );

  const selected = layout?.byId.get(selectedId) ?? layout?.byId.get("root") ?? null;

  const toggleCollapse = useCallback((id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandAll = useCallback(() => setCollapsed(new Set()), []);
  const collapseAll = useCallback(() => {
    if (!tree) return;
    const ids = new Set<string>();
    const walk = (node: MindMapNode, isRoot: boolean) => {
      if (!isRoot && node.children.length > 0) ids.add(node.id);
      node.children.forEach((child) => walk(child, false));
    };
    walk(tree, true);
    setCollapsed(ids);
  }, [tree]);

  const moveSelection = useCallback(
    (direction: 1 | -1 | "home" | "end") => {
      if (!layout || layout.nodes.length === 0) return;
      const index = layout.nodes.findIndex((item) => item.node.id === selectedId);
      let next = index < 0 ? 0 : index;
      if (direction === "home") next = 0;
      else if (direction === "end") next = layout.nodes.length - 1;
      else next = (next + direction + layout.nodes.length) % layout.nodes.length;
      setSelectedId(layout.nodes[next].node.id);
      const dom = modalRef.current?.querySelector<HTMLElement>(
        `[data-mindmap-id="${layout.nodes[next].node.id}"]`,
      );
      dom?.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    [layout, selectedId],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        moveSelection(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        moveSelection(-1);
      } else if (event.key === "Home") {
        event.preventDefault();
        moveSelection("home");
      } else if (event.key === "End") {
        event.preventDefault();
        moveSelection("end");
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        const current = layout?.byId.get(selectedId);
        if (!current) return;
        if (!collapsed.has(current.node.id) && current.node.children.length > 0) {
          toggleCollapse(current.node.id);
        } else if (current.parentId) {
          setSelectedId(current.parentId);
        }
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        const current = layout?.byId.get(selectedId);
        if (!current) return;
        if (collapsed.has(current.node.id)) {
          toggleCollapse(current.node.id);
        } else if (current.node.children.length > 0) {
          setSelectedId(current.node.children[0].id);
        }
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const current = layout?.byId.get(selectedId);
        if (current && current.node.children.length > 0) {
          toggleCollapse(current.node.id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, layout, selectedId, collapsed, moveSelection, toggleCollapse, setOpen]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => modalRef.current?.focus(), 0);
    }
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop mindmap-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={modalRef}
        className={`modal-card mindmap-modal${mode === "both" ? " is-both" : " is-single"}`}
        role="dialog"
        aria-modal="true"
        aria-label="文档思维导图"
        tabIndex={-1}
      >
        <header className="mindmap-head">
          <div className="mindmap-title">
            <GitBranch size={16} />
            <h3>{tree?.text ?? "文档思维导图"}</h3>
            <span className="mindmap-count">
              {layout ? `${layout.nodes.length} 个节点` : ""}
            </span>
          </div>
          <div className="mindmap-controls">
            <div className="mindmap-mode" role="group" aria-label="导图布局">
              <button
                type="button"
                className={`mindmap-mode-btn${mode === "single" ? " is-active" : ""}`}
                aria-pressed={mode === "single"}
                onClick={() => setMode("single")}
              >
                单侧
              </button>
              <button
                type="button"
                className={`mindmap-mode-btn${mode === "both" ? " is-active" : ""}`}
                aria-pressed={mode === "both"}
                onClick={() => setMode("both")}
              >
                双侧
              </button>
            </div>
            <button type="button" className="btn btn-ghost" onClick={expandAll}>
              <Maximize2 size={13} /> 展开
            </button>
            <button type="button" className="btn btn-ghost" onClick={collapseAll}>
              <Minimize2 size={13} /> 折叠
            </button>
            <button
              type="button"
              className="icon-btn"
              title="关闭"
              onClick={() => setOpen(false)}
            >
              <X size={16} />
            </button>
          </div>
        </header>
        <div className="mindmap-body">
          <div className="mindmap-canvas-scroll">
            {layout && layout.nodes.length > 0 ? (
              <div
                className="mindmap-canvas"
                style={{ width: layout.width, height: layout.height }}
              >
                <svg
                  className="mindmap-edges"
                  width={layout.width}
                  height={layout.height}
                  aria-hidden="true"
                >
                  {layout.nodes.map((item) => {
                    if (!item.parentId) return null;
                    const parent = layout.byId.get(item.parentId);
                    if (!parent) return null;
                    const fromX =
                      item.side === "left" ? parent.x : parent.x + NODE_W;
                    const toX = item.side === "left" ? item.x + NODE_W : item.x;
                    const fromY = parent.y + NODE_H / 2;
                    const toY = item.y + NODE_H / 2;
                    const midX = (fromX + toX) / 2;
                    return (
                      <path
                        key={`edge-${item.node.id}`}
                        d={`M ${fromX} ${fromY} C ${midX} ${fromY}, ${midX} ${toY}, ${toX} ${toY}`}
                        className="mindmap-edge"
                      />
                    );
                  })}
                </svg>
                {layout.nodes.map((item) => {
                  const node = item.node;
                  const hasChildren = node.children.length > 0;
                  const isCollapsed = collapsed.has(node.id);
                  const isSelected = selectedId === node.id;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      data-mindmap-id={node.id}
                      className={`mindmap-node kind-${node.kind}${
                        node.level ? ` level-${node.level}` : ""
                      }${isSelected ? " is-selected" : ""}${
                        isCollapsed && hasChildren ? " is-collapsed" : ""
                      }`}
                      style={{
                        left: item.x,
                        top: item.y,
                        width: NODE_W,
                        height: NODE_H,
                      }}
                      title={node.preview}
                      aria-expanded={hasChildren ? !isCollapsed : undefined}
                      onClick={() => setSelectedId(node.id)}
                      onDoubleClick={() => {
                        if (hasChildren) toggleCollapse(node.id);
                      }}
                    >
                      <span className="mindmap-node-text">{node.text}</span>
                      {hasChildren && (
                        <span
                          className="mindmap-node-toggle"
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleCollapse(node.id);
                          }}
                        >
                          {isCollapsed ? `+${node.children.length}` : "−"}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="mindmap-empty">当前文档还没有可显示的块。</p>
            )}
          </div>
          <aside className="mindmap-preview">
            {selected ? (
              <>
                <div className="mindmap-preview-meta">
                  <span className="mindmap-kind">{nodeKindLabel(selected.node.kind)}</span>
                  {selected.node.level && <span>H{selected.node.level}</span>}
                  {selected.node.children.length > 0 && (
                    <span>{selected.node.children.length} 个子节点</span>
                  )}
                </div>
                <h4>{selected.node.text}</h4>
                <pre className="mindmap-preview-text">
                  {selected.node.preview || "（无内容）"}
                </pre>
                <p className="mindmap-hint">
                  方向键导航 · Enter 折叠/展开 · 双击节点折叠 · Esc 关闭
                </p>
              </>
            ) : (
              <p className="m3-muted">选择一个节点查看块预览。</p>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
