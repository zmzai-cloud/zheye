import type { JSONContent } from "@tiptap/core";

export function webTarget(raw: unknown) {
  if (typeof raw !== "string") return null;
  if (!/^https:\/\/[^\s<>\\"]+$/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.origin === globalThis.location?.origin) return null;
    const board = !url.port && ["www.tldraw.com", "tldraw.com"].includes(url.hostname)
      && /^\/(f|p|r|ro|s|v)\/[^/]+\/?$/.test(url.pathname);
    return { href: raw, host: url.host, board };
  } catch {
    return null;
  }
}

// Copy only the source URL. Never adopt a third party's sandbox permissions or HTML.
export function pastedFrame(text: string) {
  if (!/^<iframe\s/i.test(text)) return null;
  const template = document.createElement("template");
  template.innerHTML = text;
  const frame = template.content.firstChild;
  if (frame?.nodeName !== "IFRAME" || frame.nextSibling) return null;
  return webTarget((frame as HTMLIFrameElement).getAttribute("src"));
}

export function linkParagraph(href: string, label: string, title: string | null): JSONContent {
  return { type: "paragraph", content: [
    { type: "text", text: label, marks: [{ type: "link", attrs: { href, title } }] },
  ] };
}

// Only lift whole, unformatted links. Inline references, lists and code stay intact.
export function expandWebLinks(doc: JSONContent) {
  doc.content = doc.content?.map(block => {
    if (block.type !== "paragraph" || block.content?.length !== 1) return block;
    const text = block.content[0];
    if (text.type !== "text" || !text.text || (text.marks?.length ?? 0) > 1) return block;
    const mark = text.marks?.[0];
    if (mark && mark.type !== "link") return block;
    const title = mark?.attrs?.title ?? null;
    const target = webTarget(mark?.attrs?.href ?? text.text);
    if (!target || (title !== "zheye:embed" && (!target.board || title || text.text !== target.href))) return block;
    return { type: "webEmbed", attrs: { href: target.href, label: text.text, title } };
  });
  return doc;
}
