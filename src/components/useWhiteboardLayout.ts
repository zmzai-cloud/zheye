import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

export const motionAllowed = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = "cubic-bezier(.32,.18,.19,1)";

// Keep the final drawing visible as it returns to the page. The editor itself
// unmounts immediately so neither keyboard input nor clicks wait on the motion.
function settleDrawing(panel: HTMLElement, target: HTMLElement, from = panel.getBoundingClientRect(), shift = 0) {
  const canvas = panel.querySelector<HTMLCanvasElement>("canvas.excalidraw__canvas.static");
  const to = target.getBoundingClientRect();
  if (!canvas?.width || !canvas.height || !from.width || !to.width || !to.height) return;
  const frame = document.createElement("canvas");
  const ctx = frame.getContext("2d");
  if (!ctx) return;
  frame.width = Math.round(from.width);
  frame.height = Math.round(from.height);
  ctx.drawImage(canvas, 0, 0, frame.width, frame.height);
  frame.className = "wb-return";
  frame.setAttribute("aria-hidden", "true");
  // Excalidraw applies its dark palette through a CSS filter, not the bitmap.
  frame.style.filter = getComputedStyle(canvas).filter;
  frame.style.left = from.left + "px";
  frame.style.top = from.top + "px";
  document.body.append(frame);
  const x = to.left + (to.width - from.width) / 2 - from.left;
  const y = shift + to.top + (to.height - from.height) / 2 - from.top;
  const cropX = Math.max(0, (from.width - to.width) / 2);
  const cropY = Math.max(0, (from.height - to.height) / 2);
  const motion = frame.animate([{ opacity: 1, clipPath: "inset(0 round 13px)" }, {
    clipPath: `inset(${cropY}px ${cropX}px round 13px)`,
    transform: `translate(${x}px,${y}px)`, opacity: 0,
  }], { duration: panel === target ? 310 : 285, easing: ease });
  motion.onfinish = motion.oncancel = () => frame.remove();
}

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
    // Capture the actual visible height before interrupting a previous close.
    const initial = image.getBoundingClientRect();
    const start = scroll.scrollTop;
    for (const animation of image.getAnimations()) {
      if (animation.id === "board-height") animation.cancel();
    }
    delete image.dataset.wbLeaving;
    image.classList.add("wb-open");
    const target = image.getBoundingClientRect();
    const revealOffset = (rect: DOMRect) => {
      const bounds = scroll.getBoundingClientRect();
      const top = Math.max(bounds.top + 12, Math.min(rect.top, bounds.bottom - rect.height - 12));
      return rect.top - top;
    };
    const distance = revealOffset(target);
    let opening: Animation | undefined;
    let enterFrame = 0;
    let autoScroll = true;
    const interrupt = () => { autoScroll = false; };
    if (motionAllowed() && initial.height !== target.height) {
      opening = image.animate([{ height: initial.height + "px" }, { height: target.height + "px" }],
        { id: "board-height", duration: 340, easing: ease });
      // Keep the loaded preview behind the first canvas frames.
      image.classList.add("wb-enter");
      const fade = el.animate([{ opacity: 0 }, { opacity: 1 }],
        { duration: 205, easing: "ease-in-out" });
      // Don't spend the initial frames of the animation mounting the renderer.
      opening.pause();
      fade.pause();
      enterFrame = requestAnimationFrame(() => {
        enterFrame = requestAnimationFrame(() => {
          if (!opening) return;
          opening.currentTime = 0;
          fade.currentTime = 0;
          opening.play();
          fade.play();
        });
      });
    } else {
      scroll.scrollTop = start + distance;
    }
    let frame = 0;
    let previous = "";
    let previousPosition = "";
    const follow = () => {
      if (!image.isConnected || image.dataset.boardPath !== path || !image.offsetWidth) {
        setDetached(true);
        return;
      }
      let rect = image.getBoundingClientRect();
      const bounds = scroll.getBoundingClientRect();
      if (opening && autoScroll && distance) {
        // A single progress value moves the text and its viewport together.
        const progress = (rect.height - initial.height) / (target.height - initial.height);
        const y = start + distance * Math.min(1, Math.max(0, progress));
        if (Math.abs(scroll.scrollTop - y) >= .5) {
          scroll.scrollTop = y;
          rect = image.getBoundingClientRect();
        }
      }
      const height = opening ? target.height : rect.height;
      const top = rect.top - (height - rect.height) / 2;
      const clipTop = Math.max(0, rect.top - top, bounds.top - top);
      const clipBottom = Math.max(0, top + height - rect.bottom, top + height - bounds.bottom);
      const position = [rect.x, top].join();
      const key = [position, rect.width, height, clipTop, clipBottom].join();
      if (previous !== key) {
        previous = key;
        el.style.setProperty("--wb-left", rect.x + "px");
        el.style.setProperty("--wb-top", top + "px");
        el.style.setProperty("--wb-width", rect.width + "px");
        el.style.setProperty("--wb-height", height + "px");
        el.style.setProperty("--wb-clip", clipTop || clipBottom
          ? `inset(${clipTop}px 0 ${clipBottom}px 0 round 12px)` : "none");
      }
      if (!opening && previousPosition !== position) {
        previousPosition = position;
        api.current?.refresh();
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(follow);
    };
    let settled: number;
    const resize = () => {
      if (!opening) scroll.scrollTop += revealOffset(image.getBoundingClientRect());
      schedule();
      clearTimeout(settled);
      settled = window.setTimeout(() => {
        const board = api.current;
        if (board?.getSceneElements().length) board.scrollToContent(undefined, {
          fitToViewport: true, maxZoom: 1, viewportZoomFactor: .72,
        });
      }, 110);
    };
    // While unfolding, only the clipping mask and position change. Defer
    // actual resizes to the next frame to avoid nested canvas observers.
    const observer = new ResizeObserver(() => opening ? follow() : schedule());
    observer.observe(image);
    observer.observe(scroll);
    observer.observe(image.closest(".tome-prose") ?? image);
    scroll.addEventListener("scroll", schedule);
    window.addEventListener("resize", resize);
    // A page switch can detach the image without resizing the scroll area.
    const mutation = new MutationObserver(schedule);
    mutation.observe(scroll, { childList: true, subtree: true });
    follow();
    if (opening) opening.onfinish = () => {
      follow();
      opening = undefined;
      image.classList.remove("wb-enter");
      follow();
    };
    const syncPointer = () => {
      if (opening) api.current?.refresh();
    };
    el.addEventListener("pointerdown", syncPointer, true);
    scroll.addEventListener("wheel", interrupt, { passive: true });
    scroll.addEventListener("touchstart", interrupt, { passive: true });
    return () => {
      el.removeEventListener("pointerdown", syncPointer, true);
      scroll.removeEventListener("wheel", interrupt);
      scroll.removeEventListener("touchstart", interrupt);
      clearTimeout(settled);
      observer.disconnect();
      mutation.disconnect();
      scroll.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(enterFrame);
      const height = image.offsetHeight;
      if (opening) opening.onfinish = null;
      opening?.cancel();
      image.classList.remove("wb-open", "wb-enter");
      if (image.isConnected && motionAllowed()) {
        const end = scroll.scrollTop;
        const shift = autoScroll ? end - start : 0;
        if (!opening) settleDrawing(el, image, el.getBoundingClientRect(), shift);
        const closing = image.animate([{ height: height + "px" }, { height: image.offsetHeight + "px" }],
          { id: "board-height", duration: 285, easing: ease });
        if (!shift) return;
        // Restoring a text selection causes React to replace the node's className.
        image.dataset.wbLeaving = "";
        const events = new AbortController();
        const stop = () => {
          cancelAnimationFrame(frame);
          events.abort();
          delete image.dataset.wbLeaving;
        };
        const move = () => {
          if (!image.isConnected || image.dataset.wbLeaving == null) return stop();
          scroll.scrollTop = end - shift * (closing.effect?.getComputedTiming().progress ?? 1);
          frame = requestAnimationFrame(move);
        };
        frame = requestAnimationFrame(move);
        closing.onfinish = () => {
          if (!events.signal.aborted) scroll.scrollTop = start;
          stop();
        };
        closing.oncancel = stop;
        for (const type of ["wheel", "keydown", "pointerdown", "touchstart", "beforeinput"]) {
          window.addEventListener(type, stop, { signal: events.signal, capture: true, passive: true });
        }
      }
    };
  }, [anchor, path, api]);

  useLayoutEffect(() => {
    const el = panel.current!;
    const from = last.current;
    const to = el.getBoundingClientRect();
    last.current = null;
    if (enlarged) el.querySelector<HTMLElement>(".excalidraw")?.focus({ preventScroll: true });
    const board = api.current;
    if (!from || !board) return;

    // Commit one real resize; intermediate canvas sizes make WebKit allocate
    // both Excalidraw backing stores again at the screen's full pixel ratio.
    const { scrollX, scrollY, zoom } = board.getAppState();
    board.updateScene({ appState: {
      scrollX: scrollX + (to.width - from.width) / (2 * zoom.value),
      scrollY: scrollY + (to.height - from.height) / (2 * zoom.value),
    } });
    if (!motionAllowed() || !to.width || !to.height) {
      board.refresh();
      return;
    }
    // Only translate and mask. A scaled live canvas would report false
    // dimensions to Excalidraw's own ResizeObserver and break hit testing.
    const dx = from.left - to.left + (from.width - to.width) / 2;
    const dy = from.top - to.top + (from.height - to.height) / 2;
    const cropX = Math.max(0, (to.width - from.width) / 2);
    const cropY = Math.max(0, (to.height - from.height) / 2);
    if (!enlarged) settleDrawing(el, el, from);
    const animation = el.animate([
      { transform: `translate(${dx}px,${dy}px)`, clipPath: `inset(${cropY}px ${cropX}px round 13px)` },
      { transform: "none", clipPath: "inset(0 round 13px)" },
    ], { duration: 310, easing: ease });
    const finish = () => {
      animation.cancel();
      el.removeEventListener("pointerdown", finish, true);
      board.refresh();
    };
    animation.onfinish = finish;
    el.addEventListener("pointerdown", finish, true);
    return () => {
      el.removeEventListener("pointerdown", finish, true);
      animation.onfinish = null;
      animation.cancel();
    };
  }, [enlarged, api]);

  const toggle = () => {
    last.current = panel.current!.getBoundingClientRect();
    setFull(value => !value);
  };
  return { panel, slot, full: enlarged, detached, toggle };
}
