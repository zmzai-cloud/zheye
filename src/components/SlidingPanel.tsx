import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { reducedMotion, panelEase } from "../lib/motion";

// Animate the outer margin, keeping the controls at their natural width throughout.
export function SlidingPanel({ open, side, children }: {
  open: boolean;
  side: "left" | "right";
  children: ReactNode;
}) {
  const [present, setPresent] = useState(open);
  const host = useRef<HTMLDivElement>(null);
  const previous = useRef(open);
  // Retain the file tree after its first visit, including its scroll position.
  // Right-side dialogs still unmount so their effects stop when closed.
  const visited = useRef(open);
  const running = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    if (previous.current === open) return;
    previous.current = open;
    if (open) visited.current = true;
    const panel = host.current?.firstElementChild;
    const reduced = reducedMotion();
    if (reduced.matches || !(panel instanceof HTMLElement) || !panel.offsetWidth) {
      running.current?.cancel();
      running.current = null;
      setPresent(open);
      return;
    }
    if (open) setPresent(true);
    if (running.current) {
      running.current.reverse();
    } else {
      const style = getComputedStyle(panel);
      const overlay = style.position === "absolute";
      const stacked = style.getPropertyValue("--stacked-panel").trim() === "1";
      const property = overlay ? "transform" : stacked ? "marginBottom" : side === "left" ? "marginLeft" : "marginRight";
      const hidden = overlay ? "translateX(100%)" : `-${stacked ? panel.offsetHeight : panel.offsetWidth}px`;
      const shown = overlay ? "translateX(0)" : "0px";
      const frames = [
        { [property]: hidden, opacity: 0.5 },
        { [property]: shown, opacity: 1 },
      ];
      const animation = panel.animate(open ? frames : frames.reverse(), {
        id: `panel-${side}`, duration: 310, easing: panelEase, fill: "both",
      });
      running.current = animation;
      animation.onfinish = () => {
        if (running.current !== animation) return;
        running.current = null;
        // Commit the hidden state before releasing the last keyframe. Otherwise
        // WebKit can paint the panel at full width for one frame on close.
        if (!previous.current) flushSync(() => setPresent(false));
        animation.cancel();
      };
    }
    const finish = () => running.current?.finish();
    reduced.addEventListener("change", finish);
    return () => reduced.removeEventListener("change", finish);
  }, [open, side]);

  const parked = !open && !present;
  if (parked && (side !== "left" || !visited.current)) return null;
  return (
    <div ref={host} hidden={parked} style={{ display: parked ? "none" : "contents" }} inert={!open}>
      {children}
    </div>
  );
}
