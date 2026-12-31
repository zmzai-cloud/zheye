import { SlidingPanel } from "./components/SlidingPanel";
import { lazy, Suspense, useEffect } from "react";

import { CommandPalette } from "./components/CommandPalette";
import { MemoryLayer } from "./components/MemorySource";
import { ContentArea } from "./components/ContentArea";
import { DialogLayer } from "./components/DialogLayer";
import {
  HistoryDialog,
  LibraryDialog,
  PageCustomizeDialog,
  SettingsDialog,
  ShortcutsDialog,
} from "./components/M3Dialogs";
import { GlobalReplaceDialog, TemplatesDialog } from "./components/M4Dialogs";
import { AiWriteDialog } from "./components/AiWriteDialog";
import { AiOrganizeDialog } from "./components/AiOrganizeDialog";
import { applyStyleConfig } from "./lib/style";
import { handleAgentRequest } from "./lib/agentBridge";
import {
  ipc,
  isTauri,
  mockOnStyleChanged,
  onAgentRequest,
  onStyleChanged,
} from "./lib/ipc";
import {
  SHORTCUT_ACTIONS,
  matchesBinding,
  resolvedBindings,
  type ShortcutActionId,
} from "./lib/shortcuts";
import { isImeComposing } from "./lib/keyboard";
import type { StylePayload } from "./lib/types";
import { Sidebar, SidebarToggle } from "./components/Sidebar";
import { Toasts } from "./components/Toasts";
import { Welcome } from "./components/Welcome";
import { useModalFocus } from "./lib/useModalFocus";
import { useAppStore } from "./store/app";

const WhiteboardEditor = lazy(async () => {
  const { WhiteboardEditor } = await import("./components/WhiteboardEditor")
    .catch(() => ({ WhiteboardEditor: WhiteboardLoadError }));
  return { default: WhiteboardEditor };
});

function WhiteboardLoadError() {
  useEffect(() => {
    const store = useAppStore.getState();
    if (!store.whiteboard) return;
    store.closeWhiteboard();
    store.toast("白板组件加载失败，请重新启动折页后再试", "error");
  }, []);
  return null;
}

let initStarted = false;

type StoreState = ReturnType<typeof useAppStore.getState>;

function runShortcutAction(actionId: ShortcutActionId, store: StoreState): boolean {
  switch (actionId) {
    case "palette":
      store.setPaletteOpen(!store.paletteOpen);
      return true;
    case "settings":
      store.setSettingsOpen(!store.settingsOpen);
      return true;
    case "shortcutsHelp":
      store.setShortcutsOpen(!store.shortcutsOpen);
      return true;
    case "globalReplace":
      store.setGlobalReplaceOpen(true);
      return true;
    case "newPage":
      void store.newPage();
      return true;
    case "newFolder":
      store.newFolder();
      return true;
    case "toggleSidebar":
      store.toggleSidebar();
      return true;
    case "save":
      void store.flushSave();
      return true;
    case "back":
      void store.goBack();
      return true;
    case "forward":
      void store.goForward();
      return true;
    case "outline":
      store.setOutlineOpen(!store.outlineOpen);
      return true;
    case "pageWidth":
      store.cyclePageWidth();
      return true;
    case "find":
      if (!store.page) return false;
      useAppStore.setState({ findSeed: "" });
      store.setFindOpen(true);
      return true;
    case "sourceMode":
      if (!store.page) return false;
      store.toggleSourceMode();
      return true;
    case "focusMode":
      store.toggleFocusMode();
      return true;
    case "bookmark":
      void store.toggleBookmark();
      return true;
    case "ai":
      store.toggleAi();
      return true;
    case "prevSpace": {
      const index = store.spaces.findIndex((space) => space.id === store.activeSpaceId);
      if (index > 0) void store.switchSpace(store.spaces[index - 1].id);
      return true;
    }
    case "nextSpace": {
      const index = store.spaces.findIndex((space) => space.id === store.activeSpaceId);
      if (index >= 0 && index < store.spaces.length - 1) {
        void store.switchSpace(store.spaces[index + 1].id);
      }
      return true;
    }
    case "todayNote":
      void store.openTodayNote();
      return true;
  }
}

function useGlobalShortcuts() {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const store = useAppStore.getState();
      if (document.querySelector(
        "dialog[open], .modal-backdrop, .palette-backdrop, .menu-backdrop, .ui-select-menu, .ui-color-popover, .ui-date-popover",
      )) return;
      if (store.whiteboard || store.aiWrite || store.aiOrganize || document.documentElement.dataset.capturingShortcut === "1") return;
      if (isImeComposing(event)) return;
      if (event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey) {
        if (event.code === "Equal") {
          event.preventDefault();
          void store.addPane();
          return;
        }
        if (event.code === "Minus") {
          event.preventDefault();
          if (store.activePaneId) void store.closePane(store.activePaneId);
          return;
        }
        if (event.code === "Tab") {
          event.preventDefault();
          void store.focusNextPane();
          return;
        }
        if (/^Digit[1-4]$/.test(event.code)) {
          const target = store.panes[Number(event.code.slice(5)) - 1];
          if (target) {
            event.preventDefault();
            void store.activatePane(target.id);
          }
          return;
        }
      }
      const shortcuts = store.prefs.shortcuts ?? {};
      for (const action of SHORTCUT_ACTIONS) {
        const bindings = resolvedBindings(action, shortcuts);
        if (!bindings.some((binding) => matchesBinding(event, binding))) continue;
        if (runShortcutAction(action.id, store)) {
          event.preventDefault();
          return;
        }
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
        const digit = /^Digit([1-9])$/.exec(event.code);
        if (digit) {
          const target = store.spaces[Number(digit[1]) - 1];
          if (target) {
            event.preventDefault();
            void store.switchSpace(target.id);
          }
        }
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);
}

