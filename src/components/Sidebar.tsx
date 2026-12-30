import { AccountButton } from "./AccountButton";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronRight,
  Columns2,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderPlus,
  MoreHorizontal,
  PanelLeft,
  Pin,
  Plus,
  Search,
} from "lucide-react";

import { reducedMotion, settle } from "../lib/motion";
import { ipc, pickFolder } from "../lib/ipc";
import { displayName } from "../lib/markdown";
import { displayShortcutFor, isMacPlatform } from "../lib/shortcuts";
import { useT } from "../lib/i18n";
import { isImeComposing } from "../lib/keyboard";
import { openBeside, useAppStore, type MenuItem } from "../store/app";
import type { SpaceEntry, TreeNode } from "../lib/types";

export function SidebarToggle({ collapsed = false }: { collapsed?: boolean }) {
  const t = useT();
  const toggleSidebar = useAppStore(s => s.toggleSidebar);
  const shortcuts = useAppStore(s => s.prefs.shortcuts);
  const shortcut = displayShortcutFor("toggleSidebar", shortcuts);
  const label = collapsed ? t("展开侧栏") : t("收起侧栏");
  return (
    <button type="button" className={`icon-btn ${collapsed ? "sidebar-expand" : "sidebar-collapse"}`}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label} aria-expanded={!collapsed} onClick={toggleSidebar}>
      <PanelLeft size={18} strokeWidth={1.75} />
    </button>
  );
}

function SpaceIcon({ space, size = 20 }: { space: SpaceEntry; size?: number }) {
  const icon = space.icon?.trim();
  if (icon) {
    return (
      <span className="space-icon" style={{ fontSize: size - 2 }}>
        {icon}
      </span>
    );
  }
  return (
    <span
      className="space-icon space-icon-letter"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.56) }}
    >
      {(space.name.trim()[0] ?? "T").toUpperCase()}
    </span>
  );
}

function pageMenu(path: string): MenuItem[] {
  const store = useAppStore.getState();
  const spaceId = store.activeSpaceId ?? "";
  const isFavorite = store.prefs.favorites.some(
    (favorite) => favorite.spaceId === spaceId && favorite.path === path,
  );
  const isPinned = store.pinned.includes(path);
  return [
    {
      label: "打开",
      onSelect: () => void store.openPage(path),
    },
    {
      label: "在右侧分屏打开",
      hint: isMacPlatform() ? "⌥点击" : "Alt + 点击",
      onSelect: () => void openBeside(path),
    },
    {
      label: "重命名",
      hint: "↩",
      onSelect: () => store.renameEntry(path),
    },
    {
      label: isFavorite ? "取消收藏" : "收藏",
      onSelect: () => store.toggleFavorite(spaceId, path),
    },
    {
      label: isPinned ? "取消置顶" : "置顶",
      onSelect: () => void store.togglePin(path),
    },
    { label: "", separator: true },
    {
      label: "移到最近删除",
      danger: true,
      onSelect: () => store.trashEntry(path),
    },
  ];
}

function folderMenu(path: string): MenuItem[] {
  const store = useAppStore.getState();
  return [
    {
      label: "新建页面",
      hint: "⌘N",
      onSelect: () => void store.newPage(path),
    },
    {
      label: "新建子文件夹",
      hint: "⇧⌘N",
      onSelect: () => store.newFolder(path),
    },
    { label: "", separator: true },
    {
      label: "重命名",
      onSelect: () => store.renameEntry(path),
    },
    {
      label: "移到最近删除",
      danger: true,
      onSelect: () => store.trashEntry(path),
    },
  ];
}

function collectLeafPages(node: TreeNode, out: TreeNode[] = []): TreeNode[] {
  for (const child of node.children ?? []) {
    if (child.kind === "page") out.push(child);
    else collectLeafPages(child, out);
  }
  return out;
}

interface FolderPreviewState {
  path: string;
  node: TreeNode;
  top: number;
  left: number;
}

