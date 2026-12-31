import template from "../../ops/share/reader.html?raw";
import logo from "../../website/zheye.svg?raw";

export const endpoint = "https://zheye.zmzai.cloud/s/";
export type Snapshot = { title: string; body: string; images: number; skipped: number };
export type Share = {
  id: string;
  secret: string;
  expires: number;
  path: string;
  space: string;
  title: string;
};
const prefix = "zheye.readonly.v1.";
export function shares(): Share[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .flatMap((k) => {
      try {
        const item: Share = JSON.parse(localStorage.getItem(k)!);
        if (item.expires && item.expires * 1000 <= Date.now()) {
          localStorage.removeItem(k);
          return [];
        }
        return [item];
      } catch {
        return [];
      }
    });
}
function remember(item: Share) {
  localStorage.setItem(prefix + item.secret, JSON.stringify(item));
}
export function moveShares(space: string, from: string, to: string) {
  try {
    for (const item of shares()) {
      if (item.space === space && (item.path === from || item.path.startsWith(from + "/"))) {
        remember({ ...item, path: to + item.path.slice(from.length) });
      }
    }
  } catch {
    /* A storage failure must not interrupt the vault move. */
  }
}

export async function send(item: Share, snapshot?: Snapshot, days = 7) {
  const method = !snapshot ? "DELETE" : item.id ? "PUT" : "POST";
  const body = snapshot && JSON.stringify({ title: snapshot.title, body: snapshot.body, days });
  if (body && new Blob([body]).size > 8 * 1024 * 1024)
    throw Error("在线分享上限为 8 MB，请减少图片或发送离线文件。");
  // Keep revocation possible even if the network drops after a successful POST.
  if (method === "POST") remember(item);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(endpoint + (item.id || "new"), {
      method,
      body,
      signal: controller.signal,
      credentials: "omit",
      redirect: "error",
      headers: { Authorization: "Bearer " + item.secret, "Content-Type": "application/json" },
    });
    if (!res.ok) {
      if (method === "POST" && [400, 413, 429, 507].includes(res.status))
        localStorage.removeItem(prefix + item.secret);
      if (res.status === 410) {
        localStorage.removeItem(prefix + item.secret);
        throw Error("分享已过期，请重新创建。");
      }
      if (res.status === 413) throw Error("页面过大，请减少图片或发送离线文件。");
      if (res.status === 429) throw Error("操作频繁，请稍后再试。");
      throw Error("分享服务暂时不可用，请稍后重试。");
    }
    if (!snapshot) {
      localStorage.removeItem(prefix + item.secret);
      return;
    }
    const { id, expires } = await res.json();
    if (!/^[a-f0-9]{40}$/.test(id) || !Number.isSafeInteger(expires)) throw Error("未能确认分享状态。");
    remember({ ...item, title: snapshot.title, id, expires });
  } catch (e) {
    if (e instanceof TypeError || controller.signal.aborted)
      throw Error("网络中断，未能确认结果。可停止分享后重新创建。");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

export function newSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export function reader(snapshot: Pick<Snapshot, "title" | "body">) {
  const title = document.createElement("span");
  title.textContent = snapshot.title;
  const icon = btoa(Array.from(new TextEncoder().encode(logo), (b) => String.fromCharCode(b)).join(""));
  return template
    .replace("__LOGO__", icon)
    .replace("__TITLE__", () => title.innerHTML)
    .replace("__BODY__", () => snapshot.body);
}

/** srcDoc inherits the app URL, so anchor links need an explicit document base. */
export function previewReader(snapshot: Pick<Snapshot, "title" | "body">) {
  return reader(snapshot).replace("<meta charset", '<base href="about:srcdoc"><meta charset');
}

const tags = new Set(
  "h1 h2 h3 h4 h5 h6 p br strong b em i u s del sup sub mark blockquote pre code ul ol li hr table thead tbody tfoot tr th td figcaption".split(
    " ",
  ),
);

/** Fetch only on an explicit reader preview. Never send the management key or the draft. */
export async function publishedReader(id: string, signal: AbortSignal) {
  if (!/^[a-f0-9]{40}$/.test(id)) throw Error("无法识别此链接。");
  const res = await fetch(endpoint + id, {
    signal, credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  if (res.status === 404 || res.status === 410) throw Error("链接已失效或被撤销。");
  if (!res.ok || !res.headers.get("Content-Type")?.startsWith("text/html")) {
    throw Error("暂时无法读取分享链接。");
  }
  // The live reader is a static HTML page. Keep network markup inert, accept
  // only the reader vocabulary, and render it in our local sandboxed template.
  const doc = document.createElement("template");
  doc.innerHTML = await res.text();
  const main = doc.content.querySelector("main");
  const invalid = "无法识别分享内容，请稍后重试。";
  if (!main || !doc.content.querySelector("header#top")) throw Error(invalid);
  for (const el of main.querySelectorAll("*")) {
    const name = el.localName;
    if (!tags.has(name) && !["a", "img", "details", "summary"].includes(name)) throw Error(invalid);
    for (const { name: attr, value } of el.attributes) {
      if (name === "img" && (attr === "alt" ||
          (attr === "src" && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(value)))) continue;
      if (name === "a" && (attr === "rel" ||
          (attr === "href" && /^(#h\d+$|https?:\/\/)/i.test(value)))) continue;
      if ((name === "h2" || name === "h3") && attr === "id" && /^h\d+$/.test(value)) continue;
      if (name === "li" && attr === "class" && value === "task-item") continue;
      throw Error(invalid);
    }
  }
  return previewReader({ title: main.querySelector("h1")?.textContent || "只读文档", body: main.innerHTML });
}

/** Rebuild from visible content only. Never serialize editor attributes, SVG source or nested frames. */
export function capture(root: HTMLElement, title: string): Snapshot {
  const out = document.createElement("article");
  let images = 0,
    skipped = 0;
  function append(node: Node, parent: HTMLElement) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(node.textContent || "");
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.matches(".web-embed,.tome-card-embed,.tome-image-fallback,iframe,.mermaid-placeholder")) {
      skipped++;
      return;
    }
    if (node.matches(".details-summary-input")) {
      const heading = document.createElement("strong");
      heading.textContent = (node as HTMLInputElement).value;
      parent.append(heading);
      if (!node.closest(".is-open")) skipped++;
      return;
    }
    if (node.matches(".tome-math")) {
      parent.append(node.getAttribute("data-latex") || "");
      return;
    }
    if (node.matches("label") && node.querySelector("input[type=checkbox]")) return;
    if (node.matches("input[type=checkbox]")) {
      parent.append((node as HTMLInputElement).checked ? "☑ " : "☐ ");
      return;
    }
    if (
      node.matches(
        "button,script,style,.is-mermaid-hidden,.code-block-toolbar,textarea,select,input,svg,.ProseMirror-trailingBreak,.block-handle,[hidden]",
      )
    )
      return;
    if (node instanceof HTMLImageElement) {
      if (!node.src.startsWith("data:image/") || !node.naturalWidth) {
        skipped++;
        return;
      }
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1800 / Math.max(node.naturalWidth, node.naturalHeight));
      canvas.width = Math.max(1, Math.round(node.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(node.naturalHeight * scale));
      const ctx = canvas.getContext("2d")!;
      const png = !node.src.startsWith("data:image/jpeg");
      if (!png || node.closest(".is-whiteboard")) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      try {
        ctx.drawImage(node, 0, 0, canvas.width, canvas.height);
        const img = document.createElement("img");
        img.alt = "文档插图";
        img.src = canvas.toDataURL(png ? "image/png" : "image/jpeg", 0.91);
        parent.append(img);
        images++;
      } catch {
        skipped++;
      }
      return;
    }
    if (node.matches(".mermaid-diagram")) {
      skipped++;
      parent.append("〔动态图表请在原文中查看〕");
      return;
    }
    if (node instanceof HTMLAnchorElement) {
      const href = node.getAttribute("href") || "";
      const safe = /^https?:\/\/[^\s"'<>]+$/i.test(href) ? href : "";
      const link = document.createElement("a");
      if (safe) {
        link.setAttribute("href", safe);
        link.setAttribute("rel", "noopener noreferrer");
      }
      node.childNodes.forEach((child) => append(child, link));
      if (link.childNodes.length) parent.append(link);
      return;
    }
    const target = tags.has(node.localName) ? document.createElement(node.localName) : parent;
    if (target !== parent) parent.append(target);
    node.childNodes.forEach((child) => append(child, target));
    if (node.matches("li")) {
      const check = node.querySelector<HTMLInputElement>(":scope > label input[type=checkbox]");
      if (check) {
        target.className = "task-item";
        (target.querySelector("p") ?? target).prepend(check.checked ? "☑ " : "☐ ");
      }
    }
  }
  root.childNodes.forEach((node) => append(node, out));
  if (!out.textContent?.trim() && !images) throw Error("当前没有可分享的正文。");
  if (!out.querySelector("h1")) {
    const heading = document.createElement("h1");
    heading.textContent = title;
    out.prepend(heading);
  }
  const headings = out.querySelectorAll("h2,h3");
  if (headings.length >= 2) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "目录";
    details.append(summary);
    headings.forEach((h, i) => {
      h.id = "h" + i;
      const link = document.createElement("a");
      link.setAttribute("href", "#" + h.id);
      link.textContent = h.textContent;
      details.append(link);
    });
    out.querySelector("h1")!.after(details);
  }
  return { title, body: out.innerHTML, images, skipped };
}
