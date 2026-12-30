import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { previewRelated, type PreviewNote } from "./related";

import type {
  AskHistoryTurn,
  AskScope,
  AskSource,
  AskStreamPayload,
  AiActionStreamPayload,
  AiModelConfig,
  AgentRequestPayload,
  AuthStatus,
  Backlink,
  Bookmark,
  CardInfo,
  CardReference,
  DbConfig,
  DbData,
  DbPropertyDef,
  DbRow,
  Bootstrap,
  DiffLine,
  HistoryEntry,
  HistorySnapshot,
  ImportedPage,
  ImportPick,
  IpcErrorPayload,
  LocalAiStatus,
  OrganizeSourceSnapshot,
  FavoritePage,
  PageContent,
  PageLinks,
  Prefs,
  ReplaceOutcome,
  ReplacePlan,
  SavedAsset,
  SearchHit,
  SpaceEntry,
  SpaceLayout,
  SpaceTheme,
  StyleConfig,
  StylePayload,
  TemplateInfo,
  SyncItem,
  SyncStatePayload,
  TrashEntry,
  SpaceRegistry,
  TreeNode,
  VaultChange,
  WriteResult,
} from "./types";
import { emptyWhiteboardScene, renderWhiteboardSvg } from "./whiteboard";
import { mockOrganizeParagraphs } from "./organize";
import { isAskPage, scopeError } from "./ask";
import type { WhiteboardData } from "./whiteboard";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function toPayload(error: unknown): IpcErrorPayload {
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.code === "string") {
      return {
        code: e.code,
        message: typeof e.message === "string" ? e.message : e.code,
        currentHash: typeof e.currentHash === "string" ? e.currentHash : undefined,
        conflictPath: typeof e.conflictPath === "string" ? e.conflictPath : undefined,
      };
    }
  }
  return { code: "UNKNOWN", message: String(error) };
}

export async function isIpcError(error: unknown, code?: string): Promise<IpcErrorPayload | null> {
  const payload = toPayload(error);
  if (code && payload.code !== code) return null;
  return payload;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauri()) return invoke<T>(cmd, args);
  return mockInvoke<T>(cmd, args ?? {});
}

export async function pickFolder(title: string): Promise<string | null> {
  if (!isTauri()) return "/mock/Notes";
  const result = await open({ directory: true, multiple: false, title });
  return typeof result === "string" ? result : null;
}

