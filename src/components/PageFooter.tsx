import { useEffect, useState } from "react";
import { Hash, Link2 } from "lucide-react";

import { findRangeForText, flashRangeHighlight, scrollRangeIntoView } from "../lib/domSearch";
import { ipc } from "../lib/ipc";
import { displayName } from "../lib/markdown";
import type { PageLinks } from "../lib/types";
import { useAppStore } from "../store/app";

export function PageFooter() {
  const activeSpaceId = useAppStore((state) => state.activeSpaceId);
  const pagePath = useAppStore((state) => state.page?.path ?? null);
  const pageVersion = useAppStore((state) => state.page?.version ?? 0);
  const pageDirty = useAppStore((state) => state.page?.dirty ?? false);
  const tree = useAppStore((state) => state.tree);
  const openPage = useAppStore((state) => state.openPage);
  const openPaletteWithQuery = useAppStore((state) => state.openPaletteWithQuery);
  const [links, setLinks] = useState<PageLinks | null>(null);

  useEffect(() => {
    if (!activeSpaceId || !pagePath) {
      setLinks(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (useAppStore.getState().page?.dirty) return;
      ipc
        .vaultPageLinks(activeSpaceId, pagePath)
        .then((result) => {
          if (!cancelled) setLinks(result);
        })
        .catch(() => {
          if (!cancelled) setLinks(null);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeSpaceId, pagePath, pageVersion, pageDirty, tree]);

  if (!links || (links.backlinks.length === 0 && links.tags.length === 0)) return null;

  const openBacklink = async (path: string, snippet: string) => {
    await openPage(path);
    let attempts = 0;
    const attempt = () => {
      const root = document.querySelector(".tome-prose") as HTMLElement | null;
      if (root) {
        const range = findRangeForText(root, snippet);
        if (range) {
          scrollRangeIntoView(range);
          flashRangeHighlight(range);
          return;
        }
      }
      attempts += 1;
      if (attempts < 18) window.setTimeout(attempt, 120);
    };
    window.setTimeout(attempt, 120);
  };

  return (
    <footer className="page-footer">
      {links.tags.length > 0 && (
        <div className="page-footer-section">
          <div className="page-footer-title">
            <Hash size={12} /> 标签
          </div>
          <div className="page-tags">
            {links.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className="page-tag"
                title={`搜索 #${tag}`}
                onClick={() => openPaletteWithQuery(`#${tag}`)}
              >
                #{tag}
              </button>
            ))}
          </div>
        </div>
      )}
      {links.backlinks.length > 0 && (
        <div className="page-footer-section">
          <div className="page-footer-title">
            <Link2 size={12} /> 反向链接 · {links.backlinks.length}
          </div>
          <div className="page-backlinks">
            {links.backlinks.map((backlink, index) => (
              <button
                key={`${backlink.path}-${index}`}
                type="button"
                className="page-backlink"
                onClick={() => void openBacklink(backlink.path, backlink.snippet)}
              >
                <span className="page-backlink-title">
                  {backlink.title || displayName(backlink.path)}
                </span>
                <span className="page-backlink-snippet">{backlink.snippet}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </footer>
  );
}
