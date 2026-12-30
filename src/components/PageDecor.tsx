import { useEffect, useRef, useState } from "react";

import { ipc } from "../lib/ipc";
import { parseFrontmatter, splitFrontmatter } from "../lib/markdown";
import { useAppStore } from "../store/app";

export const COVER_GRADIENTS = ["dawn", "sage", "dusk", "sand", "ocean", "berry"] as const;

function parsePercent(value: string | undefined): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 50;
  return Math.min(100, Math.max(0, parsed));
}

export function PageDecor({ preview }: { preview?: { path: string; content: string } }) {
  const page = useAppStore((state) => preview ?? state.page);
  const spaceId = useAppStore((state) => state.activeSpaceId);
  const setPageCustomizeOpen = useAppStore((state) => state.setPageCustomizeOpen);
  const setPageMeta = useAppStore((state) => state.setPageMeta);
  const [coverSrc, setCoverSrc] = useState<string | null>(null);
  const meta = page ? parseFrontmatter(splitFrontmatter(page.content).frontmatter) : {};
  const icon = meta.icon?.trim() ?? "";
  const cover = meta.cover?.trim() ?? "";
  const isGradient = (COVER_GRADIENTS as readonly string[]).includes(cover);
  const pagePath = page?.path ?? "";
  const isCard = pagePath.replace(/\\/g, "/").startsWith("卡片/");
  const coverFit = meta["cover-fit"] === "contain" ? "contain" : "cover";
  const metaX = parsePercent(meta["cover-x"]);
  const metaY = parsePercent(meta["cover-y"]);
  const [crop, setCrop] = useState({ x: metaX, y: metaY });
  const cropRef = useRef(crop);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    cropX: number;
    cropY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    cropRef.current = { x: metaX, y: metaY };
    setCrop({ x: metaX, y: metaY });
  }, [metaX, metaY]);

  useEffect(() => {
    let cancelled = false;
    setCoverSrc(null);
    if (!cover || isGradient || !pagePath || !spaceId) return;
    if (/^(https?:|data:)/.test(cover)) {
      setCoverSrc(cover);
      return;
    }
    ipc
      .vaultReadAsset(spaceId, pagePath, cover)
      .then((url) => {
        if (!cancelled) setCoverSrc(url);
      })
      .catch(() => {
        if (!cancelled) setCoverSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [cover, isGradient, pagePath, spaceId]);

  if (!icon && !cover) return null;

  const canCrop = !preview && isCard && Boolean(coverSrc) && !isGradient;
  const commitCrop = () => {
    const next = cropRef.current;
    if (Math.round(next.x) === metaX && Math.round(next.y) === metaY) return;
    void setPageMeta({ coverX: Math.round(next.x), coverY: Math.round(next.y) });
  };

  return (
    <div className={`page-decor${isCard ? " is-card" : ""}`} inert={Boolean(preview)}>
      {cover && (
        <button
          type="button"
          className={`page-cover${isGradient ? ` cover-${cover}` : ""}${canCrop ? " is-croppable" : ""}${dragging ? " is-dragging" : ""}`}
          title={preview ? undefined :
            canCrop
              ? "拖动调整卡片封面裁切，点击更换封面"
              : "更换封面"
          }
          onPointerDown={(event) => {
            if (!canCrop) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            dragRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              cropX: cropRef.current.x,
              cropY: cropRef.current.y,
              moved: false,
            };
            setDragging(true);
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag) return;
            const dx = event.clientX - drag.startX;
            const dy = event.clientY - drag.startY;
            if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
            if (!drag.moved) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const nextX = Math.min(
              100,
              Math.max(0, drag.cropX - (dx / Math.max(1, rect.width)) * 100),
            );
            const nextY = Math.min(
              100,
              Math.max(0, drag.cropY - (dy / Math.max(1, rect.height)) * 100),
            );
            cropRef.current = { x: nextX, y: nextY };
            setCrop({ x: nextX, y: nextY });
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current;
            if (!drag) return;
            dragRef.current = null;
            setDragging(false);
            try {
              event.currentTarget.releasePointerCapture(drag.pointerId);
            } catch {
              // pointer capture already released
            }
            if (drag.moved) {
              suppressClickRef.current = true;
              commitCrop();
            }
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onClick={() => {
            if (preview) return;
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            setPageCustomizeOpen(true);
          }}
        >
          {!isGradient && coverSrc && (
            <img
              src={coverSrc}
              alt=""
              draggable={false}
              style={{
                objectFit: coverFit,
                objectPosition: `${crop.x}% ${crop.y}%`,
              }}
            />
          )}
          {!isGradient && !coverSrc && (
            <span className="page-cover-fallback">{cover}</span>
          )}
        </button>
      )}
      {icon && (
        <button
          type="button"
          className={`page-icon${cover ? " has-cover" : ""}`}
          title={preview ? undefined : "更换页面图标"}
          onClick={preview ? undefined : () => setPageCustomizeOpen(true)}
        >
          {icon}
        </button>
      )}
    </div>
  );
}
