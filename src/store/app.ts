import { moveShares } from "../lib/share";
import { create } from "zustand";
import { activeChat, chatTitle, checkpoint, emptyBook, loadBook, resumedScope, saveBook, type ChatBook } from "./chatHistory";

import {
  applyAiResultToEditor,
  getCurrentBlockSnippet,
  getEditorMarkdown,
  scrollToHeading,
  insertWhiteboardToEditor,
} from "../lib/editorBridge";
import type { WhiteboardData } from "../lib/whiteboard";
import { applyAppearance, normalizePrefs } from "../lib/appearance";
import { answerMarkdown, isAskPage, MAX_ASK_PAGES, sameAskScope, scopeError, sourcesForHistory, SPACE_SCOPE } from "../lib/ask";
import { findRangeForText, flashRangeHighlight, scrollRangeIntoView } from "../lib/domSearch";
import {
  ipc,
  isIpcError,
  isTauri,
  mockOnAskStream,
  mockOnAiActionStream,
  mockOnSyncState,
  mockOnVaultChanged,
  onAskStream,
  onAiActionStream,
  onSyncState,
  onVaultChanged,
  pickImportFiles,
} from "../lib/ipc";
import { basename, dirname, displayName, updateFrontmatter } from "../lib/markdown";
import { applySpaceTheme } from "../lib/theme";
import { readDraft, removeDraft, writeDraft } from "../lib/drafts";
import type {
  AskHistoryTurn,
  AskScope,
  AskSource,
  AskStreamPayload,
  AiActionStreamPayload,
  AuthStatus,
  LocalAiStatus,
  AiWriteAction,
  Bookmark,
  CardReference,
  HistoryEntry,
  HistorySnapshot,
  ImportedPage,
  PageWidth,
  PageError,
  PaneInfo,
  Prefs,
  RecentPage,
  ReplaceOutcome,
  SpaceEntry,
  SpaceLayout,
  SpaceTheme,
  SyncSpaceStatus,
  SyncStatePayload,
  TemplateInfo,
  TrashEntry,
  TreeNode,
  VaultChange,
  WordCount,
} from "../lib/types";

export interface OpenedPage {
  path: string;
  content: string;
  hash: string;
  dirty: boolean;
  saving: boolean;
  /** Bumped whenever the editor must reload `content` from disk. */
  version: number;
  savedAt: number | null;
  /** Resume a previous visit in this pane, never an explicit source jump. */
  resumeView?: boolean;
}

interface OpenPageOptions {
  skipHistory?: boolean;
  selectNewTitle?: boolean;
  resumeView?: boolean;
  /** Optional for asynchronous actions that must not interrupt new edits. */
  ifCurrent?: () => boolean;
}

export interface OutlineItem {
  level: number;
  text: string;
  pos: number;
}

export type ToastTone = "info" | "error" | "success";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
}

export interface PromptState {
  title: string;
  initial: string;
  confirmLabel: string;
  placeholder?: string;
  onSubmit: (value: string) => void | Promise<void>;
}

export interface ConfirmState {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
}

export interface MenuItem {
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  onSelect?: () => void;
}

export interface AiTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: AskSource[];
  channel?: "local" | "memory";
  historyScope?: string;
  scope?: AskScope;
  streaming?: boolean;
  error?: string;
  stopped?: boolean;
  llmDisabled?: boolean;
  createdAt: number;
}

export interface AiOrganizeSeed {
  spaceId: string;
  paths: string[];
  report?: { topic: string; pageIds: (string | null)[] };
}

export interface AiWriteState {
  pagePath?: string;
  spaceId: string | null;
  action: AiWriteAction;
  selection: string;
  context: string;
  instruction: string;
  targetLang: string;
  result: string;
  status: "editing" | "streaming" | "done" | "error" | "stopped";
  error: string;
  requestId: string | null;
  from: number | null;
  to: number | null;
}

function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const invalidResponse = "AI 服务返回了网页，未能生成内容。请重试。";

function isWebPage(text: string) {
  return /<!doctype\b|<(?:html|head|body|title|script|meta|link)\b|^\s*<(?:div|h1|p|main|section|span|style)\b/i.test(text);
}

function aiError(message: string) {
  return isWebPage(message) || message.trimStart().startsWith("<") ? invalidResponse : message;
}

export function canUseAi({ localAi, auth }: { localAi: LocalAiStatus | null; auth: AuthStatus | null }) {
  if (!localAi) return false;
  if (localAi.kind === "account") return localAi.available && Boolean(auth?.modelSession);
  // A Memory login grants access to cloud retrieval only. Local page queries,
  // writing and organization require an explicitly available generator.
  return localAi.available;
}

function restoreTurn(turn: AiTurn): AiTurn {
  if (turn.role === "user") return turn;
  const invalid = isWebPage(turn.content);
  const error = invalid ? invalidResponse : typeof turn.error === "string" ? aiError(turn.error) : undefined;
  return {
    ...turn,
    content: invalid ? "" : turn.content,
    streaming: false,
    stopped: !error && (turn.stopped || turn.streaming || (!turn.content && !turn.llmDisabled)),
    error,
  };
}

function finishAskTurn(turn: AiTurn): AiTurn {
  return { ...turn, streaming: false, sources: turn.sources && sourcesForHistory(turn.content, turn.sources) };
}

// aiTurns holds the live stream. Only checkpoint the conversation at request
// boundaries, so each delta updates neither disk nor the full history list.
function saveChat(state: AppStore, spaceId: string, turns: AiTurn[]) {
  const previous = state.aiBooks[spaceId] ?? emptyBook;
  const book = saveBook(spaceId, checkpoint(previous, turns, makeId));
  return {
    aiTurns: { ...state.aiTurns, [spaceId]: turns },
    aiBooks: { ...state.aiBooks, [spaceId]: book },
  };
}

function draftKey(spaceId: string, book: ChatBook = emptyBook) {
  return JSON.stringify([spaceId, book.activeId]);
}

export function currentChatDraft(state: AppStore) {
  const spaceId = state.activeSpaceId;
  return spaceId ? state.aiDrafts[draftKey(spaceId, state.aiBooks[spaceId])] : undefined;
}

function displayChat(state: AppStore, spaceId: string, book: ChatBook) {
  return {
    aiBooks: { ...state.aiBooks, [spaceId]: book },
    aiTurns: { ...state.aiTurns, [spaceId]: activeChat(book)?.turns ?? [] },
    ...(state.activeSpaceId === spaceId && {
      askScope: state.aiDrafts[draftKey(spaceId, book)]?.scope ?? resumedScope(book),
    }),
  };
}

const bankInFlight = new Map<string, Promise<string | null>>();

interface AppStore {
  ready: boolean;
  bootError: string | null;
  configDir: string;
  spaces: SpaceEntry[];
  activeSpaceId: string | null;
  tree: TreeNode[];
  expanded: Record<string, boolean>;
  page: OpenedPage | null;
  selectNewTitle: boolean;
  pageError: PageError | null;
  pageStats: { title: string; wordCount: WordCount };
  outline: OutlineItem[];
  outlineOpen: boolean;
  mindMapOpen: boolean;
  whiteboard: {
    data: WhiteboardData;
    pagePath: string;
    spaceId: string;
    anchor?: HTMLElement;
    resumeWriting?: () => void;
  } | null;
  findOpen: boolean;
  findSeed: string;
  paletteOpen: boolean;
  paletteForSplit: boolean;
  paletteSeed: string;
  prefs: Prefs;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  pageWidth: PageWidth;
  toasts: Toast[];
  prompt: PromptState | null;
  confirm: ConfirmState | null;
  menu: { x: number; y: number; items: MenuItem[]; above?: boolean } | null;
  backStack: string[];
  forwardStack: string[];
  searchInvalidatedAt: number;
  auth: AuthStatus | null;
  authBusy: boolean;
  localAi: LocalAiStatus | null;
  bankIds: Record<string, string>;
  bankErrors: Record<string, string>;
  aiOpen: boolean;
  aiTurns: Record<string, AiTurn[]>;
  aiBooks: Record<string, ChatBook>;
  aiDrafts: Record<string, { text: string; scope: AskScope }>;
  askScope: AskScope;
  aiRequest: { requestId: string; spaceId: string; turnId: string } | null;
  aiWrite: AiWriteState | null;
  aiOrganize: AiOrganizeSeed | null;
  syncSpaces: Record<string, SyncSpaceStatus>;
  syncUnauthorized: boolean;
  settingsOpen: boolean;
  settingsPage: "appearance" | "sync" | "ai";
  shortcutsOpen: boolean;
  globalReplaceOpen: boolean;
  templatesOpen: boolean;
  templates: TemplateInfo[];
  templatesLoading: boolean;
  libraryOpen: boolean;
  libraryTab: "spaces" | "trash" | "cards";
  trashEntries: TrashEntry[];
  trashLoading: boolean;
  historyOpen: boolean;
  historyEntries: HistoryEntry[];
  historySnapshot: HistorySnapshot | null;
  historyLoading: boolean;
  bookmarks: Bookmark[];
  readonlyPaths: Record<string, boolean>;
  focusMode: boolean;
  quietWriting: boolean;
  typewriterMode: boolean;
  sourceMode: boolean;
  pinned: string[];
  pageCustomizeOpen: boolean;
  selectedPaths: string[];
  selectionAnchor: string | null;
  panes: PaneInfo[];
  activePaneId: string | null;
  vaultTick: number;
  refreshAuth: () => Promise<void>;
  refreshLocalAi: () => Promise<void>;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  readSpaceBank: (spaceId?: string) => Promise<string | null>;
  toggleAi: (open?: boolean) => void;
  initAiForSpace: (spaceId: string) => void;
  setAskScope: (scope: AskScope) => void;
  openComparison: () => void;
  sendAiMessage: (text: string, scope?: AskScope) => Promise<void>;
  stopAi: () => void;
  newAiChat: () => void;
  selectAiChat: (id: string) => void;
  renameAiChat: (id: string, title: string) => void;
  deleteAiChat: (id: string) => void;
  setChatInput: (text: string) => void;
  retryAi: (turnId: string) => Promise<void>;
  handleAskStream: (payload: AskStreamPayload) => void;
  openAiWrite: (
    action: AiWriteAction,
    selection: string,
    range: { from: number; to: number } | null,
    context?: string,
  ) => void;
  setAiWriteFields: (
    patch: Partial<Pick<AiWriteState, "action" | "instruction" | "targetLang">>,
  ) => void;
  startAiWrite: () => Promise<void>;
  stopAiWrite: () => void;
  closeAiWrite: () => void;
  retryAiWrite: () => Promise<void>;
  applyAiWrite: (mode: "replace" | "insertBelow") => void;
  handleAiActionStream: (payload: AiActionStreamPayload) => void;
  saveAnswerAsPage: (turnId: string) => Promise<void>;
  handleSyncState: (payload: SyncStatePayload) => void;
  setSettingsOpen: (open: boolean, page?: "appearance" | "sync" | "ai") => void;
  setShortcutsOpen: (open: boolean) => void;
  setGlobalReplaceOpen: (open: boolean) => void;
  setTemplatesOpen: (open: boolean) => void;
  loadTemplates: () => Promise<void>;
  createPageFromTemplate: (template: string, title?: string | null) => Promise<void>;
  saveCurrentAsTemplate: (name: string) => Promise<boolean>;
  openTodayNote: () => Promise<void>;
  openLibrary: (tab?: "spaces" | "trash" | "cards") => void;
  closeLibrary: () => void;
  loadTrash: () => Promise<void>;
  restoreTrash: (id: string) => Promise<void>;
  openHistory: () => Promise<void>;
  closeHistory: () => void;
  previewHistory: (id: string) => Promise<void>;
  restoreHistoryVersion: (id: string) => Promise<void>;
  refreshBookmarks: () => Promise<void>;
  toggleBookmark: () => Promise<void>;
  removeBookmark: (id: string) => Promise<void>;
  openBookmark: (bookmark: Bookmark) => Promise<void>;
  refreshReadonly: () => Promise<void>;
  toggleReadonly: () => Promise<void>;
  updateAppearance: (patch: Partial<Prefs>) => void;
  toggleFocusMode: () => void;
  toggleTypewriter: () => void;
  toggleSourceMode: () => void;
  loadPins: () => Promise<void>;
  togglePin: (path: string) => Promise<void>;
  removePin: (path: string) => Promise<void>;
  addFavorite: (spaceId: string, path: string, title?: string) => void;
  toggleFavorite: (spaceId: string, path: string, title?: string) => void;
  removeFavorite: (spaceId: string, path: string) => void;
  reorderFavorites: (from: number, to: number) => void;
  openFavorite: (favorite: { spaceId: string; path: string; title: string }) => Promise<void>;
  setSpaceIcon: (spaceId: string, icon: string) => Promise<void>;
  setSpaceTheme: (spaceId: string, theme: SpaceTheme) => Promise<void>;
  refreshSpaceTheme: () => void;
  setPageCustomizeOpen: (open: boolean) => void;
  setPageMeta: (patch: {
    icon?: string | null;
    cover?: string | null;
    coverFit?: string | null;
    coverX?: number | null;
    coverY?: number | null;
    card?: boolean | null;
  }) => Promise<void>;
  createCard: (title?: string | null) => Promise<void>;
  importCard: (sourceSpaceId: string, sourcePath: string) => Promise<void>;
  newDatabase: () => Promise<void>;
  newWhiteboard: (title?: string | null) => Promise<void>;
  openWhiteboard: (spacePath: string, anchor?: HTMLElement, resumeWriting?: () => void) => Promise<void>;
  closeWhiteboard: () => void;
  clearPageError: () => void;
  globalReplace: (
    query: string,
    replacement: string,
    caseSensitive: boolean,
    expectedHashes: Record<string, string>,
  ) => Promise<ReplaceOutcome | null>;
  addPane: (path?: string | null, position?: number) => Promise<void>;
  closePane: (id: string) => Promise<void>;
  activatePane: (id: string) => Promise<void>;
  focusNextPane: () => Promise<void>;
  openPageInPane: (paneId: string, path: string) => Promise<void>;
  setPaneSizes: (sizes: number[], persist?: boolean) => void;
  toggleSelectedPath: (path: string) => void;
  selectPathRange: (path: string) => void;
  clearSelection: () => void;
  moveEntries: (paths: string[], newParentRel: string | null) => Promise<void>;
  moveEntriesOrdered: (
    paths: string[],
    targetPath: string,
    position: "before" | "after",
  ) => Promise<void>;
  trashSelected: () => void;

