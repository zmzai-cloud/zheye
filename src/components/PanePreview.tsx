import { useEffect, useLayoutEffect, useState } from "react";
import { FileText, X } from "lucide-react";

import { ipc } from "../lib/ipc";
import { displayName } from "../lib/markdown";
import type { PageContent, PaneInfo } from "../lib/types";
import { useAppStore } from "../store/app";
import { PageEditor } from "./Editor";
import { DatabaseView } from "./DatabaseView";
import { PageDecor } from "./PageDecor";
import { PageFooter } from "./PageFooter";

type Snapshot = Pick<PageContent, "content" | "hash" | "path">;

// Retain the last committed document in this column while focus moves. A
// filesystem notification can refresh it, but switching alone needs no preview read.
function usePaneDocument(path: string | null) {
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const vaultTick = useAppStore((s) => s.vaultTick);
  const live = useAppStore((s) => s.page?.path === path ? s.page : null);
  const [snapshot, setSnapshot] = useState<{
    spaceId: string; path: string; tick: number; page: Snapshot | null;
  }>();
  const match = snapshot?.path === path && snapshot.spaceId === spaceId ? snapshot : undefined;

  useLayoutEffect(() => {
    if (!live || !spaceId || !path) return;
    setSnapshot({ spaceId, path, tick: vaultTick, page: live });
  }, [live, spaceId, path, vaultTick]);

  useEffect(() => {
    if (!spaceId || !path || live || match?.tick === vaultTick) return;
    let cancelled = false;
    const accept = (page: Snapshot | null) => {
      if (!cancelled) setSnapshot({ spaceId, path, tick: vaultTick, page });
    };
    void ipc.vaultRead(spaceId, path).then(accept, () => accept(null));
    return () => { cancelled = true; };
  }, [path, spaceId, vaultTick, live, match?.tick]);

  return live ?? match?.page;
}

// The scroll element, document and editor keep their DOM identity. Only the
// active editor owns the bridge, editing controls and side panels.
export function DocumentPane({ pane, active, split, toolbar, guide, outline, panels }: {
  pane: PaneInfo;
  active: boolean;
  split: boolean;
  toolbar: React.ReactNode;
  guide: React.ReactNode;
  outline: React.ReactNode;
  panels: React.ReactNode;
}) {
  const pageWidth = useAppStore((s) => s.pageWidth);
  const page = usePaneDocument(pane.path);
  const activate = () => void useAppStore.getState().activatePane(pane.id);
  const preview = active ? undefined : page ?? undefined;
  return (
    <section
      className={`content-card${split ? " is-split-active" : ""}${active ? "" : " pane-preview-card"}`}
      role={active ? undefined : "group"}
      aria-label={pane.path ?? "空面板"}
      onClick={active ? undefined : activate}
    >
      {active ? toolbar : (
        <header className="pane-preview-head">
          <button type="button" className="pane-preview-title" title={pane.path ? `点击编辑 · ${pane.path}` : "选择文件"}>
            <FileText size={14} />
            <span>{pane.path ? displayName(pane.path) : "空面板"}</span>
          </button>
          {pane.path && <span className="pane-preview-hint">点击编辑</span>}
          <button type="button" className="icon-btn pane-close-btn" title="关闭此分屏"
            onClick={(event) => {
              event.stopPropagation();
              void useAppStore.getState().closePane(pane.id);
            }}>
            <X size={14} />
          </button>
        </header>
      )}
      {active && guide}
      <div className="content-body">
        {active && outline}
        <div
          className={`${active ? "editor-scroll" : "pane-preview-scroll"} width-${pageWidth}`}
          id={active ? "editor-scroll" : undefined}
        >
          {page ? (
            <>
              <PageDecor preview={preview} />
              {active && page.path.toLowerCase().endsWith(".db.md") ? (
                <DatabaseView />
              ) : (
                <PageEditor preview={preview} onActivate={activate} />
              )}
              {active && <PageFooter />}
            </>
          ) : (
            <div className="pane-preview-empty">
              {!pane.path ? "从侧栏拖动页面到这里，或点击此面板后选择文件。"
                : page === null ? "无法读取此页面，请检查文件后点击重试。" : "正在加载…"}
            </div>
          )}
        </div>
        {active && panels}
      </div>
    </section>
  );
}
