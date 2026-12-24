export const DRAFT_PREFIX = "zheye.draft.v1.";

export interface PageDraft {
  content: string;
  baseHash: string;
  savedAt: number;
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): DraftStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function draftKey(spaceId: string, path: string): string {
  return `${DRAFT_PREFIX}${encodeURIComponent(spaceId)}:${encodeURIComponent(path)}`;
}

export function readDraft(
  spaceId: string,
  path: string,
  storage: DraftStorage | null = defaultStorage(),
): PageDraft | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(draftKey(spaceId, path));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const draft = parsed as Partial<PageDraft>;
    if (typeof draft.content !== "string" || typeof draft.baseHash !== "string") return null;
    return {
      content: draft.content,
      baseHash: draft.baseHash,
      savedAt: typeof draft.savedAt === "number" && Number.isFinite(draft.savedAt)
        ? draft.savedAt
        : 0,
    };
  } catch {
    return null;
  }
}

export function writeDraft(
  spaceId: string,
  path: string,
  draft: PageDraft,
  storage: DraftStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(draftKey(spaceId, path), JSON.stringify(draft));
    return true;
  } catch {
    // Storage may be full or unavailable; saving still works without drafts.
    return false;
  }
}

export function removeDraft(
  spaceId: string,
  path: string,
  storage: DraftStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(draftKey(spaceId, path));
  } catch {
    // Ignore storage failures while cleaning up.
  }
}