function FolderPreview({
  preview,
  onMouseEnter,
  onMouseLeave,
  onClose,
}: {
  preview: FolderPreviewState;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const openPage = useAppStore((s) => s.openPage);
  const pages = useMemo(() => collectLeafPages(preview.node), [preview.node]);
  const filtered = pages.filter((node) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      displayName(node.name).toLowerCase().includes(q) ||
      node.path.toLowerCase().includes(q)
    );
  });
  const left = Math.min(preview.left, Math.max(8, window.innerWidth - 270));
  const top = Math.max(12, Math.min(preview.top, window.innerHeight - 310));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="folder-preview"
      style={{ left, top }}
      role="dialog"
      aria-label={`${preview.path} 文档预览`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="folder-preview-head">
        <span className="folder-preview-title">{preview.path}</span>
        <span className="folder-preview-count">{pages.length}</span>
      </div>
      <input
        className="folder-preview-search"
        autoFocus
        placeholder="搜索文档…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Enter" && filtered[0]) {
            void openPage(filtered[0].path);
            onClose();
          }
        }}
      />
      <div className="folder-preview-list">
        {filtered.length === 0 ? (
          <div className="folder-preview-empty">没有匹配的文档</div>
        ) : (
          filtered.map((node) => (
            <button
              key={node.path}
              type="button"
              className="folder-preview-item"
              title={node.path}
              onClick={() => {
                void openPage(node.path);
                onClose();
              }}
            >
              <FileText size={13} />
              <span>{displayName(node.name)}</span>
            </button>
          ))
        )}
      </div>
    </div>,
    document.body,
  );
}

