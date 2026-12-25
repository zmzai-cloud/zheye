import katexCss from "katex/dist/katex.min.css?raw";

import { getEditorJson } from "./editorBridge";
import { buildExportBlocks, buildExportHtml, type ResolvedExportImage } from "./exportDoc";
import { ipc, isIpcError, isTauri, pickSavePath } from "./ipc";
import { displayName } from "./markdown";
import { webTarget } from "./webEmbed";
import { useAppStore } from "../store/app";

function currentTitle(): string {
  const state = useAppStore.getState();
  return state.pageStats.title || displayName(state.page?.path ?? "未命名");
}

/** Clone the rendered editor DOM, dropping editor-only chrome. */
export function captureRenderedExportHtml(): string {
  const root =
    document.querySelector(".split-pane.is-active .tome-prose") ??
    document.querySelector(".tome-prose");
  if (!root) return "";
  const clone = root.cloneNode(true) as HTMLElement;
  // A live iframe and its toolbar must not leak into exported HTML/print files.
  clone.querySelectorAll(".web-embed").forEach((element) => {
    const target = webTarget(element.getAttribute("data-embed-href"));
    const paragraph = document.createElement("p");
    if (target) {
      const anchor = document.createElement("a");
      anchor.setAttribute("href", target.href);
      anchor.setAttribute("rel", "noopener noreferrer");
      const label = element.getAttribute("data-embed-label")?.trim() || target.href;
      anchor.textContent = label === target.href ? target.href : `${label}（${target.href}）`;
      paragraph.append(anchor);
    }
    (element.closest<HTMLElement>(".react-renderer.node-webEmbed") ?? element).replaceWith(paragraph);
  });
  clone
    .querySelectorAll(
      "button, select, .block-handle, .image-resize-handle, .code-copy-btn, .tome-mermaid-actions, [contenteditable]",
    )
    .forEach((element) => {
      if (element.hasAttribute("contenteditable")) element.removeAttribute("contenteditable");
      else element.remove();
    });
  clone.querySelectorAll(".tome-image-node").forEach((element) => {
    element.removeAttribute("data-drag-handle");
    element.removeAttribute("contenteditable");
  });
  clone.querySelectorAll("img").forEach((img) => {
    img.removeAttribute("draggable");
  });
  return clone.innerHTML;
}

async function resolveImage(spaceId: string, pagePath: string, src: string): Promise<ResolvedExportImage | null> {
  try {
    let dataUrl = src;
    if (!/^(data:|https?:)/.test(src)) {
      dataUrl = await ipc.vaultReadAsset(spaceId, pagePath, src);
    }
    if (!dataUrl) return null;
    if (typeof Image === "undefined" || typeof document === "undefined") {
      return { dataUrl, width: 480, height: 300 };
    }
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("image load failed"));
      image.src = dataUrl;
    });
    const naturalWidth = image.naturalWidth || 480;
    const naturalHeight = image.naturalHeight || 300;
    const maxWidth = 640;
    const scale = Math.min(1, maxWidth / Math.max(1, naturalWidth));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return { dataUrl, width, height };
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    return { dataUrl: canvas.toDataURL("image/png"), width, height };
  } catch {
    return null;
  }
}

export async function exportCurrentHtml(): Promise<void> {
  const state = useAppStore.getState();
  const title = currentTitle();
  const destination = await pickSavePath(`${title}.html`, "html");
  if (!destination) return;
  try {
    const content = captureRenderedExportHtml();
    if (!content.trim()) {
      state.toast("当前页面没有可导出的内容", "error");
      return;
    }
    const html = buildExportHtml(title, content, katexCss);
    const finalPath = await ipc.exportHtml(destination, html);
    state.toast(`已导出 HTML：${finalPath}`, "success");
  } catch (error) {
    const payload = await isIpcError(error);
    state.toast(payload?.message ?? "导出 HTML 失败", "error");
  }
}

export async function exportCurrentDocx(): Promise<void> {
  const state = useAppStore.getState();
  const title = currentTitle();
  const destination = await pickSavePath(`${title}.docx`, "docx");
  if (!destination) return;
  try {
    const json = getEditorJson();
    if (!json) {
      state.toast("当前页面没有可导出的编辑器内容", "error");
      return;
    }
    const spaceId = state.activeSpaceId;
    const pagePath = state.page?.path ?? "";
    const blocks = await buildExportBlocks(json, (src) =>
      spaceId ? resolveImage(spaceId, pagePath, src) : Promise.resolve(null),
    );
    const finalPath = await ipc.exportDocx(
      destination,
      JSON.stringify({ title, blocks }),
    );
    state.toast(`已导出 DOCX：${finalPath}`, "success");
  } catch (error) {
    const payload = await isIpcError(error);
    state.toast(payload?.message ?? "导出 DOCX 失败", "error");
  }
}

export async function printCurrentPage(): Promise<void> {
  const state = useAppStore.getState();
  try {
    if (isTauri()) {
      await ipc.printPage();
    } else {
      window.print();
    }
    state.toast("已打开打印 / 导出 PDF 面板", "info");
  } catch (error) {
    const payload = await isIpcError(error);
    state.toast(payload?.message ?? "无法打开打印面板", "error");
  }
}
