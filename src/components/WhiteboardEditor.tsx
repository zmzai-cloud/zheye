import { useEffect, useMemo, useRef, useState } from "react";
import { Excalidraw, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { Save, X } from "lucide-react";

import { ipc, isIpcError } from "../lib/ipc";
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
  const whiteboard = useAppStore((s) => s.whiteboard);
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const closeWhiteboard = useAppStore((s) => s.closeWhiteboard);
  const setWhiteboardData = useAppStore((s) => s.setWhiteboardData);
  const toast = useAppStore((s) => s.toast);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);

  const [elementCount, setElementCount] = useState(0);
  const [mermaidText, setMermaidText] = useState("flowchart TD\nA[开始] --> B{判断}\nB -->|是| C[完成]");
  const [mermaidError, setMermaidError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  const spacePath = whiteboard?.data.spacePath ?? "";
  const initialData = useMemo(() => {
    if (!whiteboard) return { elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} };
    const scene = whiteboard.data.scene;
    return {
      elements: Array.isArray(scene?.elements) ? scene.elements : [],
      appState: (scene?.appState as Record<string, unknown>) ?? { viewBackgroundColor: "#ffffff" },
      files: (scene?.files as Record<string, unknown>) ?? {},
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spacePath]);

  useEffect(() => {
    if (!whiteboard) return;
    setElementCount(Array.isArray(whiteboard.data.scene?.elements) ? whiteboard.data.scene.elements.length : 0);
    setStatus("");
    setMermaidError("");
    apiRef.current = null;
  }, [whiteboard?.data.spacePath]);

  useEffect(() => {
    if (!whiteboard) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const target = event.target as HTMLElement | null;
        if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
        if (document.querySelector(".excalidraw .Modal")) return;
        closeWhiteboard();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [whiteboard, closeWhiteboard]);

  if (!whiteboard || !spacePath) return null;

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
      const converted = convertToExcalidrawElements(
        result.elements.map(toSkeleton) as any,
        { regenerateIds: true },
      );
      const existing = api.getSceneElements();
      api.updateScene({ elements: [...existing, ...converted] });
      setMermaidError("");
      setStatus(`已从 Mermaid 导入 ${converted.length} 个元素`);
    } catch (error) {
      setMermaidError(error instanceof Error ? error.message : "Mermaid 转换失败");
    }
  };

  const save = async () => {
    if (!spaceId || saving) return;
    const api = apiRef.current;
    if (!api) {
      setStatus("白板尚未就绪");
      return;
    }
    setSaving(true);
    try {
      const elements = api.getSceneElements().filter((element) => !element.isDeleted);
      const appState = api.getAppState();
      const scene = {
        type: "excalidraw",
        version: 2,
        elements,
        appState: {
          viewBackgroundColor: appState.viewBackgroundColor ?? "#ffffff",
          gridSize: appState.gridSize ?? 20,
        },
        files: api.getFiles(),
      };
      const saved = await ipc.whiteboardSave(spaceId, spacePath, scene);
      setWhiteboardData(saved);
      window.dispatchEvent(new Event("tome-asset-updated"));
      setElementCount(elements.length);
      setStatus("已保存到 .excalidraw.svg");
      toast("白板已保存", "success");
    } catch (error) {
      const payload = await isIpcError(error);
      setStatus(payload?.message ?? "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="whiteboard-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          void save().then(() => closeWhiteboard());
        }
      }}
    >
      <div className="whiteboard-modal" role="dialog" aria-modal="true" aria-label="白板编辑器">
        <header className="whiteboard-head">
          <div className="whiteboard-title">
            <span className="whiteboard-title-icon">✎</span>
            <h3>白板</h3>
            <span className="whiteboard-path" title={spacePath}>
              {spacePath}
            </span>
            <span className="whiteboard-count">{elementCount} 个元素</span>
          </div>
          <div className="whiteboard-head-actions">
            <button
              type="button"
              className="btn btn-primary whiteboard-save"
              disabled={saving}
              onClick={() => void save()}
            >
              <Save size={13} /> 保存
            </button>
            <button
              type="button"
              className="icon-btn whiteboard-close"
              title="关闭"
              onClick={() => closeWhiteboard()}
            >
              <X size={16} />
            </button>
          </div>
        </header>
        <div className="whiteboard-body">
          <aside className="whiteboard-side">
            <div className="whiteboard-mermaid">
              <label className="whiteboard-field">
                Mermaid → 白板
                <textarea
                  className="whiteboard-mermaid-input"
                  value={mermaidText}
                  onChange={(event) => setMermaidText(event.target.value)}
                  spellCheck={false}
                />
              </label>
              <button
                type="button"
                className="btn btn-ghost whiteboard-mermaid-btn"
                onClick={importMermaid}
              >
                导入 Mermaid
              </button>
              {mermaidError && <p className="whiteboard-error">{mermaidError}</p>}
              <p className="whiteboard-hint">
                支持 flowchart / graph / sequenceDiagram，转换为矩形、文本与箭头。
              </p>
            </div>
            <p className="whiteboard-status">{status || "使用 Excalidraw 工具绘制；保存写入 SVG metadata"}</p>
            <p className="whiteboard-hint">
              白板是合法 SVG，可直接作为图片预览；保存后同时更新静态 SVG 与内嵌 Excalidraw scene。
            </p>
          </aside>
          <div className="whiteboard-canvas-wrap">
            <div className="excalidraw-host">
              <Excalidraw
                key={spacePath}
                initialData={initialData as any}
                theme={
                  typeof document !== "undefined" &&
                  document.documentElement.dataset.spaceMode === "dark"
                    ? "dark"
                    : "light"
                }
                langCode="zh-CN"
                excalidrawAPI={(api) => {
                  apiRef.current = api;
                }}
                onChange={(elements) => {
                  setElementCount(elements.filter((element) => !element.isDeleted).length);
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
