import type { SpaceEntry, SpaceTheme } from "./types";

export const DEFAULT_SPACE_THEME: SpaceTheme = {
  colors: ["#284ebc"],
  intensity: 0.5,
  grain: 0.25,
  mode: "auto",
};

export function normalizeSpaceTheme(theme: SpaceTheme | null | undefined): SpaceTheme {
  if (!theme) return { ...DEFAULT_SPACE_THEME, colors: [...DEFAULT_SPACE_THEME.colors] };
  const colors = (theme.colors ?? [])
    .filter((color) => /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(color))
    .slice(0, 3);
  return {
    colors: colors.length > 0 ? colors : [...DEFAULT_SPACE_THEME.colors],
    intensity: Math.min(1, Math.max(0, Number.isFinite(theme.intensity) ? theme.intensity : 0.5)),
    grain: Math.min(1, Math.max(0, Number.isFinite(theme.grain) ? theme.grain : 0.25)),
    mode: ["auto", "light", "dark"].includes(theme.mode) ? theme.mode : "auto",
  };
}

function parseHex(color: string): [number, number, number] {
  let hex = color.replace("#", "");
  if (hex.length === 3) hex = hex.split("").map((ch) => ch + ch).join("");
  const value = Number.parseInt(hex.slice(0, 6), 16);
  if (!Number.isFinite(value)) return [40, 78, 188];
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

export function mixHex(a: string, b: string, ratio: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  const t = Math.min(1, Math.max(0, ratio));
  const toHex = (value: number) => Math.round(value).toString(16).padStart(2, "0");
  return `#${toHex(ar + (br - ar) * t)}${toHex(ag + (bg - ag) * t)}${toHex(ab + (bb - ab) * t)}`;
}

export function resolveSystemDark(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches)
  );
}

export function applySpaceTheme(space: SpaceEntry | null | undefined): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const theme = normalizeSpaceTheme(space?.theme);
  const [c1, c2 = c1] = theme.colors;
  const dark = theme.mode === "dark" || (theme.mode === "auto" && resolveSystemDark());
  // Code-aligned chrome stays neutral; Space color is a local accent only.
  const defaultAccent = c1.toLowerCase() === DEFAULT_SPACE_THEME.colors[0];
  root.style.setProperty("--space-accent", dark && defaultAccent ? "#303030" : c1);
  root.style.setProperty("--space-accent-ink", mixHex(c1, "#000000", 0.16));
  root.style.setProperty("--space-accent-2", c2);
  root.style.setProperty("--space-accent-3", theme.colors[2] ?? c2);
  root.style.setProperty("--space-bg-a", dark ? "#000000" : "#f3f6fb");
  root.style.setProperty("--space-bg-b", dark ? "#000000" : "#eef3fa");
  root.style.setProperty(
    "--space-tint",
    dark ? "rgba(255, 255, 255, 0.12)" : "rgba(40, 78, 188, 0.08)",
  );
  root.style.setProperty("--grain-opacity", (theme.grain * 0.035).toFixed(3));
  root.dataset.spaceMode = dark ? "dark" : "light";
  root.dataset.spaceGrain = theme.grain > 0.02 ? "on" : "off";
}
