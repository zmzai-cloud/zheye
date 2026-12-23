import { useEffect, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";

import { ipc } from "../lib/ipc";
import type { CardInfo } from "../lib/types";
import { useAppStore } from "../store/app";

const GRADIENTS = ["dawn", "sage", "dusk", "sand", "ocean", "berry"];

export function CardCover({
  spaceId,
  card,
  className = "",
}: {
  spaceId: string;
  card: CardInfo;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const cover = card.cover ?? "";
  const isGradient = GRADIENTS.includes(cover);
  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (!cover || isGradient || !spaceId || !card.path) return;
    if (/^(https?:|data:)/.test(cover)) {
      setSrc(cover);
      return;
    }
    ipc
      .vaultReadAsset(spaceId, card.path, cover)
      .then((url) => {
        if (!cancelled) setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [cover, isGradient, spaceId, card.path]);
  return (
    <div
      className={`card-cover ${className}`}
      style={{
        objectFit: card.coverFit === "contain" ? "contain" : "cover",
      }}
    >
      {cover ? (
        isGradient ? (
          <div
            className={`card-cover-gradient cover-${cover}`}
            style={{
              objectPosition: `${card.coverX}% ${card.coverY}%`,
            }}
          />
        ) : src ? (
          <img
            src={src}
            alt=""
            style={{
              objectFit: card.coverFit === "contain" ? "contain" : "cover",
              objectPosition: `${card.coverX}% ${card.coverY}%`,
            }}
          />
        ) : (
          <span className="card-cover-fallback">{cover}</span>
        )
      ) : (
        <span className="card-cover-placeholder">{card.title.slice(0, 1) || "卡"}</span>
      )}
    </div>
  );
}

export function CardEmbedView({ node }: NodeViewProps) {
  const href = String(node.attrs.href ?? "");
  const fallbackTitle = String(node.attrs.title ?? "");
  const pair = Boolean(node.attrs.pair);
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const openPage = useAppStore((s) => s.openPage);
  const addPane = useAppStore((s) => s.addPane);
  const [card, setCard] = useState<CardInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!spaceId || !href) {
      setCard(null);
      return;
    }
    ipc
      .cardsInfo(spaceId, href)
      .then((info) => {
        if (!cancelled) setCard(info);
      })
      .catch(() => {
        if (!cancelled) setCard(null);
      });
    return () => {
      cancelled = true;
    };
  }, [spaceId, href]);

  const preview: CardInfo = card ?? {
    path: href,
    title: fallbackTitle || href,
    cover: null,
    coverFit: "cover",
    coverX: 50,
    coverY: 50,
    excerpt: "",
  };

  return (
    <NodeViewWrapper
      className={`tome-card-embed${pair ? " is-pair" : ""}`}
      data-href={href}
      contentEditable={false}
    >
      <div className="card-embed-card">
        <CardCover spaceId={spaceId ?? ""} card={preview} className="card-embed-cover" />
        <div className="card-embed-body">
          <span className="card-embed-title">{preview.title}</span>
          <span className="card-embed-excerpt">
            {preview.excerpt || "跟随卡片页面实时更新"}
          </span>
          <div className="card-embed-actions">
            <button
              type="button"
              className="card-embed-btn"
              onClick={() => void openPage(href)}
            >
              打开
            </button>
            <button
              type="button"
              className="card-embed-btn"
              onClick={() => void addPane(href)}
            >
              并排打开
            </button>
            {pair && <span className="card-embed-pair-tag">并排</span>}
          </div>
        </div>
      </div>
    </NodeViewWrapper>
  );
}