  init: () => Promise<void>;
  loadSpace: (spaceId: string, opts?: { createStarter?: boolean }) => Promise<void>;
  replayGuide: () => Promise<void>;
  switchSpace: (spaceId: string) => Promise<void>;
  refreshTree: () => Promise<void>;
  openPage: (path: string, opts?: OpenPageOptions) => Promise<void>;
  newPage: (parentRel?: string | null) => Promise<void>;
  newFolder: (parentRel?: string | null) => void;
  importFiles: () => Promise<void>;
  importLink: () => void;
  openAiOrganize: (paths?: string[]) => void;
  closeAiOrganize: () => void;
  renameEntry: (path: string) => void;
  trashEntry: (path: string) => void;
  createSpaceFromFolder: (folder: string) => Promise<void>;
  addExistingSpaceFromFolder: (folder: string) => Promise<void>;
  removeSpace: (spaceId: string) => void;
  markDirty: () => void;
  flushDraft: () => void;
  flushSave: () => Promise<void>;
  reloadCurrentPage: () => Promise<void>;
  handleVaultChange: (payload: VaultChange) => void;
  toggleExpanded: (path: string) => void;
  setStats: (title: string, wordCount: WordCount) => void;
  setOutline: (outline: OutlineItem[]) => void;
  setPaletteOpen: (open: boolean, forSplit?: boolean) => void;
  openPaletteWithQuery: (query: string) => void;
  setFindOpen: (open: boolean) => void;
  setOutlineOpen: (open: boolean) => void;
  setMindMapOpen: (open: boolean) => void;
  setSidebarWidth: (width: number, persist?: boolean) => void;
  toggleSidebar: () => void;
  cyclePageWidth: () => void;
  toggleExpandedAll: () => void;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  toast: (message: string, tone?: ToastTone, action?: ToastAction) => void;
  dismissToast: (id: number) => void;
  askText: (prompt: PromptState) => void;
  askConfirm: (confirm: ConfirmState) => void;
  closePrompt: () => void;
  closeConfirm: () => void;
  openMenu: (x: number, y: number, items: MenuItem[], above?: boolean) => void;
  closeMenu: () => void;
  updatePrefs: (patch: Partial<Prefs>, persist?: boolean) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let savingPromise: Promise<void> | null = null;
let editSeq = 0;
let draftTimer: ReturnType<typeof setTimeout> | null = null;
const missingNoticePaths = new Set<string>();
const pendingVaultRefreshes = new Set<string>();
let prefsTimer: ReturnType<typeof setTimeout> | null = null;
const layoutTimers = new Map<string, ReturnType<typeof setTimeout>>();
let paneNavigation = 0;
let toastSeq = 0;
let paneSeq = 0;

function nextPaneId(): string {
  paneSeq += 1;
  return `pane_${Date.now().toString(36)}_${paneSeq}`;
}

function draftPathKey(spaceId: string, path: string): string {
  return `${spaceId}\u0000${path}`;
}

function clearMissingNotice(spaceId: string, path: string) {
  missingNoticePaths.delete(draftPathKey(spaceId, path));
}

function showMissingNotice(spaceId: string, path: string) {
  const key = draftPathKey(spaceId, path);
  if (missingNoticePaths.has(key)) return;
  missingNoticePaths.add(key);
  useAppStore
    .getState()
    .toast("页面已在外部删除或移动，继续编辑并保存会重新创建该文件", "info");
}

function persistDraftNow() {
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = null;
  }
  const state = useAppStore.getState();
  const page = state.page;
  const spaceId = state.activeSpaceId;
  if (!page || !spaceId || !page.dirty) return;
  const content = getEditorMarkdown();
  if (content == null) return;
  writeDraft(spaceId, page.path, {
    content,
    baseHash: page.hash,
    savedAt: Date.now(),
  });
}

function scheduleDraftPersist() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    draftTimer = null;
    persistDraftNow();
    // Autosave runs at 700ms; only persist a draft if the page is still dirty
    // (save failed, is still in flight, or the edit happened during a save).
  }, 1200);
}

function maybeRecoverDraft(spaceId: string, path: string, diskContent: string) {
  const draft = readDraft(spaceId, path);
  if (!draft) return;
  if (draft.content === diskContent) {
    removeDraft(spaceId, path);
    return;
  }
  const store = useAppStore.getState();
  store.askConfirm({
    title: "恢复未保存的草稿？",
    message: "上次退出时有尚未写入磁盘的修改。恢复后会在保存时写回；取消将丢弃这份草稿。",
    confirmLabel: "恢复草稿",
    onCancel: () => removeDraft(spaceId, path),
    onConfirm: () => {
      const current = useAppStore.getState();
      if (
        current.activeSpaceId !== spaceId ||
        !current.page ||
        current.page.path !== path
      ) {
        return;
      }
      useAppStore.setState({
        page: {
          ...current.page,
          content: draft.content,
          dirty: true,
          saving: false,
          version: current.page.version + 1,
        },
      });
      current.markDirty();
      current.toast("已恢复未保存的草稿", "info");
    },
  });
}

function normalizePaneSizes(panes: PaneInfo[]): PaneInfo[] {
  const total = panes.reduce((sum, pane) => sum + (pane.size > 0 ? pane.size : 1), 0) || 1;
  return panes.map((pane) => ({
    ...pane,
    size: (pane.size > 0 ? pane.size : 1) / total,
  }));
}

function localDateParts(): { date: string; time: string } {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return { date: `${year}-${month}-${day}`, time: `${hours}:${minutes}` };
}

function persistLayoutSoon() {
  const { activeSpaceId: spaceId, panes, activePaneId, spaces } = useAppStore.getState();
  if (!spaceId || !panes.length) return;
  const layout = { panes, activePaneId };
  // 空间切换可能早于防抖写盘。先更新本地布局，并按空间分别保存快照。
  useAppStore.setState({
    spaces: spaces.map((space) => space.id === spaceId ? { ...space, layout } : space),
  });
  scheduleLayoutPersist(spaceId, layout);
}

function scheduleLayoutPersist(spaceId: string, layout: SpaceLayout) {
  clearTimeout(layoutTimers.get(spaceId));
  layoutTimers.set(spaceId, setTimeout(() => {
    layoutTimers.delete(spaceId);
    void ipc.spaceSetLayout(spaceId, layout).catch(() => {});
  }, 250));
}

function flattenPages(nodes: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === "page") out.push(node);
    if (node.children) out.push(...flattenPages(node.children));
  }
  return out;
}

function treeHasPath(tree: TreeNode[], path: string): boolean {
  return flattenPages(tree).some((n) => n.path === path);
}

function visibleTreePaths(
  nodes: TreeNode[],
  expanded: Record<string, boolean>,
  out: string[] = [],
): string[] {
  for (const node of nodes) {
    out.push(node.path);
    if (
      node.kind === "folder" &&
      expanded[node.path] !== false &&
      node.children?.length
    ) {
      visibleTreePaths(node.children, expanded, out);
    }
  }
  return out;
}

function treePreOrderPaths(nodes: TreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    out.push(node.path);
    if (node.children?.length) treePreOrderPaths(node.children, out);
  }
  return out;
}

function applyTreeOrder(
  nodes: TreeNode[],
  order: string[] | undefined,
): TreeNode[] {
  if (!order || order.length === 0) return nodes;
  const rank = new Map(order.map((path, index) => [path, index]));
  const sortNodes = (list: TreeNode[]): TreeNode[] =>
    list
      .map((node) =>
        node.children ? { ...node, children: sortNodes(node.children) } : node,
      )
      .sort((a, b) => {
        const ra = rank.get(a.path);
        const rb = rank.get(b.path);
        if (ra != null && rb != null) return ra - rb;
        if (ra != null) return -1;
        if (rb != null) return 1;
        if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  return sortNodes(nodes);
}

function normalizeWidth(value: string): PageWidth {
  if (value === "narrow" || value === "wide" || value === "full") return value;
  return "standard";
}

function toastId(): number {
  toastSeq += 1;
  return toastSeq;
}

function schedulePrefsPersist() {
  if (prefsTimer) clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    prefsTimer = null;
    const prefs = useAppStore.getState().prefs;
    void ipc.prefsSet(prefs).catch(() => {});
  }, 350);
}

function followMovedPath(spaceId: string, from: string, to: string) {
  moveShares(spaceId, from, to);
  const { activeSpaceId, askScope, setAskScope } = useAppStore.getState();
  if (activeSpaceId !== spaceId || askScope.kind !== "selected") return;
  const paths = askScope.paths.map((path) =>
    path === from || path.startsWith(from + "/") ? to + path.slice(from.length) : path,
  );
  setAskScope({ ...askScope, paths });
}

function rememberRecent(path: string, title: string) {
  const state = useAppStore.getState();
  const spaceId = state.activeSpaceId;
  if (!spaceId) return;
  state.updatePrefs({ recentPages: withRecent(state.prefs, spaceId, path, title) });
}

function withRecent(prefs: Prefs, spaceId: string, path: string, title: string) {
  const entry: RecentPage = {
    spaceId,
    path,
    title,
    openedAtMs: Date.now(),
  };
  return [
    entry,
    ...prefs.recentPages.filter((r) => !(r.spaceId === spaceId && r.path === path)),
  ].slice(0, 40);
}

interface PaneTarget {
  panes: PaneInfo[];
  activePaneId: string;
}

export function openBeside(path: string) {
  const { panes, activePaneId, addPane } = useAppStore.getState();
  const index = panes.findIndex((pane) => pane.id === activePaneId);
  return addPane(path, index < 0 ? undefined : index + 1);
}

function paneForFile(state: AppStore, path: string, id = state.activePaneId): PaneTarget | undefined {
  if (!state.panes.length) {
    const activePaneId = nextPaneId();
    return { panes: [{ id: activePaneId, path, size: 1 }], activePaneId };
  }
  const target = state.panes.find((pane) => pane.id === id);
  if (!target) return;
  const existing = target.path === path ? target : state.panes.find((pane) => pane.path === path);
  if (existing) return { panes: state.panes, activePaneId: existing.id };
  return {
    panes: state.panes.map((pane) => pane === target ? { ...pane, path } : pane),
    activePaneId: target.id,
  };
}

// 保存可能跟随标题改名，故保存后才计算目标。读取期间保留旧编辑器，
// 新页面、布局与焦点一次提交，避免将旧内容绑定到新文件。
async function navigatePane(
  resolve: (state: AppStore) => PaneTarget | undefined,
  opts: OpenPageOptions = { skipHistory: true },
): Promise<boolean | undefined> {
  const start = useAppStore.getState();
  const spaceId = start.activeSpaceId;
  if (!spaceId) return;
  const request = ++paneNavigation;
  await start.flushSave();
  const before = useAppStore.getState();
  if (request !== paneNavigation || before.activeSpaceId !== spaceId ||
      before.page?.dirty || opts.ifCurrent?.() === false) return;
  const next = resolve(before);
  if (!next) return;
  const { panes, activePaneId } = next;
  const target = panes.find((pane) => pane.id === activePaneId);
  if (!target) return;
  const path = target.path;
  if (!path) {
    editSeq += 1;
    useAppStore.setState({
      ...next,
      page: null,
      pageError: null,
      selectNewTitle: false,
      outline: [],
      pageStats: { title: "", wordCount: { cjk: 0, words: 0, total: 0 } },
    });
    persistLayoutSoon();
    return true;
  }
  if (path === before.page?.path) {
    useAppStore.setState({ ...next, pageError: null });
    persistLayoutSoon();
    return true;
  }
  const stillCurrent = (current: AppStore) =>
    request === paneNavigation && current.activeSpaceId === spaceId &&
    current.activePaneId === before.activePaneId && current.panes === before.panes &&
    current.page === before.page && opts.ifCurrent?.() !== false;
  try {
    const page = await ipc.vaultRead(spaceId, path);
    const current = useAppStore.getState();
    if (!stillCurrent(current)) return;
    let back = current.backStack;
    let forward = current.forwardStack;
    if (!opts.skipHistory && current.page && activePaneId === current.activePaneId && current.page.path !== page.path) {
      back = [...back, current.page.path].slice(-50);
      forward = [];
    }
    let expanded = current.expanded;
    const parts = page.path.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const folder = parts.slice(0, i).join("/");
      if (expanded[folder] !== false) continue;
      if (expanded === current.expanded) expanded = { ...expanded };
      expanded[folder] = true;
    }
    // Publish one consistent snapshot. Otherwise recent pages and layout each
    // notify every subscriber again before the first frame can be painted.
    const layout = {
      panes: page.path === path ? panes : panes.map((pane) =>
        pane.id === activePaneId ? { ...pane, path: page.path } : pane,
      ),
      activePaneId,
    };
    const recentPages = withRecent(current.prefs, spaceId, page.path, displayName(page.path));
    editSeq += 1;
    useAppStore.setState({
      selectNewTitle: Boolean(opts?.selectNewTitle),
      page: {
        path: page.path,
        content: page.content,
        hash: page.hash,
        dirty: false,
        saving: false,
        version: (current.page?.version ?? 0) + 1,
        savedAt: page.modifiedMs,
        resumeView: opts.resumeView,
      },
      pageStats: {
        title: displayName(page.path),
        wordCount: { cjk: 0, words: 0, total: 0 },
      },
      // A rich-text page supplies its headings during the same layout pass.
      // Clearing the rail here would close and reopen it on every page change.
      outline: current.sourceMode || /\.db\.md$/i.test(page.path) ? [] : current.outline,
      backStack: back,
      forwardStack: forward,
      expanded,
      ...layout,
      spaces: current.spaces.map((space) => space.id === spaceId ? { ...space, layout } : space),
      prefs: { ...current.prefs, recentPages },
      pageError: null,
    });
    schedulePrefsPersist();
    scheduleLayoutPersist(spaceId, layout);
    clearMissingNotice(spaceId, page.path);
    maybeRecoverDraft(spaceId, page.path, page.content);
    return true;
  } catch (error) {
    const payload = await isIpcError(error);
    const current = useAppStore.getState();
    if (!stillCurrent(current)) return;
    if (current.page || current.activePaneId !== activePaneId) {
      current.toast(payload?.message ?? "打开页面失败", "error");
    } else {
      useAppStore.setState({
        pageError: {
          path,
          message: payload?.message ?? "打开页面失败",
          code: payload?.code,
        },
      });
    }
    if (payload?.code === "NOT_FOUND") void current.refreshTree();
    return false;
  }
}

