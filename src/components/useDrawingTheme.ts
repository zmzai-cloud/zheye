import { useSyncExternalStore } from "react";

function subscribeTheme(refresh: () => void) {
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, { attributeFilter: ["data-space-mode"] });
  return () => observer.disconnect();
}

function currentTheme() {
  return document.documentElement.dataset.spaceMode === "dark" ? "dark" as const : "light" as const;
}

const inactive = () => () => {};

export function useDrawingTheme(active = true) {
  return useSyncExternalStore(active ? subscribeTheme : inactive, currentTheme);
}
