import { ShareButton } from "./ShareButton";
import { SlidingPanel } from "./SlidingPanel";
import { TravelGuide } from "./TravelGuide";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Columns2,
  FileText,
  ListTree,
  Network,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";

import { reducedMotion, settle } from "../lib/motion";
import { replaceInPage, scrollToHeading } from "../lib/editorBridge";
import { ipc, isIpcError, pickSavePath } from "../lib/ipc";
import { displayName } from "../lib/markdown";
import { isImeComposing } from "../lib/keyboard";
import { useAppStore, type MenuItem } from "../store/app";
import type { PageError, TreeNode } from "../lib/types";
import { AiPanel } from "./AiPanel";
import { MindMapPanel } from "./MindMapPanel";
import { PageEditor } from "./Editor";
import { DatabaseView } from "./DatabaseView";
import { exportCurrentDocx, exportCurrentHtml, printCurrentPage } from "../lib/exportActions";
import { PageFooter } from "./PageFooter";
import { PageDecor } from "./PageDecor";
import { DocumentPane } from "./PanePreview";

function flattenPages(nodes: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === "page") out.push(node);
    if (node.children) out.push(...flattenPages(node.children));
  }
  return out;
}

const WIDTH_LABEL: Record<string, string> = {
  narrow: "窄",
  standard: "标准",
  wide: "宽",
  full: "全宽",
};

