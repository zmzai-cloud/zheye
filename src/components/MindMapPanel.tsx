import {
  useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type PointerEvent,
} from "react";
import { ChevronsDownUp, ChevronsUpDown, Minus, Plus, Scan, X } from "lucide-react";

import { getDocumentTree, revealMindMapNode, subscribeDocumentTree } from "../lib/editorBridge";
import type { MindMapNode } from "../lib/mindmap";
import { layoutMindMap, type MapMode, type Size } from "../lib/mindmapLayout";
import { reducedMotion, settle } from "../lib/motion";
import { useAppStore } from "../store/app";
import "./MindMapPanel.css";

function LayoutIcon({ both }: { both: boolean }) {
  return (
    <svg width="19" height="18" viewBox="0 0 24 22" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" aria-hidden>
      <g transform={both ? "translate(12 11)" : "translate(5 11)"}>
        <rect x="-2.6" y="-2.6" width="5.2" height="5.2" rx="1.4" />
        <path d={both ? "M3 0C7 0 5-7 10-7M3 0C7 0 5 7 10 7M-3 0C-7 0-5-7-10-7M-3 0C-7 0-5 7-10 7"
          : "M3 0C10 0 6-7 12-7H16M3 0C10 0 6 7 12 7H16"} />
      </g>
    </svg>
  );
}

function MapDivider({ width, resize }: { width: number; resize: (percent: number) => void }) {
  const change = (value: number) => resize(Math.max(32, Math.min(70, Math.round(value))));
  return (
    <div className="mindmap-divider" role="separator" tabIndex={0} aria-label="调整导图宽度"
      aria-orientation="vertical" aria-valuemin={32} aria-valuemax={70} aria-valuenow={width}
      title="拖动调整宽度，双击均分"
      onDoubleClick={() => change(50)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        change(width + (event.key === "ArrowLeft" ? 3 : -3));
      }}
      onPointerDown={(event) => {
        if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const bounds = event.currentTarget.closest(".content-body")!.getBoundingClientRect();
        change((bounds.right - event.clientX) / bounds.width * 100);
      }}
    />
  );
}

function visibleNodes(root: MindMapNode, collapsed: Set<string>) {
  const nodes: MindMapNode[] = [];
  const visit = (node: MindMapNode) => {
    nodes.push(node);
    if (!collapsed.has(node.id)) node.children.forEach(visit);
  };
  visit(root);
  return nodes;
}

export function MindMapPanel() {
  const pagePath = useAppStore((s) => s.page?.path);
  const close = useAppStore((s) => s.setMindMapOpen);
  const [width, resize] = useState(50);
  const [mode, setMode] = useState<MapMode>("single");
  return (
    <aside className={`mindmap-panel is-${mode}`} aria-label="思维导图" style={{ width: width + "%" }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close(false);
        document.querySelector<HTMLButtonElement>("[data-mindmap-toggle]")?.focus({ preventScroll: true });
      }}>
      <MapDivider width={width} resize={resize} />
      <DocumentMap key={pagePath} mode={mode} setMode={setMode} close={() => close(false)} />
    </aside>
  );
}

