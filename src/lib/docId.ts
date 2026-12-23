/**
 * Stable document id for a local page: `tome-` + first 32 hex chars of
 * sha256(spaceId + "\0" + NFC-normalized space-relative path).
 * Must match `zheye_core::sync::page_document_id`.
 */
export async function pageDocumentId(spaceId: string, path: string): Promise<string> {
  const normalized = path.normalize("NFC").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const bytes = new TextEncoder().encode(`${spaceId}\0${normalized}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `tome-${hex.slice(0, 32)}`;
}
