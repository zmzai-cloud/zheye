import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

export const motionAllowed = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = "cubic-bezier(.21,.86,.25,1)";

// Keep the drawing surface outside contenteditable. The image reserves space in
// the document while a single Excalidraw instance follows it, even when enlarged.
export function useWhiteboardLayout(
  path: string, anchor: HTMLElement | undefined, api: RefObject<ExcalidrawImperativeAPI | null>,
) {
  const panel = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLElement | null>(null);
  const [full, setFull] = useState(false);
  const [detached, setDetached] = useState(false);
  const last = useRef<DOMRect | null>(null);
  const enlarged = full || detached;

  useLayoutEffect(() => {
    const el = panel.current!;
    const image = anchor ?? Array.from(document.querySelectorAll<HTMLElement>(
      ".split-pane.is-active .tome-prose [data-board-path]",
    )).find(node => node.dataset.boardPath === path);
    const scroll = image?.closest<HTMLElement>(".editor-scroll");
    if (!image || !scroll) { setDetached(true); return; }
    slot.current = image;
    // Reopening during the collapse must not reuse the previous animated height.
    for (const animation of image.getAnimations()) {
      if (animation.id === "board-height") animation.cancel();
    }
    const initial = image.getBoundingClientRect();

    image.classList.add("wb-open");
    const target = image.getBoundingClientRect();
    const reveal = () => {
      const rect = image.getBoundingClientRect();
      const bounds = scroll.getBoundingClientRect();
      const top = Math.max(bounds.top + 12, Math.min(rect.top, bounds.bottom - rect.height - 12));
      scroll.scrollTop += rect.top - top;
    };
    reveal();
    let opening: Animation | undefined;
    if (motionAllowed()) {
      opening = image.animate([{ height: initial.height + "px" }, { height: target.height + "px" }],
        { id: "board-height", duration: 260, easing: ease });
      el.animate([{ opacity: 0 }, { opacity: 1 }],
        { duration: 200, easing: ease });
    }
    let frame = 0;
    let previous = "";
    const follow = () => {
      if (!image.isConnected || image.dataset.boardPath !== path || !image.offsetWidth) {
        setDetached(true);
        return;
      }
      const rect = image.getBoundingClientRect();
      const bounds = scroll.getBoundingClientRect();
      const clipTop = Math.max(0, bounds.top - rect.top);
      // Measure once at the final size. Reveal by clipping instead of asking
      // Excalidraw to center the drawing in a transient thumbnail-sized canvas.
      const height = opening?.playState === "running" ? target.height : rect.height;
      const clipBottom = Math.max(0, height - rect.height, rect.top + height - bounds.bottom);
      const key = [rect.x, rect.y, rect.width, height, clipTop, clipBottom].join();
      if (previous !== key) {
        previous = key;
        el.style.setProperty("--wb-left", rect.x + "px");
        el.style.setProperty("--wb-top", rect.y + "px");
        el.style.setProperty("--wb-width", rect.width + "px");
        el.style.setProperty("--wb-height", height + "px");
        el.style.setProperty("--wb-clip", clipTop || clipBottom
          ? `inset(${clipTop}px 0 ${clipBottom}px 0 round 12px)` : "none");
        api.current?.refresh();
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(follow);
    };
    let settled: number;
    const resize = () => {
      reveal();
      schedule();
      clearTimeout(settled);
      settled = window.setTimeout(() => {
        const board = api.current;
        if (board?.getSceneElements().length) board.scrollToContent(undefined, {
          fitToViewport: true, maxZoom: 1, viewportZoomFactor: .72,
        });
      }, 110);
    };
    const observer = new ResizeObserver(follow);
    observer.observe(image);
    observer.observe(scroll);
    observer.observe(image.closest(".tome-prose") ?? image);
    scroll.addEventListener("scroll", schedule);
    window.addEventListener("resize", resize);
    // A page switch can detach the image without resizing the scroll area.
    const mutation = new MutationObserver(schedule);
    mutation.observe(scroll, { childList: true, subtree: true });
    follow();
    // WebKit can scroll the selected image into view after React has committed.
    const afterFocus = requestAnimationFrame(() => { reveal(); follow(); });
    if (opening) opening.onfinish = () => { reveal(); follow(); };
    return () => {
      cancelAnimationFrame(afterFocus);
      clearTimeout(settled);
      observer.disconnect();
      mutation.disconnect();
      scroll.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(frame);
      const height = image.offsetHeight;
      opening?.cancel();
      image.classList.remove("wb-open");
      if (image.isConnected && motionAllowed()) {
        image.animate([{ height: height + "px" }, { height: image.offsetHeight + "px" }],
          { id: "board-height", duration: 220, easing: ease });
      }
    };
  }, [anchor, path, api]);

  useLayoutEffect(() => {
    const el = panel.current!;
    const from = last.current;
    const to = el.getBoundingClientRect();
    if (from && to.width && to.height && motionAllowed()) {
      // Animate real bounds: Excalidraw measures transformed rectangles for
      // hit-testing and would keep stale pointer offsets after a scale transition.
      el.animate([from, to].map(rect => ({
        top: rect.top + "px", left: rect.left + "px", width: rect.width + "px", height: rect.height + "px",
      })), { duration: 230, easing: ease });
    }
    if (from) {
      const board = api.current;
      if (board) {
        const state = board.getAppState();
        board.updateScene({ appState: {
          scrollX: state.scrollX + (to.width - from.width) / (2 * state.zoom.value),
          scrollY: state.scrollY + (to.height - from.height) / (2 * state.zoom.value),
        } });
      }
    }
    last.current = null;
    api.current?.refresh();
    if (enlarged) el.querySelector<HTMLElement>(".excalidraw")?.focus({ preventScroll: true });
  }, [enlarged, api]);

  const toggle = () => {
    last.current = panel.current!.getBoundingClientRect();
    setFull(value => !value);
  };
  return { panel, slot, full: enlarged, detached, toggle };
}
