import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./ipc";
import type { AskHistoryTurn, AskSource } from "./types";

export interface CloudBank {
  bankId: string;
  name: string;
  canManage: boolean;
  owned?: boolean | null;
  shared: boolean | null;
  memoryCount: number;
}
export interface CloudDirectory {
  /** Identifies one Memory account and endpoint, without exposing the PAT or user ID. */
  accountKey: string;
  currentBankId: string | null;
  banks: CloudBank[];
  strict: boolean;
  libraryAsk: boolean;
  report: boolean;
}
export interface CloudScope {
  kind: "memory" | "library";
  bankIds: string[];
  accountKey: string;
  current?: boolean;
}
export interface CloudPassage {
  index: number;
  text: string | null;
  page: number | null;
  mediaType: string;
  startMs: number | null;
  endMs: number | null;
}
export interface CloudDocument {
  documentId: string;
  filename: string;
  mediaType: string;
  sizeBytes: number;
  updatedAt: string | null;
  status: string;
  passageCount: number;
}
export interface CloudLibrary {
  documents: CloudDocument[];
  total: number;
  summary: { ready: number; pending: number; failed: number; passages: number };
}
export interface CloudOriginal {
  title: string;
  path?: string;
  text: string;
  passages?: CloudPassage[];
}
export interface CloudPreview {
  token: string;
  filename: string;
  text: string;
  shared: boolean | null;
  targetName: string;
}
export interface CloudImport {
  documentIds: string[];
  operationIds: string[];
  unchangedDocumentIds: string[];
}

async function previewBackend() {
  if (!import.meta.env.DEV) throw new Error("请在折页桌面端使用长期记忆");
  return (await import("./cloudMemoryPreview")).previewMemory;
}

/** Each request is scoped again by the desktop. No bearer tokens enter the WebView. */
export const cloudMemory = {
  async directory(spaceId: string): Promise<CloudDirectory> {
    if (!isTauri()) return (await previewBackend()).directory(spaceId);
    return invoke("memory_directory", { spaceId });
  },
  async search(spaceId: string, scope: CloudScope, query: string): Promise<AskSource[]> {
    if (!isTauri()) return (await previewBackend()).search(spaceId, scope, query);
    return invoke("memory_search", { spaceId, scope, query });
  },
  async source(spaceId: string, source: AskSource): Promise<CloudOriginal> {
    const { accountKey, bankId, documentId, kind, passageIndex } = source;
    if (!accountKey || !kind || !documentId) throw new Error("这条记忆没有可核对的原文，请重新检索");
    if (!isTauri()) return (await previewBackend()).source(spaceId, source);
    return invoke("memory_source", { spaceId, accountKey, bankId, documentId, kind, passageIndex });
  },
  async library(spaceId: string, accountKey: string, bankId: string, offset = 0): Promise<CloudLibrary> {
    if (!isTauri()) return (await previewBackend()).library(spaceId, accountKey, bankId, offset);
    return invoke("memory_library", { spaceId, accountKey, bankId, offset });
  },
  async preview(spaceId: string, accountKey: string, targetBankId: string, path: string): Promise<CloudPreview> {
    if (!isTauri()) return (await previewBackend()).preview(spaceId, accountKey, targetBankId, path);
    return invoke("memory_preview", { spaceId, accountKey, targetBankId, path });
  },
  async confirm(spaceId: string, token: string): Promise<CloudImport> {
    if (!isTauri()) return (await previewBackend()).confirm(spaceId, token);
    return invoke("memory_confirm", { spaceId, token });
  },
  async askStart(requestId: string, spaceId: string, query: string, history: AskHistoryTurn[], scope: CloudScope, report?: string): Promise<void> {
    if (!isTauri()) return (await previewBackend()).askStart(requestId, spaceId, query, history, scope, report);
    return invoke("memory_ask_start", { requestId, spaceId, query, history, scope, report });
  },
};