function FolderBranch({ open, children }: { open: boolean; children: React.ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const branch = useRef<HTMLDivElement>(null);
  const active = useRef<Animation | null>(null);
  const previous = useRef(open);

  useLayoutEffect(() => {
    const element = branch.current;
    if (!element || previous.current === open) return;
    previous.current = open;
    const reduced = reducedMotion();
    if (reduced.matches) {
      active.current?.cancel();
      active.current = null;
      setMounted(open);
      return;
    }
    if (open) setMounted(true);
    // Reverse the running disclosure in place on rapid clicks.
    if (active.current) {
      active.current.reverse();
    } else {
      const animation = element.animate([
        { gridTemplateRows: "0fr", opacity: 0 },
        { gridTemplateRows: "1fr", opacity: 1 },
      ], { duration: 180, direction: open ? "normal" : "reverse", easing: settle, id: "folder-disclosure" });
      active.current = animation;
      animation.onfinish = () => {
        if (active.current !== animation) return;
        active.current = null;
        setMounted(previous.current);
      };
    }
    const finish = () => active.current?.finish();
    reduced.addEventListener("change", finish);
    return () => reduced.removeEventListener("change", finish);
  }, [open]);

  if (!open && !mounted) return null;
  return (
    <div className="tree-branch" ref={branch} inert={!open} role="group">
      <div>{children}</div>
    </div>
  );
}

function TreeNodes({
  nodes,
  level,
  onFolderEnter,
  onFolderLeave,
}: {
  nodes: TreeNode[];
  level: number;
  onFolderEnter?: (event: React.MouseEvent, node: TreeNode) => void;
  onFolderLeave?: () => void;
}) {
  const expanded = useAppStore((s) => s.expanded);
  const page = useAppStore((s) => s.page);
  const panes = useAppStore((s) => s.panes);
  const toggleExpanded = useAppStore((s) => s.toggleExpanded);
  const openPage = useAppStore((s) => s.openPage);
  const newPage = useAppStore((s) => s.newPage);
  const openMenu = useAppStore((s) => s.openMenu);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const selectedPaths = useAppStore((s) => s.selectedPaths);
  const toggleSelectedPath = useAppStore((s) => s.toggleSelectedPath);
  const selectPathRange = useAppStore((s) => s.selectPathRange);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const moveEntries = useAppStore((s) => s.moveEntries);
  const moveEntriesOrdered = useAppStore((s) => s.moveEntriesOrdered);

  const showMenu = useCallback(
    (event: React.MouseEvent, items: MenuItem[]) => {
      event.preventDefault();
      event.stopPropagation();
      openMenu(event.clientX, event.clientY, items);
    },
    [openMenu],
  );

  const handleDragStart = (event: React.DragEvent, node: TreeNode) => {
    event.currentTarget.classList.add("is-lifted");
    const paths = selectedPaths.includes(node.path)
      ? selectedPaths
      : [node.path];
    event.dataTransfer.setData("application/x-tome-paths", JSON.stringify(paths));
    if (paths.length === 1 && node.kind === "page") {
      event.dataTransfer.setData(
        "application/x-tome-page",
        JSON.stringify({
          spaceId: activeSpaceId,
          path: node.path,
          title: displayName(node.name),
        }),
      );
    }
    event.dataTransfer.effectAllowed =
      paths.length === 1 && node.kind === "page" ? "copyMove" : "move";
  };

  const isPathDrag = (event: React.DragEvent) =>
    event.dataTransfer.types.includes("application/x-tome-paths");

  const dropPosition = (
    event: React.DragEvent,
    node: TreeNode,
  ): "inside" | "before" | "after" => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const rel = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
    if (node.kind === "folder" && rel > 0.25 && rel < 0.75) return "inside";
    return rel < 0.5 ? "before" : "after";
  };

  const clearDropClasses = (el: HTMLElement) => {
    el.classList.remove("is-drop-target", "is-drop-before", "is-drop-after");
  };

  const handleDragOver = (event: React.DragEvent, node: TreeNode) => {
    if (!isPathDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const el = event.currentTarget as HTMLElement;
    clearDropClasses(el);
    const pos = dropPosition(event, node);
    el.classList.add(
      pos === "inside"
        ? "is-drop-target"
        : pos === "before"
          ? "is-drop-before"
          : "is-drop-after",
    );
  };

  const handleDragEnter = (event: React.DragEvent) => {
    if (!isPathDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const handleDragLeave = (event: React.DragEvent) => {
    const el = event.currentTarget as HTMLElement;
    const related = event.relatedTarget as Node | null;
    if (!related || !el.contains(related)) clearDropClasses(el);
  };

  const handleDrop = (event: React.DragEvent, node: TreeNode) => {
    if (!isPathDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const el = event.currentTarget as HTMLElement;
    const pos = dropPosition(event, node);
    clearDropClasses(el);
    const raw = event.dataTransfer.getData("application/x-tome-paths");
    if (!raw) return;
    try {
      const paths = JSON.parse(raw) as string[];
      if (!Array.isArray(paths) || paths.length === 0) return;
      if (pos === "inside") {
        void moveEntries(paths, node.path);
      } else {
        void moveEntriesOrdered(paths, node.path, pos);
      }
    } catch {
      // ignore malformed drag payload
    }
  };

  return (
    <>
      {nodes.map((node) => {
        const pad = 10 + level * 16;
        const selected = selectedPaths.includes(node.path);
        if (node.kind === "folder") {
          const isExpanded = expanded[node.path] !== false;
          const toggleFolder = () => {
            // A disclosure click supersedes the pending hover preview.
            onFolderLeave?.();
            toggleExpanded(node.path);
          };
          return (
            <div key={node.path} className="tree-group">
              <div
                className={`tree-row tree-folder${selected ? " is-selected" : ""}`}
                style={{ paddingLeft: pad }}
                draggable
                data-entry={node.path}
                onDragStart={(event) => handleDragStart(event, node)}
                onDragOver={(event) => handleDragOver(event, node)}
                onDragEnter={handleDragEnter}
                onDragLeave={handleDragLeave}
                onDrop={(event) => handleDrop(event, node)}
                onMouseEnter={(event) => onFolderEnter?.(event, node)}
                onMouseLeave={onFolderLeave}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleFolder();
                  } else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    if (!isExpanded) toggleFolder();
                  } else if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    if (isExpanded) toggleFolder();
                  }
                }}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey) {
                    event.stopPropagation();
                    toggleSelectedPath(node.path);
                    return;
                  }
                  if (event.shiftKey) {
                    event.stopPropagation();
                    selectPathRange(node.path);
                    return;
                  }
                  clearSelection();
                  toggleFolder();
                }}
                onContextMenu={(event) => showMenu(event, folderMenu(node.path))}
                role="treeitem"
                aria-expanded={isExpanded}
                aria-selected={selected}
              >
                <span className="tree-chevron">
                  <ChevronRight size={13} />
                </span>
                <Folder size={15} className="tree-icon" />
                <span className="tree-label">{node.name}</span>
                <button
                  type="button"
                  className="row-action"
                  title="在此文件夹新建页面"
                  onClick={(event) => {
                    event.stopPropagation();
                    void newPage(node.path);
                  }}
                >
                  <Plus size={14} />
                </button>
              </div>
              {node.children && node.children.length > 0 && (
                <FolderBranch open={isExpanded}>
                  <TreeNodes
                    nodes={node.children}
                    level={level + 1}
                    onFolderEnter={onFolderEnter}
                    onFolderLeave={onFolderLeave}
                  />
                </FolderBranch>
              )}
            </div>
          );
        }
        const active = page?.path === node.path;
        const beside = !active && panes.some((pane) => pane.path === node.path);
        return (
          <div
            key={node.path}
            className={`tree-row tree-page${active ? " is-active" : ""}${selected ? " is-selected" : ""}`}
            style={{ paddingLeft: pad + 15 }}
            draggable
            data-entry={node.path}
            onDragStart={(event) => handleDragStart(event, node)}
            onDragOver={(event) => handleDragOver(event, node)}
            onDragEnter={handleDragEnter}
            onDragLeave={handleDragLeave}
            onDrop={(event) => handleDrop(event, node)}
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                clearSelection();
                void (event.altKey ? openBeside(node.path) : openPage(node.path));
              }
            }}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey) {
                event.preventDefault();
                toggleSelectedPath(node.path);
                return;
              }
              if (event.shiftKey) {
                event.preventDefault();
                selectPathRange(node.path);
                return;
              }
              clearSelection();
              void (event.altKey ? openBeside(node.path) : openPage(node.path));
            }}
            onContextMenu={(event) => showMenu(event, pageMenu(node.path))}
            role="treeitem"
            aria-selected={active || selected}
          >
            {active && <span aria-hidden="true" className="tree-current" />}
            {beside ? <Columns2 size={15} className="tree-icon tree-open-beside" aria-label="已在分屏中打开" />
              : <FileText size={15} className="tree-icon" />}
            <span className="tree-label">{displayName(node.name)}</span>
            {!beside && panes.length < 4 && (
              <button
                type="button"
                className="row-action tree-split-action"
                title={`在右侧分屏打开 (${isMacPlatform() ? "⌥" : "Alt + "}点击)`}
                onClick={(event) => {
                  event.stopPropagation();
                  clearSelection();
                  void openBeside(node.path);
                }}
              >
                <Columns2 size={14} />
              </button>
            )}
            <button
              type="button"
              className="row-action"
              title="更多"
              onClick={(event) => {
                event.stopPropagation();
                const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                openMenu(rect.left, rect.bottom + 4, pageMenu(node.path));
              }}
            >
              <MoreHorizontal size={14} />
            </button>
          </div>
        );
      })}
    </>
  );
}

