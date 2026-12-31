import { useEffect, useRef, useState } from "react";
import { CaptureUpdateAction, Excalidraw, MainMenu, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { Check, Plus, Minus, Maximize2, Minimize2, Scan, Workflow, X, RefreshCw, LoaderCircle, Clock3, Save } from "lucide-react";

import "./WhiteboardEditor.css";
import { useWhiteboardLayout, motionAllowed } from "./useWhiteboardLayout";
import { useDrawingTheme } from "./useDrawingTheme";
import { useWhiteboardSave } from "./useWhiteboardSave";
import { mermaidToElements, type WhiteboardElement } from "../lib/whiteboard";
import { useAppStore } from "../store/app";

function toSkeleton(element: WhiteboardElement): Record<string, unknown> {
  if (element.type === "text") {
    return {
      type: "text",
      x: element.x,
      y: element.y,
      text: element.text ?? "",
      fontSize: element.fontSize ?? 18,
      strokeColor: element.strokeColor ?? "#1e1e1e",
    };
  }
  if (element.type === "arrow" || element.type === "line") {
    return {
      type: element.type === "line" ? "line" : "arrow",
      x: element.x,
      y: element.y,
      width: element.width,
      height: element.height,
      points: element.points ?? [[0, 0], [element.width, element.height]],
      strokeColor: element.strokeColor ?? "#1e1e1e",
      strokeWidth: element.strokeWidth ?? 2,
    };
  }
  return {
    type: element.type,
    x: element.x,
    y: element.y,
    width: element.width,
    height: element.height,
    strokeColor: element.strokeColor ?? "#1e1e1e",
    backgroundColor: element.backgroundColor ?? "#fff3bf",
    strokeWidth: element.strokeWidth ?? 2,
  };
}

export function WhiteboardEditor() {
  const board = useAppStore(s => s.whiteboard);
  return board && <Board key={board.spaceId + "/" + board.data.spacePath} session={board} />;
}

function Board({ session }: { session: NonNullable<ReturnType<typeof useAppStore.getState>["whiteboard"]> }) {
  const { data, spaceId, anchor } = session;
  const { spacePath, scene } = data;
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const { panel, slot, full, detached, toggle } = useWhiteboardLayout(spacePath, anchor, apiRef);
  const { save, change, count, status, errorMessage } = useWhiteboardSave(apiRef, spaceId, spacePath);
  const failed = status === "保存失败";
  const SaveIcon = {
    自动保存: Save, 待保存: Clock3, "保存中…": LoaderCircle, 已保存: Check, 保存失败: RefreshCw,
  }[status];
  const [importMessage, setImportMessage] = useState("");
  const imported = status === "待保存" && importMessage;
  const [importing, setImporting] = useState(false);
  const [mermaidText, setMermaidText] = useState("flowchart TD\nA[开始] --> B{判断}\nB -->|是| C[完成]");
  const [mermaidError, setMermaidError] = useState("");
  const [initialData] = useState(() => ({ ...scene, scrollToContent: true }) as unknown as ExcalidrawInitialDataState);
  const theme = useDrawingTheme();
  const [percent, setPercent] = useState(100);
  const zoom = (factor: number) => {
    const board = apiRef.current;
    if (!board) return;
    const state = board.getAppState();
    const old = state.zoom.value;
    const value = (factor ? Math.min(3, Math.max(.1, old * factor)) : 1) as typeof old;
    const delta = (1 / value - 1 / old) / 2;
    board.updateScene({ appState: {
      zoom: { value }, scrollX: state.scrollX + state.width * delta, scrollY: state.scrollY + state.height * delta,
    } });
  };
  const fit = () => {
    const board = apiRef.current;
    if (!board?.getSceneElements().length) return zoom(0);
    board.scrollToContent(undefined, {
      fitToViewport: true, maxZoom: 1.2, animate: motionAllowed(), duration: 210, viewportZoomFactor: .68,
    });
  };

  useEffect(() => {
    if (status === "已保存" || failed) setImportMessage("");
  }, [status, failed]);

  // A click outside during a slow final write supersedes an earlier Done.
  // Never pull focus back from the paragraph, pane or dialog picked meanwhile.
  const returnOnClose = useRef(false);
  const close = async (restoreFocus: boolean) => {
    returnOnClose.current = restoreFocus;
    const image = slot.current;
    if (!(await save())) return;
    const store = useAppStore.getState();
    if (store.whiteboard !== session) return;
    store.closeWhiteboard();
    if (!returnOnClose.current || !image) return;
    requestAnimationFrame(() => {
      const live = useAppStore.getState();
      if (live.whiteboard || live.activeSpaceId !== spaceId || live.page?.path !== session.pagePath ||
        live.sourceMode || !image.isConnected || !image.closest(".split-pane.is-active") ||
        document.activeElement !== document.body) return;
      if (session.resumeWriting) session.resumeWriting();
      else image.querySelector("img")?.focus({ preventScroll: true });
    });
  };
  const done = () => {
    if (importing) setImporting(false);
    else void close(true);
  };

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (panel.current?.contains(target) || target.closest(".excalidraw, .excalidraw-modal-container, .Modal")) return;
      if (!full && !failed) {
        // Let the canvas text editor commit its blur before taking the last snapshot.
        if (apiRef.current?.getAppState().editingTextElement) requestAnimationFrame(() => void close(false));
        else void close(false);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        void save();
        return;
      }
      if (e.key !== "Escape") return;
      const state = apiRef.current?.getAppState();
      if (!importing && (state?.editingTextElement || state?.openDialog || state?.openMenu ||
          state?.openPopup || state?.openSidebar || state?.activeTool.type !== "selection" ||
          Object.keys(state.selectedElementIds).length || document.querySelector(".excalidraw .Modal"))) return;
      e.preventDefault();
      e.stopPropagation();
      if (full && !detached && !importing) toggle();
      else done();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", key, true);
    };
  });

  const importMermaid = () => {
    const result = mermaidToElements(mermaidText);
    if (result.error) {
      setMermaidError(result.error);
      return;
    }
    const api = apiRef.current;
    if (!api) {
      setMermaidError("白板尚未就绪");
      return;
    }
    try {
      // The parser emits each node followed by its caption. Bind those captions
      // so dragging a shape also moves the text, including diamond labels.
      const shapes = [];
      for (let i = 0; i < result.elements.length; i++) {
        const el = result.elements[i];
        const next = result.elements[i + 1];
        const shape = toSkeleton(el);
        if (["rectangle", "diamond", "ellipse"].includes(el.type) && next?.type === "text") {
          shape.label = { text: next.text, fontSize: next.fontSize, strokeColor: next.strokeColor };
          i++;
        }
        shapes.push(shape);
      }
      const converted = convertToExcalidrawElements(
        shapes as Parameters<typeof convertToExcalidrawElements>[0],
        { regenerateIds: true },
      );
      const existing = api.getSceneElements();
      api.updateScene({ elements: [...existing, ...converted], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      setImporting(false);
      requestAnimationFrame(fit);
      setMermaidError("");
      setImportMessage(`已从 Mermaid 导入 ${converted.length} 个元素`);
    } catch (error) {
      setMermaidError(error instanceof Error ? error.message : "Mermaid 转换失败");
    }
  };

  return (
    <div className={full ? "whiteboard-backdrop is-full" : "whiteboard-backdrop"}>
      <div ref={panel} className="whiteboard-modal" role={full ? "dialog" : "region"}
        aria-modal={full || undefined} aria-label="手绘白板">
        <div className="excalidraw-host">
          <Excalidraw initialData={initialData} autoFocus handleKeyboardGlobally={false}
            theme={theme}
            langCode="zh-CN" excalidrawAPI={api => { apiRef.current = api; }} onChange={change}
            onScrollChange={(_x, _y, zoom) => setPercent(Math.round(zoom.value * 100))}>
            <MainMenu>
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.Export />
              <MainMenu.DefaultItems.LoadScene />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ClearCanvas />
            </MainMenu>
          </Excalidraw>
        </div>
        <div className="wb-actions" role="group" aria-label="白板操作">
          <button type="button" className="whiteboard-save" aria-busy={status === "保存中…"}
            data-failed={failed} title={failed ? "重试保存" : (imported || status) + " · 点击保存"}
            aria-label={failed ? "重试保存" : "立即保存"} onClick={() => void save()}>
            <SaveIcon size={15} aria-hidden="true" />
            <span className="whiteboard-status" role="status">
              {imported ? <><span aria-hidden="true">已导入</span><span className="wb-import-info">{imported}</span></>
                : failed ? "重试" : status}
            </span>
          </button>
          <span className="whiteboard-count">{count} 个元素</span>
          <div className="wb-zoom">
            <button type="button" aria-label="缩小画布" title="缩小画布" disabled={percent <= 10} onClick={() => zoom(1/1.2)}><Minus size={14} /></button>
            <button type="button" className="wb-reset" title="重置缩放" aria-label={`缩放 ${percent}%，点击重置`} onClick={() => zoom(0)}>{percent}%</button>
            <button type="button" aria-label="放大内容" title="放大内容" disabled={percent >= 300} onClick={() => zoom(1.2)}><Plus size={14} /></button>
          </div>
          <button type="button" aria-label="适应画布" title="适应画布" onClick={fit}><Scan size={16} /></button>
          <button type="button" aria-label="导入 Mermaid" title="导入 Mermaid" aria-expanded={importing}
            onClick={() => setImporting(value => !value)}><Workflow size={16} /></button>
          {!detached && <button type="button" title={full ? "缩回正文" : "放大画布"}
            aria-label={full ? "缩回正文" : "放大画布"} onClick={toggle}>
            {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>}
          <button type="button" className="whiteboard-close" onClick={done}>{importing ? "收起" : "完成"}</button>
        </div>
        {failed && <div className="wb-retry" role="alert">
          <span>保存失败，{errorMessage}</span>
          <button type="button" onClick={() => void save()}>重试</button>
        </div>}
        {importing && <div className="whiteboard-mermaid">
          <button type="button" aria-label="收起导入" className="icon-btn" onClick={() => setImporting(false)}><X size={14} /></button>
          <label>导入 Mermaid
            <textarea autoFocus className="whiteboard-mermaid-input" value={mermaidText}
              onChange={event => setMermaidText(event.target.value)} spellCheck={false} />
          </label>
          {mermaidError && <p className="whiteboard-error">{mermaidError}</p>}
          <span>支持流程图和时序图</span>
          <button type="button" className="btn btn-primary whiteboard-mermaid-btn" onClick={importMermaid}>插入画布</button>
        </div>}
      </div>
    </div>
  );
}
