import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { findEditorParagraph, subscribeDocumentTree } from "../lib/editorBridge";
import { useAppStore } from "../store/app";

export interface SourceReview {
  path: string;
  version: number;
  paragraph?: string;
  note?: string;
}

const duplicateParagraphNote = "原文有多处相同段落，请在来源页核对。";

function highlightParagraph(target: HTMLElement) {
  target.scrollIntoView({ block: "center", behavior: "instant" });
  if (!CSS.highlights || typeof Highlight === "undefined") {
    const effect = target.animate({ backgroundColor: ["var(--accent-soft)", "var(--accent-soft)"] }, 3500);
    return () => effect.cancel();
  }
  const range = document.createRange();
  range.selectNodeContents(target);
  const highlight = new Highlight(range);
  CSS.highlights.set("zheye-citation", highlight);
  return () => {
    if (CSS.highlights.get("zheye-citation") === highlight) CSS.highlights.delete("zheye-citation");
  };
}

export function ReviewBar({ review, onReturn, label = "返回整理预览" }: { review: SourceReview; onReturn: () => void; label?: string }) {
  const active = useAppStore((s) => s.page?.path === review.path && s.page.version === review.version);
  const sourceMode = useAppStore((s) => s.sourceMode);
  const [note, setNote] = useState(review.note);

  useEffect(() => {
    const { paragraph, version } = review;
    setNote(review.note);
    if (!active || !paragraph || review.note) return;
    if (sourceMode) {
      setNote("切换到文档模式可核对段落。");
      return;
    }
    // openPage resolves before the editor's page-load effect runs.
    let frame: number;
    let clear: (() => void) | undefined;
    const deadline = performance.now() + 1500;
    const locate = () => {
      const target = findEditorParagraph(version, paragraph);
      if (target === "loading" && performance.now() < deadline) {
        frame = requestAnimationFrame(locate);
      } else if (target instanceof HTMLElement) {
        setNote(undefined);
        clear = highlightParagraph(target);
      } else if (target === "ambiguous") {
        setNote(duplicateParagraphNote);
      } else if (target === "changed") {
        setNote("引用段落已改动或删除，请在来源页核对。");
      } else {
        setNote("暂时无法定位该段落，请在来源页核对。");
      }
    };
    frame = requestAnimationFrame(locate);
    const unsubscribe = subscribeDocumentTree(() => clear?.());
    return () => {
      cancelAnimationFrame(frame);
      unsubscribe();
      clear?.();
    };
  }, [active, review, sourceMode]);

  return (
    <div className="organize-review">
      {active && note && <span className="organize-source-note" role="status">{note}</span>}
      <button type="button" autoFocus className="btn btn-primary organize-return" onClick={onReturn}>
        <ArrowLeft size={14} /> {label}
      </button>
    </div>
  );
}

export function sourceReview(
  path: string, version: number, paragraphs: string[] = [], paragraphNumber?: number, externalChange = false,
): SourceReview {
  const paragraph = paragraphNumber ? paragraphs[paragraphNumber - 1] : undefined;
  let note: string | undefined;
  if (externalChange) {
    note = "来源页已在外部改动，请核对最新内容。";
  } else if (paragraphNumber && !paragraph) {
    note = "该段落编号无效，请在来源页核对。";
  } else if (paragraph && paragraphs.indexOf(paragraph) !== paragraphs.lastIndexOf(paragraph)) {
    note = duplicateParagraphNote;
  }
  return { path, version, paragraph, note };
}