export async function pickImageFiles(): Promise<string[]> {
  if (!isTauri()) return [];
  const result = await open({
    title: "选择图片",
    multiple: true,
    filters: [
      {
        name: "Images",
        extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"],
      },
    ],
  });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Pick documents for import. Desktop returns paths (read in Rust); browser reads bytes. */
export async function pickImportFiles(): Promise<ImportPick[]> {
  if (isTauri()) {
    const result = await open({
      title: "导入为页面",
      multiple: true,
      filters: [
        {
          name: "支持的资料",
          extensions: ["md", "markdown", "txt", "pdf", "docx"],
        },
      ],
    });
    if (!result) return [];
    return (Array.isArray(result) ? result : [result]).map((path) => ({
      name: path.split(/[\\/]/).pop() ?? path,
      path,
    }));
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".md,.markdown,.txt,.pdf,.docx";
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.opacity = "0";
    document.body.appendChild(input);
    let settled = false;
    const finish = (sources: ImportPick[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(sources);
    };
    input.addEventListener("change", async () => {
      const files = Array.from(input.files ?? []);
      if (!files.length) {
        finish([]);
        return;
      }
      try {
        const sources: ImportPick[] = [];
        for (const file of files) {
          const buffer = await file.arrayBuffer();
          sources.push({ name: file.name, dataBase64: bytesToBase64(new Uint8Array(buffer)) });
        }
        finish(sources);
      } catch {
        finish([]);
      }
    });
    input.addEventListener("cancel", () => finish([]));
    input.click();
  });
}

export async function pickSavePath(
  defaultPath: string,
  kind: "markdown" | "html" | "docx" = "markdown",
): Promise<string | null> {
  if (!isTauri()) return `/mock/${defaultPath}`;
  const filters =
    kind === "html"
      ? [{ name: "HTML", extensions: ["html"] }]
      : kind === "docx"
        ? [{ name: "Word", extensions: ["docx"] }]
        : [{ name: "Markdown", extensions: ["md"] }];
  const result = await save({
    title: kind === "markdown" ? "导出 Markdown" : kind === "html" ? "导出 HTML" : "导出 DOCX",
    defaultPath,
    filters,
  });
  return typeof result === "string" ? result : null;
}

export interface FinderPdf {
  id: string;
  name: string;
}

export const finderPdf = {
  listen: (refresh: () => void) => listen("finder-pdf-changed", refresh),
  list: () => invoke<FinderPdf[]>("finder_pdf_list"),
  read: (id: string) => invoke<ArrayBuffer>("finder_pdf_read", { id }),
  close: (id: string) => invoke<void>("finder_pdf_close", { id }),
  importPage: (id: string, spaceId: string, parentRel: string | null) =>
    invoke<ImportedPage>("finder_pdf_import", { id, spaceId, parentRel }),
};

export const ipc = {
  bootstrap: () => call<Bootstrap>("bootstrap"),
  spacesList: () => call<SpaceRegistry>("spaces_list"),
  createGuideSpace: () => call<SpaceEntry>("create_guide_space"),
  spaceCreate: (folder: string, name?: string) =>
    call<SpaceEntry>("space_create", { folder, name: name ?? null }),
  spaceAddExisting: (folder: string, name?: string) =>
    call<SpaceEntry>("space_add_existing", { folder, name: name ?? null }),
  spaceRemove: (spaceId: string) => call<SpaceRegistry>("space_remove", { spaceId }),
  spaceSetActive: (spaceId: string) => call<SpaceRegistry>("space_set_active", { spaceId }),
  spaceUpdate: (
    spaceId: string,
    patch: { name?: string; icon?: string; color?: string },
  ) => call<SpaceRegistry>("space_update", { spaceId, ...patch }),
  spaceSetTheme: (spaceId: string, theme: SpaceTheme) =>
    call<SpaceRegistry>("space_set_theme", { spaceId, theme }),
  spaceSetLayout: (spaceId: string, layout: SpaceLayout) =>
    call<SpaceRegistry>("space_set_layout", { spaceId, layout }),
  spaceSetOrder: (spaceId: string, order: string[]) =>
    call<SpaceRegistry>("space_set_order", { spaceId, order }),
  prefsSet: (prefs: Prefs) => call<Prefs>("prefs_set", { prefs }),
  styleGet: () => call<StylePayload>("style_get"),
  templatesList: (spaceId: string) =>
    call<TemplateInfo[]>("templates_list", { spaceId }),
  templatesSave: (spaceId: string, name: string, content: string) =>
    call<TemplateInfo>("templates_save", { spaceId, name, content }),
  templatesDelete: (spaceId: string, name: string) =>
    call<void>("templates_delete", { spaceId, name }),
  templatesCreatePage: (
    spaceId: string,
    parentRel: string | null,
    template: string,
    title: string | null,
    date: string,
    time: string,
  ) =>
    call<PageContent>("templates_create_page", {
      spaceId,
      parentRel,
      template,
      title,
      date,
      time,
    }),
  vaultTodayNote: (spaceId: string, date: string, time: string) =>
    call<PageContent>("vault_today_note", { spaceId, date, time }),
  vaultTree: (spaceId: string) => call<TreeNode[]>("vault_tree", { spaceId }),
  vaultRead: (spaceId: string, path: string) => call<PageContent>("vault_read", { spaceId, path }),
  vaultWrite: (spaceId: string, path: string, content: string, expectedHash: string | null) =>
    call<WriteResult>("vault_write", { spaceId, path, content, expectedHash }),
  vaultCreatePage: (spaceId: string, parentRel: string | null, title?: string | null, initialContent?: string) =>
    call<PageContent>("vault_create_page", {
      spaceId,
      parentRel: parentRel ?? null,
      title: title ?? null,
      initialContent,
    }),
  vaultCreateFolder: (spaceId: string, parentRel: string | null, name: string) =>
    call<string>("vault_create_folder", { spaceId, parentRel: parentRel ?? null, name }),
  vaultRename: (spaceId: string, path: string, newName: string) =>
    call<string>("vault_rename", { spaceId, path, newName }),
  vaultMove: (spaceId: string, path: string, newParentRel: string | null) =>
    call<string>("vault_move", { spaceId, path, newParentRel }),
  vaultTrash: (spaceId: string, path: string) =>
    call<string>("vault_trash", { spaceId, path }),
  searchQuery: (spaceId: string, query: string, limit = 8) =>
    call<SearchHit[]>("search_query", { spaceId, query, limit }),
  searchInvalidate: (spaceId: string) => call<void>("search_invalidate", { spaceId }),
  searchReplacePreview: (spaceId: string, query: string, caseSensitive: boolean) =>
    call<ReplacePlan>("search_replace_preview", { spaceId, query, caseSensitive }),
  searchReplaceAll: (
    spaceId: string,
    query: string,
    replacement: string,
    caseSensitive: boolean,
    expectedHashes: Record<string, string>,
  ) =>
    call<ReplaceOutcome>("search_replace_all", {
      spaceId,
      query,
      replacement,
      caseSensitive,
      expectedHashes,
    }),
  vaultSaveAsset: (
    spaceId: string,
    pagePath: string,
    fileName: string,
    dataBase64: string,
  ) =>
    call<SavedAsset>("vault_save_asset", {
      spaceId,
      pagePath,
      fileName,
      dataBase64,
    }),
  vaultReadAsset: (spaceId: string, pagePath: string, src: string) =>
    call<string>("vault_read_asset", { spaceId, pagePath, src }),
  vaultImportImage: (spaceId: string, pagePath: string, sourcePath: string) =>
    call<SavedAsset>("vault_import_image", {
      spaceId,
      pagePath,
      sourcePath,
    }),
  vaultImportPath: (spaceId: string, parentRel: string | null, path: string) =>
    call<ImportedPage>("vault_import_path", {
      spaceId,
      parentRel: parentRel ?? null,
      path,
    }),
  vaultImportFileData: (
    spaceId: string,
    parentRel: string | null,
    fileName: string,
    dataBase64: string,
  ) =>
    call<ImportedPage>("vault_import_file_data", {
      spaceId,
      parentRel: parentRel ?? null,
      fileName,
      dataBase64,
    }),
  vaultImportLink: (spaceId: string, parentRel: string | null, url: string) =>
    call<ImportedPage>("vault_import_link", {
      spaceId,
      parentRel: parentRel ?? null,
      url,
    }),
  vaultReveal: (spaceId: string, path: string) =>
    call<void>("vault_reveal", { spaceId, path }),
  vaultExportPage: (spaceId: string, path: string, destination: string) =>
    call<void>("vault_export_page", { spaceId, path, destination }),
  vaultFollowTitle: (spaceId: string, path: string) =>
    call<string | null>("vault_follow_title", { spaceId, path }),
  authStatus: () => call<AuthStatus>("auth_status"),
  authLogin: () => call<AuthStatus>("auth_login"),
  authLogout: () => call<AuthStatus>("auth_logout"),
  localAiStatus: () => call<LocalAiStatus>("local_ai_status"),
  aiModelConfig: () => call<AiModelConfig>("ai_model_config"),
  aiListModels: (config: AiModelConfig, apiKey?: string) =>
    call<string[]>("ai_list_models", { config, apiKey }),
  aiTestModel: (config: AiModelConfig, apiKey?: string) =>
    call<void>("ai_test_model", { config, apiKey }),
  aiSaveModel: (config: AiModelConfig, apiKey?: string) =>
    call<AiModelConfig>("ai_save_model", { config, apiKey }),
  spaceBankId: (spaceId: string) => call<string | null>("space_bank_id", { spaceId }),
  syncPreview: (spaceId: string) => call<SyncItem[]>("sync_preview", { spaceId }),
  syncPoll: (spaceId: string) => call<SyncItem[]>("sync_poll", { spaceId }),
  syncRemove: (spaceId: string, item: SyncItem) => call<void>("sync_remove", { spaceId, item }),
  syncPage: (spaceId: string, item: SyncItem) => call<string>("sync_page", { spaceId, item }),
  askStart: (
    requestId: string,
    spaceId: string,
    query: string,
    history: AskHistoryTurn[],
    historyScope: string,
    scope: AskScope,
  ) => call<void>("ask_start", { requestId, spaceId, query, history, historyScope, scope }),
  askCancel: (requestId: string) => call<boolean>("ask_cancel", { requestId }),
  aiActionStart: (
    requestId: string,
    action: string,
    selection: string,
    context: string | null,
    instruction: string | null,
    targetLang: string | null,
  ) =>
    call<void>("ai_action_start", {
      requestId,
      action,
      selection,
      context,
      instruction,
      targetLang,
    }),
  aiActionCancel: (requestId: string) => call<boolean>("ai_action_cancel", { requestId }),
  aiOrganizeStart: (
    requestId: string,
    spaceId: string,
    paths: string[],
    instruction: string,
    mode: "doc" | "html",
    report?: { historyScope: string; pageIds: string[] },
  ) =>
    call<OrganizeSourceSnapshot[]>("ai_organize_start", {
      requestId,
      spaceId,
      paths,
      instruction,
      mode,
      report,
    }),
  aiOrganizeSourcePath: (spaceId: string, pageId: string) =>
    call<string | null>("ai_organize_source_path", { spaceId, pageId }),
  aiOrganizeCancel: (requestId: string) =>
    call<boolean>("ai_organize_cancel", { requestId }),
  agentRespond: (
    requestId: string,
    result: unknown,
    error: { code: number; message: string; data?: unknown } | null,
  ) => call<boolean>("agent_ipc_respond", { requestId, result, error }),
  syncState: () => call<SyncStatePayload>("sync_state"),
  historyList: (spaceId: string, path: string) =>
    call<HistoryEntry[]>("history_list", { spaceId, path }),
  historyRead: (spaceId: string, path: string, id: string) =>
    call<HistorySnapshot>("history_read", { spaceId, path, id }),
  historyRestore: (spaceId: string, path: string, id: string) =>
    call<PageContent>("history_restore", { spaceId, path, id }),
  historyDiff: (
    spaceId: string,
    path: string,
    fromId: string,
    toId: string | null = null,
  ) =>
    call<DiffLine[]>("history_diff", {
      spaceId,
      path,
      fromId,
      toId,
    }),
  trashList: (spaceId: string) => call<TrashEntry[]>("trash_list", { spaceId }),
  trashRestore: (spaceId: string, id: string) =>
    call<string>("trash_restore", { spaceId, id }),
  bookmarksList: (spaceId: string) => call<Bookmark[]>("bookmarks_list", { spaceId }),
  bookmarksSave: (spaceId: string, bookmarks: Bookmark[]) =>
    call<Bookmark[]>("bookmarks_save", { spaceId, bookmarks }),
  readonlyList: (spaceId: string) => call<string[]>("readonly_list", { spaceId }),
  readonlySet: (spaceId: string, path: string, readonly: boolean) =>
    call<string[]>("readonly_set", { spaceId, path, readonly }),
  vaultPageLinks: (spaceId: string, path: string) =>
    call<PageLinks>("vault_page_links", { spaceId, path }),
  vaultPageIds: (spaceId: string) =>
    call<Record<string, string>>("vault_page_ids", { spaceId }),
  cardsList: (spaceId: string) => call<CardInfo[]>("cards_list", { spaceId }),
  cardsInfo: (spaceId: string, path: string) =>
    call<CardInfo>("cards_info", { spaceId, path }),
  cardsReferences: (spaceId: string, path: string) =>
    call<CardReference[]>("cards_references", { spaceId, path }),
  cardsCopy: (targetSpaceId: string, sourceSpaceId: string, sourcePath: string) =>
    call<PageContent>("cards_copy", { targetSpaceId, sourceSpaceId, sourcePath }),
  databaseLoad: (spaceId: string, path: string) =>
    call<DbData>("database_load", { spaceId, path }),
  databaseCreate: (spaceId: string, parentRel: string | null, title: string | null) =>
    call<DbData>("database_create", { spaceId, parentRel, title }),
  databaseSaveConfig: (
    spaceId: string,
    path: string,
    config: DbConfig,
    expectedHash: string | null,
  ) => call<DbData>("database_save_config", { spaceId, path, config, expectedHash }),
  databaseCreateRow: (
    spaceId: string,
    path: string,
    properties: Record<string, unknown>,
  ) => call<DbData>("database_create_row", { spaceId, path, properties }),
  databaseUpdateRow: (
    spaceId: string,
    path: string,
    rowId: string,
    patch: Record<string, unknown>,
  ) => call<DbData>("database_update_row", { spaceId, path, rowId, patch }),
  databaseDeleteRow: (spaceId: string, path: string, rowId: string) =>
    call<DbData>("database_delete_row", { spaceId, path, rowId }),
  databaseCsvExport: (spaceId: string, path: string) =>
    call<string>("database_csv_export", { spaceId, path }),
  databaseCsvImport: (spaceId: string, path: string, csv: string) =>
    call<DbData>("database_csv_import", { spaceId, path, csv }),
  databaseNotionExport: (spaceId: string, path: string) =>
    call<string>("database_notion_export", { spaceId, path }),
  databaseNotionImport: (spaceId: string, path: string, jsonText: string) =>
    call<DbData>("database_notion_import", { spaceId, path, json: jsonText }),
  whiteboardCreate: (spaceId: string, pagePath: string, title: string | null) =>
    call<WhiteboardData>("whiteboard_create", { spaceId, pagePath, title }),
  whiteboardLoad: (spaceId: string, spacePath: string) =>
    call<WhiteboardData>("whiteboard_load", { spaceId, spacePath }),
  whiteboardSave: (spaceId: string, spacePath: string, scene: unknown) =>
    call<WhiteboardData>("whiteboard_save", { spaceId, spacePath, scene }),
  exportHtml: (destination: string, html: string) =>
    call<string>("export_html", { destination, html }),
  exportDocx: (destination: string, modelJson: string) =>
    call<string>("export_docx", { destination, modelJson }),
  printPage: () => call<boolean>("print_page"),
  pinsList: (spaceId: string) => call<string[]>("pins_list", { spaceId }),
  pinsSave: (spaceId: string, paths: string[]) =>
    call<string[]>("pins_save", { spaceId, paths }),
};

export async function onVaultChanged(
  handler: (payload: VaultChange) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<VaultChange>("vault://changed", (event) => handler(event.payload));
}

export async function onAskStream(
  handler: (payload: AskStreamPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<AskStreamPayload>("ask://stream", (event) => handler(event.payload));
}

export async function onAiActionStream(
  handler: (payload: AiActionStreamPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<AiActionStreamPayload>("ai://stream", (event) => handler(event.payload));
}

export async function onAiOrganizeStream(
  handler: (payload: AiActionStreamPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<AiActionStreamPayload>("ai-organize://stream", (event) =>
    handler(event.payload),
  );
}

export async function onSyncState(
  handler: (payload: SyncStatePayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<SyncStatePayload>("sync://state", (event) => handler(event.payload));
}

export async function onStyleChanged(
  handler: (payload: StylePayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<StylePayload>("style://changed", (event) => handler(event.payload));
}

export async function onAgentRequest(
  handler: (payload: AgentRequestPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return listen<AgentRequestPayload>("agent://request", (event) => handler(event.payload));
}

// ---------------------------------------------------------------------------
// Browser preview mock (used only by `pnpm dev` without Tauri).
// ---------------------------------------------------------------------------

interface MockState {
  space: SpaceEntry;
  pages: Map<string, { content: string; hash: string; pageId?: string }>;
  assets: Map<string, string>;
  prefs: Prefs;
  auth: AuthStatus;
  bankIds: Map<string, string>;
  askTimers: Map<string, number[]>;
  cancelledAsks: Set<string>;
  history: Map<string, HistorySnapshot[]>;
  historySeq: number;
  trash: TrashEntry[];
  trashPages: Map<string, { content: string; hash: string }>;
  bookmarks: Bookmark[];
  readonly: string[];
  pins: string[];
  templates: Map<string, string>;
  whiteboards: Map<string, WhiteboardData>;
}

const mockSynced = new Map<string, string>();
const mockProcessing = new Map<string, string>();
// Like the desktop configuration, this is shared by all spaces. Browser
// preview never retains or sends the entered API key.
let previewModels: AiModelConfig = {
  kind: "auto",
  accountModel: "",
  custom: { baseUrl: "", model: "", hasKey: false },
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", model: "", hasKey: false },
  lmstudio: { baseUrl: "http://127.0.0.1:1234/v1", model: "", hasKey: false },
};
let mock: MockState | null = null;
const mockSpaces = new Map<string, MockState>();
const mockEntries = () => Array.from(mockSpaces.values(), (s) => s.space);
const mockListeners: Array<(payload: VaultChange) => void> = [];
const mockAskListeners: Array<(payload: AskStreamPayload) => void> = [];
const mockAiActionListeners: Array<(payload: AiActionStreamPayload) => void> = [];
const mockAiActionTimers = new Map<string, number[]>();
const mockAiOrganizeListeners: Array<(payload: AiActionStreamPayload) => void> = [];
const mockAiOrganizeTimers = new Map<string, number[]>();
const mockStyleListeners: Array<(payload: StylePayload) => void> = [];
let mockStyle: StyleConfig | null = null;

function mockHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}

function ensureMock(): MockState {
  if (!mock) {
    // Match the desktop's first_run seed in an isolated, signed-out browser preview.
    const firstRun = import.meta.env.DEV && typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("first-run") === "1";
    mock = firstRun ? mockGuide() : makeMock();
    if (firstRun) {
      const files = import.meta.glob<string>("../../crates/zheye-core/src/hangzhou/*", {
        eager: true, query: "?raw", import: "default",
      });
      const sample = (file: string) => files["../../crates/zheye-core/src/hangzhou/" + file];
      for (const [path, file] of [["西湖的清晨.md", "morning.md"], ["湖畔半日路线.md", "route.md"], ["出行清单.md", "list.md"]]) {
        const content = sample(file);
        mock.pages.set(path, { content, hash: mockHash(content) });
      }
      mock.assets.set("assets/west-lake.svg", "data:image/svg+xml;base64," + bytesToBase64(new TextEncoder().encode(sample("west-lake.svg"))));
      const spaceId = mock.space.id;
      mock.prefs.guide = { spaceId, step: 1 };
      mock.prefs.recentPages = [{ spaceId, path: "西湖的清晨.md", title: "西湖的清晨", openedAtMs: Date.now() }];
      mock.auth = { loggedIn: false, modelSession: false, prefix: null, memoryBase: "" };
      mock.bankIds.clear();
      previewModels = { ...previewModels, kind: "account" };
    }
    mockSpaces.set(mock.space.id, mock);
  }
  return mock;
}

function mockGuide(): MockState {
  const sample = makeMock();
  sample.space = { ...sample.space, id: "guide_" + Date.now(), name: "杭州旅行示例", path: "/mock/杭州旅行示例" };
  sample.pages.clear();
  for (const [name, content] of [
    ["西湖的清晨", "# 西湖的清晨\n\n从断桥沿白堤出发。"],
    ["湖畔半日路线", "# 湖畔半日路线\n\n西湖、白堤、孤山。"],
    ["出行清单", "# 出行清单\n\n- [ ] 相机"],
  ]) sample.pages.set(name + ".md", { content, hash: mockHash(content) });
  return sample;
}

function makeMock(): MockState {
  const welcome = `# 欢迎来到折页\n\n这是一个**本地优先**的个人知识库。每一页都是本地的 Markdown 文件。\n\n- 按 \`⌘K\` 打开命令栏\n- 按 \`⌘N\` 新建页面\n- 在空段落输入 \`/\` 插入标题、列表、代码块、表格\n\n相关：[[从这里开始]] · 标签 #欢迎 #折页\n\n> 这一页可以删掉。\n`;
  const start = `# 从这里开始\n\n写下任何东西，折页 会把它保存成 \`.md\` 文件。\n`;
  const pages = new Map<string, { content: string; hash: string }>();
  pages.set("欢迎.md", { content: welcome, hash: mockHash(welcome) });
  const demoImage =
    '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="180"><rect width="360" height="180" rx="18" fill="#1f2023"/><rect x="278" y="0" width="34" height="92" fill="#d66a4a"/><text x="30" y="108" font-family="Georgia, serif" font-size="44" fill="#f5f1ea">折页</text></svg>';
  const assets = new Map<string, string>();
  assets.set(
    "assets/demo.svg",
    `data:image/svg+xml;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(demoImage)))}`,
  );
  pages.set(
    "从这里开始.md",
    {
      content: `${start}\n![折页](assets/demo.svg)\n`,
      hash: mockHash(`${start}\n![折页](assets/demo.svg)\n`),
    },
  );
  const now = Date.now();
  return {
    space: {
      id: "sp_mock",
      path: "/mock/Notes",
      name: "Personal",
      icon: null,
      color: null,
      createdAtMs: now,
    },
    pages,
    assets,
    auth: { loggedIn: true, modelSession: true, displayName: "青禾", prefix: "zmk_mock1234", memoryBase: "mock://memory" },
    bankIds: new Map([["sp_mock", "lec_mockbank01"]]),
    askTimers: new Map(),
    cancelledAsks: new Set(),
    history: new Map(),
    historySeq: 0,
    trash: [],
    trashPages: new Map(),
    bookmarks: [],
    readonly: [],
    pins: [],
    prefs: {
      version: 1,
      sidebarWidth: 230,
      pageWidth: "standard",
      sidebarCollapsed: false,
      recentPages: [],
      fontSize: 16,
      lineHeight: 1.62,
      sidebarDensity: "comfortable",
      paperPreset: "snow",
      assistantFontSize: 12.8,
      favorites: [] as FavoritePage[],
      shortcuts: {},
      language: "zh-CN",
      minimap: false,
    },
    templates: new Map([
      ["日记", "# {{title}}\n\n## 今日重点\n\n- {{date}} {{time}}\n"],
      ["会议记录", "# {{title}}\n\n## 参与人\n\n## 要点\n\n- \n"],
    ]),
    whiteboards: new Map(),
  };
}

function mockTree(pages: Map<string, { content: string }>): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, TreeNode>();
  const ensureFolder = (path: string): TreeNode[] => {
    if (!path) return root;
    const existing = folders.get(path);
    if (existing) return existing.children!;
    const parts = path.split("/");
    const name = parts[parts.length - 1];
    const parentPath = parts.slice(0, -1).join("/");
    const node: TreeNode = { name, path, kind: "folder", children: [] };
    folders.set(path, node);
    ensureFolder(parentPath).push(node);
    return node.children!;
  };
  for (const [path] of pages) {
    const i = path.lastIndexOf("/");
    const parent = i >= 0 ? path.slice(0, i) : "";
    const name = i >= 0 ? path.slice(i + 1) : path;
    if (name.startsWith(".")) {
      if (parent) ensureFolder(parent);
      continue;
    }
    ensureFolder(parent).push({ name, path, kind: "page" });
  }
  const sortNodes = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) if (n.children) sortNodes(n.children);
    return nodes;
  };
  return sortNodes(root);
}

function mockEmit(paths: string[]) {
  for (const fn of mockListeners) fn({ spaceId: ensureMock().space.id, paths });
}

function mockDirname(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

function mockJoin(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function mockDbFormatValue(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map((item) => mockDbFormatValue(item)).join(", ")}]`;
  const text = String(value);
  if (
    !text ||
    text !== text.trim() ||
    /[:#\[\]{}"'\n]/.test(text) ||
    /^(true|false|null)$/.test(text) ||
    /^-?\d+(\.\d+)?$/.test(text)
  ) {
    return JSON.stringify(text);
  }
  return text;
}

function mockParseFrontmatter(content: string): {
  lines: string[];
  map: Record<string, unknown>;
  body: string;
} {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { lines: [], map: {}, body: normalized };
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return { lines: [], map: {}, body: normalized };
  const block = normalized.slice(4, end);
  const after = normalized.slice(end + 4);
  const body = after.startsWith("\n") ? after.slice(1) : after;
  const lines = block ? block.split("\n") : [];
  const map: Record<string, unknown> = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    let raw = line.slice(colon + 1).trim();
    if (raw === "true") map[key] = true;
    else if (raw === "false") map[key] = false;
    else if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        map[key] = JSON.parse(raw);
      } catch {
        map[key] = raw.slice(1, -1);
      }
    } else if (raw.startsWith("'") && raw.endsWith("'")) {
      map[key] = raw.slice(1, -1).replace(/''/g, "'");
    } else if (raw.startsWith("[") && raw.endsWith("]")) {
      map[key] = raw
        .slice(1, -1)
        .split(",")
        .map((item) => item.trim().replace(/^["']|["']$/g, ""))
        .filter((item) => item !== "");
    } else if (/^-?\d+(\.\d+)?$/.test(raw)) {
      map[key] = Number(raw);
    } else {
      map[key] = raw;
    }
  }
  return { lines, map, body };
}

function mockSetFrontmatterFields(content: string, updates: Record<string, unknown>): string {
  const { lines, body } = mockParseFrontmatter(content);
  const next = lines.slice();
  for (const [key, value] of Object.entries(updates)) {
    const index = next.findIndex((line) => line.split(":")[0].trim() === key);
    if (value == null) {
      if (index >= 0) next.splice(index, 1);
    } else {
      const formatted = `${key}: ${mockDbFormatValue(value)}`;
      if (index >= 0) next[index] = formatted;
      else next.push(formatted);
    }
  }
  return next.length ? `---\n${next.join("\n")}\n---\n${body}` : body;
}

function mockDbParse(content: string): DbConfig {
  if (!/^---\n[\s\S]*?tome-type:\s*database[\s\S]*?\n---/.test(content)) {
    throw { code: "VALIDATION", message: "不是 .db.md 页面（缺少数据库类型声明）" };
  }
  const block = /<!-- tome:db\s*([\s\S]*?)-->/.exec(content);
  if (!block) throw { code: "VALIDATION", message: "缺少 数据库配置块" };
  try {
    return JSON.parse(block[1].trim()) as DbConfig;
  } catch {
    throw { code: "VALIDATION", message: "数据库元数据损坏" };
  }
}

function mockDbRender(content: string, config: DbConfig): string {
  const start = content.indexOf("<!-- tome:db");
  if (start < 0) throw { code: "VALIDATION", message: "缺少 数据库配置块" };
  const end = content.indexOf("-->", start);
  if (end < 0) throw { code: "VALIDATION", message: "数据库配置块未闭合" };
  return `${content.slice(0, start)}<!-- tome:db\n${JSON.stringify(config, null, 2)}\n-->${content.slice(end + 3)}`;
}

function mockDbTitle(content: string, path: string): string {
  const fm = mockParseFrontmatter(content).map;
  if (typeof fm.title === "string" && fm.title.trim()) return fm.title;
  const h1 = /^#\s+(.+)$/m.exec(mockParseFrontmatter(content).body)?.[1]?.trim();
  if (h1) return h1;
  return (path.split("/").pop() ?? path).replace(/\.db\.md$/i, "");
}

function mockDbRows(state: MockState, path: string, config: DbConfig): DbRow[] {
  const rowDir = String(config.rowDir ?? ".").trim();
  if (rowDir.includes("..")) {
    throw { code: "VALIDATION", message: "rowDir 不能逃出 Space" };
  }
  const baseDir = mockDirname(path);
  const effectiveDir =
    rowDir && rowDir !== "."
      ? rowDir.startsWith("/") || rowDir.startsWith("..")
        ? ""
        : mockJoin(baseDir, rowDir.replace(/\/+$/, ""))
      : baseDir;
  const rows: DbRow[] = [];
  for (const [candidate, page] of state.pages) {
    if (candidate === path || !candidate.toLowerCase().endsWith(".md")) continue;
    if (candidate.toLowerCase().endsWith(".db.md")) continue;
    if (mockDirname(candidate) !== effectiveDir) continue;
    const parsed = mockParseFrontmatter(page.content);
    const isRow =
      parsed.map["tome-row"] === true || parsed.map["tome-row"] === "true" || "tome-row-id" in parsed.map;
    if (!isRow) continue;
    const id =
      typeof parsed.map["tome-row-id"] === "string" && parsed.map["tome-row-id"]
        ? String(parsed.map["tome-row-id"])
        : `row_${mockHash(candidate)}`;
    const properties: Record<string, unknown> = {};
    for (const name of Object.keys(config.properties ?? {})) {
      if (name in parsed.map) properties[name] = parsed.map[name];
    }
    const titleName = Object.entries(config.properties ?? {}).find(([, def]) => def.type === "title")?.[0];
    if (titleName && !String(properties[titleName] ?? "").trim()) {
      properties[titleName] = /^#\s+(.+)$/m.exec(parsed.body)?.[1]?.trim() ?? "未命名";
    }
    rows.push({ id, path: candidate, inline: false, properties });
  }
  for (const inline of config.rows ?? []) {
    rows.push({
      id: inline.id,
      path: null,
      inline: true,
      properties: { ...inline.properties },
    });
  }
  // Mock rollups: resolve relation values against Space pages.
  for (const row of rows) {
    for (const [name, def] of Object.entries(config.properties ?? {})) {
      if (def.type !== "rollup") continue;
      const relation = String(def.relation ?? "");
      const property = String(def.property ?? "");
      const fn = String(def.function ?? "sum");
      const target = String(
        def.target ?? config.properties?.[relation]?.target ?? "",
      ).replace(/\/+$/, "");
      const raw = row.properties[relation];
      const values = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : [];
      const collected: unknown[] = [];
      for (const value of values) {
        const candidates = value.endsWith(".md")
          ? [value]
          : target.endsWith(".md")
            ? [target]
            : target
              ? [`${target}/${value}.md`]
              : value.includes("/")
                ? [`${value}.md`]
                : [];
        for (const candidate of candidates) {
          const page = state.pages.get(candidate);
          if (!page) continue;
          const map = mockParseFrontmatter(page.content).map;
          if (property in map) {
            collected.push(map[property]);
            break;
          }
        }
      }
      const numbers = collected.map((value) => Number(value)).filter((value) => Number.isFinite(value));
      let computed: unknown = null;
      if (fn === "count") computed = collected.length;
      else if (fn === "avg" || fn === "average") {
        computed = numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
      } else if (fn === "min") computed = numbers.length ? Math.min(...numbers) : null;
      else if (fn === "max") computed = numbers.length ? Math.max(...numbers) : null;
      else if (fn === "values" || fn === "list") computed = collected;
      else if (fn === "join" || fn === "concat") computed = collected.join(", ");
      else if (fn === "first") computed = collected[0] ?? null;
      else computed = numbers.length
        ? numbers.reduce((a, b) => a + b, 0)
        : collected.length
          ? collected.join(", ")
          : null;
      row.properties[name] = computed;
    }
  }
  return rows;
}

function mockDbLoad(state: MockState, path: string): DbData {
  const page = state.pages.get(path);
  if (!page) throw { code: "NOT_FOUND", message: path };
  const config = mockDbParse(page.content);
  const parsed = mockParseFrontmatter(page.content);
  let body = parsed.body;
  const start = body.indexOf("<!-- tome:db");
  if (start >= 0) {
    const end = body.indexOf("-->", start);
    if (end >= 0) body = `${body.slice(0, start)}${body.slice(end + 3)}`;
  }
  return {
    path,
    title: mockDbTitle(page.content, path),
    body: body.trim(),
    config,
    rows: mockDbRows(state, path, config),
  };
}

function mockDbCreateRow(state: MockState, dbPath: string, config: DbConfig, properties: Record<string, unknown>): string {
  const titleName = Object.entries(config.properties ?? {}).find(([, def]) => def.type === "title")?.[0];
  const title = String((titleName && properties[titleName]) || "未命名").trim() || "未命名";
  const rowDir = String(config.rowDir ?? ".").trim();
  const baseDir = mockDirname(dbPath);
  const dir = rowDir && rowDir !== "." ? mockJoin(baseDir, rowDir.replace(/\/+$/, "")) : baseDir;
  let name = `${title.replace(/[\\/:*?"<>|]/g, " ").trim() || "未命名"}.md`;
  let n = 2;
  while (state.pages.has(mockJoin(dir, name))) name = `${title} ${n++}.md`;
  const path = mockJoin(dir, name);
  const id = `row_${mockHash(`${path}:${Date.now()}`)}`;
  const updates: Record<string, unknown> = {
    "tome-row": true,
    "tome-row-id": id,
  };
  if (titleName) updates[titleName] = title;
  for (const [name, value] of Object.entries(properties)) {
    if (!(name in (config.properties ?? {}))) continue;
    if (["formula", "rollup"].includes(config.properties[name].type)) continue;
    if (value != null) updates[name] = value;
  }
  const content = mockSetFrontmatterFields(`# ${title}\n\n`, updates);
  state.pages.set(path, { content, hash: mockHash(content) });
  return path;
}

function mockCsvEscape(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function mockCsvValue(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map((item) => mockCsvValue(item)).join("; ");
  return String(value);
}

function mockParseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((item) => !(item.length === 1 && item[0].trim() === ""));
}

function mockParseImportValue(kind: string, raw: string): unknown {
  const text = raw.trim();
  if (!text) return null;
  if (kind === "number") {
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  }
  if (kind === "checkbox") return ["true", "1", "yes", "y", "是", "✓"].includes(text.toLowerCase());
  if (kind === "multi-select") {
    return text
      .split(/[,;|]/)
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return text;
}

function mockImportTitleFromInstruction(instruction: string, fallback: string): string {
  const quoted = /[「《"]([^」》"]+)[」》"]/.exec(instruction);
  if (quoted && quoted[1].trim()) return quoted[1].trim();
  return fallback;
}

function mockSanitizeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "");
  return cleaned.slice(0, 80) || "未命名";
}

function mockUniquePagePath(
  state: MockState,
  parent: string,
  title: string,
): string {
  let name = `${mockSanitizeFileName(title)}.md`;
  let n = 2;
  while (state.pages.has(parent ? `${parent}/${name}` : name)) {
    name = `${mockSanitizeFileName(title)} ${n++}.md`;
  }
  return parent ? `${parent}/${name}` : name;
}

function mockSourceFooter(label: string): string {
  return `\n\n---\n\n> 来源：${label} · 导入于 ${new Date().toLocaleString("zh-CN")}\n`;
}

function mockImportFileData(state: MockState, args: Record<string, unknown>): ImportedPage {
  const parent = (args.parentRel as string | null) ?? "";
  const rawName = String(args.fileName ?? "").trim();
  const dataBase64 = String(args.dataBase64 ?? "");
  const ext = (rawName.split(".").pop() ?? "").toLowerCase();
  if (!rawName) throw { code: "INVALID_NAME", message: "文件名不能为空" };
  if (!["md", "markdown", "txt", "pdf", "docx"].includes(ext)) {
    throw { code: "INVALID_NAME", message: `暂不支持 .${ext || "?"} 文件（支持 Markdown、TXT、PDF、DOCX）` };
  }
  if (dataBase64.length > 90 * 1024 * 1024) {
    throw { code: "VALIDATION", message: "文件过大（上限 64 MB）" };
  }
  const bytes = base64ToBytes(dataBase64);
  const text = new TextDecoder("utf-8").decode(bytes);
  const stem = rawName.replace(/\.[^.]+$/, "") || "导入资料";
  const title = mockSanitizeFileName(stem);
  const path = mockUniquePagePath(state, parent, title);
  const actualTitle = path.split("/").pop()!.replace(/\.md$/, "");
  const meta = [
    "zheye-source: file",
    `zheye-source-name: ${rawName}`,
    `zheye-source-file: .tome/imports/mock-${Date.now()}/${rawName}`,
    `zheye-imported-at: ${new Date().toISOString()}`,
  ];
  let body = "";
  let warning: string | null = null;
  if (ext === "md" || ext === "markdown") {
    const parsed = mockParseFrontmatter(text);
    const existing = parsed.lines.slice();
    for (const line of meta) {
      const key = line.split(":")[0].trim();
      if (!existing.some((item) => item.split(":")[0].trim() === key)) existing.push(line);
    }
    const originalBody = parsed.body.replace(/^\n+/, "").trimEnd();
    const withTitle = /^#\s+/m.test(originalBody) ? originalBody : `# ${actualTitle}\n\n${originalBody}`;
    body = `---\n${existing.join("\n")}\n---\n${withTitle}${mockSourceFooter("`" + rawName + "`")}`;
  } else if (ext === "txt") {
    body = `---\n${meta.join("\n")}\n---\n# ${actualTitle}\n\n${text.trim() || "（文件内容为空）"}${mockSourceFooter("`" + rawName + "`")}`;
  } else {
    warning = `未能自动提取正文：浏览器预览不解析 ${ext.toUpperCase()} 文件`;
    body = `---\n${meta.join("\n")}\n---\n# ${actualTitle}\n\n> ${warning}。原始文件已保留。${mockSourceFooter("`" + rawName + "`")}`;
  }
  const hash = mockHash(body);
  state.pages.set(path, { content: body, hash });
  mockEmit([path]);
  return { path, title: actualTitle, kind: "file", warning, originalPath: `.tome/imports/mock/${rawName}` };
}

function mockImportLink(state: MockState, args: Record<string, unknown>): ImportedPage {
  const parent = (args.parentRel as string | null) ?? "";
  const raw = String(args.url ?? "").trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw { code: "INVALID_NAME", message: "请输入有效的 http(s) 链接" };
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw { code: "INVALID_NAME", message: "请输入有效的 http(s) 链接" };
  }
  const host = url.hostname.replace(/^www\./, "");
  const tail = url.pathname.replace(/^\/+|\/+$/g, "").split("/").pop() ?? "";
  const title = tail ? `${host} · ${tail}`.slice(0, 60) : host;
  const path = mockUniquePagePath(state, parent, title);
  const actualTitle = path.split("/").pop()!.replace(/\.md$/, "");
  const normalized = url.toString();
  const body = `---\nzheye-source: link\nzheye-source-url: ${normalized}\nzheye-imported-at: ${new Date().toISOString()}\n---\n# ${actualTitle}\n\n> 来源链接：[${normalized}](${normalized})\n\n保存于折页，可继续补充要点或使用 AI 整理。${mockSourceFooter("<" + normalized + ">")}`;
  const hash = mockHash(body);
  state.pages.set(path, { content: body, hash });
  mockEmit([path]);
  return { path, title: actualTitle, kind: "link", warning: null, originalPath: null };
}

async function mockInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const state = mockSpaces.get(String(args.spaceId)) ?? ensureMock();
  const ok = <R>(value: R) => value as unknown as T;
  switch (cmd) {
    case "bootstrap":
      return ok<Bootstrap>({
        configDir: "~/.tome",
        registry: { version: 1, activeSpaceId: state.space.id, spaces: mockEntries() },
        prefs: state.prefs,
      });
    case "spaces_list":
      return ok<SpaceRegistry>({
        version: 1,
        activeSpaceId: state.space.id,
        spaces: mockEntries(),
      });
    case "prefs_set": {
      state.prefs = args.prefs as Prefs;
      return ok(state.prefs);
    }
    case "style_get":
      return ok<StylePayload>({ style: mockStyle, error: null });
    case "templates_list": {
      const list = Array.from(state.templates.entries())
        .map(([name, content]) => ({
          name,
          preview: content.slice(0, 320),
          bytes: content.length,
          modifiedMs: Date.now(),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return ok<TemplateInfo[]>(list);
    }
    case "templates_save": {
      const raw = String(args.name ?? "").trim().replace(/\.md$/i, "").trim();
      if (!raw || raw.includes("/") || raw.includes("\\") || raw === "..") {
        throw { code: "INVALID_NAME", message: "模板名称无效" };
      }
      const content = String(args.content ?? "");
      state.templates.set(raw, content);
      return ok<TemplateInfo>({
        name: raw,
        preview: content.slice(0, 320),
        bytes: content.length,
        modifiedMs: Date.now(),
      });
    }
    case "templates_delete": {
      state.templates.delete(String(args.name ?? ""));
      return ok(undefined);
    }
    case "templates_create_page": {
      const parent = (args.parentRel as string | null) ?? "";
      const templateName = String(args.template ?? "");
      const templateContent = state.templates.get(templateName);
      if (templateContent === undefined) {
        throw { code: "NOT_FOUND", message: templateName };
      }
      const title = (args.title as string | null) ?? "未命名";
      let name = `${title}.md`;
      let n = 2;
      while (state.pages.has(parent ? `${parent}/${name}` : name)) {
        name = `${title} ${n++}.md`;
      }
      const path = parent ? `${parent}/${name}` : name;
      const content = templateContent
        .replaceAll("{{title}}", title)
        .replaceAll("{{date}}", String(args.date ?? ""))
        .replaceAll("{{time}}", String(args.time ?? ""));
      const hash = mockHash(content);
      state.pages.set(path, { content, hash });
      mockEmit([path]);
      return ok<PageContent>({ path, content, hash, modifiedMs: Date.now() });
    }
    case "vault_today_note": {
      const date = String(args.date ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw { code: "INVALID_NAME", message: "日期格式应为 YYYY-MM-DD" };
      }
      const path = `日记/${date}.md`;
      const existing = state.pages.get(path);
      if (existing) {
        return ok<PageContent>({
          path,
          content: existing.content,
          hash: existing.hash,
          modifiedMs: Date.now(),
        });
      }
      const template =
        state.templates.get("日记") ?? state.templates.get("daily") ?? "# {{title}}\n\n";
      const content = template
        .replaceAll("{{title}}", date)
        .replaceAll("{{date}}", date)
        .replaceAll("{{time}}", String(args.time ?? ""));
      const hash = mockHash(content);
      state.pages.set(path, { content, hash });
      mockEmit([path]);
      return ok<PageContent>({ path, content, hash, modifiedMs: Date.now() });
    }
    case "vault_tree":
      return ok(mockTree(state.pages));
    case "vault_read": {
      const path = args.path as string;
      const page = state.pages.get(path);
      if (!page) throw { code: "NOT_FOUND", message: path };
      return ok<PageContent>({
        path,
        content: page.content,
        hash: page.hash,
        modifiedMs: Date.now(),
      });
    }
    case "vault_write": {
      const path = args.path as string;
      const content = args.content as string;
      const expected = (args.expectedHash as string | null) ?? null;
      const existing = state.pages.get(path);
      if (existing && existing.hash !== expected) {
        const conflictPath = path.replace(/\.md$/, " (冲突).md");
        state.pages.set(conflictPath, { content, hash: mockHash(content) });
        mockEmit([conflictPath]);
        throw {
          code: "CONFLICT",
          message: "conflict",
          currentHash: existing.hash,
          conflictPath,
        };
      }
      const hash = mockHash(content);
      if (existing && existing.content !== content) {
        const snapshots = state.history.get(path) ?? [];
        state.historySeq += 1;
        snapshots.unshift({
          id: `mock-${state.historySeq}`,
          path,
          savedAtMs: Date.now() - snapshots.length * 600_000,
          content: existing.content,
        });
        state.history.set(path, snapshots.slice(0, 100));
      }
      state.pages.set(path, { content, hash, pageId: existing?.pageId });
      mockEmit([path]);
      return ok<WriteResult>({ path, hash });
    }
    case "vault_create_page": {
      const parent = (args.parentRel as string | null) ?? "";
      const title = (args.title as string | null) ?? "未命名";
      let name = `${title}.md`;
      let n = 2;
      while (state.pages.has(parent ? `${parent}/${name}` : name)) {
        name = `${title} ${n++}.md`;
      }
      const path = parent ? `${parent}/${name}` : name;
      const content = typeof args.initialContent === "string" ? args.initialContent : `# ${title}\n\n`;
      const hash = mockHash(content);
      state.pages.set(path, { content, hash });
      mockEmit([path]);
      return ok<PageContent>({ path, content, hash, modifiedMs: Date.now() });
    }
    case "vault_create_folder": {
      const parent = (args.parentRel as string | null) ?? "";
      const name = args.name as string;
      const path = parent ? `${parent}/${name}` : name;
      state.pages.set(`${path}/.keep.md`, { content: "# ", hash: mockHash("# ") });
      mockEmit([path]);
      return ok(path);
    }
    case "vault_rename": {
      const path = args.path as string;
      const name = args.newName as string;
      const i = path.lastIndexOf("/");
      const next = (i >= 0 ? path.slice(0, i + 1) : "") + name;
      const page = state.pages.get(path);
      if (page) {
        state.pages.delete(path);
        state.pages.set(next, page);
        mockEmit([path, next]);
      }
      return ok(next);
    }
    case "vault_move": {
      const path = args.path as string;
      const parent = ((args.newParentRel as string | null) ?? "").trim();
      const base = path.split("/").pop() ?? path;
      const nextBase = parent ? `${parent}/${base}` : base;
      const currentParent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (parent === path || parent.startsWith(`${path}/`)) {
        throw { code: "INVALID_PATH", message: "不能把文件夹移动到自身内部" };
      }
      if (currentParent === parent) return ok(nextBase);
      const page = state.pages.get(path);
      if (page) {
        if (state.pages.has(nextBase)) {
          throw { code: "ALREADY_EXISTS", message: nextBase };
        }
        state.pages.delete(path);
        state.pages.set(nextBase, page);
        const history = state.history.get(path);
        if (history) {
          state.history.delete(path);
          state.history.set(nextBase, history);
        }
        mockEmit([path, nextBase]);
        return ok(nextBase);
      }
      const prefix = `${path}/`;
      const entries = Array.from(state.pages.keys()).filter((item) => item.startsWith(prefix));
      if (entries.length === 0) throw { code: "NOT_FOUND", message: path };
      const movedPaths: Array<[string, string]> = [];
      for (const oldPath of entries) {
        const newPath = `${nextBase}${oldPath.slice(path.length)}`;
        if (state.pages.has(newPath)) {
          throw { code: "ALREADY_EXISTS", message: newPath };
        }
        movedPaths.push([oldPath, newPath]);
      }
      for (const [oldPath, newPath] of movedPaths) {
        const data = state.pages.get(oldPath)!;
        state.pages.delete(oldPath);
        state.pages.set(newPath, data);
        const history = state.history.get(oldPath);
        if (history) {
          state.history.delete(oldPath);
          state.history.set(newPath, history);
        }
      }
      mockEmit([path, ...movedPaths.map(([, newPath]) => newPath)]);
      return ok(nextBase);
    }
    case "vault_trash": {
      const path = args.path as string;
      const page = state.pages.get(path);
      const id = `${Date.now()}-${path.replace(/[\\/]/g, "_")}`;
      state.trash.unshift({
        id,
        originalPath: path,
        deletedAtMs: Date.now(),
        isFolder: false,
      });
      if (page) state.trashPages.set(id, page);
      state.pages.delete(path);
      mockEmit([path]);
      return ok(`.tome/trash/${id}`);
    }
    case "vault_save_asset": {
      const pagePath = args.pagePath as string;
      const fileName = args.fileName as string;
      const dataBase64 = args.dataBase64 as string;
      const dir = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/")) : "";
      const ext = (fileName.split(".").pop() ?? "png").toLowerCase();
      const mime: Record<string, string> = {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
        svg: "image/svg+xml",
        bmp: "image/bmp",
        avif: "image/avif",
      };
      const dataUrl = `data:${mime[ext] ?? "application/octet-stream"};base64,${dataBase64}`;
      const stem = fileName.replace(/\.[^.]+$/, "");
      let candidate = fileName;
      let n = 2;
      const assetPath = (name: string) =>
        dir ? `${dir}/assets/${name}` : `assets/${name}`;
      while (state.assets.has(assetPath(candidate))) {
        candidate = `${stem} ${n}.${ext}`;
        n += 1;
      }
      state.assets.set(assetPath(candidate), dataUrl);
      return ok<SavedAsset>({ path: assetPath(candidate), src: `assets/${candidate}` });
    }
    case "vault_read_asset": {
      const pagePath = args.pagePath as string;
      const src = args.src as string;
      if (/^(https?:|data:)/.test(src)) return ok(src);
      const baseDir = pagePath.includes("/")
        ? pagePath.slice(0, pagePath.lastIndexOf("/"))
        : "";
      const parts = `${baseDir}/${src}`.split("/");
      const stack: string[] = [];
      for (const part of parts) {
        if (!part || part === ".") continue;
        if (part === "..") stack.pop();
        else stack.push(part);
      }
      const url = state.assets.get(stack.join("/"));
      if (!url) throw { code: "NOT_FOUND", message: src };
      return ok(url);
    }
    case "vault_reveal":
    case "vault_export_page":
      return ok(undefined);
    case "vault_follow_title": {
      const path = args.path as string;
      const page = state.pages.get(path);
      if (!page) return ok(null);
      const base = path.split("/").pop() ?? path;
      const stem = base.replace(/\.md$/, "");
      if (!stem.startsWith("未命名")) return ok(null);
      const match = page.content.match(/^#\s+(.+)$/m);
      if (!match) return ok(null);
      const title = match[1].replace(/[*_`~]/g, "").trim();
      if (!title || title === "未命名") return ok(null);
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
      let name = `${title}.md`;
      let n = 2;
      while (state.pages.has(`${dir}${name}`)) name = `${title} ${n++}.md`;
      const newPath = `${dir}${name}`;
      state.pages.delete(path);
      state.pages.set(newPath, page);
      mockEmit([path, newPath]);
      return ok(newPath);
    }
    case "vault_import_image":
      throw { code: "NOT_IMPLEMENTED", message: "browser preview cannot import local images" };
    case "vault_import_path":
      throw { code: "NOT_IMPLEMENTED", message: "浏览器预览请直接选择文件导入" };
    case "vault_import_file_data":
      return ok(mockImportFileData(state, args));
    case "vault_import_link":
      return ok(mockImportLink(state, args));
    case "search_query": {
      const q = String(args.query ?? "").toLowerCase();
      const hits: SearchHit[] = [];
      if (q) {
        for (const [path, page] of state.pages) {
          const title = page.content.match(/^#\s+(.+)$/m)?.[1] ?? path;
          const content = page.content.toLowerCase();
          if (title.toLowerCase().includes(q) || content.includes(q)) {
            const idx = content.indexOf(q);
            const snippet = idx >= 0 ? page.content.slice(Math.max(0, idx - 24), idx + 60).replace(/\n/g, " ") : title;
            hits.push({
              path,
              title,
              snippet,
              score: title.toLowerCase().includes(q) ? 60 : 20,
              matchKind: title.toLowerCase().includes(q) ? "title" : "content",
            });
          }
        }
      }
      return ok(hits.slice(0, Number(args.limit ?? 8)));
    }
    case "search_invalidate":
      return ok(undefined);
    case "search_replace_preview": {
      const query = args.query as string;
      const caseSensitive = args.caseSensitive !== false;
      if (!query) return ok({ matches: [], total: 0 });
      const needle = caseSensitive ? query : query.toLowerCase();
      const matches = [];
      let total = 0;
      for (const [path, page] of state.pages) {
        if ((path.split("/").pop() ?? "").startsWith(".")) continue;
        const hay = caseSensitive ? page.content : page.content.toLowerCase();
        const count = mockCountOccurrences(hay, needle);
        if (count === 0) continue;
        const first = hay.indexOf(needle);
        const start = Math.max(0, first - 22);
        const end = Math.min(page.content.length, first + 64);
        const snippet = page.content.slice(start, end).replace(/\s+/g, " ").trim();
        matches.push({
          path,
          title: (path.split("/").pop() ?? path).replace(/\.md$/i, ""),
          count,
          snippet: `${start > 0 ? "…" : ""}${snippet}${end < page.content.length ? "…" : ""}`,
          hash: page.hash,
        });
        total += count;
      }
      return ok({ matches, total });
    }
    case "search_replace_all": {
      const query = args.query as string;
      const replacement = args.replacement as string;
      const caseSensitive = args.caseSensitive !== false;
      if (!query) throw { code: "INVALID_NAME", message: "搜索内容不能为空" };
      const expected = args.expectedHashes as Record<string, string> | undefined;
      const outcome: ReplaceOutcome = {
        replacedFiles: 0,
        replacedCount: 0,
        files: [],
        conflicts: [],
      };
      const changed: string[] = [];
      for (const [path, page] of Array.from(state.pages.entries())) {
        if ((path.split("/").pop() ?? "").startsWith(".")) continue;
        const hay = caseSensitive ? page.content : page.content.toLowerCase();
        const needle = caseSensitive ? query : query.toLowerCase();
        const count = mockCountOccurrences(hay, needle);
        if (count === 0) continue;
        if (expected && expected[path] !== page.hash) {
          outcome.conflicts.push({
            path,
            expectedHash: expected[path] ?? "",
            actualHash: page.hash,
          });
          continue;
        }
        const next = caseSensitive
          ? page.content.split(query).join(replacement)
          : page.content.replace(new RegExp(mockEscapeRegExp(query), "gi"), () => replacement);
        state.pages.set(path, { content: next, hash: mockHash(next) });
        outcome.replacedFiles += 1;
        outcome.replacedCount += count;
        outcome.files.push(path);
        changed.push(path);
      }
      if (changed.length > 0) mockEmit(changed);
      return ok(outcome);
    }
    case "create_guide_space": {
      const sample = mockGuide();
      mockSpaces.set(sample.space.id, sample);
      return ok(sample.space);
    }
    case "space_set_active":
      state.auth = ensureMock().auth;
      state.prefs = ensureMock().prefs;
      mock = state;
      return ok({
        version: 1,
        activeSpaceId: state.space.id,
        spaces: mockEntries(),
      } satisfies SpaceRegistry);
    case "space_create":
    case "space_add_existing":
      return ok(state.space);
    case "space_remove":
      return ok({ version: 1, activeSpaceId: null, spaces: [] } satisfies SpaceRegistry);
    case "space_update":
      if (args.spaceId === state.space.id) {
        state.space = {
          ...state.space,
          ...(typeof args.name === "string" && args.name.trim()
            ? { name: args.name.trim() }
            : {}),
          ...(typeof args.icon === "string" ? { icon: args.icon } : {}),
          ...(typeof args.color === "string" ? { color: args.color } : {}),
        };
      }
      return ok({
        version: 1,
        activeSpaceId: state.space.id,
        spaces: mockEntries(),
      } satisfies SpaceRegistry);
    case "space_set_theme": {
      if (args.spaceId === state.space.id) {
        state.space = {
          ...state.space,
          theme: args.theme as SpaceTheme,
        };
      }
      return ok({
        version: 1,
        activeSpaceId: state.space.id,
        spaces: mockEntries(),
      } satisfies SpaceRegistry);
    }
    case "space_set_layout": {
      if (args.spaceId === state.space.id) {
        state.space = {
          ...state.space,
          layout: args.layout as SpaceLayout,
        };
      }
      return ok({
        version: 1,
        activeSpaceId: state.space.id,
        spaces: mockEntries(),
      } satisfies SpaceRegistry);
    }
    case "space_set_order": {
      if (args.spaceId === state.space.id) {
        state.space = {
          ...state.space,
          order: args.order as string[],
        };
      }
      return ok({
        version: 1,
        activeSpaceId: state.space.id,
        spaces: mockEntries(),
      } satisfies SpaceRegistry);
    }
    case "auth_status":
      return ok(state.auth);
    case "auth_login":
      state.auth = { ...state.auth, loggedIn: true, modelSession: true, displayName: "青禾" };
      return ok(state.auth);
    case "auth_logout":
      state.auth = { ...state.auth, loggedIn: false, modelSession: false, displayName: null };
      for (const timers of state.askTimers.values()) {
        for (const timer of timers) window.clearTimeout(timer);
      }
      state.askTimers.clear();
      return ok(state.auth);
    case "ai_model_config":
      return ok(previewModels);
    case "ai_save_model":
    case "ai_test_model":
    case "ai_list_models": {
      const config = args.config as AiModelConfig;
      const { kind } = config;
      const next = { ...previewModels, kind };
      if (kind === "account") {
        if (!state.auth.modelSession) throw new Error("请登录 ZMZAI 账号");
        next.accountModel = config.accountModel;
      } else if (kind !== "auto") {
        const profile = config[kind];
        const baseUrl = profile.baseUrl.trim().replace(/\/+$/, "");
        if (!/^https?:\/\//.test(baseUrl)) throw new Error("请填写完整的模型服务地址");
        const old = previewModels[kind];
        const hasKey = args.apiKey == null ? old.baseUrl === baseUrl && old.hasKey : Boolean(String(args.apiKey).trim());
        next[kind] = { baseUrl, model: profile.model.trim(), hasKey };
      }
      if (cmd === "ai_list_models") {
        return ok(kind === "account" ? ["preview-chat", "preview-reasoning"] : ["local-chat", "local-small"]);
      }
      if (cmd === "ai_test_model") return ok(undefined);
      previewModels = next;
      return ok(next);
    }
    case "local_ai_status": {
      const { kind, accountModel } = previewModels;
      if (kind !== "auto") {
        const available = kind !== "account" || Boolean(state.auth.modelSession && accountModel);
        return ok<LocalAiStatus>({
          kind, available,
          historyScope: kind === "account" ? kind + accountModel : JSON.stringify([kind, previewModels[kind]]),
          model: kind === "account" ? accountModel : previewModels[kind].model,
          provider: { account: "ZMZAI", custom: "自定义模型", ollama: "Ollama", lmstudio: "LM Studio" }[kind],
          reason: available ? null : "请登录 ZMZAI 或选择免登录模型",
        });
      }
      return ok<LocalAiStatus>({
        kind,
        historyScope: "preview-memory",
        available: false,
        provider: null,
        model: null,
        reason: "浏览器预览使用 mock 后端",
      });
    }
    case "space_bank_id": {
      const spaceId = args.spaceId as string;
      return ok(state.bankIds.get(spaceId) ?? null);
    }
    case "sync_preview":
    case "sync_poll": {
      const spaceId = args.spaceId as string;
      const plan: SyncItem[] = [];
      for (const [path, page] of state.pages) {
        const key = spaceId + "\0" + path;
        if (cmd === "sync_poll" && mockProcessing.has(key)) {
          mockSynced.set(key, mockProcessing.get(key)!);
          mockProcessing.delete(key);
        }
        plan.push({
          path, action: "upsert", revision: page.hash, failed: false, error: null,
          remote: mockSynced.has(key),
          state: mockProcessing.has(key) ? "processing" : mockSynced.get(key) === page.hash ? "synced" : "pending",
        });
      }
      return ok(plan);
    }
    case "sync_remove": {
      mockSynced.delete(args.spaceId + "\0" + (args.item as SyncItem).path);
      return ok(undefined);
    }
    case "sync_page": {
      const item = args.item as SyncItem;
      const spaceId = args.spaceId as string;
      mockProcessing.set(spaceId + "\0" + item.path, item.revision);
      let bankId = state.bankIds.get(spaceId);
      if (!bankId) {
        bankId = `lec_mock${Math.random().toString(36).slice(2, 10)}`;
        state.bankIds.set(spaceId, bankId);
      }
      return ok(bankId);
    }
    case "ask_start": {
      const requestId = args.requestId as string;
      const spaceId = args.spaceId as string;
      const query = String(args.query ?? "");
      const bankId = state.bankIds.get(spaceId) ?? "lec_mockbank01";
      state.cancelledAsks.delete(requestId);
      const scope = args.scope as AskScope;
      const direct = previewModels.kind !== "auto";
      const problem = scopeError(scope, direct);
      if (problem) throw new Error(problem);
      const targets = scope.kind === "space"
        ? state.pages.has("欢迎.md") ? ["欢迎.md"] : Array.from(state.pages.keys()).filter(isAskPage).slice(0, 1)
        : scope.paths;
      const sources: AskSource[] = await Promise.all(targets.map(async (path, i) => {
        const page = state.pages.get(path);
        if (!page) throw new Error("找不到选中的页面，请重新选择");
        const paragraphs = mockOrganizeParagraphs(mockParseFrontmatter(page.content).body);
        if (direct) page.pageId ??= crypto.randomUUID();
        return {
          index: i + 1, bankId: direct ? "local" : bankId, bankName: state.space.name,
          type: direct ? "page" : "world", score: 0.92, link: direct ? "/local/" + path : "/banks/" + bankId + "/memories",
          documentId: await mockPageDocId(spaceId, path),
          text: direct ? (paragraphs[0] || page.content).slice(0, 300) : "个人知识库。每一页都是本地的 Markdown 文件。",
          ...(direct ? { path, pageId: page.pageId, title: path.replace(/\.md$/i, ""), paragraphs } : {}),
        };
      }));
      const citations = sources.map((source) => {
        const marker = "[" + source.index + (source.paragraphs?.length ? ":1]" : "]");
        return (source.title ?? "") + " " + marker;
      });
      const answer = scope.compare
        ? "**逐页对照**\n\n" + citations.map((cite, i) => "- " + sources[i].text.slice(0, 60) + " " + cite).join("\n") +
          "\n\n**待核实**\n\n原文中未提及的内容需要进一步确认。"
        : scope.kind !== "space" ? "参考了 " + citations.join("、") + "。"
        : `根据这个空间的记忆，折页是一个本地优先的个人知识库，页面直接保存为 Markdown 文件 ${citations[0] ?? ""}。你问的是「${query}」。`;
      const emit = (event: string, data: Record<string, unknown>) => {
        if (state.cancelledAsks.has(requestId)) return;
        for (const handler of mockAskListeners) handler({ requestId, event, data });
      };
      const timers: number[] = [];
      timers.push(
        window.setTimeout(() => {
          emit("sources", {
            sources,
            totalHits: sources.length,
            query,
          });
          let cursor = 0;
          const interval = window.setInterval(() => {
            if (state.cancelledAsks.has(requestId)) {
              window.clearInterval(interval);
              return;
            }
            const chunk = answer.slice(cursor, cursor + 3);
            cursor += 3;
            if (chunk) emit("delta", { text: chunk });
            if (cursor >= answer.length) {
              window.clearInterval(interval);
              emit("done", { llmDisabled: false, totalHits: sources.length });
              state.askTimers.delete(requestId);
            }
          }, 35);
          timers.push(interval);
          state.askTimers.set(requestId, timers);
        }, 120),
      );
      state.askTimers.set(requestId, timers);
      return ok(undefined);
    }
    case "ask_cancel": {
      const requestId = args.requestId as string;
      state.cancelledAsks.add(requestId);
      for (const timer of state.askTimers.get(requestId) ?? []) window.clearTimeout(timer);
      state.askTimers.delete(requestId);
      return ok(true);
    }
    case "ai_action_start": {
      const requestId = String(args.requestId ?? "");
      const action = String(args.action ?? "");
      const selection = String(args.selection ?? "");
      const target =
        action === "rewrite"
          ? `改写结果：${selection}`
          : action === "continue"
            ? `续写结果：${selection}`
            : action === "translate"
              ? `[${String(args.targetLang ?? "English")}] ${selection}`
              : action === "summarize"
                ? `摘要：${selection}`
                : action === "expand"
                  ? `扩写：${selection}`
                  : `按「${String(args.instruction ?? "")}」处理：${selection}`;
      const emit = (event: string, data: Record<string, unknown>) => {
        for (const handler of mockAiActionListeners) handler({ requestId, event, data });
      };
      const mid = Math.ceil(target.length / 2);
      const timers = [
        window.setTimeout(() => emit("delta", { text: target.slice(0, mid) }), 30),
        window.setTimeout(() => emit("delta", { text: target.slice(mid) }), 65),
        window.setTimeout(() => {
          emit("done", { llmDisabled: false });
          mockAiActionTimers.delete(requestId);
        }, 100),
      ];
      mockAiActionTimers.set(requestId, timers);
      return ok(undefined);
    }
    case "ai_action_cancel": {
      const requestId = String(args.requestId ?? "");
      for (const timer of mockAiActionTimers.get(requestId) ?? []) window.clearTimeout(timer);
      mockAiActionTimers.delete(requestId);
      return ok(true);
    }
    case "ai_organize_start": {
      const requestId = String(args.requestId ?? "");
      const paths = Array.isArray(args.paths) ? args.paths.map(String) : [];
      const instruction = String(args.instruction ?? "").trim();
      const report = args.report as { historyScope: string; pageIds: string[] } | undefined;
      if (report) {
        const status = await mockInvoke<LocalAiStatus>("local_ai_status", {});
        if (!status.available || status.historyScope !== report.historyScope) {
          throw { code: "VALIDATION", message: "使用的模型已变更，请确认后重新生成" };
        }
        if (paths.length > 6 || paths.length !== report.pageIds.length ||
            new Set(report.pageIds).size !== paths.length ||
            paths.some((path, i) => !isAskPage(path) || !report.pageIds[i] || state.pages.get(path)?.pageId !== report.pageIds[i])) {
          throw { code: "VALIDATION", message: "报告来源已变更，请重新核对页面" };
        }
      }
      if (!paths.length) throw { code: "VALIDATION", message: "请先选择至少一篇页面" };
      if (!instruction) throw { code: "VALIDATION", message: "请先写一句想怎么整理" };
      const selected = paths.map((path) => {
        const page = state.pages.get(path);
        if (!page) throw { code: "NOT_FOUND", message: path };
        const title = /^#\s+(.+)$/m.exec(page.content.replace(/^---[\s\S]*?\n---\n/, ""))?.[1]?.replace(/[*_`~]/g, "").trim() ?? path.split("/").pop()!.replace(/\.md$/, "");
        page.pageId ??= crypto.randomUUID();
        const paragraphs = mockOrganizeParagraphs(mockParseFrontmatter(page.content).body);
        return { path, title, pageId: page.pageId, paragraphs };
      });
      const fallback = selected[0]?.title ? `${selected[0].title}：思路整理` : "整理结果";
      const title = `${mockImportTitleFromInstruction(instruction, fallback)}`.replace(/：思路整理$/, "");
      const lines = report ? [
        "# " + (/^专题报告主题：([^\n]+)/.exec(instruction)?.[1] || "专题报告"),
        "", "## 核心结论", "",
        ...selected.map((item, index) =>
          `- ${item.paragraphs[0] || item.title} [${index + 1}${item.paragraphs.length ? ":1" : ""}]`),
        "", "## 资料依据", "",
        ...selected.map((item, index) => `- ${item.title} [${index + 1}]`),
        "", "## 待核实事项", "", "请回到来源页核实结论。本报告由浏览器预览模拟生成。",
      ] : [
        `# ${title.includes("整理") ? title : title + "：整理"}`,
        "",
        `根据选中的 ${selected.length} 篇页面整理（${instruction}）：`,
        "",
        "## 核心内容",
        "",
        ...selected.slice(0, 4).map((item, index) =>
          `- ${item.title} 的要点归纳 [${index + 1}${item.paragraphs.length ? ":1" : ""}]`),
        "",
        "## 说明",
        "",
        "以上内容由浏览器预览模拟生成，用于验证流式预览、保存页面与导出 HTML。",
        "",
        "## 来源",
        "",
        ...selected.map((item, index) => `[${index + 1}] ${item.path}`),
        "",
      ];
      const output = lines.join("\n");
      const emit = (event: string, data: Record<string, unknown>) => {
        for (const handler of mockAiOrganizeListeners) handler({ requestId, event, data });
      };
      const cut1 = Math.ceil(output.length / 3);
      const cut2 = Math.ceil((output.length * 2) / 3);
      const timers = [
        window.setTimeout(() => emit("delta", { text: output.slice(0, cut1) }), 35),
        window.setTimeout(() => emit("delta", { text: output.slice(cut1, cut2) }), 80),
        window.setTimeout(() => emit("delta", { text: output.slice(cut2) }), 125),
        window.setTimeout(() => {
          emit("done", { llmDisabled: false });
          mockAiOrganizeTimers.delete(requestId);
        }, 170),
      ];
      mockAiOrganizeTimers.set(requestId, timers);
      return ok<OrganizeSourceSnapshot[]>(selected);
    }
    case "ai_organize_source_path": {
      for (const [path, page] of state.pages) {
        if (page.pageId === args.pageId) return ok(path);
      }
      return ok(null);
    }
    case "ai_organize_cancel": {
      const requestId = String(args.requestId ?? "");
      for (const timer of mockAiOrganizeTimers.get(requestId) ?? []) window.clearTimeout(timer);
      mockAiOrganizeTimers.delete(requestId);
      return ok(true);
    }
    case "sync_state":
      return ok<SyncStatePayload>({
        spaces: [{ spaceId: state.space.id, pending: 0, uploading: 0, processing: 0, failed: 0, synced: 2, lastError: null }],
        unauthorized: false,
      });
    case "history_list": {
      const path = args.path as string;
      const snapshots = state.history.get(path) ?? [];
      return ok<HistoryEntry[]>(
        snapshots.map((snapshot) => ({
          id: snapshot.id,
          savedAtMs: snapshot.savedAtMs,
          bytes: snapshot.content.length,
        })),
      );
    }
    case "history_read": {
      const path = args.path as string;
      const id = args.id as string;
      const snapshot = (state.history.get(path) ?? []).find((item) => item.id === id);
      if (!snapshot) throw { code: "NOT_FOUND", message: id };
      return ok<HistorySnapshot>(snapshot);
    }
    case "history_restore": {
      const path = args.path as string;
      const id = args.id as string;
      const snapshot = (state.history.get(path) ?? []).find((item) => item.id === id);
      if (!snapshot || !state.pages.has(path)) throw { code: "NOT_FOUND", message: id };
      const hash = mockHash(snapshot.content);
      state.pages.set(path, { content: snapshot.content, hash });
      mockEmit([path]);
      return ok<PageContent>({
        path,
        content: snapshot.content,
        hash,
        modifiedMs: Date.now(),
      });
    }
    case "history_diff": {
      const path = args.path as string;
      const fromId = args.fromId as string;
      const toId = typeof args.toId === "string" && args.toId ? args.toId : null;
      const snapshots = state.history.get(path) ?? [];
      const from = snapshots.find((item) => item.id === fromId);
      if (!from) throw { code: "NOT_FOUND", message: fromId };
      const toContent = toId
        ? (snapshots.find((item) => item.id === toId)?.content ?? "")
        : (state.pages.get(path)?.content ?? "");
      return ok<DiffLine[]>(mockDiffLines(from.content, toContent));
    }
    case "trash_list":
      return ok<TrashEntry[]>(state.trash);
    case "trash_restore": {
      const id = args.id as string;
      const index = state.trash.findIndex((entry) => entry.id === id);
      if (index < 0) throw { code: "NOT_FOUND", message: id };
      const [entry] = state.trash.splice(index, 1);
      let restored = entry.originalPath;
      if (state.pages.has(restored)) {
        const slash = restored.lastIndexOf("/");
        const dot = restored.lastIndexOf(".");
        restored =
          dot > slash
            ? `${restored.slice(0, dot)} 2${restored.slice(dot)}`
            : `${restored} 2`;
      }
      const saved = state.trashPages.get(id);
      state.trashPages.delete(id);
      const content =
        saved?.content ??
        `# ${entry.originalPath.split("/").pop()?.replace(/\.md$/, "") ?? "页面"}\n\n`;
      state.pages.set(restored, {
        content,
        hash: saved?.hash ?? mockHash(content),
      });
      mockEmit([restored]);
      return ok(restored);
    }
    case "bookmarks_list":
      return ok<Bookmark[]>(state.bookmarks);
    case "bookmarks_save": {
      const list = args.bookmarks as Bookmark[];
      state.bookmarks = list
        .filter((bookmark) => bookmark.path.trim() && bookmark.snippet.trim())
        .slice(0, 500);
      return ok<Bookmark[]>(state.bookmarks);
    }
    case "readonly_list":
      return ok<string[]>(state.readonly);
    case "readonly_set": {
      const path = args.path as string;
      const readonly = Boolean(args.readonly);
      state.readonly = state.readonly.filter((item) => item !== path);
      if (readonly) state.readonly.push(path);
      state.readonly.sort();
      return ok<string[]>(state.readonly);
    }
    case "vault_page_ids": {
      const spaceId = args.spaceId as string;
      const entries = await Promise.all(
        Array.from(state.pages.keys())
          .filter((path) => !(path.split("/").pop() ?? "").startsWith("."))
          .map(async (path) => [path, await mockPageDocId(spaceId, path)] as const),
      );
      return ok(Object.fromEntries(entries));
    }
    case "cards_list": {
      const cards: CardInfo[] = [];
      for (const [path, page] of state.pages) {
        if (!/^卡片\/.+\.md$/i.test(path) || path.split("/").some((seg) => seg.startsWith("."))) continue;
        cards.push(mockCardInfo(path, page.content));
      }
      cards.sort((a, b) => a.path.localeCompare(b.path));
      return ok<CardInfo[]>(cards);
    }
    case "cards_info": {
      const path = String(args.path ?? "");
      if (!/^卡片\/.+\.md$/i.test(path) || path.split("/").some((seg) => seg.startsWith("."))) {
        throw { code: "INVALID_PATH", message: `不是卡片路径：${path}` };
      }
      const page = state.pages.get(path);
      if (!page) throw { code: "NOT_FOUND", message: path };
      return ok<CardInfo>(mockCardInfo(path, page.content));
    }
    case "cards_references": {
      const path = String(args.path ?? "");
      const page = state.pages.get(path);
      if (!page) throw { code: "NOT_FOUND", message: path };
      const info = mockCardInfo(path, page.content);
      const stem = (path.split("/").pop() ?? path).replace(/\.md$/i, "");
      const refs: CardReference[] = [];
      for (const [other, otherPage] of state.pages) {
        if (other === path || !other.toLowerCase().endsWith(".md")) continue;
        if (other.split("/").some((seg) => seg.startsWith("."))) continue;
        const text = otherPage.content.replace(/```[\s\S]*?```/g, "");
        let count = text.split(`](${path}`).length - 1;
        for (const name of [info.title, stem]) {
          const matches = text.match(
            new RegExp(`\\[\\[${mockEscapeRegExp(name)}(?:\\]|\\||#)`, "g"),
          );
          count += matches?.length ?? 0;
        }
        if (count > 0) {
          refs.push({
            path: other,
            title: mockCardInfo(other, otherPage.content).title,
            count,
          });
        }
      }
      refs.sort((a, b) => a.path.localeCompare(b.path));
      return ok<CardReference[]>(refs);
    }
    case "cards_copy": {
      const sourcePath = String(args.sourcePath ?? "");
      if (!/^卡片\/.+\.md$/i.test(sourcePath) || sourcePath.split("/").some((seg) => seg.startsWith("."))) {
        throw { code: "INVALID_PATH", message: "只能复制 卡片/ 下的卡片" };
      }
      const source = state.pages.get(sourcePath);
      if (!source) throw { code: "NOT_FOUND", message: sourcePath };
      const title = mockCardInfo(sourcePath, source.content).title;
      let name = `${title}.md`;
      let n = 2;
      while (state.pages.has(`卡片/${name}`)) name = `${title} ${n++}.md`;
      const path = `卡片/${name}`;
      state.pages.set(path, { content: source.content, hash: source.hash });
      mockEmit([path]);
      return ok<PageContent>({
        path,
        content: source.content,
        hash: source.hash,
        modifiedMs: Date.now(),
      });
    }
    case "database_load": {
      const path = String(args.path ?? "");
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "database_create": {
      const parentRel = typeof args.parentRel === "string" ? args.parentRel.trim().replace(/^\/+|\/+$/g, "") : "";
      const baseTitle = String(args.title ?? "").trim() || "未命名数据库";
      const safe = baseTitle.replace(/[\\/:*?"<>|]/g, " ").trim() || "未命名数据库";
      let name = `${safe}.db.md`;
      let n = 2;
      while (state.pages.has(mockJoin(parentRel, name))) name = `${safe} ${n++}.db.md`;
      const path = mockJoin(parentRel, name);
      const config: DbConfig = {
        version: 1,
        rowDir: ".",
        properties: { 名称: { type: "title" } },
        views: [{ id: "v_table", name: "表格", type: "table", sorts: [], filters: [], groups: [] }],
      };
      const content = `---\ntome-type: database\ntitle: ${mockDbFormatValue(baseTitle)}\n---\n\n<!-- tome:db\n${JSON.stringify(config, null, 2)}\n-->\n\n`;
      state.pages.set(path, { content, hash: mockHash(content) });
      mockEmit([path]);
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "database_save_config": {
      const path = String(args.path ?? "");
      const page = state.pages.get(path);
      if (!page) throw { code: "NOT_FOUND", message: path };
      const config = args.config as DbConfig;
      const expected = typeof args.expectedHash === "string" ? args.expectedHash : null;
      if (expected && expected !== page.hash) {
        throw { code: "CONFLICT", message: "数据库已在外部修改", currentHash: page.hash };
      }
      mockDbParse(page.content);
      const next = mockDbRender(page.content, config);
      state.pages.set(path, { content: next, hash: mockHash(next) });
      mockEmit([path]);
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "database_create_row": {
      const path = String(args.path ?? "");
      const data = mockDbLoad(state, path);
      const properties = (args.properties ?? {}) as Record<string, unknown>;
      const rowPath = mockDbCreateRow(state, path, data.config, properties);
      mockEmit([rowPath]);
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "database_update_row": {
      const path = String(args.path ?? "");
      const rowId = String(args.rowId ?? "");
      const patch = (args.patch ?? {}) as Record<string, unknown>;
      const data = mockDbLoad(state, path);
      const row = data.rows.find((item) => item.id === rowId);
      if (!row) throw { code: "NOT_FOUND", message: rowId };
      if (row.inline) {
        const config = data.config;
        const target = (config.rows ?? []).find((item) => item.id === rowId);
        if (target) Object.assign(target.properties, patch);
        const page = state.pages.get(path)!;
        const next = mockDbRender(page.content, config);
        state.pages.set(path, { content: next, hash: mockHash(next) });
      } else if (row.path) {
        const page = state.pages.get(row.path);
        if (!page) throw { code: "NOT_FOUND", message: row.path };
        const titleName = Object.entries(data.config.properties).find(([, def]) => def.type === "title")?.[0];
        const updates: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(patch)) {
          if (!(key in data.config.properties)) continue;
          if (["formula", "rollup"].includes(data.config.properties[key].type)) continue;
          updates[key] = value;
        }
        let next = mockSetFrontmatterFields(page.content, updates);
        if (titleName && typeof updates[titleName] === "string" && String(updates[titleName]).trim()) {
          const title = String(updates[titleName]).trim();
          const parsed = mockParseFrontmatter(next);
          const body = /^#\s+.+$/m.test(parsed.body)
            ? parsed.body.replace(/^#\s+.+$/m, `# ${title}`)
            : `# ${title}\n\n${parsed.body}`;
          next = parsed.lines.length ? `---\n${parsed.lines.join("\n")}\n---\n${body}` : body;
        }
        state.pages.set(row.path, { content: next, hash: mockHash(next) });
      }
      mockEmit([path]);
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "database_delete_row": {
      const path = String(args.path ?? "");
      const rowId = String(args.rowId ?? "");
      const data = mockDbLoad(state, path);
      const row = data.rows.find((item) => item.id === rowId);
      if (!row) throw { code: "NOT_FOUND", message: rowId };
      if (row.inline) {
        data.config.rows = (data.config.rows ?? []).filter((item) => item.id !== rowId);
        const page = state.pages.get(path)!;
        const next = mockDbRender(page.content, data.config);
        state.pages.set(path, { content: next, hash: mockHash(next) });
        mockEmit([path]);
      } else if (row.path) {
        state.pages.delete(row.path);
        mockEmit([row.path]);
      }
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "database_csv_export": {
      const data = mockDbLoad(state, String(args.path ?? ""));
      const columns = Object.keys(data.config.properties);
      const lines = [columns.map((name) => mockCsvEscape(name)).join(",")];
      for (const row of data.rows) {
        lines.push(
          columns
            .map((name) => mockCsvEscape(mockCsvValue(row.properties[name])))
            .join(","),
        );
      }
      return ok(lines.join("\n"));
    }
    case "database_csv_import": {
      const path = String(args.path ?? "");
      const data = mockDbLoad(state, path);
      const page = state.pages.get(path)!;
      const config = data.config;
      const parsed = mockParseCsv(String(args.csv ?? ""));
      if (parsed.length === 0) throw { code: "VALIDATION", message: "CSV 为空" };
      const header = parsed[0];
      const columns: Array<{ name: string; type: string }> = [];
      for (let i = 0; i < header.length; i += 1) {
        const name = header[i].trim();
        if (!name) throw { code: "VALIDATION", message: "CSV 表头存在空列" };
        if (config.properties[name]) {
          columns.push({ name, type: config.properties[name].type });
        } else {
          const hasTitle = Object.values(config.properties).some((def) => def.type === "title");
          const type = i === 0 && !hasTitle ? "title" : "text";
          config.properties[name] = { type: type as DbPropertyDef["type"] };
          columns.push({ name, type });
        }
      }
      let next = mockDbRender(page.content, config);
      state.pages.set(path, { content: next, hash: mockHash(next) });
      for (const row of parsed.slice(1)) {
        const props: Record<string, unknown> = {};
        columns.forEach((col, index) => {
          if (["formula", "rollup"].includes(col.type)) return;
          const value = mockParseImportValue(col.type, row[index] ?? "");
          if (value != null) props[col.name] = value;
        });
        if (Object.keys(props).length === 0) continue;
        const rowPath = mockDbCreateRow(state, path, config, props);
        mockEmit([rowPath]);
      }
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "database_notion_export": {
      const data = mockDbLoad(state, String(args.path ?? ""));
      const properties: Record<string, unknown> = {};
      const results: unknown[] = [];
      for (const [name, def] of Object.entries(data.config.properties)) {
        switch (def.type) {
          case "title": properties[name] = { title: {} }; break;
          case "text": properties[name] = { rich_text: {} }; break;
          case "number": properties[name] = { number: { format: "number" } }; break;
          case "select": properties[name] = { select: { options: (def.options ?? []).map((option) => ({ name: option })) } }; break;
          case "multi-select": properties[name] = { multi_select: { options: (def.options ?? []).map((option) => ({ name: option })) } }; break;
          case "date": properties[name] = { date: {} }; break;
          case "checkbox": properties[name] = { checkbox: {} }; break;
          case "url": properties[name] = { url: {} }; break;
          case "relation": properties[name] = { relation: { database_id: def.target ?? "" } }; break;
          case "formula": properties[name] = { formula: { expression: def.expression ?? "" } }; break;
          case "rollup": properties[name] = { rollup: {} }; break;
          default: properties[name] = { rich_text: {} };
        }
      }
      for (const row of data.rows) {
        const rowProps: Record<string, unknown> = {};
        for (const [name, def] of Object.entries(data.config.properties)) {
          const value = row.properties[name];
          switch (def.type) {
            case "title": rowProps[name] = { title: [{ plain_text: mockCsvValue(value) }] }; break;
            case "text": rowProps[name] = { rich_text: [{ plain_text: mockCsvValue(value) }] }; break;
            case "number": rowProps[name] = { number: value ?? null }; break;
            case "select": rowProps[name] = { select: value ? { name: String(value) } : null }; break;
            case "multi-select": rowProps[name] = { multi_select: (Array.isArray(value) ? value : []).map((item) => ({ name: String(item) })) }; break;
            case "date": rowProps[name] = { date: value ? { start: String(value) } : null }; break;
            case "checkbox": rowProps[name] = { checkbox: Boolean(value) }; break;
            case "url": rowProps[name] = { url: value ? String(value) : null }; break;
            case "relation": rowProps[name] = { relation: (Array.isArray(value) ? value : value ? [value] : []).map((item) => ({ id: String(item) })) }; break;
            default: rowProps[name] = { number: typeof value === "number" ? value : null };
          }
        }
        results.push({ object: "page", id: row.id, properties: rowProps });
      }
      return ok(
        JSON.stringify(
          {
            object: "database",
            format: "tome-notion-export",
            version: 1,
            title: [{ plain_text: data.title }],
            properties,
            results,
          },
          null,
          2,
        ),
      );
    }
    case "database_notion_import": {
      const path = String(args.path ?? "");
      const data = mockDbLoad(state, path);
      const page = state.pages.get(path)!;
      let json: any;
      try {
        json = JSON.parse(String(args.json ?? ""));
      } catch {
        throw { code: "VALIDATION", message: "Notion 导出 JSON 无法解析" };
      }
      const config = data.config;
      if (json && typeof json === "object" && json.properties && typeof json.properties === "object") {
        const nextProps: Record<string, DbPropertyDef> = {};
        for (const [name, def] of Object.entries(json.properties as Record<string, any>)) {
          if (def?.title) nextProps[name] = { type: "title" };
          else if (def?.rich_text) nextProps[name] = { type: "text" };
          else if (def?.number) nextProps[name] = { type: "number" };
          else if (def?.select) nextProps[name] = { type: "select", options: (def.select.options ?? []).map((o: any) => String(o.name ?? o)) };
          else if (def?.multi_select) nextProps[name] = { type: "multi-select", options: (def.multi_select.options ?? []).map((o: any) => String(o.name ?? o)) };
          else if (def?.date) nextProps[name] = { type: "date" };
          else if (def?.checkbox) nextProps[name] = { type: "checkbox" };
          else if (def?.url) nextProps[name] = { type: "url" };
          else if (def?.relation) nextProps[name] = { type: "relation", target: String(def.relation.database_id ?? "") };
          else if (def?.rollup) nextProps[name] = { type: "rollup" };
          else if (def?.formula) nextProps[name] = def.formula.expression ? { type: "formula", expression: String(def.formula.expression) } : { type: "text" };
          else nextProps[name] = { type: "text" };
        }
        if (Object.keys(nextProps).length > 0) {
          if (!Object.values(nextProps).some((def) => def.type === "title")) nextProps["名称"] = { type: "title" };
          config.properties = nextProps;
        }
      }
      const saved = mockDbRender(page.content, config);
      state.pages.set(path, { content: saved, hash: mockHash(saved) });
      const textOf = (value: any): string =>
        typeof value === "string"
          ? value
          : Array.isArray(value)
            ? value.map((item) => String(item.plain_text ?? item.text?.content ?? "")).join("")
            : "";
      for (const result of Array.isArray(json?.results) ? json.results : []) {
        const props: Record<string, unknown> = {};
        for (const [name, def] of Object.entries(config.properties)) {
          const value = result?.properties?.[name];
          if (!value) continue;
          let extracted: unknown = null;
          if (def.type === "title") extracted = textOf(value.title);
          else if (def.type === "text") extracted = textOf(value.rich_text);
          else if (def.type === "number") extracted = value.number;
          else if (def.type === "select") extracted = value.select?.name ?? null;
          else if (def.type === "multi-select") extracted = (value.multi_select ?? []).map((item: any) => String(item.name ?? ""));
          else if (def.type === "date") extracted = value.date?.start ?? null;
          else if (def.type === "checkbox") extracted = value.checkbox;
          else if (def.type === "url") extracted = value.url;
          else if (def.type === "relation") extracted = (value.relation ?? []).map((item: any) => String(item.id ?? ""));
          if (extracted != null && extracted !== "" && !["formula", "rollup"].includes(def.type)) props[name] = extracted;
        }
        if (Object.keys(props).length > 0) {
          const rowPath = mockDbCreateRow(state, path, config, props);
          mockEmit([rowPath]);
        }
      }
      return ok<DbData>(mockDbLoad(state, path));
    }
    case "whiteboard_create": {
      const pagePath = String(args.pagePath ?? "");
      const title = String(args.title ?? "").trim() || "白板";
      const safe = title.replace(/[\\/:*?"<>|]/g, " ").trim() || "白板";
      const parent = mockDirname(pagePath);
      const assetsDir = mockJoin(parent, "assets");
      let name = `${safe}.excalidraw.svg`;
      let n = 2;
      while (state.whiteboards.has(mockJoin(assetsDir, name))) name = `${safe} ${n++}.excalidraw.svg`;
      const spacePath = mockJoin(assetsDir, name);
      const scene = emptyWhiteboardScene();
      const svg = renderWhiteboardSvg(scene);
      const dataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
      state.assets.set(spacePath, dataUrl);
      const data: WhiteboardData = { src: `assets/${name}`, spacePath, scene, svg };
      state.whiteboards.set(spacePath, data);
      return ok<WhiteboardData>(data);
    }
    case "whiteboard_load": {
      const spacePath = String(args.spacePath ?? "");
      const data = state.whiteboards.get(spacePath);
      if (!data) throw { code: "NOT_FOUND", message: spacePath };
      return ok<WhiteboardData>(data);
    }
    case "whiteboard_save": {
      const spacePath = String(args.spacePath ?? "");
      const existing = state.whiteboards.get(spacePath);
      if (!existing) throw { code: "NOT_FOUND", message: spacePath };
      const scene = args.scene as WhiteboardData["scene"];
      const svg = renderWhiteboardSvg(scene);
      const dataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
      state.assets.set(spacePath, dataUrl);
      const data: WhiteboardData = { ...existing, scene, svg };
      state.whiteboards.set(spacePath, data);
      return ok<WhiteboardData>(data);
    }
    case "export_html": {
      const destination = String(args.destination ?? "");
      if (!destination || !String(args.html ?? "").trim()) throw { code: "VALIDATION", message: "导出内容为空" };
      return ok(destination);
    }
    case "export_docx": {
      const destination = String(args.destination ?? "");
      if (!destination || !String(args.modelJson ?? "").trim()) throw { code: "VALIDATION", message: "导出内容为空" };
      return ok(destination);
    }
    case "print_page":
      return ok(true);
    case "vault_page_links": {
      const path = args.path as string;
      if (state.space.id !== args.spaceId) throw { code: "NOT_FOUND", message: "找不到空间" };
      const page = state.pages.get(path);
      const rawLinks = page ? mockExtractLinks(page.content) : [];
      const outgoing = Array.from(
        new Set(
          rawLinks
            .map((target) => mockResolveLink(target, path, state.pages))
            .filter((item): item is string => Boolean(item)),
        ),
      );
      const backlinks: Backlink[] = [];
      const candidates: PreviewNote[] = [];
      const tags = page ? mockExtractTags(page.content) : [];
      for (const [otherPath, other] of state.pages) {
        if (otherPath === path) continue;
        const links = mockExtractLinks(other.content);
        const targets = links.map((target) => mockResolveLink(target, otherPath, state.pages))
          .filter((target): target is string => Boolean(target));
        if (!targets.includes(path)) {
          candidates.push({
            path: otherPath, content: other.content, targets, tags: mockExtractTags(other.content),
          });
          continue;
        }
        const line =
          other.content.split("\n").find((item) => item.includes("[[")) ??
          other.content.slice(0, 120);
        const title = /^#\s+(.+)$/m.exec(other.content)?.[1] ?? otherPath.replace(/\.md$/, "");
        backlinks.push({
          path: otherPath,
          title,
          snippet: line.trim().slice(0, 160),
          linkText: `[[${links[0]}]]`,
        });
      }
      return ok<PageLinks>({
        backlinks,
        tags,
        outgoing,
        related: page ? previewRelated({ path, content: page.content, tags, targets: outgoing }, candidates) : [],
      });
    }
    case "pins_list":
      return ok<string[]>(state.pins);
    case "pins_save": {
      const paths = args.paths as string[];
      state.pins = Array.from(new Set(paths.filter((item) => item && !item.includes("..")))).slice(0, 50);
      return ok<string[]>(state.pins);
    }
    default:
      throw { code: "NOT_IMPLEMENTED", message: `${cmd} is not mocked` };
  }
}

// Make the mock emit events where needed in browser preview.
export function mockOnVaultChanged(handler: (payload: VaultChange) => void): () => void {
  mockListeners.push(handler);
  return () => {
    const i = mockListeners.indexOf(handler);
    if (i >= 0) mockListeners.splice(i, 1);
  };
}

export function mockOnStyleChanged(handler: (payload: StylePayload) => void): () => void {
  mockStyleListeners.push(handler);
  return () => {
    const index = mockStyleListeners.indexOf(handler);
    if (index >= 0) mockStyleListeners.splice(index, 1);
  };
}

/** Browser smoke helper: simulate a style.json hot reload. */
export function mockSetStyle(style: StyleConfig | null): void {
  mockStyle = style;
  const payload: StylePayload = { style, error: null };
  for (const handler of mockStyleListeners) handler(payload);
}

export function mockMemoryStream(requestId: string, events: Omit<AskStreamPayload, "requestId">[]) {
  const state = ensureMock();
  state.cancelledAsks.delete(requestId);
  const timers = events.map((payload, i) => window.setTimeout(() => {
    if (!state.auth.loggedIn || state.cancelledAsks.has(requestId)) return;
    for (const handler of mockAskListeners) handler({ requestId, ...payload });
    if (i === events.length - 1) state.askTimers.delete(requestId);
  }, (i + 1) * 50));
  state.askTimers.set(requestId, timers);
}

export function mockOnAskStream(handler: (payload: AskStreamPayload) => void): () => void {
  mockAskListeners.push(handler);
  return () => {
    const index = mockAskListeners.indexOf(handler);
    if (index >= 0) mockAskListeners.splice(index, 1);
  };
}

export function mockOnAiActionStream(
  handler: (payload: AiActionStreamPayload) => void,
): () => void {
  mockAiActionListeners.push(handler);
  return () => {
    const index = mockAiActionListeners.indexOf(handler);
    if (index >= 0) mockAiActionListeners.splice(index, 1);
  };
}

export function mockOnAiOrganizeStream(
  handler: (payload: AiActionStreamPayload) => void,
): () => void {
  mockAiOrganizeListeners.push(handler);
  return () => {
    const index = mockAiOrganizeListeners.indexOf(handler);
    if (index >= 0) mockAiOrganizeListeners.splice(index, 1);
  };
}

export function mockOnSyncState(handler: (payload: SyncStatePayload) => void): () => void {
  const timer = window.setTimeout(() => {
    handler({
      spaces: [{ spaceId: "sp_mock", pending: 0, uploading: 0, processing: 0, failed: 0, synced: 2, lastError: null }],
      unauthorized: false,
    });
  }, 30);
  return () => window.clearTimeout(timer);
}

async function mockPageDocId(spaceId: string, path: string): Promise<string> {
  const normalized = path.normalize("NFC").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const bytes = new TextEncoder().encode(`${spaceId}\0${normalized}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `tome-${hex.slice(0, 32)}`;
}

function mockCountOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (index <= text.length) {
    const found = text.indexOf(needle, index);
    if (found < 0) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function mockEscapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mockCardInfo(path: string, content: string): CardInfo {
  const fm = /^---\n([\s\S]*?)\n---/.exec(content.replace(/\r\n/g, "\n"));
  const meta: Record<string, string> = {};
  for (const line of (fm?.[1] ?? "").split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    meta[line.slice(0, colon).trim()] = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  const title =
    /^#\s+(.+)$/m.exec(content)?.[1]?.trim() ??
    path.split("/").pop()?.replace(/\.md$/i, "") ??
    path;
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^#\s+.+$/gm, "");
  const excerpt = body
    .split("\n")
    .map((line) => line.trim().replace(/^[-*>\s]+/, ""))
    .filter(Boolean)
    .join(" ")
    .slice(0, 160);
  const x = Number(meta["cover-x"]);
  const y = Number(meta["cover-y"]);
  return {
    path,
    title,
    cover: meta.cover || null,
    coverFit: meta["cover-fit"] === "contain" ? "contain" : "cover",
    coverX: Number.isFinite(x) ? Math.min(100, Math.max(0, x)) : 50,
    coverY: Number.isFinite(y) ? Math.min(100, Math.max(0, y)) : 50,
    excerpt,
  };
}

function mockDiffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.replace(/\r\n/g, "\n").split("\n");
  const b = newText.replace(/\r\n/g, "\n").split("\n");
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  const push = (
    kind: DiffLine["kind"],
    text: string,
    oldLine: number | null,
    newLine: number | null,
  ) => {
    out.push({
      kind,
      oldLine,
      newLine,
      segments: [{ kind, text }],
    });
  };
  const pendingDeletes: number[] = [];
  const pendingInserts: number[] = [];
  const flush = () => {
    for (const index of pendingDeletes) push("delete", a[index], index + 1, null);
    for (const index of pendingInserts) push("insert", b[index], null, index + 1);
    pendingDeletes.length = 0;
    pendingInserts.length = 0;
  };
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      flush();
      push("equal", a[i], i + 1, j + 1);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pendingDeletes.push(i);
      i += 1;
    } else {
      pendingInserts.push(j);
      j += 1;
    }
  }
  while (i < n) {
    pendingDeletes.push(i);
    i += 1;
  }
  while (j < m) {
    pendingInserts.push(j);
    j += 1;
  }
  flush();
  return out;
}

function mockExtractLinks(content: string): string[] {
  const stripped = content.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  const out: string[] = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped))) {
    const target = match[1].split("|")[0].split("#")[0].trim();
    if (target) out.push(target);
  }
  return out;
}

function mockExtractTags(content: string): string[] {
  const stripped = content.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  const tags = new Set<string>();
  for (const line of stripped.split("\n")) {
    const re = /(^|\s)#([\p{L}\p{N}_/-]+)/gu;
    let match: RegExpExecArray | null;
    while ((match = re.exec(line))) {
      const tag = match[2].replace(/\/+$/, "");
      if (tag) tags.add(tag);
    }
  }
  return Array.from(tags).sort((a, b) => a.localeCompare(b));
}

function mockResolveLink(
  target: string,
  from: string,
  pages: Map<string, { content: string; hash: string }>,
): string | null {
  if (pages.has(target)) return target;
  const norm = target.toLowerCase().replace(/\.(md|markdown)$/, "");
  const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
  const candidates = [parent ? `${parent}/${norm}` : norm, norm];
  const entries = Array.from(pages.keys());
  for (const key of entries) {
    const lower = key.toLowerCase().replace(/\.(md|markdown)$/, "");
    if (candidates.includes(lower)) return key;
  }
  const base = norm.split("/").pop() ?? norm;
  return (
    entries.find((key) => {
      const lower = key.toLowerCase().replace(/\.(md|markdown)$/, "");
      return (lower.split("/").pop() ?? lower) === base;
    }) ?? null
  );
}
