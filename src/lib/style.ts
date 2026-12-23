import { applyAppearance } from "./appearance";
import type { Prefs, StyleConfig } from "./types";

const STYLE_ELEMENT_ID = "tome-style-overrides";
const VALID_PAPERS = ["snow", "ivory", "sepia", "sage", "slate"];

/**
 * Apply optional `~/.tome/style.json` appearance overrides on top of user
 * prefs. Passing `null` removes the override stylesheet and restores prefs.
 */
export function applyStyleConfig(style: StyleConfig | null, prefs: Prefs): void {
  if (typeof document === "undefined") return;
  document.getElementById(STYLE_ELEMENT_ID)?.remove();
  const root = document.documentElement;
  if (!style) {
    applyAppearance(prefs);
    return;
  }
  const declarations: string[] = [];
  if (typeof style.accent === "string" && /^#[0-9a-fA-F]{3,8}$/.test(style.accent)) {
    declarations.push(`--accent: ${style.accent}`);
  }
  if (typeof style.fontSize === "number" && Number.isFinite(style.fontSize)) {
    declarations.push(`--prose-size: ${Math.min(24, Math.max(12, style.fontSize))}px`);
  }
  if (typeof style.lineHeight === "number" && Number.isFinite(style.lineHeight)) {
    declarations.push(`--prose-leading: ${Math.min(2.4, Math.max(1.2, style.lineHeight))}`);
  }
  if (typeof style.fontFamily === "string" && style.fontFamily.trim()) {
    declarations.push(`--prose-font: ${style.fontFamily.trim()}`);
  }
  if (style.vars && typeof style.vars === "object") {
    for (const [key, value] of Object.entries(style.vars)) {
      if (!/^--tome-[a-z0-9-]+$/i.test(key)) continue;
      if (typeof value !== "string" || /[;{}<>]/.test(value)) continue;
      declarations.push(`${key}: ${value}`);
    }
  }
  if (typeof style.paper === "string" && VALID_PAPERS.includes(style.paper)) {
    root.dataset.paper = style.paper;
  }
  if (declarations.length === 0) return;
  const element = document.createElement("style");
  element.id = STYLE_ELEMENT_ID;
  element.textContent = `body { ${declarations.join("; ")}; }`;
  document.head.appendChild(element);
}
