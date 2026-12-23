import type { Prefs } from "./types";

const PAPERS = ["snow", "ivory", "sepia", "sage", "slate"] as const;

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function normalizePrefs(prefs: Prefs): Prefs {
  const paper = PAPERS.includes(prefs.paperPreset) ? prefs.paperPreset : "snow";
  const language = ["zh-CN", "zh-TW", "en"].includes(prefs.language)
    ? prefs.language
    : "zh-CN";
  return {
    ...prefs,
    sidebarWidth: clamp(prefs.sidebarWidth, 180, 480, 230),
    fontSize: clamp(prefs.fontSize, 13, 22, 16),
    lineHeight: clamp(prefs.lineHeight, 1.3, 2, 1.62),
    assistantFontSize: clamp(prefs.assistantFontSize, 11, 17, 12.8),
    sidebarDensity: prefs.sidebarDensity === "compact" ? "compact" : "comfortable",
    paperPreset: paper,
    shortcuts:
      prefs.shortcuts && typeof prefs.shortcuts === "object" ? { ...prefs.shortcuts } : {},
    language,
    minimap: Boolean(prefs.minimap),
  };
}

export function applyAppearance(prefs: Prefs): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.setProperty("--prose-size", `${prefs.fontSize}px`);
  root.style.setProperty("--prose-leading", String(prefs.lineHeight));
  root.style.setProperty("--assistant-size", `${prefs.assistantFontSize}px`);
  root.dataset.paper = prefs.paperPreset;
  root.dataset.density = prefs.sidebarDensity;
}
