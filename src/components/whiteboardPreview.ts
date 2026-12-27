import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import { parseWhiteboardSvg } from "../lib/whiteboard";

// Render the editable scene as an image, never mount imported SVG markup in the DOM.
// Older or unsupported files retain the static SVG supplied by the vault.
export async function boardPreview(url: string, dark: boolean) {
  if (!url.startsWith("data:image/svg+xml;base64,")) return url;
  try {
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), ch => ch.charCodeAt(0));
    const scene = parseWhiteboardSvg(new TextDecoder().decode(bytes));
    if (!scene.elements.length) return url;
    const files = scene.files as BinaryFiles | undefined;
    if (files && Object.values(files).some(file => !file.dataURL?.startsWith("data:image/"))) return url;
    const { exportToSvg, getNonDeletedElements, restoreElements } = await import("@excalidraw/excalidraw");
    const elements = restoreElements(scene.elements as unknown as Parameters<typeof restoreElements>[0], null);
    const svg = await exportToSvg({
      elements: getNonDeletedElements(elements),
      files: files ?? null,
      appState: {
        exportBackground: true, exportWithDarkMode: dark,
        viewBackgroundColor: String(scene.appState?.viewBackgroundColor ?? "#ffffff"),
      },
      exportPadding: 24,
      skipInliningFonts: true,
      renderEmbeddables: false,
    });
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  } catch {
    return url;
  }
}
