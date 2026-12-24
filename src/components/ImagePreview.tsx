import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { reducedMotion, settle } from "../lib/motion";

export function ImagePreview({ source, onClose }: {
  source: HTMLImageElement;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const closing = useRef(false);

  const zoom = (out: boolean) => {
    const target = image.current;
    if (!target || reducedMotion().matches || !source.isConnected) return;
    const entering = target.getAnimations().find((item) => item.id === "image-zoom");
    if (out && entering?.playState === "running") {
      entering.reverse();
      return entering;
    }
    const from = source.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    if (!from.width || !to.width) return;
    const dx = from.left - to.left + (from.width - to.width) / 2;
    const dy = from.top - to.top + (from.height - to.height) / 2;
    const frames = [
      { transform: `translate(${dx}px,${dy}px) scale(${from.width / to.width})` },
      { transform: "none" },
    ];
    return target.animate(out ? frames.reverse() : frames, {
      id: "image-zoom", duration: out ? 175 : 255, easing: settle, fill: "both",
    });
  };

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const animation = zoom(false);
    return () => {
      animation?.cancel();
      modal.close();
    };
  }, [source]);

  const dismiss = () => {
    if (closing.current) return;
    closing.current = true;
    const animation = zoom(true);
    if (animation) animation.onfinish = onClose;
    else onClose();
  };

  return createPortal(
    <dialog className="image-preview" ref={dialog} aria-label={source.alt || "图片预览"}
      onCancel={(event) => { event.preventDefault(); dismiss(); }} onClick={dismiss}>
      <img ref={image} src={source.src} alt={source.alt} draggable={false}
        width={source.naturalWidth} height={source.naturalHeight}
        style={{ width: `min(90vw, 1500px, ${88 * source.naturalWidth / source.naturalHeight}vh)` }} />
      <button type="button" className="icon-btn" aria-label="关闭图片预览"><X size={20} /></button>
    </dialog>,
    document.body,
  );
}
