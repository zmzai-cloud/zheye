/** Navigation is interruptible. Editing always stays with the native selection. */
export const settle = "cubic-bezier(.24,.58,.22,1)";
// Large moves need a gentler first frame than a caret or a pressed button.
export const panelEase = "cubic-bezier(.3,.13,.24,1)";

export function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)");
}

export function trackCaret(prose: HTMLElement) {
  const scroller = prose.closest<HTMLElement>(".editor-scroll");
  if (!scroller) return;
  const reduced = reducedMotion();
  const caret = document.createElement("span");
  caret.className = "moving-caret";
  caret.ariaHidden = "true";
  let origin: DOMRect | undefined;
  let motion: Animation | undefined;

  function reset() {
    origin = undefined;
    motion?.cancel();
    motion = undefined;
    caret.remove();
  }

  function position() {
    const selection = document.getSelection();
    if (!selection?.isCollapsed || !selection.rangeCount || !prose.contains(selection.anchorNode)) return;
    const rect = selection.getRangeAt(0).getClientRects()[0];
    return rect?.height ? rect : undefined;
  }

  const prepare = (event: KeyboardEvent | PointerEvent) => {
    const navigating = "key" in event
      ? !event.isComposing && /^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(event.key)
      : event.button === 0 && event.pointerType === "mouse";
    if (!navigating || event.shiftKey || reduced.matches || document.activeElement !== prose) {
      reset();
      return;
    }
    // A held arrow key should continue from the visible position, not the last target.
    const from = motion ? caret.getBoundingClientRect() : position();
    reset();
    origin = from;
  };

  const move = () => {
    const from = origin;
    if (!from) {
      if (!document.getSelection()?.isCollapsed) reset();
      return;
    }
    origin = undefined;
    const to = position();
    if (!to || reduced.matches || document.activeElement !== prose) return;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const distance = Math.hypot(dx, dy);
    // Never sweep a line across the page on a distant click or a wrapped line.
    if (distance < 1 || distance > 220) return;
    const bounds = scroller.getBoundingClientRect();
    if (to.top < bounds.top || to.bottom > bounds.bottom) return;
    caret.style.left = `${to.left - bounds.left + scroller.scrollLeft}px`;
    caret.style.top = `${to.top - bounds.top + scroller.scrollTop}px`;
    caret.style.height = `${to.height}px`;
    scroller.append(caret);
    const animation = caret.animate([
      { transform: `translate(${dx}px, ${dy}px) scaleY(${from.height / to.height})` },
      { transform: "none" },
    ], { duration: Math.min(115, 58 + distance * 0.5), easing: settle });
    motion = animation;
    animation.onfinish = animation.oncancel = () => {
      if (motion === animation) reset();
    };
  };

  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  prose.addEventListener("pointerdown", prepare, options);
  prose.addEventListener("keydown", prepare, options);
  for (const name of ["beforeinput", "compositionstart", "blur", "dragstart"]) {
    prose.addEventListener(name, reset, options);
  }
  document.addEventListener("selectionchange", move, options);
  scroller.addEventListener("scroll", reset, options);
  window.addEventListener("resize", reset, options);
  reduced.addEventListener("change", reset, options);
  return () => {
    events.abort();
    reset();
  };
}
