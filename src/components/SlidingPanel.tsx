import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { reducedMotion, settle } from "../lib/motion";

// Animate the outer margin, keeping the controls at their natural width throughout.
export function SlidingPanel({ open, side, children }: {
  open: boolean;
  side: "left" | "right";
  children: ReactNode;
}) {
  const [present, setPresent] = useState(open);
  const host = useRef<HTMLDivElement>(null);
  const previous = useRef(open);
  const running = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    if (previous.current === open) return;
    previous.current = open;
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
        { [property]: hidden, opacity: 0.25 },
        { [property]: shown, opacity: 1 },
      ];
      const animation = panel.animate(open ? frames : frames.reverse(), {
        id: `panel-${side}`, duration: open ? 235 : 195, easing: settle, fill: "both",
      });
      running.current = animation;
      animation.onfinish = () => {
        if (running.current !== animation) return;
        running.current = null;
        if (previous.current) animation.cancel();
        setPresent(previous.current);
      };
    }
    const finish = () => running.current?.finish();
    reduced.addEventListener("change", finish);
    return () => reduced.removeEventListener("change", finish);
  }, [open, side]);

  if (!open && !present) return null;
  return <div ref={host} style={{ display: "contents" }} inert={!open}>{children}</div>;
}
