import { describe, expect, it } from "vitest";
import { draftKey, readDraft, removeDraft, writeDraft } from "./drafts";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

describe("page drafts", () => {
  it("round-trips a draft with encoded keys", () => {
    const storage = memoryStorage();
    const draft = { content: "# 标题\n\n正文", baseHash: "abc", savedAt: 123 };
    expect(writeDraft("sp 1", "目录/页 面.md", draft, storage)).toBe(true);
    expect(storage.data.has(draftKey("sp 1", "目录/页 面.md"))).toBe(true);
    expect(readDraft("sp 1", "目录/页 面.md", storage)).toEqual(draft);
    expect(readDraft("other", "目录/页 面.md", storage)).toBeNull();
    removeDraft("sp 1", "目录/页 面.md", storage);
    expect(readDraft("sp 1", "目录/页 面.md", storage)).toBeNull();
  });

  it("ignores corrupt drafts and survives unavailable storage", () => {
    const storage = memoryStorage();
    storage.setItem(draftKey("sp", "a.md"), "{not json");
    expect(readDraft("sp", "a.md", storage)).toBeNull();
    storage.setItem(draftKey("sp", "b.md"), JSON.stringify({ content: 42 }));
    expect(readDraft("sp", "b.md", storage)).toBeNull();
    expect(readDraft("sp", "c.md", null)).toBeNull();
    expect(writeDraft("sp", "c.md", { content: "", baseHash: "", savedAt: 0 }, null)).toBe(false);
    expect(() => removeDraft("sp", "c.md", null)).not.toThrow();
  });
});