function Toolbar() {
  const page = useAppStore((s) => s.page);
  const pageStats = useAppStore((s) => s.pageStats);
  const outlineOpen = useAppStore((s) => s.outlineOpen);
  const setOutlineOpen = useAppStore((s) => s.setOutlineOpen);
  const mindMapOpen = useAppStore((s) => s.mindMapOpen);
  const setMindMapOpen = useAppStore((s) => s.setMindMapOpen);
  const pageWidth = useAppStore((s) => s.pageWidth);
  const cyclePageWidth = useAppStore((s) => s.cyclePageWidth);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const backStack = useAppStore((s) => s.backStack);
  const forwardStack = useAppStore((s) => s.forwardStack);
  const goBack = useAppStore((s) => s.goBack);
  const goForward = useAppStore((s) => s.goForward);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const renameEntry = useAppStore((s) => s.renameEntry);
  const trashEntry = useAppStore((s) => s.trashEntry);
  const openMenu = useAppStore((s) => s.openMenu);
  const reloadCurrentPage = useAppStore((s) => s.reloadCurrentPage);
  const toast = useAppStore((s) => s.toast);
  const aiOpen = useAppStore((s) => s.aiOpen);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const bookmarks = useAppStore((s) => s.bookmarks);
  const toggleBookmark = useAppStore((s) => s.toggleBookmark);
  const openBookmark = useAppStore((s) => s.openBookmark);
  const readonlyPaths = useAppStore((s) => s.readonlyPaths);
  const toggleReadonly = useAppStore((s) => s.toggleReadonly);
  const openHistory = useAppStore((s) => s.openHistory);
  const openLibrary = useAppStore((s) => s.openLibrary);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const sourceMode = useAppStore((s) => s.sourceMode);
  const toggleSourceMode = useAppStore((s) => s.toggleSourceMode);
  const setPageCustomizeOpen = useAppStore((s) => s.setPageCustomizeOpen);
  const panes = useAppStore((s) => s.panes);
  const activePaneId = useAppStore((s) => s.activePaneId);
  const addPane = useAppStore((s) => s.addPane);
  const closePane = useAppStore((s) => s.closePane);

  if (!page) return null;
  const space = spaces.find((s) => s.id === activeSpaceId);
  const folderParts = page.path.split("/").slice(0, -1);
  const title = pageStats.title || displayName(page.path);
  const status = page.saving ? "保存中…" : page.dirty ? "未保存" : "已保存";
  const readOnly = Boolean(readonlyPaths[page.path]);
  const canMap = !sourceMode && !page.path.toLowerCase().endsWith(".db.md");

  const openTools = (event: React.MouseEvent<HTMLElement>) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const items: MenuItem[] = [
      { label: "重命名…", onSelect: () => renameEntry(page.path) },
      {
        label: sourceMode ? "退出源码模式 (⇧⌘M)" : "源码模式 (⇧⌘M)",
        onSelect: () => toggleSourceMode(),
      },
      {
        label: `页面宽度：${WIDTH_LABEL[pageWidth] ?? "标准"} (⌥⌘P)`,
        onSelect: () => cyclePageWidth(),
      },
      {
        label: "文件分屏…",
        disabled: panes.length >= 4,
        onSelect: () => setPaletteOpen(true, true),
      },
      {
        label: "添加分屏 (⌃⇧=)",
        hint: "当前页",
        disabled: panes.length >= 4,
        onSelect: () => void addPane(),
      },
    ];
    if (panes.length > 1 && activePaneId) {
      items.push({
        label: "关闭当前分屏 (⌃⇧−)",
        onSelect: () => void closePane(activePaneId),
      });
    }
    items.push(
      { label: "页面图标与封面", onSelect: () => setPageCustomizeOpen(true) },
      {
        label: "为当前块添加 / 移除书签",
        hint: "⌘D",
        onSelect: () => void toggleBookmark(),
      },
    );
    if (bookmarks.length === 0) {
      items.push({ label: "还没有书签", disabled: true });
    } else {
      for (const bookmark of bookmarks.slice(0, 12)) {
        items.push({
          label: `书签 · ${displayName(bookmark.path)} · ${bookmark.snippet.slice(0, 26)}`,
          hint: bookmark.path === page.path ? "本页" : undefined,
          onSelect: () => void openBookmark(bookmark),
        });
      }
    }
    items.push(
      {
        label: readOnly ? "解除只读" : "锁定为只读",
        onSelect: () => void toggleReadonly(),
      },
      { label: "", separator: true },
      {
        label: mindMapOpen && canMap ? "关闭思维导图" : "文档思维导图",
        disabled: !canMap,
        onSelect: () => setMindMapOpen(!mindMapOpen),
      },
      {
        label: "重新从磁盘载入",
        onSelect: () => void reloadCurrentPage(),
      },
      {
        label: "导出 Markdown…",
        onSelect: () => {
          void pickSavePath(`${displayName(page.path)}.md`).then(async (dest) => {
            if (!dest || !activeSpaceId) return;
            try {
              await ipc.vaultExportPage(activeSpaceId, page.path, dest);
              toast("已导出 Markdown", "success");
            } catch (error) {
              const payload = await isIpcError(error);
              toast(payload?.message ?? "导出失败", "error");
            }
          });
        },
      },
      { label: "导出 HTML…", onSelect: () => void exportCurrentHtml() },
      { label: "导出 DOCX…", onSelect: () => void exportCurrentDocx() },
      { label: "打印 / 导出 PDF…", onSelect: () => void printCurrentPage() },
      {
        label: "在访达中显示",
        onSelect: () => {
          if (!activeSpaceId) return;
          void ipc.vaultReveal(activeSpaceId, page.path).catch(async (error) => {
            const payload = await isIpcError(error);
            toast(payload?.message ?? "无法在访达中显示", "error");
          });
        },
      },
      { label: "", separator: true },
      { label: "版本历史…", onSelect: () => void openHistory() },
      { label: "资料库 / 最近删除…", onSelect: () => openLibrary("trash") },
      { label: "外观与设置…", hint: "⌘,", onSelect: () => setSettingsOpen(true) },
      { label: "", separator: true },
      {
        label: "移动到最近删除",
        danger: true,
        onSelect: () => trashEntry(page.path),
      },
    );
    openMenu(rect.right - 236, rect.bottom + 6, items);
  };

  return (
    <header className="doc-toolbar" data-tauri-drag-region>
      <div className="toolbar-left">
        <button
          type="button"
          className="icon-btn"
          title="后退 (⌘[)"
          disabled={backStack.length === 0}
          onClick={() => void goBack()}
        >
          <ArrowLeft size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="前进 (⌘])"
          disabled={forwardStack.length === 0}
          onClick={() => void goForward()}
        >
          <ArrowRight size={16} />
        </button>
        <button
          type="button"
          className="address-bar"
          title="打开命令栏 (⌘K)"
          onClick={() => setPaletteOpen(true)}
        >
          {panes.length > 1 && <FileText size={14} className="pane-file-icon" />}
          {space && <span className="crumb-space">{space.name}</span>}
          {folderParts.map((part, index) => (
            <span key={`${part}-${index}`} className="crumb-part">
              <span className="crumb-sep">/</span>
              {part}
            </span>
          ))}
          <span className="crumb-part">
            <span className="crumb-sep">/</span>
            <span className="crumb-current">{title}</span>
          </span>
        </button>
      </div>
      <div className="toolbar-right">
        <button
          type="button"
          className="icon-btn toolbar-search"
          title="搜索与命令 (⌘K)"
          onClick={() => setPaletteOpen(true)}
        >
          <Search size={16} />
        </button>
        <span
          className={`word-count${page.dirty || page.saving ? " is-dirty" : ""}`}
          title={status}
          data-status={status}
        >
          <span className="save-label">{status}</span>· {pageStats.wordCount.total} 字{readOnly ? " · 只读" : ""}
          {sourceMode ? " · 源码" : ""}
        </span>
        <button
          type="button"
          className="icon-btn"
          data-split-toggle
          title={panes.length >= 4 ? "最多同时打开 4 个分屏" : "文件分屏 · 选择文件在右侧打开"}
          aria-label="文件分屏"
          aria-haspopup="dialog"
          disabled={panes.length >= 4}
          onClick={() => setPaletteOpen(true, true)}
        >
          <Columns2 size={16} />
        </button>
        <button
          type="button"
          className={`icon-btn${outlineOpen && !(canMap && mindMapOpen) ? " is-active" : ""}`}
          data-outline-toggle
          title="目录 (⇧⌘O)"
          onClick={() => setOutlineOpen(!outlineOpen)}
        >
          <ListTree size={16} />
        </button>
        {canMap && (
          <button
            type="button"
            className={`icon-btn${mindMapOpen ? " is-active" : ""}`}
            data-mindmap-toggle
            title={mindMapOpen ? "关闭思维导图" : "在右侧展开思维导图"}
            aria-label="思维导图"
            aria-expanded={mindMapOpen}
            onClick={() => setMindMapOpen(!mindMapOpen)}
          >
            <Network size={16} />
          </button>
        )}
        <button
          type="button"
          className={`toolbar-ai-btn${aiOpen ? " is-active" : ""}`}
          title="问这个空间 · AI 问答 (⌘J)"
          aria-label="问 AI"
          aria-expanded={aiOpen}
          onClick={() => toggleAi()}
        >
          <Sparkles size={14} />
          <span>问 AI</span>
        </button>
        {activeSpaceId && <ShareButton key={activeSpaceId + "/" + page.path}
          space={activeSpaceId} path={page.path} title={title} />}
        <button
          type="button"
          className="toolbar-tools-btn"
          title="工具"
          onClick={openTools}
        >
          <SlidersHorizontal size={15} />
          <span>工具</span>
        </button>
        {panes.length > 1 && activePaneId && (
          <button className="icon-btn pane-close-btn" type="button" title="关闭当前分屏 (⌃⇧−)"
            onClick={() => void closePane(activePaneId)}>
            <X size={14} />
          </button>
        )}
      </div>
    </header>
  );
}