function SidebarResizer() {
  const onMouseDown = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    const store = useAppStore.getState();
    let lastWidth = store.sidebarWidth;
    const handleMove = (move: MouseEvent) => {
      lastWidth = move.clientX;
      useAppStore.getState().setSidebarWidth(lastWidth, false);
    };
    const handleUp = () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      document.body.classList.remove("is-resizing");
      useAppStore.getState().setSidebarWidth(lastWidth, true);
    };
    document.body.classList.add("is-resizing");
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
  }, []);
  return <div className="sidebar-resizer" onMouseDown={onMouseDown} />;
}

function pageTitleInTree(nodes: TreeNode[], path: string): string | null {
  for (const node of nodes) {
    if (node.kind === "page" && node.path === path) return displayName(node.name);
    if (node.children?.length) {
      const found = pageTitleInTree(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

function FavoritesSection() {
  const t = useT();
  const favorites = useAppStore((s) => s.prefs.favorites);
  const openFavorite = useAppStore((s) => s.openFavorite);
  const addFavorite = useAppStore((s) => s.addFavorite);
  const removeFavorite = useAppStore((s) => s.removeFavorite);
  const reorderFavorites = useAppStore((s) => s.reorderFavorites);
  const [dragOver, setDragOver] = useState(false);

  return (
    <div
      className={`favorites-section${dragOver ? " is-drag-over" : ""}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("application/x-tome-page")) {
          event.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        setDragOver(false);
        const raw = event.dataTransfer.getData("application/x-tome-page");
        if (!raw) return;
        event.preventDefault();
        try {
          const data = JSON.parse(raw) as { spaceId?: string; path?: string; title?: string };
          if (data.spaceId && data.path) {
            addFavorite(data.spaceId, data.path, data.title);
          }
        } catch {
          // ignore malformed drag data
        }
      }}
    >
      {favorites.length === 0 ? (
        <div className="favorites-empty">{t("把页面拖到这里或右键收藏")}</div>
      ) : (
        <div className="favorites-grid">
          {favorites.map((favorite, index) => (
            <button
              key={`${favorite.spaceId}:${favorite.path}`}
              type="button"
              className="favorite-tile"
              title={`${favorite.title} · ${favorite.path}`}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(
                  "application/x-tome-favorite-index",
                  String(index),
                );
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes("application/x-tome-favorite-index")) {
                  event.preventDefault();
                }
              }}
              onDrop={(event) => {
                const raw = event.dataTransfer.getData("application/x-tome-favorite-index");
                if (raw === "") return;
                event.preventDefault();
                event.stopPropagation();
                const from = Number(raw);
                if (Number.isFinite(from) && from !== index) {
                  reorderFavorites(from, index);
                }
              }}
              onClick={() => void openFavorite(favorite)}
              onContextMenu={(event) => {
                event.preventDefault();
                const store = useAppStore.getState();
                store.openMenu(event.clientX, event.clientY, [
                  { label: "打开", onSelect: () => void openFavorite(favorite) },
                  {
                    label: "移除收藏",
                    danger: true,
                    onSelect: () => removeFavorite(favorite.spaceId, favorite.path),
                  },
                ]);
              }}
            >
              <span className="favorite-tile-letter">
                {(
                  favorite.title.trim()[0] ??
                  displayName(favorite.path)[0] ??
                  "·"
                ).toUpperCase()}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function useTreeMotion(tree: TreeNode[], spaceId: string | null) {
  const root = useRef<HTMLDivElement>(null);
  const currentPath = useAppStore((s) => s.page?.path);
  const previousRow = useRef<HTMLElement | null>(null);
  const offsets = useRef(new Map<string, number>());
  const expanded = useAppStore((s) => s.expanded);

  useLayoutEffect(() => {
    const active = root.current?.querySelector<HTMLElement>(".tree-page.is-active") ?? null;
    const previous = previousRow.current;
    previousRow.current = active;
    if (!active || !previous?.isConnected || previous === active || reducedMotion().matches) return;
    const delta = previous.getBoundingClientRect().top - active.getBoundingClientRect().top;
    if (Math.abs(delta) > 320) return;
    active.querySelector(".tree-current")?.animate(
      [{ transform: `translateY(${delta}px)` }, { transform: "none" }],
      { duration: 270, easing: settle, id: "tree-selection" },
    );
  }, [currentPath, expanded, tree]);

  useLayoutEffect(() => {
    offsets.current.clear();
  }, [spaceId, expanded]);

  useLayoutEffect(() => {
    const list = root.current;
    if (!list || reducedMotion().matches) return;
    const next = new Map<string, number>();
    const previous = offsets.current;
    const rows = list.querySelectorAll<HTMLElement>("[data-entry]");
    // Avoid a layout pass over very large expanded vaults.
    if (rows.length > 400) {
      previous.clear();
      return;
    }
    for (const row of rows) next.set(row.dataset.entry!, row.offsetTop);
    offsets.current = next;
    if (!previous.size) return;
    for (const row of rows) {
      const key = row.dataset.entry!;
      const old = previous.get(key);
      const delta = old === undefined ? -5 : old - next.get(key)!;
      if (!delta || Math.abs(delta) > 200) continue;
      row.animate([
        { translate: `0 ${delta}px`, opacity: old === undefined ? 0 : 1 },
        { translate: "0 0", opacity: 1 },
      ], { duration: 175, easing: settle, id: "tree-reflow" });
    }
  }, [tree, expanded]);

  return root;
}

export function Sidebar() {
  const t = useT();
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const tree = useAppStore((s) => s.tree);
  const sidebarWidth = useAppStore((s) => s.sidebarWidth);
  const treeRef = useTreeMotion(tree, activeSpaceId);
  const activeSpace = spaces.find((s) => s.id === activeSpaceId) ?? null;

  const newPage = useAppStore((s) => s.newPage);
  const newFolder = useAppStore((s) => s.newFolder);
  const importFiles = useAppStore((s) => s.importFiles);
  const importLink = useAppStore((s) => s.importLink);
  const openAiOrganize = useAppStore((s) => s.openAiOrganize);
  const openComparison = useAppStore((s) => s.openComparison);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const openMenu = useAppStore((s) => s.openMenu);
  const askText = useAppStore((s) => s.askText);
  const switchSpace = useAppStore((s) => s.switchSpace);
  const removeSpace = useAppStore((s) => s.removeSpace);
  const createSpaceFromFolder = useAppStore((s) => s.createSpaceFromFolder);
  const addExistingSpaceFromFolder = useAppStore((s) => s.addExistingSpaceFromFolder);
  const openLibrary = useAppStore((s) => s.openLibrary);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const pinned = useAppStore((s) => s.pinned);
  const openPageAction = useAppStore((s) => s.openPage);
  const removePin = useAppStore((s) => s.removePin);
  const setSpaceIcon = useAppStore((s) => s.setSpaceIcon);
  const selectedPaths = useAppStore((s) => s.selectedPaths);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const trashSelected = useAppStore((s) => s.trashSelected);
  const moveEntriesOrderedRoot = useAppStore((s) => s.moveEntriesOrdered);
  const [folderPreview, setFolderPreview] = useState<FolderPreviewState | null>(null);
  const previewOpenTimer = useRef<number | null>(null);
  const previewCloseTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (previewOpenTimer.current) window.clearTimeout(previewOpenTimer.current);
      if (previewCloseTimer.current) window.clearTimeout(previewCloseTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (selectedPaths.length === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedPaths.length, clearSelection]);

  if (!activeSpace) return null;

  const cancelPreviewClose = () => {
    if (previewCloseTimer.current) {
      window.clearTimeout(previewCloseTimer.current);
      previewCloseTimer.current = null;
    }
  };

  const schedulePreviewClose = () => {
    cancelPreviewClose();
    previewCloseTimer.current = window.setTimeout(() => {
      previewCloseTimer.current = null;
      setFolderPreview(null);
    }, 180);
  };

  const handleFolderEnter = (event: React.MouseEvent, node: TreeNode) => {
    if (previewOpenTimer.current) {
      window.clearTimeout(previewOpenTimer.current);
      previewOpenTimer.current = null;
    }
    cancelPreviewClose();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    previewOpenTimer.current = window.setTimeout(() => {
      previewOpenTimer.current = null;
      setFolderPreview({
        path: node.path,
        node,
        top: rect.top,
        left: rect.right + 8,
      });
    }, 450);
  };

  const handleFolderLeave = () => {
    if (previewOpenTimer.current) {
      window.clearTimeout(previewOpenTimer.current);
      previewOpenTimer.current = null;
    }
    schedulePreviewClose();
  };

  const isPathDrag = (event: React.DragEvent) =>
    event.dataTransfer.types.includes("application/x-tome-paths");

  const handleRootDragOver = (event: React.DragEvent) => {
    if (!isPathDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const handleRootDrop = (event: React.DragEvent) => {
    if (!isPathDrag(event)) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".tree-row")) return;
    event.preventDefault();
    const raw = event.dataTransfer.getData("application/x-tome-paths");
    if (!raw) return;
    try {
      const paths = JSON.parse(raw) as string[];
      if (Array.isArray(paths) && paths.length > 0) {
        void moveEntriesOrderedRoot(paths, "", "after");
      }
    } catch {
      // ignore malformed drag payload
    }
  };

  const renameSpace = () => {
    askText({
      title: "重命名空间",
      initial: activeSpace.name,
      confirmLabel: "保存",
      onSubmit: async (value) => {
        const name = value.trim();
        if (!name) return;
        const registry = await ipc.spaceUpdate(activeSpace.id, { name });
        useAppStore.setState({ spaces: registry.spaces });
      },
    });
  };

  const openNewSpace = async () => {
    const folder = await pickFolder("选择一个空文件夹作为新空间");
    if (folder) await createSpaceFromFolder(folder);
  };

  const openExistingSpace = async () => {
    const folder = await pickFolder("选择已有笔记文件夹");
    if (folder) await addExistingSpaceFromFolder(folder);
  };

  const spaceMenu = (): MenuItem[] => [
    { label: t("同步管理"), onSelect: () => setSettingsOpen(true, "sync") },
    { label: t("新建页面"), hint: "⌘N", onSelect: () => void newPage() },
    { label: t("新建文件夹"), hint: "⇧⌘N", onSelect: () => newFolder() },
    { label: "导入文件为页面…", hint: "MD / TXT / PDF / DOCX", onSelect: () => void importFiles() },
    { label: "保存链接为页面…", onSelect: () => importLink() },
    {
      label: "更换图标…",
      onSelect: () =>
        askText({
          title: "更换空间图标",
          initial: activeSpace.icon ?? "",
          confirmLabel: "保存",
          placeholder: "输入一个 emoji 或字符",
          onSubmit: async (value) => {
            await setSpaceIcon(activeSpace.id, value);
          },
        }),
    },
    { label: "", separator: true },
    { label: t("重命名空间"), onSelect: renameSpace },
    { label: t("新建空间…"), onSelect: () => void openNewSpace() },
    { label: t("添加已有文件夹…"), onSelect: () => void openExistingSpace() },
    { label: "", separator: true },
    {
      label: "从折页移除空间",
      danger: true,
      onSelect: () => removeSpace(activeSpace.id),
    },
  ];

  const openSpaceMenuAt = (x: number, y: number) => {
    openMenu(x, y, spaceMenu());
  };

  return (
    <aside className="sidebar" style={{ width: sidebarWidth }}>
      <div className="sidebar-top" data-tauri-drag-region>
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">折页</span>
        </div>
        <SidebarToggle />
      </div>

      <div className="space-header" data-tauri-drag-region key={activeSpace.id}>
        <div
          className="space-title"
          onClick={(event) => {
            const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
            openSpaceMenuAt(rect.left + 8, rect.bottom + 6);
          }}
          role="button"
          tabIndex={0}
          title={t("空间菜单")}
        >
          <SpaceIcon space={activeSpace} size={22} />
          <span className="space-name">{activeSpace.name}</span>
        </div>
        <div className="space-actions">
          <button
            type="button"
            className="icon-btn"
            title="导入文件为页面…"
            onClick={() => void importFiles()}
          >
            <FileUp size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={t("新建页面 (⌘N)")}
            onClick={() => void newPage()}
          >
            <FilePlus2 size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={t("空间菜单")}
            onClick={(event) => {
              const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
              openSpaceMenuAt(rect.left, rect.bottom + 6);
            }}
          >
            <MoreHorizontal size={16} />
          </button>
        </div>
      </div>

      <div
        className="sidebar-scroll"
        onDragOver={handleRootDragOver}
        onDrop={handleRootDrop}
      >
        <button
          type="button"
          className="palette-hint"
          onClick={() => setPaletteOpen(true)}
          title={t("搜索与命令")}
        >
          <Search size={14} />
          <span>{t("搜索与命令")}</span>
          <kbd>⌘K</kbd>
        </button>
        <FavoritesSection />

        {pinned.length > 0 && (
          <div className="pinned-section">
            {pinned.map((path) => (
              <button
                key={path}
                type="button"
                className="pinned-row"
                title={`置顶 · ${path}`}
                onClick={() => void openPageAction(path)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                  openMenu(rect.left, rect.bottom, [
                    { label: "打开", onSelect: () => void openPageAction(path) },
                    { label: "取消置顶", onSelect: () => void removePin(path) },
                  ]);
                }}
              >
                <Pin size={13} />
                <span className="pinned-label">
                  {pageTitleInTree(tree, path) ?? displayName(path)}
                </span>
              </button>
            ))}
          </div>
        )}

        {selectedPaths.length > 0 && (
          <div className="selection-bar" role="status">
            <span>已选 {selectedPaths.length} 项 · 拖到文件夹或空白处移动</span>
            <div className="selection-actions">
              <button
                type="button"
                className="selection-btn"
                title="用 AI 整理所选页面"
                onClick={() => openAiOrganize()}
              >
                AI 整理
              </button>
              {selectedPaths.length > 1 && (
                <button type="button" className="selection-btn" title="对比所选页面" onClick={openComparison}>
                  对比
                </button>
              )}
              <button
                type="button"
                className="selection-btn is-danger"
                title="移到最近删除"
                onClick={() => trashSelected()}
              >
                删除
              </button>
              <button
                type="button"
                className="selection-btn"
                title="清除选择 (Esc)"
                onClick={() => clearSelection()}
              >
                取消
              </button>
            </div>
          </div>
        )}

        <div
          className="tree"
          ref={treeRef}
          role="tree"
          onDragEnd={(event) => {
            event.currentTarget.querySelectorAll(".is-lifted, .is-drop-target, .is-drop-before, .is-drop-after")
              .forEach((row) => row.classList.remove("is-lifted", "is-drop-target", "is-drop-before", "is-drop-after"));
          }}
          onDragOver={handleRootDragOver}
          onDrop={handleRootDrop}
        >
          {tree.length > 0 ? (
            <TreeNodes
              nodes={tree}
              level={0}
              onFolderEnter={handleFolderEnter}
              onFolderLeave={handleFolderLeave}
            />
          ) : (
            <div className="tree-empty">
              <p>{t("这个空间还是空的。")}</p>
              <button type="button" className="text-btn" onClick={() => void newPage(null)}>
                <Plus size={14} /> {t("新建第一篇页面")}
              </button>
            </div>
          )}
        </div>

        <div className="tree-footer">
          <button type="button" className="tree-add" onClick={() => void newPage()}>
            <Plus size={14} />
            <span>{t("新建页面")}</span>
          </button>
          <button
            type="button"
            className="tree-add"
            title={t("新建文件夹 (⇧⌘N)")}
            onClick={() => newFolder()}
          >
            <FolderPlus size={14} />
            <span>{t("新建文件夹")}</span>
          </button>
        </div>
      </div>

      <div className="space-switcher">
        <div className="space-switcher-icons">
          {spaces.map((space) => (
            <button
              key={space.id}
              type="button"
              className={`space-pill${space.id === activeSpaceId ? " is-active" : ""}`}
              title={space.name}
              onClick={() => void switchSpace(space.id)}
            >
              <SpaceIcon space={space} size={24} />
            </button>
          ))}
          <button
            type="button"
            className="space-pill space-add"
            title={t("新建空间")}
            onClick={() => void openNewSpace()}
          >
            <Plus size={16} />
          </button>
        </div>
        <button
          type="button"
          className="icon-btn"
          title="更多空间操作"
          onClick={(event) => {
            const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
            openMenu(rect.left, rect.top - 6, [
              { label: t("资料库（空间 / 最近删除）…"), onSelect: () => openLibrary("spaces") },
              { label: t("外观与设置…"), hint: "⌘,", onSelect: () => setSettingsOpen(true) },
              { label: "", separator: true },
              { label: t("新建空间…"), onSelect: () => void openNewSpace() },
              { label: t("添加已有文件夹…"), onSelect: () => void openExistingSpace() },
              { label: "", separator: true },
              { label: t("重命名空间"), onSelect: renameSpace },
              {
                label: t("移除当前空间"),
                danger: true,
                onSelect: () => removeSpace(activeSpace.id),
              },
            ]);
          }}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>

      <div className="sidebar-account">
        <AccountButton />
      </div>
      <SidebarResizer />
      {folderPreview && (
        <FolderPreview
          preview={folderPreview}
          onMouseEnter={cancelPreviewClose}
          onMouseLeave={schedulePreviewClose}
          onClose={() => setFolderPreview(null)}
        />
      )}
    </aside>
  );
}

export { SpaceIcon };