function useStyleOverrides() {
  const ready = useAppStore((state) => state.ready);
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const handlePayload = (payload: StylePayload) => {
      if (disposed || payload.error) return;
      applyStyleConfig(payload.style, useAppStore.getState().prefs);
    };
    void ipc
      .styleGet()
      .then(handlePayload)
      .catch(() => {});
    if (isTauri()) {
      void onStyleChanged(handlePayload).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    } else {
      unlisten = mockOnStyleChanged(handlePayload);
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [ready]);
}

function useAgentBridge() {
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onAgentRequest((payload) => {
      void handleAgentRequest(payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}

function useSaveOnLeave() {
  useEffect(() => {
    const flush = () => {
      useAppStore.getState().flushDraft();
      void useAppStore.getState().flushSave();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
}

function WindowDragEdges() {
  if (!isTauri()) return null;
  return (
    <div className="window-drag-edges" aria-hidden="true">
      <div className="window-drag-edge is-top" data-tauri-drag-region />
      <div className="window-drag-edge is-right" data-tauri-drag-region />
      <div className="window-drag-edge is-bottom" data-tauri-drag-region />
      <div className="window-drag-edge is-left" data-tauri-drag-region />
    </div>
  );
}

// Toggling the tree must not re-render the editor or the dialog layers.
function Workspace({ focusMode, children }: { focusMode: boolean; children: React.ReactNode }) {
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  return (
    <>
      {!focusMode && <SlidingPanel open={!sidebarCollapsed} side="left"><Sidebar /></SlidingPanel>}
      <main
        key={activeSpaceId ?? "no-space"}
        className={`main-area${sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}
      >
        {!focusMode && sidebarCollapsed && <SidebarToggle collapsed />}
        {children}
      </main>
    </>
  );
}

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const bootError = useAppStore((s) => s.bootError);
  const hasSpaces = useAppStore((s) => s.spaces.length > 0);
  const focusMode = useAppStore((s) => s.focusMode);
  const quietWriting = useAppStore((s) => s.quietWriting);
  const whiteboardOpen = useAppStore((s) => !!s.whiteboard);

  useEffect(() => {
    if (!quietWriting || focusMode) return;
    let last = -Infinity;
    let timer: number | undefined;
    const restore = () => {
      last = -Infinity;
      document.documentElement.classList.remove("is-typing");
      window.clearTimeout(timer);
    };
    const typing = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".tome-prose, .source-editor")) return;
      const now = performance.now();
      if (now - last < 850) document.documentElement.classList.add("is-typing");
      last = now;
      window.clearTimeout(timer);
      timer = window.setTimeout(restore, 1800);
    };
    document.addEventListener("input", typing, true);
    document.addEventListener("focusout", restore);
    document.addEventListener("pointerdown", restore, true);
    return () => {
      restore();
      document.removeEventListener("input", typing, true);
      document.removeEventListener("focusout", restore);
      document.removeEventListener("pointerdown", restore, true);
    };
  }, [quietWriting, focusMode]);

  useEffect(() => {
    if (initStarted) return;
    initStarted = true;
    void useAppStore.getState().init();
  }, []);
  useGlobalShortcuts();
  useModalFocus();
  useSaveOnLeave();
  useStyleOverrides();
  useAgentBridge();

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const onChange = () => useAppStore.getState().refreshSpaceTheme();
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    if (!focusMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector(
        "dialog[open], .modal-backdrop, .palette-backdrop, .menu-backdrop, .ui-select-menu, .ui-color-popover, .ui-date-popover",
      )) return;
      if (event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey) return;
      const store = useAppStore.getState();
      if (
        store.whiteboard ||
        store.aiWrite ||
        store.aiOrganize ||
        store.paletteOpen ||
        store.settingsOpen ||
        store.libraryOpen ||
        store.historyOpen ||
        store.findOpen ||
        store.prompt ||
        store.confirm ||
        store.menu
      ) {
        return;
      }
      event.preventDefault();
      store.toggleFocusMode();
      store.toast("已退出专注模式", "info");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode]);

  useEffect(() => {
    if (!ready) return;
    const onBeforeUnload = () => {
      useAppStore.getState().flushDraft();
      void useAppStore.getState().flushSave();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [ready]);

  if (!ready) {
    return (
      <div className="app-boot">
        <div className="boot-mark" />
        <h1>折页</h1>
        <p>正在打开…</p>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="app-boot app-boot-error">
        <h1>折页无法启动</h1>
        <p>{bootError}</p>
      </div>
    );
  }

  if (!hasSpaces) {
    return (
      <div className="app-shell app-shell-welcome">
        <WindowDragEdges />
        <Welcome />
        <DialogLayer />
        <Toasts />
      </div>
    );
  }

  return (
    <div className={`app-shell${focusMode ? " is-focus-mode" : ""}`}>
      <WindowDragEdges />
      <a className="skip-link" href="#editor-scroll">
        跳到正文
      </a>
      <Workspace focusMode={focusMode}>
        <ContentArea />
      </Workspace>
      <CommandPalette />
      <DialogLayer />
      <HistoryDialog />
      <LibraryDialog />
      <ShortcutsDialog />
      <GlobalReplaceDialog />
      <TemplatesDialog />
      {whiteboardOpen && (
        <Suspense fallback={<div className="toasts board-loading" role="status"><div className="toast">正在加载白板…</div></div>}>
          <WhiteboardEditor />
        </Suspense>
      )}
      <AiWriteDialog />
      <AiOrganizeDialog />
      <SettingsDialog />
      <PageCustomizeDialog />
      <MemoryLayer />
      <div className="grain-overlay" aria-hidden="true" />
      <Toasts />
    </div>
  );
}
