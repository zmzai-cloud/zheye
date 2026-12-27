import type { AiTurn } from "./app";
import { scopeError, SPACE_SCOPE } from "../lib/ask";
import type { AskScope } from "../lib/types";

export interface Conversation {
  id: string;
  title: string;
  updatedAt: number;
  turns: AiTurn[];
}

export interface ChatBook {
  activeId: string | null;
  chats: Conversation[];
  issue?: "unreadable" | "unsaved";
}

export const emptyBook: ChatBook = { activeId: null, chats: [] };

export function activeChat(book: ChatBook) {
  return book.chats.find((item) => item.id === book.activeId);
}

export function chatTitle(text: string) {
  return Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 60).join("");
}

function suggestedTitle(turns: AiTurn[]) {
  const first = turns.find((item) => item.role === "user");
  if (first?.scope?.compare) {
    return chatTitle("对比 · " + first.scope.paths.map((p) => p.split("/").pop()!.replace(/\.(?:md|markdown)$/i, "")).join("、"));
  }
  return chatTitle(first?.content ?? "") || "未命名对话";
}

export function checkpoint(book: ChatBook, turns: AiTurn[], makeId: () => string): ChatBook {
  const current = activeChat(book);
  const item: Conversation = {
    id: current?.id ?? makeId(),
    title: current?.title ?? suggestedTitle(turns),
    updatedAt: Date.now(),
    turns,
  };
  return { ...book, activeId: item.id, chats: [item, ...book.chats.filter((chat) => chat.id !== item.id)] };
}

export function resumedScope(book: ChatBook): AskScope {
  return activeChat(book)?.turns.at(-1)?.scope ?? SPACE_SCOPE;
}

function decodeTurns(value: unknown, restore: (turn: AiTurn) => AiTurn): AiTurn[] {
  if (!Array.isArray(value)) throw Error("Invalid conversation");
  return value.map((turn: AiTurn) => {
    if (!turn || !["user", "assistant"].includes(turn.role) || typeof turn.id !== "string" ||
        typeof turn.content !== "string" || (turn.historyScope != null && typeof turn.historyScope !== "string")) {
      throw Error("Invalid message");
    }
    const scope = turn.scope;
    if (scope && (!["space", "current", "selected"].includes(scope.kind) ||
        !Array.isArray(scope.paths) || !scope.paths.every((p) => typeof p === "string") ||
        typeof scope.compare !== "boolean" || scopeError(scope, true))) throw Error("Invalid scope");
    if (turn.sources != null) {
      if (!Array.isArray(turn.sources)) throw Error("Invalid sources");
      for (const source of turn.sources) {
        if (!source || typeof source.text !== "string" || typeof source.index !== "number" ||
            (source.title != null && typeof source.title !== "string") ||
            (source.path != null && typeof source.path !== "string")) throw Error("Invalid source");
        const paragraphs = source.paragraphs;
        if (paragraphs != null && (!Array.isArray(paragraphs) ||
            !paragraphs.every((p) => typeof p === "string"))) throw Error("Invalid paragraphs");
      }
    }
    return restore(turn);
  });
}

// Legacy arrays remain untouched until a user action writes the new envelope.
// A single setItem commits both the active pointer and the messages atomically.
export function loadBook(spaceId: string, restore: (turn: AiTurn) => AiTurn): ChatBook {
  try {
    const raw = localStorage.getItem("tome.ai." + spaceId);
    if (!raw) return emptyBook;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const turns = decodeTurns(parsed, restore);
      if (!turns.length) return emptyBook;
      const updatedAt = turns.at(-1)?.createdAt;
      const legacy = { id: "legacy", title: suggestedTitle(turns), turns,
        updatedAt: typeof updatedAt === "number" ? updatedAt : Date.now() };
      return { activeId: legacy.id, chats: [legacy] };
    }
    if (parsed.version !== 2 || !Array.isArray(parsed.chats)) throw Error("Unsupported history");
    const seen = new Set<string>();
    const chats = parsed.chats.map((item: Conversation) => {
      if (!item?.id || typeof item.id !== "string" || seen.has(item.id) ||
          typeof item.title !== "string" || !Number.isFinite(item.updatedAt)) throw Error("Invalid chat");
      seen.add(item.id);
      return { id: item.id, title: item.title, updatedAt: item.updatedAt, turns: decodeTurns(item.turns, restore) };
    });
    return { activeId: seen.has(parsed.activeId) ? parsed.activeId : null, chats };
  } catch {
    // Never replace a newer schema or damaged history with an empty list.
    return { ...emptyBook, issue: "unreadable" };
  }
}

export function saveBook(spaceId: string, book: ChatBook): ChatBook {
  if (book.issue === "unreadable") return book;
  const key = "tome.ai." + spaceId;
  const { activeId, chats } = book;
  try {
    if (chats.length) localStorage.setItem(key, JSON.stringify({ version: 2, activeId, chats }));
    else localStorage.removeItem(key);
    return { activeId, chats };
  } catch {
    return { activeId, chats, issue: "unsaved" };
  }
}