async function runSaves() {
  for (let guard = 0; guard < 20; guard += 1) {
    const state = useAppStore.getState();
    const page = state.page;
    const spaceId = state.activeSpaceId;
    if (!page || !spaceId || !page.dirty) break;
    const content = getEditorMarkdown();
    if (content == null) break;
    const seqAtStart = editSeq;
    const pathAtStart = page.path;
    const hashAtStart = page.hash;
    useAppStore.setState((s) => (s.page ? { page: { ...s.page, saving: true } } : {}));
    try {
      const result = await ipc.vaultWrite(spaceId, pathAtStart, content, hashAtStart);
      let finalPath = result.path;
      try {
        const followed = await ipc.vaultFollowTitle(spaceId, finalPath);
        if (followed && followed !== finalPath) finalPath = followed;
      } catch {
        // Title-following is best-effort; a failed rename must not fail the save.
      }
      const current = useAppStore.getState();
      if (!current.page || current.page.path !== pathAtStart) continue;
      const stillDirty = editSeq !== seqAtStart;
      useAppStore.setState((s) =>
        s.page
          ? {
              page: {
                ...s.page,
                path: finalPath,
                hash: result.hash,
                dirty: stillDirty,
                saving: false,
                savedAt: Date.now(),
                content: content,
              },
              panes:
                finalPath === pathAtStart
                  ? s.panes
                  : s.panes.map((pane) =>
                      pane.path === pathAtStart
                        ? { ...pane, path: finalPath }
                        : pane,
                    ),
            }
          : {},
      );
      if (finalPath !== pathAtStart) persistLayoutSoon();
      if (finalPath !== result.path) {
        rememberRecent(finalPath, displayName(finalPath));
        void current.refreshTree();
      }
      clearMissingNotice(spaceId, pathAtStart);
      clearMissingNotice(spaceId, finalPath);
      if (stillDirty) {
        removeDraft(spaceId, pathAtStart);
        removeDraft(spaceId, finalPath);
        scheduleDraftPersist();
      } else {
        removeDraft(spaceId, pathAtStart);
        removeDraft(spaceId, finalPath);
      }
    } catch (error) {
      const payload = await isIpcError(error);
      const current = useAppStore.getState();
      if (
        payload?.code === "CONFLICT" &&
        payload.conflictPath &&
        current.page &&
        current.page.path === pathAtStart
      ) {
        try {
          const conflict = await ipc.vaultRead(spaceId, payload.conflictPath);
          const stillDirty = editSeq !== seqAtStart;
          useAppStore.setState((s) =>
            s.page
              ? {
                  page: {
                    ...s.page,
                    path: conflict.path,
                    content: conflict.content,
                    hash: conflict.hash,
                    dirty: stillDirty,
                    saving: false,
                    savedAt: Date.now(),
                  },
                  panes: s.panes.map((pane) =>
                    pane.id === s.activePaneId
                      ? { ...pane, path: conflict.path }
                      : pane,
                  ),
                }
              : {},
          );
          persistLayoutSoon();
          clearMissingNotice(spaceId, pathAtStart);
          clearMissingNotice(spaceId, conflict.path);
          removeDraft(spaceId, pathAtStart);
          removeDraft(spaceId, conflict.path);
          if (stillDirty) scheduleDraftPersist();
          current.toast("页面在外部被修改，当前编辑已另存为冲突副本", "info");
          rememberRecent(conflict.path, displayName(conflict.path));
          void current.refreshTree();
          continue;
        } catch {
          // fall through to generic error handling
        }
      }
      useAppStore.setState((s) => (s.page ? { page: { ...s.page, saving: false } } : {}));
      persistDraftNow();
      current.toast(payload?.message ?? "保存失败", "error", {
        label: "重试",
        run: () => {
          void useAppStore.getState().flushSave();
        },
      });
      break;
    }
  }
  useAppStore.setState((s) => (s.page && s.page.saving ? { page: { ...s.page, saving: false } } : {}));
}

// The native command returns the relative trash path. Restore by ID only in
// the originating space, never by a potentially reused Markdown filename.
function undoTrash(spaceId: string, ids: string[]): ToastAction | undefined {
  if (!ids.length) return;
  return {
    label: "撤销",
    run: async () => {
      const store = useAppStore.getState();
      if (store.activeSpaceId !== spaceId) {
        store.toast("请回到原空间，在最近删除中恢复", "info");
        return;
      }
      const restored: string[] = [];
      for (const id of ids) {
        try {
          restored.push(await ipc.trashRestore(spaceId, id));
        } catch {
          // Another window or the library may have already restored this entry.
        }
      }
      if (useAppStore.getState().activeSpaceId !== spaceId) return;
      await store.refreshTree();
      if (useAppStore.getState().libraryOpen) await store.loadTrash();
      if (restored.length !== ids.length) {
        store.toast(`已恢复 ${restored.length} 项，其余请在最近删除中查看`, "info");
      } else {
        store.toast(ids.length === 1 ? `已恢复「${displayName(restored[0])}」` : `已恢复 ${ids.length} 项`, "success");
      }
    },
  };
}