function DocumentMap({ mode, setMode, close }: {
  mode: MapMode;
  setMode: (mode: MapMode) => void;
  close: () => void;
}) {
  const [tree, setTree] = useState<MindMapNode | null>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [selectedId, select] = useState<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [layout, setLayout] = useState<ReturnType<typeof layoutMindMap>>();
  const [zoom, setZoom] = useState<number | "fit" | "auto">("auto");
  const lastView = useRef<{ scale: number; width: number; height: number; mode: MapMode; viewport: Size } | null>(null);
  const map = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const nodes = useMemo(() => tree ? visibleNodes(tree, collapsed) : [], [tree, collapsed]);
  const selected = nodes.find((node) => node.id === selectedId);
  const branches = useMemo(() => tree ? visibleNodes(tree, new Set())
    .filter((node) => node !== tree && node.children.length) : [], [tree]);

  useEffect(() => {
    const update = () => setTree(getDocumentTree());
    const off = subscribeDocumentTree(update);
    update();
    return off;
  }, []);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);

  // Measure the actual system font, including wrapping and CJK, before painting.
  useLayoutEffect(() => {
    if (!tree) return;
    const sizes = new Map<string, Size>();
    map.current!.querySelectorAll<HTMLButtonElement>("[data-mindmap-id]").forEach((el) => {
      sizes.set(el.dataset.mindmapId!, { width: el.offsetWidth, height: el.offsetHeight });
    });
    setLayout(layoutMindMap(tree, sizes, mode, size.width < 420 || mode === "both"));
  }, [tree, nodes, mode, size.width]);

  const fitWidth = layout && size.width ? size.width / layout.width : 1;
  const fitHeight = layout && size.height ? size.height / layout.height : 1;
  const fit = Math.min(1, fitWidth, fitHeight);
  // Large notes open at a legible scale. Explicit fit always shows every branch.
  const auto = Math.min(1, Math.max(mode === "both" ? 0.56 : 0.73, fitWidth), Math.max(0.9, fitHeight));
  const scale = typeof zoom === "number" ? zoom : zoom === "fit" ? fit : auto;
  const width = (layout?.width ?? 0) * scale;
  const height = (layout?.height ?? 0) * scale;
  // Half a viewport of space around the sheet lets even a small map be dragged.
  // Native scrolling handles trackpad inertia. Zoom about the current view centre.
  useLayoutEffect(() => {
    const area = viewport.current;
    if (!area || !width || !height || !size.width || !size.height) return;
    const prev = lastView.current;
    if (prev && prev.mode === mode && zoom !== "fit") {
      const ratio = scale / prev.scale;
      // Keep a panned position when the preview opens or the editor updates.
      const centred = Math.abs(area.scrollLeft - prev.width / 2) < 2;
      const short = prev.height <= prev.viewport.height + 1 && height <= size.height + 1;
      const x = centred ? width / 2 : area.scrollLeft * ratio;
      const y = short && Math.abs(area.scrollTop - prev.height / 2) < 2
        ? height / 2 : Math.min(area.scrollTop * ratio, Math.max(height / 2, height - size.height / 2));
      area.scrollTo(x, y);
      if (typeof zoom === "number" && ratio !== 1 && !reducedMotion().matches) {
        const sheet = map.current?.parentElement;
        if (sheet) {
          sheet.style.transformOrigin = `${x + size.width / 2}px ${y + size.height / 2}px`;
          sheet.animate([{ transform: `scale(${1 / ratio})` }, { transform: "none" }],
            { duration: 150, easing: settle });
        }
      }
    } else {
      area.scrollTo(width / 2, Math.min(height, size.height) / 2);
    }
    lastView.current = { scale, width, height, mode, viewport: size };
  }, [width, height, size, scale, mode, zoom]);
  const zoomBy = (amount: number) => setZoom(Math.min(2.5, Math.max(0.2, Math.round(scale * 100 + amount) / 100)));
  const fitAll = () => {
    setZoom("fit");
    if (layout) viewport.current?.scrollTo(layout.width * fit / 2, layout.height * fit / 2);
  };
  const toggle = (node: MindMapNode) => {
    if (!node.children.length) return;
    const next = new Set(collapsed);
    if (next.has(node.id)) next.delete(node.id);
    else next.add(node.id);
    setCollapsed(next);
  };
  const jump = (node: MindMapNode) => {
    select(node.id);
    revealMindMapNode(node);
  };
  const onNodeKey = (event: KeyboardEvent, node: MindMapNode) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const index = nodes.indexOf(node);
    let next: MindMapNode | undefined;
    switch (event.key) {
      case "Home": next = nodes[0]; break;
      case "End": next = nodes.at(-1); break;
      case "ArrowDown": next = nodes[(index + 1) % nodes.length]; break;
      case "ArrowUp": next = nodes[(index + nodes.length - 1) % nodes.length]; break;
      case "ArrowRight":
        if (collapsed.has(node.id)) toggle(node);
        else next = node.children[0];
        break;
      case "ArrowLeft":
        if (!collapsed.has(node.id) && node.children.length) toggle(node);
        else next = nodes.find((parent) => parent.children.includes(node));
        break;
      case "Enter": case " ":
        if (node.children.length) toggle(node);
        else jump(node);
        break;
      default: return;
    }
    event.preventDefault();
    if (next) {
      select(next.id);
      map.current?.querySelector<HTMLElement>(`[data-mindmap-id="${next.id}"]`)?.focus();
    }
  };
  const startPan = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest("button")) return;
    const area = event.currentTarget;
    select(null);
    area.setPointerCapture(event.pointerId);
    drag.current = { x: area.scrollLeft + event.clientX, y: area.scrollTop + event.clientY };
  };

  return (
    <>
      <header className="mindmap-head">
        <strong>思维导图</strong>
        <div className="mindmap-mode" role="group" aria-label="导图布局">
          {(["single", "both"] as const).map((value) => {
            const label = value === "both" ? "双侧布局" : "单侧布局";
            return <button key={value} className="mindmap-mode-btn" title={label} aria-label={label}
              aria-pressed={mode === value} onClick={() => { setMode(value); setZoom("auto"); }}>
              <LayoutIcon both={value === "both"} />
            </button>;
          })}
        </div>
        <button className="mindmap-fold" disabled={!branches.length && !collapsed.size}
          title={collapsed.size ? "展开全部" : "折叠全部"} aria-label={collapsed.size ? "展开全部" : "折叠全部"}
          onClick={() => {
            select(null);
            setCollapsed(collapsed.size ? new Set() : new Set(branches.map((node) => node.id)));
          }}>
          {collapsed.size ? <ChevronsUpDown /> : <ChevronsDownUp />}
        </button>
        <button className="mindmap-zoom-out" title="缩小" aria-label="缩小" disabled={scale <= 0.2}
          onClick={() => zoomBy(-10)}><Minus /></button>
        <button className="mindmap-zoom-value" title="恢复 100%" onClick={() => setZoom(1)}>
          {Math.round(scale * 100)}%
        </button>
        <button className="mindmap-zoom-in" title="放大" aria-label="放大" disabled={scale >= 2.5}
          onClick={() => zoomBy(10)}><Plus /></button>
        <button className="mindmap-fit" title="适应画布" aria-label="适应画布" onClick={fitAll}><Scan /></button>
        <button className="mindmap-close" title="关闭思维导图 (Esc)" aria-label="关闭思维导图" onClick={close}><X /></button>
      </header>
      <div className="mindmap-viewport" ref={viewport} tabIndex={-1}
        onPointerDown={startPan}
        onPointerMove={(event) => {
          if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.scrollTo(drag.current.x - event.clientX, drag.current.y - event.clientY);
          }
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onDoubleClick={(event) => { if (!(event.target as Element).closest("button")) fitAll(); }}>
        {tree ? (
          <div className="mindmap-sheet" style={{ width, height, borderWidth: `${size.height / 2}px ${size.width / 2}px` }}>
            <div ref={map} className="mindmap-canvas" style={{ transform: `scale(${scale})` }}>
              {layout && <svg className="mindmap-edges" width={layout.width} height={layout.height} aria-hidden>
                <path transform={layout.offset} d={layout.paths.join(" ")} />
              </svg>}
              {nodes.map((node) => {
                const pos = layout?.positions.get(node.id);
                const folded = collapsed.has(node.id);
                return (
                  <div key={node.id} className={`mindmap-branch${pos?.left ? " is-left" : ""}`}
                    style={{ left: pos?.x, top: pos?.y }}>
                    <button data-mindmap-id={node.id}
                      className={`mindmap-node kind-${node.kind}${selected === node ? " is-selected" : ""}${folded ? " is-collapsed" : ""}`}
                      title={node.preview}
                      aria-expanded={node.children.length ? !folded : undefined}
                      tabIndex={node === (selected ?? tree) ? 0 : -1}
                      onKeyDown={(event) => onNodeKey(event, node)}
                      onClick={(event) => {
                        event.currentTarget.focus({ preventScroll: true });
                        jump(node);
                      }}
                      onDoubleClick={() => toggle(node)}>
                      <span>{node.kind === "quote" || node.kind === "paragraph" ? node.preview.slice(0, 260) : node.text}</span>
                    </button>
                    {!!node.children.length && <button className="mindmap-node-toggle"
                      aria-label={`${folded ? "展开" : "折叠"}「${node.text}」`} tabIndex={-1}
                      onClick={() => toggle(node)}>
                      {folded ? <Plus size={11} /> : <Minus size={11} />}
                    </button>}
                  </div>
                );
              })}
            </div>
          </div>
        ) : <span role="status">正在读取文档…</span>}
      </div>
      {selected && (
        <div className="mindmap-preview">
          <div className="mindmap-preview-text" key={selected.id}>{selected.preview}</div>
          <button title="收起预览" aria-label="收起预览" onClick={() => select(null)}><X size={14} /></button>
        </div>
      )}
    </>
  );
}