function OutlinePanel() {
  const outline = useAppStore((s) => s.outline);
  if (outline.length === 0) return null;
  return (
    <nav className="outline-panel" aria-label="目录">
      <div className="outline-heading">目录</div>
      {outline.map((item, index) => (
        <button
          key={`${item.pos}-${index}`}
          type="button"
          className={`outline-item level-${item.level}`}
          onClick={() => scrollToHeading(item.pos)}
          title={item.text}
        >
          {item.text}
        </button>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Find in page (CSS Custom Highlight API when available, selection fallback).
// ---------------------------------------------------------------------------

interface HighlightRegistryLike {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}

function getHighlightApi(): {
  registry: HighlightRegistryLike;
  ctor: new (...ranges: Range[]) => unknown;
} | null {
  const g = globalThis as unknown as {
    CSS?: { highlights?: HighlightRegistryLike };
    Highlight?: new (...ranges: Range[]) => unknown;
  };
  if (g.CSS?.highlights && g.Highlight) {
    return { registry: g.CSS.highlights, ctor: g.Highlight };
  }
  return null;
}

interface FindMatch {
  range: Range;
  host: HTMLElement;
}

function collectMatches(root: HTMLElement, query: string, limit = 500): FindMatch[] {
  const matches: FindMatch[] = [];
  if (!query) return matches;
  // Preserve offsets in the original text, including case mappings that change length.
  const needle = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const host = node.parentElement ?? root;
    if (host.closest("button, .code-block-toolbar, .mermaid-preview-wrap, .tome-image-node, .is-mermaid-hidden")) continue;
    for (const hit of (node.textContent ?? "").matchAll(needle)) {
      const range = document.createRange();
      range.setStart(node, hit.index);
      range.setEnd(node, hit.index + hit[0].length);
      matches.push({ range, host });
      if (matches.length >= limit) return matches;
    }
  }
  return matches;
}

function FindBar() {
  const setFindOpen = useAppStore((s) => s.setFindOpen);
  const readOnly = useAppStore((s) =>
    s.page ? Boolean(s.readonlyPaths[s.page.path]) : false,
  );
  const sourceMode = useAppStore((s) => s.sourceMode);
  const [query, setQuery] = useState(() => useAppStore.getState().findSeed);
  const [replacement, setReplacement] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [matches, setMatches] = useState<FindMatch[]>([]);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const registryRef = useRef(getHighlightApi());
  const origin = useRef<{ el: HTMLElement; scroll: HTMLElement; top: number } | null>(null);

  useEffect(() => {
    const el = document.activeElement;
    const scroll = el?.closest<HTMLElement>("#editor-scroll");
    if (scroll && el instanceof HTMLElement && el.matches(".tome-prose, .cm-content")) {
      origin.current = { el, scroll, top: scroll.scrollTop };
    }
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const clearHighlights = () => {
    const api = registryRef.current;
    if (api) {
      api.registry.delete("tome-find");
      api.registry.delete("tome-find-current");
    }
  };

  const close = () => {
    clearHighlights();
    const previous = origin.current;
    if (!registryRef.current) window.getSelection()?.removeAllRanges();
    setFindOpen(false);
    if (previous?.el.isConnected && previous.scroll.id === "editor-scroll" &&
        document.activeElement?.closest(".find-bar")) {
      previous.el.focus({ preventScroll: true });
      previous.scroll.scrollTo({ top: previous.top, behavior: "instant" });
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" || isImeComposing(event) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest('dialog, [role="dialog"], .modal-card, .glass-menu, .palette, .whiteboard-modal')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // close only uses stable setters and refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const root = document.querySelector<HTMLElement>("#editor-scroll .tome-prose");
    if (!root) return;
    const found = collectMatches(root, query);
    setMatches(found);
    setIndex(0);
    const api = registryRef.current;
    if (api) {
      api.registry.delete("tome-find");
      api.registry.delete("tome-find-current");
      if (found.length > 0 && typeof api.ctor === "function") {
        api.registry.set(
          "tome-find",
          new api.ctor(...found.map((m) => m.range)),
        );
      }
    }
    return () => {
      clearHighlights();
    };
  }, [query, refreshKey]);

  const applyReplace = (all: boolean) => {
    if (!query) return;
    if (readOnly || sourceMode) {
      useAppStore
        .getState()
        .toast(sourceMode ? "源码模式下暂不支持替换" : "页面为只读，无法替换", "info");
      return;
    }
    const root = document.querySelector<HTMLElement>("#editor-scroll .tome-prose");
    if (!root) return;
    const targets = all ? collectMatches(root, query, Infinity) : matches.slice(index, index + 1);
    const count = replaceInPage(query, replacement, targets.map(match => match.range));
    if (count === 0) {
      useAppStore.getState().toast("没有可替换的匹配", "info");
      return;
    }
    origin.current = null;
    useAppStore
      .getState()
      .toast(
        all ? `已替换 ${count} 处（⌘Z 可撤销）` : "已替换 1 处（⌘Z 可撤销）",
        "success",
      );
    setRefreshKey((key) => key + 1);
  };

  const focusMatch = (nextIndex: number) => {
    if (matches.length === 0) return;
    const target = matches[nextIndex];
    const api = registryRef.current;
    if (api) {
      api.registry.delete("tome-find-current");
      api.registry.set("tome-find-current", new api.ctor(target.range));
    } else {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(target.range);
    }
    target.host.scrollIntoView({ block: "center", behavior: reducedMotion().matches ? "instant" : "smooth" });
    setIndex(nextIndex);
  };

  const move = (delta: number) => {
    if (matches.length === 0) return;
    focusMatch((index + delta + matches.length) % matches.length);
  };

  useEffect(() => {
    if (matches.length > 0) focusMatch(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches]);

  return (
    <div className="find-bar" role="search">
      <div className="find-row">
        <input
          ref={inputRef}
          value={query}
          placeholder="在页面中查找"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              move(event.shiftKey ? -1 : 1);
            } else if (event.key === "Escape") {
              event.preventDefault();
              close();
            }
          }}
        />
        <span className="find-count">
          {query ? (matches.length === 0 ? "0 / 0" : `${index + 1} / ${matches.length}`) : ""}
        </span>
        <button type="button" className="icon-btn" title="上一个" onClick={() => move(-1)}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className="icon-btn" title="下一个" onClick={() => move(1)}>
          <ArrowRight size={14} />
        </button>
        <button type="button" className="icon-btn" title="关闭" onClick={close}>
          <X size={14} />
        </button>
      </div>
      <div className="find-row find-replace-row">
        <input
          value={replacement}
          placeholder={
            sourceMode ? "源码模式暂不支持替换" : readOnly ? "只读页面不可替换" : "替换为"
          }
          disabled={readOnly || sourceMode}
          onChange={(event) => setReplacement(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              applyReplace(false);
            } else if (event.key === "Escape") {
              event.preventDefault();
              close();
            }
          }}
        />
        <button
          type="button"
          className="find-replace-btn"
          disabled={!query || readOnly || sourceMode}
          onClick={() => applyReplace(false)}
        >
          替换
        </button>
        <button
          type="button"
          className="find-replace-btn"
          disabled={!query || readOnly || sourceMode}
          onClick={() => applyReplace(true)}
        >
          全部替换
        </button>
      </div>
    </div>
  );
}

function EmptyContent() {
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const tree = useAppStore((s) => s.tree);
  const prefs = useAppStore((s) => s.prefs);
  const newPage = useAppStore((s) => s.newPage);
  const openPage = useAppStore((s) => s.openPage);
  const space = spaces.find((s) => s.id === activeSpaceId);
  const pages = flattenPages(tree);
  const recent = useMemo(
    () =>
      prefs.recentPages
        .filter((r) => r.spaceId === activeSpaceId)
        .filter((r) => pages.some((p) => p.path === r.path))
        .slice(0, 6),
    [prefs.recentPages, activeSpaceId, pages],
  );
  return (
    <div className="content-empty">
      <div className="empty-card">
        <div className="empty-kicker">{space?.name ?? "折页"}</div>
        <h2>选择或新建一个页面</h2>
        <p>页面保存在本地文件夹里，随时可以用其他 Markdown 工具打开。</p>
        <button type="button" className="btn btn-primary" onClick={() => void newPage()}>
          <Plus size={16} /> 新建页面
        </button>
        {recent.length > 0 && (
          <div className="recent-list">
            <div className="recent-title">最近打开</div>
            {recent.map((item) => (
              <button
                key={item.path}
                type="button"
                className="recent-item"
                onClick={() => void openPage(item.path)}
              >
                <span>{item.title || displayName(item.path)}</span>
                <span className="recent-path">{item.path}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function PageErrorState({ error }: { error: PageError }) {
  const openPage = useAppStore((s) => s.openPage);
  const clearPageError = useAppStore((s) => s.clearPageError);
  const refreshTree = useAppStore((s) => s.refreshTree);
  const newPage = useAppStore((s) => s.newPage);
  return (
    <div className="content-empty error-state">
      <div className="empty-card" role="alert">
        <div className="empty-kicker">无法打开页面</div>
        <h2>{displayName(error.path)}</h2>
        <p className="error-path">{error.path}</p>
        <p>
          {error.code === "NOT_FOUND"
            ? "文件可能已被移动或删除，可从侧栏重新选择。"
            : error.message}
        </p>
        <div className="error-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void openPage(error.path, { skipHistory: true })}
          >
            重试
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              clearPageError();
              void refreshTree();
            }}
          >
            刷新文件树
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              clearPageError();
              void newPage();
            }}
          >
            新建页面
          </button>
        </div>
      </div>
    </div>
  );
}

function SplitDivider({
  index,
  containerRef,
}: {
  index: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [dragging, setDragging] = useState(false);
  const percent = useAppStore((s) => Math.round(s.panes.slice(0, index).reduce((total, pane) => total + pane.size, 0) * 100));
  const drag = useRef<((x: number) => void) | null>(null);

  const resize = (startX: number, persist: boolean) => {
    const container = containerRef.current;
    if (!container) return;
    const panes = useAppStore.getState().panes;
    if (panes.length < 2) return;
    const rect = container.getBoundingClientRect();
    const totalGap = (panes.length - 1) * 10;
    const totalWidth = Math.max(1, rect.width - totalGap);
    const startSizes = panes.map((pane) => pane.size);
    const leftIndex = index - 1;
    const rightIndex = index;
    const pairSum = startSizes[leftIndex] + startSizes[rightIndex];
    const minFraction = Math.min(pairSum / 2, 200 / totalWidth);

    return (x: number) => {
      const delta = (x - startX) / totalWidth;
      const next = [...startSizes];
      let left = Math.min(
        pairSum - minFraction,
        Math.max(minFraction, startSizes[leftIndex] + delta),
      );
      let right = pairSum - left;
      if (Math.abs(left - right) * totalWidth <= 6) {
        left = pairSum / 2;
        right = pairSum / 2;
      }
      next[leftIndex] = left;
      next[rightIndex] = right;
      useAppStore.getState().setPaneSizes(next, persist);
    };
  };

  const onDoubleClick = () => {
    const count = useAppStore.getState().panes.length || 1;
    useAppStore
      .getState()
      .setPaneSizes(Array.from({ length: count }, () => 1 / count), true);
  };

  return (
    <div
      className={`split-divider${dragging ? " is-dragging" : ""}`}
      tabIndex={0}
      aria-label="调整分屏宽度"
      aria-valuenow={percent}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = resize(event.clientX, false) ?? null;
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) drag.current?.(event.clientX);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setDragging(false);
        const state = useAppStore.getState();
        state.setPaneSizes(state.panes.map((pane) => pane.size));
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") onDoubleClick();
        else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          resize(0, true)?.(event.key === "ArrowLeft" ? -24 : 24);
        } else return;
        event.preventDefault();
      }}
      onDoubleClick={onDoubleClick}
      title="拖动调整宽度，双击均分"
      role="separator"
      aria-orientation="vertical"
    />
  );
}

type SplitDropTarget =
  | { kind: "edge"; side: "left" | "right" }
  | { kind: "pane"; paneId: string }
  | null;

// Reserve the width of the expanded sidebar when choosing a layout. A container
// query on the moving paper could switch layouts midway through a single click.
function railMode() {
  const width = window.innerWidth - useAppStore.getState().sidebarWidth - 18;
  if (width <= 570) return "overlay";
  return width <= 740 ? "compact" : width < 1100 ? "single" : "wide";
}

function watchRailMode(update: () => void) {
  const off = useAppStore.subscribe((s, prev) => {
    if (s.sidebarWidth !== prev.sidebarWidth) update();
  });
  window.addEventListener("resize", update);
  return () => {
    off();
    window.removeEventListener("resize", update);
  };
}

export function ContentArea() {
  const path = useAppStore((s) => s.page?.path);
  const version = useAppStore((s) => s.page?.version);
  const pageError = useAppStore((s) => s.pageError);
  const OutlineOpen = useAppStore((s) => s.outlineOpen);
  const mapOpen = useAppStore((s) => s.mindMapOpen && !s.sourceMode && !s.focusMode
    && !!s.page && !s.page.path.toLowerCase().endsWith(".db.md"));
  const hasOutline = useAppStore((s) => s.outline.length > 0);
  const mode = useSyncExternalStore(watchRailMode, railMode);
  const rails = mode === "overlay" ? "compact" : mode;
  const pageWidth = useAppStore((s) => s.pageWidth);
  const findOpen = useAppStore((s) => s.findOpen);
  const aiOpen = useAppStore((s) => s.aiOpen);
  const panes = useAppStore((s) => s.panes);
  const activePaneId = useAppStore((s) => s.activePaneId);
  const closePane = useAppStore((s) => s.closePane);
  const addPane = useAppStore((s) => s.addPane);
  const openPageInPane = useAppStore((s) => s.openPageInPane);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [dropTarget, setDropTarget] = useState<SplitDropTarget>(null);

  const menuOutline = rails === "compact" || (rails === "single" && aiOpen) || mapOpen;
  // At a resize breakpoint follow the window immediately. Only an intentional
  // toggle should keep resizing the page after the user's pointer has stopped.
  const outlinePanel = (
    <SlidingPanel key={rails} open={OutlineOpen && hasOutline && !menuOutline} side="right"><OutlinePanel /></SlidingPanel>
  );
  const sidePanels = (
    <>
      <SlidingPanel open={mapOpen} side="right"><MindMapPanel /></SlidingPanel>
      <SlidingPanel open={aiOpen} side="right"><AiPanel /></SlidingPanel>
    </>
  );
  const lastDocument = useRef<{ path: string; version: number; pane: string | null } | null>(null);
  useLayoutEffect(() => {
    const previous = lastDocument.current;
    lastDocument.current = path && version != null ? { path, version, pane: activePaneId } : null;
    // Saving, renaming and reloading the same note should leave the paper still.
    if (!previous || !path || previous.pane !== activePaneId ||
        previous.path === path || previous.version === version) return;
    const sheet = document.getElementById("editor-scroll");
    if (!sheet) return;
    // The editor restores its own reading position before paint.
    if (!sheet.querySelector(".tome-prose")) sheet.scrollTop = 0;
    const reduced = reducedMotion();
    if (reduced.matches) return;
    // Keep the scroller stationary so fixed selection tools never move with it.
    const reveal = sheet.animate([
      { opacity: 0.9 }, { opacity: 1 },
    ], { duration: 165, easing: settle, id: "page-reveal" });
    const stop = () => reveal.cancel();
    reduced.addEventListener("change", stop);
    sheet.addEventListener("pointerdown", stop);
    sheet.addEventListener("keydown", stop);
    sheet.addEventListener("wheel", stop, { passive: true });
    return () => {
      reduced.removeEventListener("change", stop);
      sheet.removeEventListener("pointerdown", stop);
      sheet.removeEventListener("keydown", stop);
      sheet.removeEventListener("wheel", stop);
      stop();
    };
  }, [path, version, activePaneId]);

  const isPageDrag = (event: React.DragEvent) =>
    event.dataTransfer.types.includes("application/x-tome-page");

  const computeDropTarget = (event: React.DragEvent): SplitDropTarget => {
    const container = workspaceRef.current;
    if (!container) return null;
    const rect = container.getBoundingClientRect();
    if (panes.length < 4) {
      const edge = Math.min(240, rect.width * 0.25 / panes.length);
      if (event.clientX <= rect.left + edge) return { kind: "edge", side: "left" };
      if (event.clientX >= rect.right - edge) return { kind: "edge", side: "right" };
    }
    const el = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest("[data-pane-id]") as HTMLElement | null;
    const paneId = el?.dataset.paneId;
    if (paneId) return { kind: "pane", paneId };
    return null;
  };

  const handleDragOver = (event: React.DragEvent) => {
    if (!isPageDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    const next = computeDropTarget(event);
    setDropTarget((prev) => {
      if (prev === next) return prev;
      if (prev && next && prev.kind === next.kind) {
        if (prev.kind === "edge" && next.kind === "edge" && prev.side === next.side) {
          return prev;
        }
        if (
          prev.kind === "pane" &&
          next.kind === "pane" &&
          prev.paneId === next.paneId
        ) {
          return prev;
        }
      }
      return next;
    });
  };

  const handleDragLeave = (event: React.DragEvent) => {
    const container = workspaceRef.current;
    if (!container) return;
    const related = event.relatedTarget as Node | null;
    if (!related || !container.contains(related)) setDropTarget(null);
  };

  const handleDrop = (event: React.DragEvent) => {
    if (!isPageDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const raw = event.dataTransfer.getData("application/x-tome-page");
    const target = computeDropTarget(event);
    setDropTarget(null);
    if (!raw) return;
    try {
      const data = JSON.parse(raw) as { path?: string; spaceId?: string };
      if (
        !data.path ||
        (data.spaceId && data.spaceId !== useAppStore.getState().activeSpaceId)
      ) {
        return;
      }
      if (target?.kind === "edge") {
        void addPane(data.path, target.side === "left" ? 0 : panes.length);
      } else if (target?.kind === "pane") {
        void openPageInPane(target.paneId, data.path);
      }
    } catch {
      // ignore malformed drag payload
    }
  };

  if (panes.length === 0) {
    return path ? (
      <section className="content-card" data-ai-overlay={mode === "overlay" || undefined}>
        <Toolbar />
        <TravelGuide />
        <div className="content-body">
          {outlinePanel}
          <div className={`editor-scroll width-${pageWidth}`} id="editor-scroll">
            <PageDecor />
            {path.toLowerCase().endsWith(".db.md") ? <DatabaseView /> : <PageEditor />}
            <PageFooter />
          </div>
          {sidePanels}
          {findOpen && <FindBar />}
        </div>
      </section>
    ) : (
      <section className="content-card content-card-empty" data-ai-overlay={mode === "overlay" || undefined}>
        <div className="content-body"><EmptyContent />{sidePanels}</div>
      </section>
    );
  }

  return (
    <div
      ref={workspaceRef}
      data-ai-overlay={(mode === "overlay" && panes.length === 1) || undefined}
      data-rail-mode={rails}
      data-outline-menu={menuOutline || panes.length > 1 || undefined}
      className={`split-workspace${panes.length > 1 ? " is-split" : ""}`}
      onDragOverCapture={handleDragOver}
      onDropCapture={handleDrop}
      onDragLeave={handleDragLeave}
    >
      {dropTarget?.kind === "edge" && (
        <div className={`split-drop-edge is-${dropTarget.side}`} style={{ width: `${100 / (panes.length + 1)}%` }}>
          <span><Columns2 size={16} />在{dropTarget.side === "left" ? "左" : "右"}侧分屏打开</span>
        </div>
      )}
      {panes.map((pane, index) => {
        const isActive = pane.id === activePaneId;
        const isDropPane =
          dropTarget?.kind === "pane" && dropTarget.paneId === pane.id;
        return (
          <Fragment key={pane.id}>
            {index > 0 && <SplitDivider index={index} containerRef={workspaceRef} />}
            <div
              className={`split-pane${isActive ? " is-active" : ""}${isDropPane ? " is-drop-target" : ""}`}
              data-pane-id={pane.id}
              style={{ flexGrow: pane.size, flexBasis: 0 }}
            >
              {isActive && !path ? (
                <section
                  className={`content-card content-card-empty${panes.length > 1 ? " is-split-active" : ""}`}
                >
                  {panes.length > 1 && (
                    <header className="pane-preview-head" data-tauri-drag-region>
                      <button type="button" className="pane-preview-title"
                        onClick={() => useAppStore.getState().setPaletteOpen(true)}>
                        <Search size={14} />选择文件
                      </button>
                      <button type="button" className="icon-btn pane-close-btn" title="关闭当前分屏"
                        onClick={() => void closePane(pane.id)}><X size={14} /></button>
                    </header>
                  )}
                  <div className="content-body">
                    {pageError ? <PageErrorState error={pageError} /> : <EmptyContent />}
                    {sidePanels}
                  </div>
                </section>
              ) : (
                <DocumentPane
                  pane={pane}
                  active={isActive}
                  split={panes.length > 1}
                  toolbar={<Toolbar />}
                  guide={<TravelGuide />}
                  outline={panes.length === 1 && outlinePanel}
                  panels={<>{sidePanels}{findOpen && <FindBar key={pane.path} />}</>}
                />
              )}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