export const useAppStore = create<AppStore>((set, get) => ({
  ready: false,
  bootError: null,
  configDir: "",
  spaces: [],
  activeSpaceId: null,
  tree: [],
  expanded: {},
  page: null,
  selectNewTitle: false,
  pageError: null,
  pageStats: { title: "", wordCount: { cjk: 0, words: 0, total: 0 } },
  outline: [],
  outlineOpen: true,
  mindMapOpen: false,
  whiteboard: null,
  findOpen: false,
  findSeed: "",
  paletteOpen: false,
  paletteForSplit: false,
  paletteSeed: "",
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
    favorites: [],
    shortcuts: {},
    language: "zh-CN",
    minimap: false,
  },
  sidebarWidth: 230,
  sidebarCollapsed: false,
  pageWidth: "standard",
  toasts: [],
  prompt: null,
  confirm: null,
  menu: null,
  backStack: [],
  forwardStack: [],
  searchInvalidatedAt: 0,
  auth: null,
  authBusy: false,
  localAi: null,
  bankIds: {},
  bankErrors: {},
  aiOpen: false,
  aiTurns: {},
  aiBooks: {},
  aiDrafts: {},
  askScope: SPACE_SCOPE,
  aiRequest: null,
  aiWrite: null,
  aiOrganize: null,
  syncSpaces: {},
  syncUnauthorized: false,
  settingsOpen: false,
  settingsPage: "appearance",
  shortcutsOpen: false,
  globalReplaceOpen: false,
  templatesOpen: false,
  templates: [],
  templatesLoading: false,
  libraryOpen: false,
  libraryTab: "spaces",
  trashEntries: [],
  trashLoading: false,
  historyOpen: false,
  historyEntries: [],
  historySnapshot: null,
  historyLoading: false,
  bookmarks: [],
  readonlyPaths: {},
  focusMode: false,
  quietWriting: false,
  typewriterMode: false,
  sourceMode: false,
  pinned: [],
  pageCustomizeOpen: false,
  selectedPaths: [],
  selectionAnchor: null,
  panes: [],
  activePaneId: null,
  vaultTick: 0,

  init: async () => {
    try {
      const boot = await ipc.bootstrap();
      const prefs = normalizePrefs(boot.prefs);
      applyAppearance(prefs);
      const registry = boot.registry;
      const activeSpaceId =
        registry.activeSpaceId ??
        registry.spaces.find((s) => s.id === registry.activeSpaceId)?.id ??
        registry.spaces[0]?.id ??
        null;
      set({
        ready: true,
        configDir: boot.configDir,
        spaces: registry.spaces,
        activeSpaceId,
        prefs,
        sidebarWidth: prefs.sidebarWidth,
        sidebarCollapsed: prefs.sidebarCollapsed,
        pageWidth: normalizeWidth(prefs.pageWidth),
      });
      applySpaceTheme(registry.spaces.find((space) => space.id === activeSpaceId));
      if (activeSpaceId) {
        await get().loadSpace(activeSpaceId);
      }
      const handler = (payload: VaultChange) => get().handleVaultChange(payload);
      if (isTauri()) {
        void onVaultChanged(handler);
      } else {
        mockOnVaultChanged(handler);
      }
      const askHandler = (payload: AskStreamPayload) => get().handleAskStream(payload);
      if (isTauri()) {
        void onAskStream(askHandler);
      } else {
        mockOnAskStream(askHandler);
      }
      const aiActionHandler = (payload: AiActionStreamPayload) =>
        get().handleAiActionStream(payload);
      if (isTauri()) {
        void onAiActionStream(aiActionHandler);
      } else {
        mockOnAiActionStream(aiActionHandler);
      }
      void get().refreshAuth();
      void get().refreshLocalAi();
      if (activeSpaceId) get().initAiForSpace(activeSpaceId);
      const syncHandler = (payload: SyncStatePayload) => get().handleSyncState(payload);
      if (isTauri()) {
        void onSyncState(syncHandler);
        void ipc.syncState().then(syncHandler).catch(() => {});
      } else {
        mockOnSyncState(syncHandler);
      }
    } catch (error) {
      const payload = await isIpcError(error);
      set({ ready: true, bootError: payload?.message ?? String(error) });
    }
  },

  loadSpace: async (spaceId, opts) => {
    if (get().activeSpaceId !== spaceId) {
      set({
        activeSpaceId: spaceId,
        askScope: SPACE_SCOPE,
        aiOrganize: null,
        tree: [],
        page: null,
        outline: [],
        pageStats: { title: "", wordCount: { cjk: 0, words: 0, total: 0 } },
        backStack: [],
        forwardStack: [],
        selectedPaths: [],
        selectionAnchor: null,
        panes: [],
        activePaneId: null,
        pageError: null,
      });
    }
    get().initAiForSpace(spaceId);
    const book = get().aiBooks[spaceId];
    if (book) set({ askScope: currentChatDraft(get())?.scope ?? resumedScope(book) });
    void get().refreshBookmarks();
    void get().refreshReadonly();
    void get().loadPins();
    applySpaceTheme(get().spaces.find((space) => space.id === spaceId));
    if (get().auth?.loggedIn) void get().readSpaceBank(spaceId);
    try {
      await ipc.spaceSetActive(spaceId).catch(() => {});
      if (get().activeSpaceId !== spaceId) return;
      let tree = await ipc.vaultTree(spaceId);
      if (get().activeSpaceId !== spaceId) return;
      const entry = get().spaces.find((space) => space.id === spaceId);
      tree = applyTreeOrder(tree, entry?.order);
      set({ tree });
      const validPaths = new Set(flattenPages(tree).map((node) => node.path));
      let panes: PaneInfo[] = [];
      if (entry?.layout?.panes?.length) {
        panes = entry.layout.panes.slice(0, 4).map((pane) => ({
          id: pane.id,
          path: pane.path && validPaths.has(pane.path) ? pane.path : null,
          size: pane.size > 0 ? pane.size : 1,
        }));
        panes = normalizePaneSizes(panes);
      }
      if (panes.length === 0) {
        panes = [{ id: nextPaneId(), path: null, size: 1 }];
      }
      const savedActive = entry?.layout?.activePaneId;
      const activePaneId =
        savedActive && panes.some((pane) => pane.id === savedActive)
          ? savedActive
          : panes[0].id;
      if (get().activeSpaceId !== spaceId) return;
      set({ panes, activePaneId });
      if (opts?.createStarter && flattenPages(tree).length === 0) {
        const created = await ipc.vaultCreatePage(spaceId, null, "从这里开始");
        const starter =
          "# 从这里开始\n\n折页是一个**本地优先**的个人知识库。每一页都是本地的 Markdown 文件。\n\n- 按 `⌘K` 打开命令栏\n- 按 `⌘N` 新建页面\n- 在空段输入 `/` 插入标题、列表、代码块、表格\n\n> 这一页可以删掉。\n";
        await ipc.vaultWrite(spaceId, created.path, starter, created.hash);
        tree = await ipc.vaultTree(spaceId);
        set({ tree });
        await get().openPage(created.path);
        return;
      }
      const activePane = panes.find((pane) => pane.id === activePaneId);
      if (activePane?.path) {
        const loaded = await navigatePane(() => ({ panes, activePaneId }));
        if (loaded !== false) return;
      } else if (panes.length > 1) {
        // 保留主动新建的空分屏，不用最近页面填充或抢走焦点。
        return;
      }
      const recent = get().prefs.recentPages.find(
        (r) => r.spaceId === spaceId && treeHasPath(tree, r.path),
      );
      if (recent) {
        await get().openPage(recent.path);
      }
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "加载空间失败", "error");
    }
  },

  replayGuide: async () => {
    const { spaces, prefs, activeSpaceId } = get();
    const sample = spaces.find((space) => space.id === prefs.guide?.spaceId);
    const first = "西湖的清晨.md";
    const start = async (existing?: SpaceEntry) => {
      try {
        await get().flushSave();
        if (get().activeSpaceId !== activeSpaceId) return;
        if (get().page?.dirty) {
          get().toast("请先保存当前页面，再重新开始引导", "error");
          return;
        }
        const entry = existing ?? await ipc.createGuideSpace();
        if (!existing) {
          set((state) => ({ spaces: [...state.spaces, entry] }));
          get().updatePrefs({ guide: { spaceId: entry.id, step: 0 } });
        }
        if (get().activeSpaceId !== activeSpaceId || get().page?.dirty) return;
        await get().switchSpace(entry.id);
        if (get().activeSpaceId !== entry.id) return;
        await get().openPage(first);
        if (get().activeSpaceId !== entry.id || get().page?.path !== first) return;
        set({ focusMode: false, sourceMode: false, aiOpen: false, mindMapOpen: false, findOpen: false });
        if (get().sidebarCollapsed) get().toggleSidebar();
        get().updatePrefs({ guide: { spaceId: entry.id, step: 1 } });
      } catch (error) {
        const payload = await isIpcError(error);
        get().toast(payload?.message ?? "无法打开杭州旅行示例", "error");
      }
    };

    get().setSettingsOpen(false);
    if (sample) {
      try {
        const tree = await ipc.vaultTree(sample.id);
        if (get().activeSpaceId !== activeSpaceId) return;
        if (treeHasPath(tree, first) && treeHasPath(tree, "出行清单.md")) {
          return start(sample);
        }
      } catch {
        // A removed or offline folder must never be repopulated in place.
      }
    }
    get().askConfirm({
      title: "创建杭州旅行示例？",
      message: (sample ? "原示例暂不可用或缺少引导页面。" : "") +
        "折页会在本机新建一个独立空间，用三篇旅行笔记带你体验编辑、清单和 AI 问答。已有文件不会被覆盖。",
      confirmLabel: "创建并开始",
      onConfirm: () => start(),
    });
  },

  switchSpace: async (spaceId) => {
    if (get().activeSpaceId === spaceId) return;
    const request = ++paneNavigation;
    await get().flushSave();
    if (request !== paneNavigation || get().page?.dirty) return;
    set({
      page: null,
      tree: [],
      outline: [],
      panes: [],
      activePaneId: null,
      pageError: null,
      pageStats: { title: "", wordCount: { cjk: 0, words: 0, total: 0 } },
    });
    await get().loadSpace(spaceId);
  },

  refreshTree: async () => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    try {
      const tree = await ipc.vaultTree(spaceId);
      if (get().activeSpaceId === spaceId) {
        const entry = get().spaces.find((space) => space.id === spaceId);
        set({ tree: applyTreeOrder(tree, entry?.order) });
      }
    } catch {
      // transient file-system races are not worth a toast
    }
  },

  openPage: async (path, opts) => {
    if (get().page?.path === path) {
      paneNavigation += 1;
      return;
    }
    await navigatePane((state) => paneForFile(state, path), opts ?? {});
  },

  activatePane: async (id) => {
    if (get().activePaneId === id) {
      paneNavigation += 1;
      return;
    }
    await navigatePane(({ panes }) => ({ panes, activePaneId: id }));
  },

  addPane: async (path, position) => {
    const copyCurrent = path === undefined || path === get().page?.path;
    await navigatePane((state) => {
      const currentPath = state.page?.path ?? null;
      const targetPath = copyCurrent ? currentPath : path;
      if (targetPath && targetPath !== currentPath) {
        const existing = state.panes.find((pane) => pane.path === targetPath);
        if (existing) return { panes: state.panes, activePaneId: existing.id };
      }
      if (state.panes.length >= 4) {
        state.toast("最多 4 个分屏面板", "info");
        return;
      }
      const existing = state.panes.length
        ? state.panes
        : [{ id: nextPaneId(), path: currentPath, size: 1 }];
      const at = typeof position === "number"
        ? Math.max(0, Math.min(existing.length, position))
        : existing.length;
      const activePaneId = nextPaneId();
      const size = 1 / (existing.length + 1);
      const panes = normalizePaneSizes(existing).map((pane) => ({
        ...pane, size: pane.size * (1 - size),
      }));
      panes.splice(at, 0, { id: activePaneId, path: targetPath, size });
      return { panes, activePaneId };
    });
  },

  closePane: async (id) => {
    const state = get();
    if (state.panes.length <= 1 || !state.panes.some((pane) => pane.id === id)) return;
    if (id !== state.activePaneId) {
      set({ panes: normalizePaneSizes(state.panes.filter((pane) => pane.id !== id)) });
      persistLayoutSoon();
      return;
    }
    await navigatePane((current) => {
      const index = current.panes.findIndex((pane) => pane.id === id);
      if (index < 0 || current.panes.length <= 1) return;
      const panes = normalizePaneSizes(current.panes.filter((pane) => pane.id !== id));
      return { panes, activePaneId: panes[Math.min(index, panes.length - 1)].id };
    });
  },

  focusNextPane: async () => {
    const state = get();
    if (state.panes.length <= 1) return;
    const index = state.panes.findIndex((pane) => pane.id === state.activePaneId);
    const next = state.panes[(index + 1) % state.panes.length];
    if (next) await get().activatePane(next.id);
  },

  openPageInPane: async (paneId, path) => {
    if (!get().panes.some((pane) => pane.id === paneId)) return;
    if (paneId === get().activePaneId) {
      await get().openPage(path);
      return;
    }
    await navigatePane((state) => paneForFile(state, path, paneId));
  },

  setPaneSizes: (sizes, persist = true) => {
    const panes = get().panes;
    if (sizes.length !== panes.length) return;
    if (sizes.some((size) => !Number.isFinite(size) || size <= 0)) return;
    set({
      panes: normalizePaneSizes(
        panes.map((pane, index) => ({ ...pane, size: sizes[index] })),
      ),
    });
    if (persist) persistLayoutSoon();
  },

  newPage: async (parentRel) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    await get().flushSave();
    const parent =
      parentRel === undefined
        ? state.page
          ? dirname(state.page.path)
          : null
        : parentRel;
    try {
      const created = await ipc.vaultCreatePage(spaceId, parent, null);
      await get().refreshTree();
      await get().openPage(created.path, { selectNewTitle: true });
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "新建页面失败", "error");
    }
  },

  newFolder: (parentRel) => {
    const state = get();
    const parent =
      parentRel === undefined
        ? state.page
          ? dirname(state.page.path)
          : null
        : parentRel;
    state.askText({
      title: "新建文件夹",
      initial: "",
      confirmLabel: "创建",
      placeholder: "文件夹名称",
      onSubmit: async (value) => {
        const spaceId = get().activeSpaceId;
        if (!spaceId) return;
        try {
          const created = await ipc.vaultCreateFolder(spaceId, parent, value);
          const expanded = { ...get().expanded };
          let prefix = "";
          for (const part of created.split("/")) {
            prefix = prefix ? `${prefix}/${part}` : part;
            expanded[prefix] = true;
          }
          set({ expanded });
          await get().refreshTree();
        } catch (error) {
          const payload = await isIpcError(error);
          get().toast(payload?.message ?? "新建文件夹失败", "error");
        }
      },
    });
  },

  importFiles: async () => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const parent = state.page ? dirname(state.page.path) : null;
    let sources: Awaited<ReturnType<typeof pickImportFiles>>;
    try {
      sources = await pickImportFiles();
    } catch (error) {
      const payload = await isIpcError(error);
      state.toast(payload?.message ?? "无法打开文件选择器", "error");
      return;
    }
    if (!sources.length) return;
    await get().flushSave();
    let first: ImportedPage | null = null;
    let importedCount = 0;
    let warningCount = 0;
    const failures: string[] = [];
    for (const source of sources) {
      try {
        const page = source.path
          ? await ipc.vaultImportPath(spaceId, parent, source.path)
          : source.dataBase64 != null
            ? await ipc.vaultImportFileData(spaceId, parent, source.name, source.dataBase64)
            : null;
        if (!page) continue;
        if (!first) first = page;
        importedCount += 1;
        if (page.warning) warningCount += 1;
      } catch (error) {
        const payload = await isIpcError(error);
        failures.push(`${source.name}${payload?.message ? `：${payload.message}` : ""}`);
      }
    }
    await get().refreshTree();
    if (first) await get().openPage(first.path);
    if (failures.length) {
      get().toast(
        `导入失败：${failures[0]}${failures.length > 1 ? ` 等 ${failures.length} 项` : ""}`,
        "error",
      );
    } else if (importedCount > 0) {
      const summary =
        importedCount === 1 && first
          ? `已导入为页面：${first.title}`
          : `已导入 ${importedCount} 篇页面`;
      get().toast(
        warningCount > 0 ? `${summary}（${warningCount} 篇未能提取正文，原文已保留）` : summary,
        warningCount > 0 ? "info" : "success",
      );
    }
  },

  importLink: () => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const parent = state.page ? dirname(state.page.path) : null;
    state.askText({
      title: "保存链接为页面",
      initial: "",
      confirmLabel: "保存",
      placeholder: "https://example.com/article",
      onSubmit: async (value) => {
        const url = value.trim();
        if (!/^https?:\/\//i.test(url)) {
          get().toast("请输入有效的 http(s) 链接", "error");
          return;
        }
        try {
          await get().flushSave();
          const page = await ipc.vaultImportLink(spaceId, parent, url);
          await get().refreshTree();
          await get().openPage(page.path);
          get().toast(`已保存为页面：${page.title}`, "success");
        } catch (error) {
          const payload = await isIpcError(error);
          get().toast(payload?.message ?? "保存链接失败", "error");
        }
      },
    });
  },

  openAiOrganize: (paths) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const candidates =
      paths ??
      (state.selectedPaths.length > 0
        ? state.selectedPaths
        : state.page
          ? [state.page.path]
          : []);
    const seen = new Set<string>();
    const pagePaths = candidates.filter((path) => {
      const lower = path.toLowerCase();
      if (!lower.endsWith(".md") && !lower.endsWith(".markdown")) return false;
      if (lower.endsWith(".db.md")) return false;
      if (seen.has(path)) return false;
      seen.add(path);
      return true;
    });
    if (!pagePaths.length) {
      state.toast("请先选择至少一篇要整理的页面", "info");
      return;
    }
    if (pagePaths.length > 12) {
      state.toast("一次最多整理 12 篇页面，请减少选择", "info");
      return;
    }
    set({ aiOrganize: { spaceId, paths: pagePaths } });
  },

  closeAiOrganize: () => set({ aiOrganize: null }),

  renameEntry: (path) => {
    const current = basename(path);
    get().askText({
      title: "重命名",
      initial: current,
      confirmLabel: "保存",
      onSubmit: async (value) => {
        const state = get();
        const spaceId = state.activeSpaceId;
        if (!spaceId || !value.trim()) return;
        try {
          const newPath = await ipc.vaultRename(spaceId, path, value.trim());
          followMovedPath(spaceId, path, newPath);
          const page = get().page;
          const mapPath = (value: string | null): string | null => {
            if (!value) return value;
            if (value === path) return newPath;
            if (value.startsWith(`${path}/`)) {
              return newPath + value.slice(path.length);
            }
            return value;
          };
          if (page) {
            if (page.path === path) {
              set({ page: { ...page, path: newPath } });
              rememberRecent(newPath, displayName(newPath));
            } else if (page.path.startsWith(`${path}/`)) {
              const replaced = newPath + page.path.slice(path.length);
              set({ page: { ...page, path: replaced } });
              rememberRecent(replaced, displayName(replaced));
            }
          }
          set((current) => ({
            panes: current.panes.map((pane) => ({
              ...pane,
              path: mapPath(pane.path),
            })),
          }));
          persistLayoutSoon();
          await get().refreshTree();
        } catch (error) {
          const payload = await isIpcError(error);
          get().toast(payload?.message ?? "重命名失败", "error");
        }
      },
    });
  },

  trashEntry: (path) => {
    const name = basename(path);
    const normalized = path.replace(/\\/g, "/");
    const confirmMove = (references?: CardReference[]) => {
      const refs = references ?? [];
      const message =
        refs.length > 0
          ? `有 ${refs.length} 个页面引用这张卡片（${refs
              .slice(0, 3)
              .map((ref) => ref.path)
              .join("、")}${refs.length > 3 ? " 等" : ""}）。移入最近删除后这些引用会失效。文件会保存在空间的最近删除中。`
          : "文件会从当前文件夹移走，保存在空间的最近删除中。";
      get().askConfirm({
        title: `把「${name}」移到最近删除？`,
        message,
        confirmLabel: "移到最近删除",
        danger: true,
        onConfirm: async () => {
        const state = get();
        const spaceId = state.activeSpaceId;
        if (!spaceId) return;
        try {
          const page = state.page;
          const affectsOpen = Boolean(
            page && (page.path === path || page.path.startsWith(`${path}/`)),
          );
          const trashed = await ipc.vaultTrash(spaceId, path);
          const clearsPath = (value: string | null) =>
            Boolean(
              value &&
                (value === path || value.startsWith(`${path}/`)),
            );
          set((current) => ({
            panes: current.panes.map((pane) =>
              clearsPath(pane.path) ? { ...pane, path: null } : pane,
            ),
          }));
          if (get().panes.some((pane) => pane.id === get().activePaneId && pane.path === null)) {
            editSeq += 1;
          }
          if (affectsOpen) {
            if (saveTimer) {
              clearTimeout(saveTimer);
              saveTimer = null;
            }
            set({ page: null, outline: [], pageStats: { title: "", wordCount: { cjk: 0, words: 0, total: 0 } } });
          }
          persistLayoutSoon();
          await get().refreshTree();
          get().toast("已移到最近删除", "info", undoTrash(spaceId, [basename(trashed)]));
        } catch (error) {
          const payload = await isIpcError(error);
          get().toast(payload?.message ?? "删除失败", "error");
        }
      },
    });
    };
    const spaceId = get().activeSpaceId;
    if (spaceId && normalized.startsWith("卡片/") && normalized.toLowerCase().endsWith(".md")) {
      void ipc
        .cardsReferences(spaceId, normalized)
        .then((refs) => confirmMove(refs))
        .catch(() => confirmMove());
    } else {
      confirmMove();
    }
  },

  createSpaceFromFolder: async (folder) => {
    await get().flushSave();
    try {
      const entry = await ipc.spaceCreate(folder);
      const registry = await ipc.spacesList();
      set({
        spaces: registry.spaces,
        activeSpaceId: entry.id,
        page: null,
        tree: [],
        outline: [],
        panes: [],
        activePaneId: null,
        pageError: null,
        backStack: [],
        forwardStack: [],
      });
      await get().loadSpace(entry.id, { createStarter: true });
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "创建空间失败", "error");
    }
  },

  addExistingSpaceFromFolder: async (folder) => {
    await get().flushSave();
    try {
      const entry = await ipc.spaceAddExisting(folder);
      const registry = await ipc.spacesList();
      set({
        spaces: registry.spaces,
        activeSpaceId: entry.id,
        page: null,
        tree: [],
        outline: [],
        panes: [],
        activePaneId: null,
        pageError: null,
        backStack: [],
        forwardStack: [],
      });
      await get().loadSpace(entry.id);
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "添加空间失败", "error");
    }
  },

  removeSpace: (spaceId) => {
    const entry = get().spaces.find((s) => s.id === spaceId);
    if (!entry) return;
    get().askConfirm({
      title: `从折页移除「${entry.name}」？`,
      message: "只取消登记并停止同步，不会删除本地文件夹，也不会删除远端记忆库。",
      confirmLabel: "移除",
      danger: true,
      onConfirm: async () => {
        try {
          await get().flushSave();
          const registry = await ipc.spaceRemove(spaceId);
          set({
            spaces: registry.spaces,
            activeSpaceId: registry.activeSpaceId ?? null,
            page: null,
            tree: [],
            outline: [],
            panes: [],
            activePaneId: null,
            pageError: null,
            backStack: [],
            forwardStack: [],
          });
          const next = registry.activeSpaceId ?? registry.spaces[0]?.id;
          if (next) await get().loadSpace(next);
        } catch (error) {
          const payload = await isIpcError(error);
          get().toast(payload?.message ?? "移除空间失败", "error");
        }
      },
    });
  },

  markDirty: () => {
    const page = get().page;
    if (!page) return;
    editSeq += 1;
    if (!page.dirty) {
      set((s) => (s.page ? { page: { ...s.page, dirty: true } } : {}));
    }
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void get().flushSave();
    }, 700);
    scheduleDraftPersist();
  },

  flushDraft: () => {
    persistDraftNow();
  },

  flushSave: async () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!get().page?.dirty) {
      if (savingPromise) await savingPromise;
      return;
    }
    if (!savingPromise) {
      savingPromise = runSaves().finally(() => {
        savingPromise = null;
      });
    }
    await savingPromise;
  },

  reloadCurrentPage: async () => {
    const { page, activeSpaceId } = get();
    if (!page || !activeSpaceId) return;
    const doReload = async () => {
      try {
        const seq = editSeq;
        const disk = await ipc.vaultRead(activeSpaceId, page.path);
        if (get().activeSpaceId !== activeSpaceId || get().page !== page || seq !== editSeq) return;
        editSeq += 1;
        removeDraft(activeSpaceId, page.path);
        clearMissingNotice(activeSpaceId, page.path);
        set((s) =>
          s.page
            ? {
                page: {
                  ...s.page,
                  content: disk.content,
                  hash: disk.hash,
                  dirty: false,
                  saving: false,
                  version: s.page.version + 1,
                  savedAt: disk.modifiedMs,
                },
              }
            : {},
        );
        get().toast("已从磁盘重新载入", "info");
      } catch (error) {
        const payload = await isIpcError(error);
        get().toast(payload?.message ?? "重新载入失败", "error");
      }
    };
    if (page.dirty) {
      get().askConfirm({
        title: "重新载入页面？",
        message: "未保存的修改会丢失，编辑器会回到磁盘上的版本。",
        confirmLabel: "重新载入",
        danger: true,
        onConfirm: doReload,
      });
      return;
    }
    await doReload();
  },

  refreshAuth: async () => {
    try {
      const auth = await ipc.authStatus();
      bankInFlight.clear();
      set({ auth, bankIds: {}, bankErrors: {}, syncSpaces: {}, syncUnauthorized: false });
      if (auth.loggedIn) {
        const active = get().activeSpaceId;
        if (active) void get().readSpaceBank(active);
      }
    } catch {
      bankInFlight.clear();
      set({ auth: { loggedIn: false, prefix: null, memoryBase: "" }, bankIds: {}, bankErrors: {}, syncSpaces: {} });
    }
  },

  refreshLocalAi: async () => {
    try {
      const localAi = await ipc.localAiStatus();
      set({ localAi });
    } catch (error) {
      const payload = await isIpcError(error);
      set({
        localAi: {
          available: false,
          provider: null,
          model: null,
          reason: payload?.message ?? "无法读取 AI 模型配置",
        },
      });
    }
  },

  login: async () => {
    if (get().authBusy) return;
    set({ authBusy: true });
    try {
      const auth = await ipc.authLogin();
      bankInFlight.clear();
      set({ auth, authBusy: false, bankIds: {}, bankErrors: {}, syncSpaces: {}, syncUnauthorized: false });
      await get().refreshLocalAi();
      get().toast("已登录 ZMZAI 账号", "success");
      void get().readSpaceBank();
    } catch (error) {
      const payload = await isIpcError(error);
      set({ authBusy: false });
      get().toast(payload?.message ?? "登录失败，请重试", "error");
    }
  },

  logout: async () => {
    if (get().aiRequest) get().stopAi();
    try {
      const auth = await ipc.authLogout();
      bankInFlight.clear();
      set({ auth, bankIds: {}, bankErrors: {}, syncSpaces: {}, syncUnauthorized: false });
      await get().refreshLocalAi();
      get().toast("已退出 ZMZAI 账号", "info");
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "退出登录失败", "error");
    }
  },

  readSpaceBank: async (spaceId) => {
    const target = spaceId ?? get().activeSpaceId;
    const auth = get().auth;
    if (!target || !auth?.loggedIn) return null;
    const cached = get().bankIds[target];
    if (cached) return cached;
    const inflight = bankInFlight.get(target);
    if (inflight) return inflight;
    const promise = (async () => {
      try {
        const bankId = await ipc.spaceBankId(target);
        if (!bankId || get().auth !== auth) return null;
        set((state) => ({
          bankIds: { ...state.bankIds, [target]: bankId },
          bankErrors: { ...state.bankErrors, [target]: "" },
        }));
        return bankId;
      } catch (error) {
        const payload = await isIpcError(error);
        if (get().auth !== auth) return null;
        const message = aiError(payload?.message ?? "无法连接记忆库");
        set((state) => ({
          bankErrors: { ...state.bankErrors, [target]: message },
        }));
        if (payload?.code === "UNAUTHENTICATED") void get().refreshAuth();
        return null;
      } finally {
        if (get().auth === auth) bankInFlight.delete(target);
      }
    })();
    bankInFlight.set(target, promise);
    return promise;
  },

  toggleAi: (open) => {
    const next = open ?? !get().aiOpen;
    set(next ? { aiOpen: true, mindMapOpen: false } : { aiOpen: false });
    if (!next) return;
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    get().initAiForSpace(spaceId);
    void get().refreshLocalAi();
  },

  initAiForSpace: (spaceId) => {
    if (!spaceId || get().aiTurns[spaceId]) return;
    set(displayChat(get(), spaceId, loadBook(spaceId, restoreTurn)));
  },

  setChatInput: (text) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const key = draftKey(spaceId, state.aiBooks[spaceId]);
    set({ aiDrafts: { ...state.aiDrafts, [key]: { text, scope: state.askScope } } });
  },

  setAskScope: (askScope) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const key = draftKey(spaceId, state.aiBooks[spaceId]);
    set({ askScope, aiDrafts: { ...state.aiDrafts, [key]: { text: state.aiDrafts[key]?.text ?? "", scope: askScope } } });
  },

  openComparison: () => {
    const { selectedPaths, page, toast, aiRequest } = get();
    if (aiRequest) return toast("请等当前问答结束后再对比", "info");
    if (selectedPaths.length > MAX_ASK_PAGES || !selectedPaths.every(isAskPage)) {
      toast("请选择最多 6 篇 Markdown 页面，排除文件夹和数据库", "info");
      return;
    }
    const paths = selectedPaths.length ? selectedPaths : page && isAskPage(page.path) ? [page.path] : [];
    get().setAskScope({ kind: "selected", paths: [...paths], compare: true });
    get().toggleAi(true);
  },

  sendAiMessage: async (text, requested) => {
    const trimmed = text.trim();
    const spaceId = get().activeSpaceId;
    if (!trimmed || !spaceId) return;
    get().initAiForSpace(spaceId);
    const state = get();
    if (!canUseAi(state)) {
      state.setSettingsOpen(true, "ai");
      return;
    }
    if (state.aiRequest) return;
    const scope = requested ?? (state.askScope.kind === "current"
      ? { ...state.askScope, paths: state.page ? [state.page.path] : [] }
      : state.askScope);
    const problem = scopeError(scope, true);
    if (problem) {
      state.toast(problem, "info");
      return;
    }
    const existing = state.aiTurns[spaceId] ?? [];
    const historyScope = state.localAi?.historyScope;
    const recent = existing
      .flatMap((turn, i) => {
        const question = existing[i - 1];
        if (turn.role !== "assistant" || turn.channel === "memory" || question?.role !== "user" ||
            turn.historyScope !== historyScope ||
            !sameAskScope(turn.scope, scope) || !sameAskScope(question.scope, scope) ||
            !turn.content.trim() || turn.error || turn.stopped || turn.streaming) return [];
        return [question, turn];
      })
      .slice(-6);
    const userTurn: AiTurn = {
      id: makeId(),
      role: "user",
      content: trimmed,
      scope,
      createdAt: Date.now(),
    };
    const assistantTurn: AiTurn = {
      id: makeId(),
      role: "assistant",
      content: "",
      channel: "local",
      historyScope,
      scope,
      streaming: true,
      createdAt: Date.now(),
    };
    const turns = [...existing, userTurn, assistantTurn];
    const requestId = makeId();
    const aiDrafts = { ...state.aiDrafts };
    const key = draftKey(spaceId, state.aiBooks[spaceId]);
    // Retrying a failed response must not discard an unrelated typed draft.
    if (!aiDrafts[key]?.text || aiDrafts[key].text.trim() === trimmed) delete aiDrafts[key];
    set({
      ...saveChat(state, spaceId, turns),
      aiDrafts,
      aiRequest: { requestId, spaceId, turnId: assistantTurn.id },
    });
    const fail = (message: string) => {
      const current = get();
      if (current.aiRequest?.requestId !== requestId) return;
      const updated = (current.aiTurns[spaceId] ?? []).map((turn) =>
        turn.id === assistantTurn.id
          ? finishAskTurn({ ...turn, error: aiError(message) })
          : turn,
      );
      set((s) => ({
        ...saveChat(s, spaceId, updated),
        ...(s.aiRequest?.requestId === requestId ? { aiRequest: null } : {}),
      }));
    };
    try {
      await get().flushSave();
      // After a rename another note can reuse exactly the same path. Treat
      // uncertain identity as a new context rather than replaying old text.
      const identities = new Map<string, Promise<string | null>>();
      const checks: Promise<boolean>[] = [];
      if (scope.kind !== "space") {
        for (const turn of recent) {
          if (turn.role !== "assistant") continue;
          // Legacy or incomplete histories cannot establish page identity.
          for (const path of scope.paths) {
            const id = turn.sources?.find(s => s.bankId === "local" && s.path === path)?.pageId;
            if (!id || turn.sources?.length !== scope.paths.length) {
              checks.push(Promise.resolve(false));
              break;
            }
            const resolved = identities.get(id) ?? ipc.aiOrganizeSourcePath(spaceId, id).catch(() => null);
            identities.set(id, resolved);
            checks.push(resolved.then(current => current === path));
          }
        }
      }
      const history: AskHistoryTurn[] = (await Promise.all(checks)).every(Boolean)
        ? recent.map(({ role, content }) => ({ role, content: content.trim().slice(0, 4000) })) : [];
      if (get().aiRequest?.requestId !== requestId) return;
      if (get().activeSpaceId !== spaceId || get().page?.dirty) {
        fail("空间已切换或页面尚未保存，请确认后重试");
        return;
      }
      await ipc.askStart(requestId, spaceId, trimmed, history, historyScope ?? "", scope);
    } catch (error) {
      const payload = await isIpcError(error);
      if (payload?.code === "UNAUTHENTICATED") {
        fail("登录已失效，请重新登录");
        void get().refreshAuth();
      } else {
        fail(payload?.message ?? "发送失败，请重试");
      }
      void get().refreshLocalAi();
    }
  },

  stopAi: () => {
    const request = get().aiRequest;
    if (!request) return;
    void ipc.askCancel(request.requestId).catch(() => {});
    const turns = (get().aiTurns[request.spaceId] ?? []).map((turn) =>
      turn.id === request.turnId
        ? finishAskTurn({ ...turn, stopped: true })
        : turn,
    );
    set((state) => ({
      ...saveChat(state, request.spaceId, turns),
      aiRequest: null,
    }));
  },

  newAiChat: () => {
    const state = get();
    const id = state.activeSpaceId;
    if (!id || state.aiRequest?.spaceId === id) return;
    const book = state.aiBooks[id];
    if (!book?.activeId) return;
    set(displayChat(state, id, saveBook(id, { ...book, activeId: null })));
  },

  selectAiChat: (chatId) => {
    const state = get();
    const id = state.activeSpaceId;
    if (!id || state.aiRequest?.spaceId === id) return;
    const book = state.aiBooks[id];
    if (!book || book.activeId === chatId || !book.chats.some((c) => c.id === chatId)) return;
    set(displayChat(state, id, saveBook(id, { ...book, activeId: chatId })));
  },

  renameAiChat: (chatId, value) => {
    const state = get();
    const id = state.activeSpaceId;
    const title = chatTitle(value);
    if (!id || state.aiRequest?.spaceId === id || !title) return;
    const book = state.aiBooks[id];
    if (!book?.chats.some((c) => c.id === chatId)) return;
    const chats = book.chats.map((c) => c.id === chatId ? { ...c, title } : c);
    const saved = saveBook(id, { ...book, chats });
    set({ aiBooks: { ...state.aiBooks, [id]: saved } });
  },

  deleteAiChat: (chatId) => {
    const state = get();
    const id = state.activeSpaceId;
    if (!id || state.aiRequest?.spaceId === id) return;
    const book = state.aiBooks[id];
    if (!book?.chats.some((c) => c.id === chatId)) return;
    const chats = book.chats.filter((c) => c.id !== chatId);
    const next = saveBook(id, { ...book, chats, activeId: book.activeId === chatId ? null : book.activeId });
    if (next.issue) {
      state.toast("无法更新本机记录，对话尚未删除", "error");
      return;
    }
    const aiDrafts = { ...state.aiDrafts };
    delete aiDrafts[draftKey(id, { ...book, activeId: chatId })];
    set({ ...displayChat(state, id, next), aiDrafts });
  },

  retryAi: async (turnId) => {
    const { activeSpaceId: spaceId, aiRequest, aiTurns } = get();
    if (!spaceId || aiRequest) return;
    const turns = aiTurns[spaceId] ?? [];
    const index = turns.findIndex((turn) => turn.id === turnId);
    const question = turns[index - 1];
    if (question?.role !== "user") return;
    const original = turns[index];
    const scope = original.scope ?? SPACE_SCOPE;
    const problem = scopeError(scope, Boolean(get().localAi?.available));
    if (original.channel === "memory") {
      get().toast("请在「记忆与资料」重新选择范围后提问", "info");
      return;
    }
    if (problem || !canUseAi(get()) || original.historyScope !== get().localAi?.historyScope) {
      get().toast(problem ?? "使用的模型已变更，请确认资料后重新提问", "info");
      return;
    }
    // A retry uses the original pages, even if a different page is open now.
    const paths = [...scope.paths];
    try {
      for (const [i, path] of paths.entries()) {
        const id = original.sources?.find((source) => source.path === path)?.pageId;
        if (!id) continue;
        const resolved = await ipc.aiOrganizeSourcePath(spaceId, id);
        if (!resolved) throw new Error();
        paths[i] = resolved;
      }
    } catch {
      get().toast("找不到原来的来源页，请重新选择页面", "info");
      return;
    }
    const current = get();
    if (current.activeSpaceId !== spaceId || current.aiRequest || current.aiTurns[spaceId] !== turns ||
        current.localAi?.historyScope !== original.historyScope) return;
    // Only replace the final pair. Retrying an older question preserves later messages.
    if (index === turns.length - 1) {
      set({ aiTurns: { ...current.aiTurns, [spaceId]: turns.slice(0, index - 1) } });
    }
    await get().sendAiMessage(question.content, { ...scope, paths });
  },

  openAiWrite: (action, selection, range, context = "") => {
    void get().refreshLocalAi();
    set({
      aiWrite: {
        spaceId: get().activeSpaceId,
        pagePath: get().page?.path,
        action,
        selection,
        context,
        instruction: "",
        targetLang: "English",
        result: "",
        status: "editing",
        error: "",
        requestId: null,
        from: range?.from ?? null,
        to: range?.to ?? null,
      },
    });
  },

  setAiWriteFields: (patch) => {
    const current = get().aiWrite;
    if (!current || current.requestId) return;
    if (patch.action === current.action && Object.keys(patch).length === 1) return;
    set({ aiWrite: { ...current, ...patch, result: "", error: "", status: "editing" } });
  },

  startAiWrite: async () => {
    const current = get().aiWrite;
    if (!current || current.requestId) return;
    if (!current.selection.trim()) {
      set({ aiWrite: { ...current, status: "error", error: "请先选中要处理的文本" } });
      return;
    }
    if (current.action === "custom" && !current.instruction.trim()) {
      set({ aiWrite: { ...current, status: "error", error: "请填写自定义指令" } });
      return;
    }
    const requestId = makeId();
    set({
      aiWrite: { ...current, status: "streaming", result: "", error: "", requestId },
    });
    try {
      await ipc.aiActionStart(
        requestId,
        current.action,
        current.selection,
        current.context || null,
        current.action === "custom" ? current.instruction.trim() : null,
        current.action === "translate" ? current.targetLang.trim() : null,
      );
    } catch (error) {
      const payload = await isIpcError(error);
      const state = get().aiWrite;
      if (state && state.requestId === requestId) {
        set({
          aiWrite: {
            ...state,
            status: "error",
            error: aiError(payload?.message ?? "AI 写作失败"),
            requestId: null,
          },
        });
      }
      if (payload?.code === "UNAUTHENTICATED") void get().refreshAuth();
    }
  },

  stopAiWrite: () => {
    const state = get().aiWrite;
    if (!state) return;
    if (state.requestId) void ipc.aiActionCancel(state.requestId).catch(() => {});
    if (state.status === "streaming") {
      set({ aiWrite: { ...state, status: "stopped", requestId: null } });
    }
  },

  closeAiWrite: () => {
    const state = get().aiWrite;
    if (state?.requestId) void ipc.aiActionCancel(state.requestId).catch(() => {});
    set({ aiWrite: null });
  },

  retryAiWrite: async () => {
    await get().startAiWrite();
  },

  applyAiWrite: (mode) => {
    const state = get().aiWrite;
    if (!state || state.status !== "done" || !state.result.trim()) return;
    if (get().activeSpaceId !== state.spaceId || get().page?.path !== state.pagePath) {
      get().toast("页面已切换，请重新选择原文", "error");
      return;
    }
    const ok = applyAiResultToEditor(
      state.from, state.to, state.result, mode, state.selection,
    );
    if (!ok) {
      get().toast("原文已变化或不可编辑，请重新选择可编辑的文本", "error");
      return;
    }
    set({ aiWrite: null });
    get().toast(mode === "replace" ? "已替换选区 · ⌘Z 撤销" : "已插入下方 · ⌘Z 撤销");
  },

  handleAiActionStream: (payload) => {
    const state = get().aiWrite;
    if (!state || !state.requestId || state.requestId !== payload.requestId) return;
    if (payload.event === "delta") {
      const text = typeof payload.data.text === "string" ? payload.data.text : "";
      const result = state.result + text;
      if (isWebPage(result)) {
        void ipc.aiActionCancel(payload.requestId).catch(() => {});
        set({ aiWrite: { ...state, result: "", status: "error", error: invalidResponse, requestId: null } });
      } else if (text) set({ aiWrite: { ...state, result } });
    } else if (payload.event === "done") {
      if (payload.data.llmDisabled || !state.result.trim()) {
        set({
          aiWrite: {
            ...state,
            status: "error",
            error: payload.data.llmDisabled ? "远程 Memory 尚未配置模型" : "模型未返回内容，请重试",
            requestId: null,
          },
        });
      } else {
        set({ aiWrite: { ...state, status: "done", requestId: null } });
      }
    } else if (payload.event === "error") {
      const message =
        typeof payload.data.message === "string" ? payload.data.message : "AI 写作失败";
      set({
        aiWrite: { ...state, status: "error", error: aiError(message), requestId: null },
      });
    }
  },

  saveAnswerAsPage: async (turnId) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const turn = (state.aiTurns[spaceId] ?? []).find((item) => item.id === turnId);
    if (!turn || turn.role !== "assistant" || turn.streaming || turn.stopped || turn.error || !turn.content.trim()) return;
    await get().flushSave();
    if (get().activeSpaceId !== spaceId || get().page?.dirty) return;
    const title = turn.scope?.compare ? "文档对比" : "AI 回答";
    try {
      const sources = await Promise.all((turn.sources ?? []).map(async (source) => {
        if (turn.channel !== "local" || !source.pageId) return source;
        const path = await ipc.aiOrganizeSourcePath(spaceId, source.pageId);
        return path ? { ...source, path } : { ...source, path: undefined, text: `${source.path}（已移除）` };
      }));
      const content = answerMarkdown(title, turn.content, sources);
      if (get().activeSpaceId !== spaceId) return;
      const created = await ipc.vaultCreatePage(spaceId, null, title);
      await ipc.vaultWrite(spaceId, created.path, content, created.hash);
      if (get().activeSpaceId !== spaceId) return;
      await get().refreshTree();
      if (get().activeSpaceId !== spaceId) return;
      await get().openPage(created.path);
      get().toast(`${title}已存为页面：${created.path}`);
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "保存回答失败", "error");
    }
  },

  handleAskStream: (payload) => {
    const request = get().aiRequest;
    if (!request || request.requestId !== payload.requestId) return;
    const { spaceId, turnId } = request;
    const patchTurn = (
      patch: Partial<AiTurn> | ((turn: AiTurn) => Partial<AiTurn>),
      finish = false,
    ) => {
      const state = get();
      const turns = (state.aiTurns[spaceId] ?? []).map((turn) => {
        if (turn.id !== turnId) return turn;
        const next = typeof patch === "function" ? patch(turn) : patch;
        const updated = { ...turn, ...next };
        return finish ? finishAskTurn(updated) : updated;
      });
      // A scoped request may carry several thousand characters of source
      // snapshots. Avoid rewriting the entire chat for every streamed token.
      if (finish) set({ ...saveChat(state, spaceId, turns), aiRequest: null });
      else set({ aiTurns: { ...state.aiTurns, [spaceId]: turns } });
    };
    switch (payload.event) {
      case "sources": {
        const sources = Array.isArray(payload.data.sources)
          ? (payload.data.sources as AskSource[])
          : [];
        patchTurn({ sources });
        break;
      }
      case "delta": {
        const text = typeof payload.data.text === "string" ? payload.data.text : "";
        if (!text) return;
        const turn = get().aiTurns[spaceId]?.find((item) => item.id === turnId);
        const content = (turn?.content ?? "") + text;
        if (isWebPage(content)) {
          void ipc.askCancel(request.requestId).catch(() => {});
          patchTurn({ content: "", streaming: false, error: invalidResponse }, true);
        } else patchTurn({ content });
        break;
      }
      case "done": {
        patchTurn(
          (turn) => ({
            streaming: false,
            llmDisabled: Boolean(payload.data.llmDisabled),
            error: !turn.content.trim() && !payload.data.llmDisabled
              ? "模型未返回回答，请重试" : undefined,
          }),
          true,
        );
        break;
      }
      case "error": {
        const message =
          typeof payload.data.message === "string"
            ? payload.data.message
            : "生成回答失败";
        patchTurn({ streaming: false, error: aiError(message) }, true);
        if (payload.data.code === "UNAUTHENTICATED") void get().refreshAuth();
        break;
      }
      default:
        break;
    }
  },

  handleSyncState: (payload) => {
    const syncSpaces: Record<string, SyncSpaceStatus> = {};
    for (const status of payload.spaces ?? []) {
      syncSpaces[status.spaceId] = status;
    }
    set({ syncSpaces, syncUnauthorized: Boolean(payload.unauthorized) });
  },

  setSettingsOpen: (open, page = "appearance") => set({ settingsOpen: open, settingsPage: page }),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  setGlobalReplaceOpen: (open) => set({ globalReplaceOpen: open }),
  setTemplatesOpen: (open) => {
    set({ templatesOpen: open });
    if (open) void get().loadTemplates();
  },

  loadTemplates: async () => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    set({ templatesLoading: true });
    try {
      const templates = await ipc.templatesList(spaceId);
      if (get().activeSpaceId !== spaceId) return;
      set({ templates, templatesLoading: false });
    } catch {
      set({ templatesLoading: false });
    }
  },

  createPageFromTemplate: async (template, title) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    await get().flushSave();
    const parent = state.page ? dirname(state.page.path) : null;
    const { date, time } = localDateParts();
    try {
      const created = await ipc.templatesCreatePage(
        spaceId,
        parent,
        template,
        title ?? null,
        date,
        time,
      );
      set({ templatesOpen: false });
      await get().refreshTree();
      await get().openPage(created.path);
      get().toast(`已从模板「${template}」新建页面`);
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "从模板新建页面失败", "error");
    }
  },

  saveCurrentAsTemplate: async (name) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const page = state.page;
    if (!spaceId || !page) return false;
    const content = getEditorMarkdown() ?? page.content;
    try {
      await ipc.templatesSave(spaceId, name, content);
      await get().loadTemplates();
      get().toast(`已保存模板「${name}」`);
      return true;
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "保存模板失败", "error");
      return false;
    }
  },

  openTodayNote: async () => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const { date, time } = localDateParts();
    try {
      await get().flushSave();
      const page = await ipc.vaultTodayNote(spaceId, date, time);
      await get().refreshTree();
      await get().openPage(page.path);
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "打开今日笔记失败", "error");
    }
  },

  openLibrary: (tab) => {
    const nextTab = tab ?? "spaces";
    set({ libraryOpen: true, libraryTab: nextTab });
    if (nextTab === "trash") void get().loadTrash();
  },

  closeLibrary: () => set({ libraryOpen: false }),

  loadTrash: async () => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) {
      set({ trashEntries: [] });
      return;
    }
    set({ trashLoading: true });
    try {
      const entries = await ipc.trashList(spaceId);
      if (get().activeSpaceId === spaceId) set({ trashEntries: entries });
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "无法读取最近删除", "error");
    } finally {
      set({ trashLoading: false });
    }
  },

  restoreTrash: async (id) => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    try {
      const restored = await ipc.trashRestore(spaceId, id);
      get().toast(`已恢复「${displayName(restored)}」`, "success");
      await get().refreshTree();
      await get().loadTrash();
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "恢复失败", "error");
    }
  },

  openHistory: async () => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const page = state.page;
    if (!spaceId || !page) return;
    set({
      historyOpen: true,
      historyEntries: [],
      historySnapshot: null,
      historyLoading: true,
    });
    try {
      await get().flushSave();
      const entries = await ipc.historyList(spaceId, page.path);
      if (get().activeSpaceId !== spaceId) return;
      set({ historyEntries: entries, historyLoading: false });
      if (entries.length > 0) void get().previewHistory(entries[0].id);
    } catch (error) {
      const payload = await isIpcError(error);
      set({ historyLoading: false });
      get().toast(payload?.message ?? "无法读取版本历史", "error");
    }
  },

  closeHistory: () => set({ historyOpen: false, historySnapshot: null }),

  previewHistory: async (id) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const page = state.page;
    if (!spaceId || !page) return;
    try {
      const snapshot = await ipc.historyRead(spaceId, page.path, id);
      if (get().activeSpaceId === spaceId) set({ historySnapshot: snapshot });
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "无法读取该版本", "error");
    }
  },

  restoreHistoryVersion: async (id) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const page = state.page;
    if (!spaceId || !page) return;
    try {
      await get().flushSave();
      const restored = await ipc.historyRestore(spaceId, page.path, id);
      editSeq += 1;
      set((current) => ({
        ...(current.page && current.page.path === page.path
          ? {
              page: {
                ...current.page,
                content: restored.content,
                hash: restored.hash,
                dirty: false,
                saving: false,
                version: current.page.version + 1,
                savedAt: Date.now(),
              },
            }
          : {}),
        historyOpen: false,
        historySnapshot: null,
      }));
      get().toast("已恢复历史版本（⌘Z 可撤销本次编辑）", "success");
      void get().refreshTree();
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "恢复版本失败", "error");
    }
  },

  refreshBookmarks: async () => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    try {
      const bookmarks = await ipc.bookmarksList(spaceId);
      if (get().activeSpaceId === spaceId) set({ bookmarks });
    } catch {
      // best-effort auxiliary data
    }
  },

  toggleBookmark: async () => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const page = state.page;
    if (!spaceId || !page) return;
    const snippet = getCurrentBlockSnippet()?.trim();
    if (!snippet) {
      state.toast("当前块没有可收藏的文字", "info");
      return;
    }
    const existing = state.bookmarks.find(
      (bookmark) => bookmark.path === page.path && bookmark.snippet === snippet,
    );
    const next = existing
      ? state.bookmarks.filter((bookmark) => bookmark.id !== existing.id)
      : [
          {
            id: makeId(),
            path: page.path,
            title: displayName(page.path),
            snippet,
            createdAtMs: Date.now(),
          },
          ...state.bookmarks,
        ];
    try {
      const saved = await ipc.bookmarksSave(spaceId, next);
      set({ bookmarks: saved });
      state.toast(existing ? "已移除书签" : "已添加书签", existing ? "info" : "success");
    } catch (error) {
      const payload = await isIpcError(error);
      state.toast(payload?.message ?? "保存书签失败", "error");
    }
  },

  removeBookmark: async (id) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    try {
      const saved = await ipc.bookmarksSave(
        spaceId,
        state.bookmarks.filter((bookmark) => bookmark.id !== id),
      );
      set({ bookmarks: saved });
    } catch (error) {
      const payload = await isIpcError(error);
      state.toast(payload?.message ?? "移除书签失败", "error");
    }
  },

  openBookmark: async (bookmark) => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    await get().openPage(bookmark.path);
    let attempts = 0;
    const attempt = () => {
      if (get().activeSpaceId !== spaceId || get().page?.path !== bookmark.path) return;
      const root = document.querySelector<HTMLElement>("#editor-scroll .tome-prose");
      if (root) {
        const range = findRangeForText(root, bookmark.snippet);
        if (range) {
          scrollRangeIntoView(range);
          flashRangeHighlight(range);
          return;
        }
      }
      attempts += 1;
      if (attempts < 18) window.setTimeout(attempt, 120);
    };
    window.setTimeout(attempt, 120);
  },

  refreshReadonly: async () => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    try {
      const list = await ipc.readonlyList(spaceId);
      if (get().activeSpaceId !== spaceId) return;
      const readonlyPaths: Record<string, boolean> = {};
      for (const path of list) readonlyPaths[path] = true;
      set({ readonlyPaths });
    } catch {
      // best-effort auxiliary data
    }
  },

  toggleReadonly: async () => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const page = state.page;
    if (!spaceId || !page) return;
    const next = !state.readonlyPaths[page.path];
    if (next) await get().flushSave();
    try {
      const list = await ipc.readonlySet(spaceId, page.path, next);
      const readonlyPaths: Record<string, boolean> = {};
      for (const item of list) readonlyPaths[item] = true;
      set({ readonlyPaths });
      state.toast(next ? "已锁定为只读" : "已解除只读", "info");
    } catch (error) {
      const payload = await isIpcError(error);
      state.toast(payload?.message ?? "切换只读失败", "error");
    }
  },

  updateAppearance: (patch) => {
    get().updatePrefs(patch);
  },

  toggleFocusMode: () => set((state) => ({ focusMode: !state.focusMode })),

  toggleTypewriter: () =>
    set((state) => ({ typewriterMode: !state.typewriterMode })),

  toggleSourceMode: () => set((state) => ({ sourceMode: !state.sourceMode })),

  loadPins: async () => {
    const spaceId = get().activeSpaceId;
    if (!spaceId) return;
    try {
      const pinned = await ipc.pinsList(spaceId);
      if (get().activeSpaceId === spaceId) set({ pinned });
    } catch {
      // auxiliary data
    }
  },

  togglePin: async (path) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    const exists = state.pinned.includes(path);
    const next = exists
      ? state.pinned.filter((item) => item !== path)
      : [path, ...state.pinned].slice(0, 50);
    try {
      const saved = await ipc.pinsSave(spaceId, next);
      if (get().activeSpaceId === spaceId) set({ pinned: saved });
      state.toast(exists ? "已取消置顶" : "已置顶到当前空间", exists ? "info" : "success");
    } catch (error) {
      const payload = await isIpcError(error);
      state.toast(payload?.message ?? "置顶失败", "error");
    }
  },

  removePin: async (path) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    try {
      const saved = await ipc.pinsSave(
        spaceId,
        state.pinned.filter((item) => item !== path),
      );
      if (get().activeSpaceId === spaceId) set({ pinned: saved });
    } catch (error) {
      const payload = await isIpcError(error);
      state.toast(payload?.message ?? "取消置顶失败", "error");
    }
  },

  addFavorite: (spaceId, path, title) => {
    if (!spaceId || !path) return;
    const state = get();
    if (state.prefs.favorites.some((f) => f.spaceId === spaceId && f.path === path)) {
      return;
    }
    state.updatePrefs({
      favorites: [
        { spaceId, path, title: title?.trim() || displayName(path) },
        ...state.prefs.favorites,
      ].slice(0, 80),
    });
    state.toast("已收藏到顶部", "success");
  },

  toggleFavorite: (spaceId, path, title) => {
    if (!spaceId || !path) return;
    const state = get();
    const exists = state.prefs.favorites.some(
      (f) => f.spaceId === spaceId && f.path === path,
    );
    if (exists) {
      state.updatePrefs({
        favorites: state.prefs.favorites.filter(
          (f) => !(f.spaceId === spaceId && f.path === path),
        ),
      });
      state.toast("已取消收藏", "info");
      return;
    }
    get().addFavorite(spaceId, path, title);
  },

  removeFavorite: (spaceId, path) => {
    const state = get();
    state.updatePrefs({
      favorites: state.prefs.favorites.filter(
        (f) => !(f.spaceId === spaceId && f.path === path),
      ),
    });
  },

  reorderFavorites: (from, to) => {
    const state = get();
    const list = [...state.prefs.favorites];
    if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    state.updatePrefs({ favorites: list });
  },

  openFavorite: async (favorite) => {
    if (get().activeSpaceId !== favorite.spaceId) {
      await get().switchSpace(favorite.spaceId);
    }
    await get().openPage(favorite.path);
  },

  setSpaceIcon: async (spaceId, icon) => {
    try {
      const registry = await ipc.spaceUpdate(spaceId, {
        icon: icon.trim().slice(0, 8),
      });
      set({ spaces: registry.spaces });
      get().toast("已更新空间图标", "success");
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "更新图标失败", "error");
    }
  },

  setSpaceTheme: async (spaceId, theme) => {
    try {
      const registry = await ipc.spaceSetTheme(spaceId, theme);
      set({ spaces: registry.spaces });
      if (get().activeSpaceId === spaceId) {
        applySpaceTheme(registry.spaces.find((space) => space.id === spaceId));
      }
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "保存空间主题失败", "error");
    }
  },

  refreshSpaceTheme: () => {
    const state = get();
    applySpaceTheme(state.spaces.find((space) => space.id === state.activeSpaceId));
  },

  setPageCustomizeOpen: (open) => set({ pageCustomizeOpen: open }),
  clearPageError: () => set({ pageError: null }),

  globalReplace: async (query, replacement, caseSensitive, expectedHashes) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId || !query) return null;
    await get().flushSave();
    try {
      const outcome = await ipc.searchReplaceAll(
        spaceId,
        query,
        replacement,
        caseSensitive,
        expectedHashes,
      );
      const page = get().page;
      if (page && outcome.files.includes(page.path)) {
        try {
          const disk = await ipc.vaultRead(spaceId, page.path);
          editSeq += 1;
          set((current) =>
            current.page
              ? {
                  page: {
                    ...current.page,
                    content: disk.content,
                    hash: disk.hash,
                    dirty: false,
                    saving: false,
                    version: current.page.version + 1,
                    savedAt: disk.modifiedMs,
                  },
                }
              : {},
          );
        } catch {
          // The watcher will reload the page if it changed on disk.
        }
      }
      void get().refreshTree();
      void ipc.searchInvalidate(spaceId).catch(() => {});
      set({ searchInvalidatedAt: Date.now() });
      return outcome;
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "全局替换失败", "error");
      return null;
    }
  },

  setPageMeta: async (patch) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId || !state.page) return;
    await get().flushSave();
    const page = get().page;
    if (!page) return;
    const updates: Record<string, string | null> = {};
    if ("icon" in patch) updates.icon = patch.icon ?? null;
    if ("cover" in patch) updates.cover = patch.cover ?? null;
    if ("coverFit" in patch) updates["cover-fit"] = patch.coverFit ?? null;
    if ("coverX" in patch) {
      updates["cover-x"] = patch.coverX == null ? null : String(patch.coverX);
    }
    if ("coverY" in patch) {
      updates["cover-y"] = patch.coverY == null ? null : String(patch.coverY);
    }
    if ("card" in patch) updates.card = patch.card ? "true" : null;
    const nextContent = updateFrontmatter(page.content, updates);
    if (nextContent === page.content) return;
    try {
      const result = await ipc.vaultWrite(spaceId, page.path, nextContent, page.hash);
      editSeq += 1;
      set((current) =>
        current.page
          ? {
              page: {
                ...current.page,
                content: nextContent,
                hash: result.hash,
                dirty: false,
                saving: false,
                version: current.page.version + 1,
                savedAt: Date.now(),
              },
            }
          : {},
      );
      void get().refreshTree();
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "更新页面外观失败", "error");
    }
  },

  createCard: async (title) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    try {
      const hasFolder = state.tree.some(
        (node) => node.kind === "folder" && node.path === "卡片",
      );
      if (!hasFolder) {
        try {
          await ipc.vaultCreateFolder(spaceId, null, "卡片");
        } catch (error) {
          const payload = await isIpcError(error);
          if (payload?.code !== "ALREADY_EXISTS") throw error;
        }
        await get().refreshTree();
      }
      const created = await ipc.vaultCreatePage(spaceId, "卡片", title?.trim() || null);
      const content = updateFrontmatter(created.content, { card: "true" });
      await ipc.vaultWrite(spaceId, created.path, content, created.hash);
      await get().refreshTree();
      await get().openPage(created.path);
      get().toast(`已新建卡片：${created.path}`);
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "新建卡片失败", "error");
    }
  },

  importCard: async (sourceSpaceId, sourcePath) => {
    const state = get();
    const targetSpaceId = state.activeSpaceId;
    if (!targetSpaceId) return;
    try {
      await get().flushSave();
      const page = await ipc.cardsCopy(targetSpaceId, sourceSpaceId, sourcePath);
      await get().refreshTree();
      await get().openPage(page.path);
      get().toast(`已复制卡片到当前 Space：${page.path}`);
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "复制卡片失败", "error");
    }
  },

  newDatabase: async () => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId) return;
    try {
      await get().flushSave();
      const data = await ipc.databaseCreate(spaceId, null, "未命名数据库");
      await get().refreshTree();
      await get().openPage(data.path);
      get().toast(`已新建数据库：${data.path}`);
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "新建数据库失败", "error");
    }
  },
  newWhiteboard: async (title) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const page = state.page;
    if (!spaceId || !page || state.whiteboard || state.readonlyPaths[page.path]) return;
    if (page.path.toLowerCase().endsWith(".db.md")) {
      state.toast("数据库页面暂不支持插入白板", "info");
      return;
    }
    const stillEditing = () => {
      const active = get();
      return active.activeSpaceId === spaceId && active.activePaneId === state.activePaneId &&
        active.page?.path === page.path && !active.sourceMode && !active.whiteboard && !active.readonlyPaths[page.path];
    };
    try {
      await get().flushSave();
      if (!stillEditing()) return;
      const name = title?.trim() || "白板";
      const data = await ipc.whiteboardCreate(spaceId, page.path, name);
      if (!stillEditing()) {
        state.toast("编辑位置已切换，白板已保存在 " + data.spacePath, "info");
        return;
      }
      const resumeWriting = insertWhiteboardToEditor(data.src, name);
      if (!resumeWriting) {
        state.toast("无法插入白板图片，请退出源码模式后重试", "error");
        return;
      }
      await get().flushSave();
      await get().refreshTree();
      if (!stillEditing()) return;
      set({ whiteboard: { data, spaceId, pagePath: page.path, resumeWriting } });
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "新建白板失败", "error");
    }
  },

  openWhiteboard: async (spacePath, anchor, resumeWriting) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    const pagePath = state.page?.path;
    if (!spaceId || !pagePath || state.whiteboard || state.readonlyPaths[pagePath]) return;
    try {
      await state.flushSave();
      const data = await ipc.whiteboardLoad(spaceId, spacePath);
      const active = get();
      if (active.activeSpaceId !== spaceId || active.activePaneId !== state.activePaneId ||
          active.page?.path !== pagePath || active.whiteboard ||
          active.readonlyPaths[pagePath] || active.sourceMode || (anchor && !anchor.isConnected)) return;
      set({ whiteboard: { data, spaceId, pagePath, anchor, resumeWriting } });
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "打开白板失败", "error");
    }
  },

  closeWhiteboard: () => set({ whiteboard: null }),

  toggleSelectedPath: (path) => {
    set((state) => {
      const exists = state.selectedPaths.includes(path);
      return {
        selectedPaths: exists
          ? state.selectedPaths.filter((item) => item !== path)
          : [...state.selectedPaths, path],
        selectionAnchor: path,
      };
    });
  },

  selectPathRange: (path) => {
    const state = get();
    const order = visibleTreePaths(state.tree, state.expanded);
    const anchor =
      state.selectionAnchor && order.includes(state.selectionAnchor)
        ? state.selectionAnchor
        : path;
    const from = order.indexOf(anchor);
    const to = order.indexOf(path);
    if (from < 0 || to < 0) {
      set({ selectedPaths: [path], selectionAnchor: path });
      return;
    }
    const [start, end] = from <= to ? [from, to] : [to, from];
    set({ selectedPaths: order.slice(start, end + 1), selectionAnchor: anchor });
  },

  clearSelection: () => {
    if (get().selectedPaths.length || get().selectionAnchor != null) set({ selectedPaths: [], selectionAnchor: null });
  },

  moveEntries: async (paths, newParentRel) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId || paths.length === 0) return;
    const parent = newParentRel?.trim() ? newParentRel.trim() : "";
    const unique = Array.from(new Set(paths));
    const movedMap = new Map<string, string>();
    let failures = 0;
    let firstError = "";
    for (const path of unique) {
      const currentParent = path.includes("/")
        ? path.slice(0, path.lastIndexOf("/"))
        : "";
      if (currentParent === parent) continue;
      if (parent === path || parent.startsWith(`${path}/`)) {
        failures += 1;
        firstError ||= "不能把文件夹移动到自身内部";
        continue;
      }
      try {
        const moved = await ipc.vaultMove(spaceId, path, parent || null);
        followMovedPath(spaceId, path, moved);
        movedMap.set(path, moved);
        const page = get().page;
        if (page) {
          if (page.path === path) {
            set({ page: { ...page, path: moved } });
          } else if (page.path.startsWith(`${path}/`)) {
            set({ page: { ...page, path: moved + page.path.slice(path.length) } });
          }
        }
      } catch (error) {
        const payload = await isIpcError(error);
        failures += 1;
        firstError ||= payload?.message ?? "移动失败";
      }
    }
    await get().refreshTree();
    void get().refreshReadonly();
    void get().refreshBookmarks();
    void get().loadPins();
    if (movedMap.size > 0) {
      const nextPanes = get().panes.map((pane) => {
        if (!pane.path) return pane;
        const direct = movedMap.get(pane.path);
        if (direct) return { ...pane, path: direct };
        for (const [oldPath, newPath] of movedMap) {
          if (pane.path.startsWith(`${oldPath}/`)) {
            return { ...pane, path: newPath + pane.path.slice(oldPath.length) };
          }
        }
        return pane;
      });
      if (nextPanes.some((pane, index) => pane.path !== get().panes[index].path)) {
        set({ panes: nextPanes });
        persistLayoutSoon();
      }
      const favorites = get().prefs.favorites;
      let changed = false;
      const nextFavorites = favorites.map((favorite) => {
        let nextPath = favorite.path;
        const direct = movedMap.get(favorite.path);
        if (direct) {
          nextPath = direct;
        } else {
          for (const [oldPath, newPath] of movedMap) {
            if (favorite.path.startsWith(`${oldPath}/`)) {
              nextPath = newPath + favorite.path.slice(oldPath.length);
              break;
            }
          }
        }
        if (nextPath !== favorite.path) {
          changed = true;
          return {
            ...favorite,
            path: nextPath,
            title: favorite.title || displayName(nextPath),
          };
        }
        return favorite;
      });
      if (changed) get().updatePrefs({ favorites: nextFavorites });
    }
    get().clearSelection();
    if (movedMap.size > 0) {
      get().toast(
        failures > 0
          ? `已移动 ${movedMap.size} 项，${failures} 项失败：${firstError}`
          : `已移动 ${movedMap.size} 项`,
        failures > 0 ? "info" : "success",
      );
    } else if (failures > 0) {
      get().toast(firstError || "移动失败", "error");
    }
  },

  moveEntriesOrdered: async (paths, targetPath, position) => {
    const state = get();
    const spaceId = state.activeSpaceId;
    if (!spaceId || paths.length === 0) return;
    const rootDrop = targetPath === "";
    const targetParent = rootDrop
      ? ""
      : targetPath.includes("/")
        ? targetPath.slice(0, targetPath.lastIndexOf("/"))
        : "";
    const unique = Array.from(new Set(paths));
    const movedMap = new Map<string, string>();
    let failures = 0;
    let firstError = "";
    for (const path of unique) {
      if (path === targetPath) continue;
      if (!rootDrop && targetPath.startsWith(`${path}/`)) {
        failures += 1;
        firstError ||= "不能把文件夹移动到自身内部";
        continue;
      }
      const currentParent = path.includes("/")
        ? path.slice(0, path.lastIndexOf("/"))
        : "";
      if (currentParent === targetParent) {
        movedMap.set(path, path);
        continue;
      }
      try {
        const moved = await ipc.vaultMove(spaceId, path, targetParent || null);
        followMovedPath(spaceId, path, moved);
        movedMap.set(path, moved);
        const page = get().page;
        if (page) {
          if (page.path === path) {
            set({ page: { ...page, path: moved } });
          } else if (page.path.startsWith(`${path}/`)) {
            set({ page: { ...page, path: moved + page.path.slice(path.length) } });
          }
        }
      } catch (error) {
        const payload = await isIpcError(error);
        failures += 1;
        firstError ||= payload?.message ?? "移动失败";
      }
    }
    if (movedMap.size === 0) {
      if (failures > 0) get().toast(firstError || "移动失败", "error");
      return;
    }
    const currentTree = get().tree;
    const entry = get().spaces.find((space) => space.id === spaceId);
    const order: string[] = entry?.order?.length
      ? [...entry.order]
      : treePreOrderPaths(currentTree);
    for (const path of treePreOrderPaths(currentTree)) {
      if (!order.includes(path)) order.push(path);
    }
    const mappedOrder: string[] = [];
    const movedPaths = Array.from(new Set(movedMap.values()));
    const addUnique = (value: string) => {
      if (!mappedOrder.includes(value)) mappedOrder.push(value);
    };
    for (const item of order) {
      const direct = movedMap.get(item);
      if (direct) {
        addUnique(direct);
        continue;
      }
      let replaced = item;
      for (const [oldPath, newPath] of movedMap) {
        if (oldPath !== newPath && item.startsWith(`${oldPath}/`)) {
          replaced = newPath + item.slice(oldPath.length);
          break;
        }
      }
      addUnique(replaced);
    }
    const without = mappedOrder.filter((item) => !movedPaths.includes(item));
    let nextOrder: string[];
    if (rootDrop) {
      nextOrder = [...without, ...movedPaths];
    } else {
      let targetIndex = without.indexOf(targetPath);
      if (targetIndex < 0) {
        nextOrder = [...without, ...movedPaths];
      } else {
        if (position === "after") targetIndex += 1;
        nextOrder = [
          ...without.slice(0, targetIndex),
          ...movedPaths,
          ...without.slice(targetIndex),
        ];
      }
    }
    try {
      const registry = await ipc.spaceSetOrder(spaceId, nextOrder);
      set({ spaces: registry.spaces });
    } catch (error) {
      const payload = await isIpcError(error);
      get().toast(payload?.message ?? "保存排序失败", "error");
    }
    const movedAny = Array.from(movedMap).some(([oldPath, newPath]) => oldPath !== newPath);
    if (movedAny) {
      const nextPanes = get().panes.map((pane) => {
        if (!pane.path) return pane;
        const direct = movedMap.get(pane.path);
        if (direct) return { ...pane, path: direct };
        for (const [oldPath, newPath] of movedMap) {
          if (pane.path.startsWith(`${oldPath}/`)) {
            return { ...pane, path: newPath + pane.path.slice(oldPath.length) };
          }
        }
        return pane;
      });
      if (nextPanes.some((pane, index) => pane.path !== get().panes[index].path)) {
        set({ panes: nextPanes });
        persistLayoutSoon();
      }
      const favorites = get().prefs.favorites;
      let favoritesChanged = false;
      const nextFavorites = favorites.map((favorite) => {
        let nextPath = favorite.path;
        const direct = movedMap.get(favorite.path);
        if (direct) {
          nextPath = direct;
        } else {
          for (const [oldPath, newPath] of movedMap) {
            if (favorite.path.startsWith(`${oldPath}/`)) {
              nextPath = newPath + favorite.path.slice(oldPath.length);
              break;
            }
          }
        }
        if (nextPath !== favorite.path) {
          favoritesChanged = true;
          return {
            ...favorite,
            path: nextPath,
            title: favorite.title || displayName(nextPath),
          };
        }
        return favorite;
      });
      if (favoritesChanged) get().updatePrefs({ favorites: nextFavorites });
    }
    await get().refreshTree();
    void get().refreshReadonly();
    void get().refreshBookmarks();
    void get().loadPins();
    get().clearSelection();
    if (movedAny) {
      get().toast(
        failures > 0
          ? `已移动 ${movedMap.size} 项，${failures} 项失败：${firstError}`
          : `已移动 ${movedMap.size} 项`,
        failures > 0 ? "info" : "success",
      );
    } else if (failures > 0) {
      get().toast(firstError || "移动失败", "error");
    } else {
      get().toast("已调整顺序", "success");
    }
  },

  trashSelected: () => {
    const paths = get().selectedPaths;
    if (paths.length === 0) return;
    get().askConfirm({
      title: `把选中的 ${paths.length} 项移到最近删除？`,
      message: "选中的页面/文件夹会移入当前空间的最近删除，可在资料库中 30 天内恢复。",
      confirmLabel: "移到最近删除",
      danger: true,
      onConfirm: async () => {
        const state = get();
        const spaceId = state.activeSpaceId;
        if (!spaceId) return;
        const ids: string[] = [];
        let failures = 0;
        for (const path of paths) {
          try {
            ids.push(basename(await ipc.vaultTrash(spaceId, path)));
            const clearsPath = (value: string | null) =>
              Boolean(
                value &&
                  (value === path || value.startsWith(`${path}/`)),
              );
            set((current) => ({
              panes: current.panes.map((pane) =>
                clearsPath(pane.path) ? { ...pane, path: null } : pane,
              ),
            }));
            const page = get().page;
            if (
              page &&
              (page.path === path || page.path.startsWith(`${path}/`))
            ) {
              set({
                page: null,
                outline: [],
                pageStats: {
                  title: "",
                  wordCount: { cjk: 0, words: 0, total: 0 },
                },
              });
            }
          } catch {
            failures += 1;
          }
        }
        persistLayoutSoon();
        await get().refreshTree();
        get().clearSelection();
        get().toast(
          failures > 0
            ? `已删除 ${ids.length} 项，${failures} 项失败`
            : `已移动 ${ids.length} 项到最近删除`,
          failures > 0 ? "info" : "success",
          undoTrash(spaceId, ids),
        );
      },
    });
  },

  handleVaultChange: (payload) => {
    const state = get();
    const { spaceId } = payload;
    if (spaceId !== state.activeSpaceId) return;
    // Imports and file watchers can send one event per page. Bound the delay
    // from the first event, while checking the open file immediately below.
    if (!pendingVaultRefreshes.has(spaceId)) {
      pendingVaultRefreshes.add(spaceId);
      setTimeout(() => {
        pendingVaultRefreshes.delete(spaceId);
        const current = get();
        if (current.activeSpaceId !== spaceId) return;
        void current.refreshTree();
        void ipc.searchInvalidate(spaceId).catch(() => {});
        set({ searchInvalidatedAt: Date.now(), vaultTick: current.vaultTick + 1 });
      }, 16);
    }
    const page = state.page;
    if (!page || !payload.paths.includes(page.path)) return;
    const stillOpen = () => get().activeSpaceId === spaceId && get().page?.path === page.path;
    if (page.dirty) {
      // Conflict detection happens on the next save. Still tell the user when
      // the file disappeared so they are not surprised by a recreated page.
      void ipc
        .vaultRead(spaceId, page.path)
        .then(() => clearMissingNotice(spaceId, page.path))
        .catch(async (error) => {
          const payload = await isIpcError(error);
          if (payload?.code === "NOT_FOUND" && stillOpen()) showMissingNotice(spaceId, page.path);
        });
      return;
    }
    void ipc
      .vaultRead(spaceId, page.path)
      .then((disk) => {
        const current = get().page;
        if (!stillOpen() || !current || current.path !== disk.path || current.dirty) return;
        if (current.hash === disk.hash) return;
        set({
          page: {
            ...current,
            content: disk.content,
            hash: disk.hash,
            savedAt: disk.modifiedMs,
            version: current.version + 1,
          },
        });
        clearMissingNotice(spaceId, disk.path);
        get().toast("页面已在外部更新", "info");
      })
      .catch(async (error) => {
        const payload = await isIpcError(error);
        if (payload?.code === "NOT_FOUND" && stillOpen()) showMissingNotice(spaceId, page.path);
      });
  },

  toggleExpanded: (path) => {
    const current = get().expanded;
    set({ expanded: { ...current, [path]: current[path] === false } });
  },

  setStats: (title, wordCount) => {
    const prev = get().pageStats;
    if (prev.title === title && prev.wordCount.words === wordCount.words &&
        prev.wordCount.cjk === wordCount.cjk && prev.wordCount.total === wordCount.total) return;
    set({ pageStats: { title, wordCount } });
  },

  setOutline: (outline) => {
    const prev = get().outline;
    if (prev.length === outline.length && outline.every((item, i) =>
      prev[i].pos === item.pos && prev[i].level === item.level && prev[i].text === item.text)) return;
    set({ outline });
  },

  setPaletteOpen: (paletteOpen, paletteForSplit = false) => set({ paletteOpen, paletteForSplit, paletteSeed: "" }),
  openPaletteWithQuery: (query) => set({ paletteOpen: true, paletteForSplit: false, paletteSeed: query }),
  setFindOpen: (findOpen) =>
    set((s) => ({ findOpen, findSeed: findOpen ? s.findSeed : "" })),
  setOutlineOpen: (outlineOpen) => {
    const toggle = document.querySelector<HTMLElement>("[data-outline-toggle]");
    if (toggle && getComputedStyle(toggle).getPropertyValue("--outline-menu").trim() === "1") {
      const rect = toggle.getBoundingClientRect();
      const items = get().outline.map(({ text, pos }) => ({
        label: text,
        onSelect: () => scrollToHeading(pos),
      }));
      if (items.length) get().openMenu(rect.right - 220, rect.bottom + 6, items);
      else get().toast("添加标题后，这里会显示目录", "info");
      return;
    }
    set({ outlineOpen });
  },
  setMindMapOpen: (mindMapOpen) => {
    const { page, sourceMode, toast } = get();
    if (mindMapOpen && (!page || page.path.toLowerCase().endsWith(".db.md") || sourceMode)) {
      toast(sourceMode ? "请先退出源码模式再打开思维导图" : "请先打开一篇笔记", "info");
      return;
    }
    set(mindMapOpen ? { mindMapOpen, aiOpen: false, focusMode: false } : { mindMapOpen });
  },

  setSidebarWidth: (width, persist = false) => {
    const clamp = Math.min(480, Math.max(180, Math.round(width)));
    if (get().sidebarWidth !== clamp) set({ sidebarWidth: clamp });
    if (persist) {
      get().updatePrefs({ sidebarWidth: clamp });
    }
  },

  toggleSidebar: () => {
    const collapsed = !get().sidebarCollapsed;
    set({ sidebarCollapsed: collapsed });
    get().updatePrefs({ sidebarCollapsed: collapsed });
  },

  cyclePageWidth: () => {
    const order: PageWidth[] = ["standard", "wide", "narrow", "full"];
    const next = order[(order.indexOf(get().pageWidth) + 1) % order.length];
    set({ pageWidth: next });
    get().updatePrefs({ pageWidth: next });
  },

  toggleExpandedAll: () => {
    const state = get();
    const hasCollapsed = Object.values(state.expanded).some((v) => v === false);
    const next: Record<string, boolean> = {};
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.kind === "folder") next[node.path] = hasCollapsed;
        if (node.children) walk(node.children);
      }
    };
    walk(state.tree);
    set({ expanded: next });
  },

  goBack: async () => {
    const state = get();
    if (!state.page || state.backStack.length === 0) return;
    const target = state.backStack[state.backStack.length - 1];
    if (!await navigatePane((current) => paneForFile(current, target), { skipHistory: true, resumeView: true })) return;
    set({
      backStack: state.backStack.slice(0, -1),
      forwardStack: [...state.forwardStack, state.page.path],
    });
  },

  goForward: async () => {
    const state = get();
    if (!state.page || state.forwardStack.length === 0) return;
    const target = state.forwardStack[state.forwardStack.length - 1];
    if (!await navigatePane((current) => paneForFile(current, target), { skipHistory: true, resumeView: true })) return;
    set({
      forwardStack: state.forwardStack.slice(0, -1),
      backStack: [...state.backStack, state.page.path],
    });
  },

  toast: (message, tone = "info", action) => {
    const id = toastId();
    set((s) => ({ toasts: [...s.toasts, { id, message, tone, action }].slice(-4) }));
    setTimeout(() => get().dismissToast(id), action ? 9000 : 4200);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  askText: (prompt) => set({ prompt }),
  askConfirm: (confirm) => set({ confirm }),
  closePrompt: () => set({ prompt: null }),
  closeConfirm: () => set({ confirm: null }),
  openMenu: (x, y, items, above) => set({ menu: { x, y, items, above } }),
  closeMenu: () => set({ menu: null }),

  updatePrefs: (patch, persist = true) => {
    const prev = get().prefs;
    const next = normalizePrefs({ ...prev, ...patch });
    set({ prefs: next });
    if (prev.fontSize !== next.fontSize || prev.lineHeight !== next.lineHeight ||
        prev.assistantFontSize !== next.assistantFontSize || prev.paperPreset !== next.paperPreset ||
        prev.sidebarDensity !== next.sidebarDensity) applyAppearance(next);
    if (persist) schedulePrefsPersist();
  },
}));
