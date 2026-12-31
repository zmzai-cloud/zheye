import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { hashElementsVersion } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawProps } from "@excalidraw/excalidraw/types";
import { ipc, isIpcError } from "../lib/ipc";

export function useWhiteboardSave(
  api: RefObject<ExcalidrawImperativeAPI | null>, spaceId: string, path: string,
) {
  const [status, setStatus] = useState<"自动保存" | "待保存" | "保存中…" | "已保存" | "保存失败">("自动保存");
  const [errorMessage, setErrorMessage] = useState("");
  const [count, setCount] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  const fingerprint = useRef<string | null>(null);
  const pending = useRef<Promise<boolean> | null>(null);
  const revision = useRef(0);
  const written = useRef(0);

  // Serialize IPC writes. Changes made during a write need another snapshot
  // before Done can dismiss the editor, even if the debounce hasn't fired.
  const save = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    if (pending.current) return pending.current;
    const drain = async () => {
      while (written.current < revision.current) {
        const board = api.current;
        if (!board) return false;
        const target = revision.current;
        const { viewBackgroundColor, gridSize, gridModeEnabled } = board.getAppState();
        setErrorMessage("");
        setStatus("保存中…");
        try {
          await ipc.whiteboardSave(spaceId, path, {
            type: "excalidraw", version: 2, elements: board.getSceneElements(),
            appState: { viewBackgroundColor, gridSize, gridModeEnabled }, files: board.getFiles(),
          });
          written.current = target;
          window.dispatchEvent(new CustomEvent("tome-asset-updated", { detail: path }));
        } catch (error) {
          const payload = await isIpcError(error);
          setErrorMessage(payload?.message || "暂时无法保存白板");
          setStatus("保存失败");
          return false;
        }
      }
      setStatus("已保存");
      return true;
    };
    pending.current = drain().finally(() => { pending.current = null; });
    return pending.current;
  }, [api, spaceId, path]);

  const change: NonNullable<ExcalidrawProps["onChange"]> = (elements, state) => {
    if (state.isLoading) return;
    const key = [hashElementsVersion(elements), state.viewBackgroundColor, state.gridSize, state.gridModeEnabled].join();
    if (key === fingerprint.current) return;
    const initial = fingerprint.current === null;
    fingerprint.current = key;
    setCount(elements.filter(el => !el.isDeleted).length);
    if (initial) return;
    revision.current++;
    // The running drain will pick up this revision too. Keep the busy indicator
    // until all writes have settled, and keep failures visible until a retry.
    if (!pending.current) setStatus(current => current === "保存失败" ? current : "待保存");
    clearTimeout(timer.current);
    timer.current = window.setTimeout(save, 650);
  };

  useEffect(() => {
    const flush = () => { if (revision.current > written.current) void save(); };
    const visibility = () => { if (document.hidden) flush(); };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [save]);
  return { save, change, status, errorMessage, count };
}
