/**
 * Find the first occurrence of a text snippet in rendered rich text.
 * Tries the full snippet, then shorter prefixes, to cope with small
 * rewrites between a recalled memory fact and the local page.
 */
export function findRangeForText(root: HTMLElement, text: string): Range | null {
  const base = text.replace(/\s+/g, " ").trim();
  if (!base) return null;
  const candidates: string[] = [];
  for (const length of [base.length, 24, 12]) {
    const candidate = base.slice(0, length).trim();
    if (candidate.length >= 2 && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ node: Text; start: number; text: string }> = [];
  let full = "";
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const value = textNode.nodeValue ?? "";
    nodes.push({ node: textNode, start: full.length, text: value });
    full += value;
    current = walker.nextNode();
  }
  const haystack = full.replace(/\s+/g, " ").toLowerCase();
  // Whitespace normalization can shift offsets; only exact offsets are safe
  // to map back, so also try the raw concatenated text.
  const rawLower = full.toLowerCase();
  for (const candidate of candidates) {
    let index = haystack.indexOf(candidate.toLowerCase());
    if (index >= 0 && full.length !== haystack.length) index = -1;
    if (index < 0) index = rawLower.indexOf(candidate.toLowerCase());
    if (index < 0) continue;
    const end = index + candidate.length;
    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;
    for (const item of nodes) {
      if (!startNode && index >= item.start && index < item.start + item.text.length) {
        startNode = item.node;
        startOffset = index - item.start;
      }
      if (end > item.start && end <= item.start + item.text.length) {
        endNode = item.node;
        endOffset = end - item.start;
        break;
      }
    }
    if (startNode && endNode) {
      try {
        const range = document.createRange();
        range.setStart(startNode, Math.max(0, Math.min(startOffset, startNode.length)));
        range.setEnd(endNode, Math.max(0, Math.min(endOffset, endNode.length)));
        return range;
      } catch {
        // fall through to shorter candidates
      }
    }
  }
  return null;
}

export function scrollRangeIntoView(range: Range): void {
  const rect = range.getBoundingClientRect();
  const scroller = document.getElementById("editor-scroll");
  if (!scroller) {
    try {
      range.startContainer.parentElement?.scrollIntoView({ block: "center" });
    } catch {
      // ignore
    }
    return;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const target =
    scroller.scrollTop +
    (rect.top - scrollerRect.top) -
    scroller.clientHeight * 0.35;
  scroller.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
}

interface HighlightRegistryLike {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}

export function flashRangeHighlight(range: Range, durationMs = 2800): void {
  const scope = globalThis as unknown as {
    CSS?: { highlights?: HighlightRegistryLike };
    Highlight?: new (...ranges: Range[]) => unknown;
  };
  if (scope.CSS?.highlights && scope.Highlight) {
    try {
      const highlight = new scope.Highlight(range);
      scope.CSS.highlights.set("tome-cite", highlight);
      window.setTimeout(() => {
        try {
          scope.CSS?.highlights?.delete("tome-cite");
        } catch {
          // ignore
        }
      }, durationMs);
      return;
    } catch {
      // fallback to selection below
    }
  }
  const selection = window.getSelection();
  if (selection) {
    try {
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {
      // ignore
    }
  }
}
