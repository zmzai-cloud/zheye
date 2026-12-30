import { useEffect, useState } from "react";
import { ChevronDown, Copy, FileText, Hash, Link2, Waypoints } from "lucide-react";

import { findRangeForText, flashRangeHighlight, scrollRangeIntoView } from "../lib/domSearch";
import { ipc } from "../lib/ipc";
import { useT } from "../lib/i18n";
import { displayName, pageWikiLink } from "../lib/markdown";
import type { PageLinks, TreeNode } from "../lib/types";
import { useAppStore } from "../store/app";
import "./PageFooter.css";
import { MemoryEntry } from "./MemorySource";

type Snapshot = { spaceId: string; path: string; hash: string | null; version: number; tree: TreeNode[]; links: PageLinks };

async function copyWikiLink(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older webviews may not expose the async clipboard API.
    const target = document.activeElement;
    const field = document.createElement("textarea");
    field.value = text;
    field.style.cssText = "position: fixed; opacity: 0; top: 0";
    document.body.append(field);
    try {
      field.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }
  }
}

export function PageFooter() {
  const t = useT();
  const activeSpaceId = useAppStore((state) => state.activeSpaceId);
  const pagePath = useAppStore((state) => state.page?.path ?? null);
  const pageVersion = useAppStore((state) => state.page?.version ?? 0);
  const pageHash = useAppStore((state) => state.page?.hash ?? null);
  const pageDirty = useAppStore((state) => state.page?.dirty ?? false);
  const tree = useAppStore((state) => state.tree);
  const openPage = useAppStore((state) => state.openPage);
  const openPaletteWithQuery = useAppStore((state) => state.openPaletteWithQuery);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);

  useEffect(() => {
    if (!activeSpaceId || !pagePath || pageDirty) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (useAppStore.getState().page?.dirty) return;
      ipc
        .vaultPageLinks(activeSpaceId, pagePath)
        .then((links) => {
          if (!cancelled) setSnapshot({ spaceId: activeSpaceId, path: pagePath, hash: pageHash, version: pageVersion, tree, links });
        })
        .catch(() => {
          if (!cancelled) setSnapshot(null);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeSpaceId, pagePath, pageHash, pageVersion, pageDirty, tree]);

  if (!snapshot || snapshot.spaceId !== activeSpaceId || snapshot.path !== pagePath) return <MemoryEntry standalone />;
  const { links } = snapshot;
  const related = links.related ?? [];
  if (!links.backlinks.length && !links.tags.length && !related.length) return <MemoryEntry standalone />;
  const pending = pageDirty || snapshot.hash !== pageHash || snapshot.version !== pageVersion || snapshot.tree !== tree;

  const openBacklink = async (path: string, snippet: string) => {
    await openPage(path);
    let attempts = 0;
    const attempt = () => {
      const current = useAppStore.getState();
      if (current.activeSpaceId !== activeSpaceId || current.page?.path !== path) return;
      const root = document.querySelector<HTMLElement>("#editor-scroll .tome-prose");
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
      <MemoryEntry />
      {links.tags.length > 0 && (
        <div className="page-footer-section">
          <div className="page-footer-title">
            <Hash size={12} /> {t("标签")}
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
            <Link2 size={12} /> {t("反向链接")} · {links.backlinks.length}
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
      {related.length > 0 && (
        <details className="page-footer-section page-related" aria-busy={pending}>
          <summary title={t("从当前空间找出的未链接页面")}>
            <Waypoints size={13} aria-hidden />
            {t("相关页面")} · {related.length}
            <span className="related-preview">{related[0].title}</span>
            <ChevronDown size={14} aria-hidden />
          </summary>
          {related.map((note) => {
            const wiki = pageWikiLink(note.path);
            const reasons = [
              note.sharedTag && t("共同标签 #{tag}", { tag: note.sharedTag }),
              note.sharedTarget && t("都链接到《{title}》", { title: displayName(note.sharedTarget) }),
              note.titleMatch && t("标题相近"),
            ].filter(Boolean).join(" · ");
            return (
              <div className="related-row" key={note.path}>
                <button type="button" className="related-open" disabled={pending} title={note.path}
                  onClick={() => void openPage(note.path)}>
                  <FileText size={15} aria-hidden />
                  <span>
                    <strong>
                      {note.title || displayName(note.path)}
                      {related.some((other) => other !== note && other.title === note.title) &&
                        <span className="related-path"> · {note.path}</span>}
                    </strong>
                    <small title={reasons}>{reasons}</small>
                  </span>
                </button>
                {wiki && (
                  <button type="button" className="related-copy" disabled={pending}
                    aria-label={t("复制双链") + " " + note.path} title={wiki}
                    onClick={async () => {
                      const copied = await copyWikiLink(wiki);
                      useAppStore.getState().toast(t(copied ? "已复制双链" : "未能复制双链"), copied ? "success" : "error");
                    }}>
                    <Copy size={13} aria-hidden />
                    <span>{t("复制双链")}</span>
                  </button>
                )}
              </div>
            );
          })}
        </details>
      )}
    </footer>
  );
}
