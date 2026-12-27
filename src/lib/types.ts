export interface SpaceEntry {
  id: string;
  path: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  theme?: SpaceTheme | null;
  layout?: SpaceLayout | null;
  order?: string[];
  createdAtMs: number;
}

export interface SpaceTheme {
  colors: string[];
  intensity: number;
  grain: number;
  mode: "auto" | "light" | "dark";
}

export interface PaneLayout {
  id: string;
  path: string | null;
  size: number;
}

export interface SpaceLayout {
  panes: PaneLayout[];
  activePaneId?: string | null;
}

export interface PaneInfo {
  id: string;
  path: string | null;
  size: number;
}

export interface PageError {
  path: string;
  message: string;
  code?: string;
}

export interface ReplaceMatch {
  path: string;
  title: string;
  count: number;
  snippet: string;
  hash: string;
}

export interface ReplacePlan {
  matches: ReplaceMatch[];
  total: number;
}

export interface ReplaceConflict {
  path: string;
  expectedHash: string;
  actualHash: string;
}

export interface ReplaceOutcome {
  replacedFiles: number;
  replacedCount: number;
  files: string[];
  conflicts: ReplaceConflict[];
}

export interface DiffSegment {
  kind: "equal" | "insert" | "delete";
  text: string;
}

export interface DiffLine {
  kind: "equal" | "insert" | "delete";
  oldLine: number | null;
  newLine: number | null;
  segments: DiffSegment[];
}

export interface SpaceRegistry {
  version: number;
  activeSpaceId?: string | null;
  spaces: SpaceEntry[];
}

export interface RecentPage {
  spaceId: string;
  path: string;
  title: string;
  openedAtMs: number;
}

export interface Prefs {
  guide?: { spaceId: string; step: number };
  version: number;
  sidebarWidth: number;
  pageWidth: string;
  sidebarCollapsed: boolean;
  recentPages: RecentPage[];
  fontSize: number;
  lineHeight: number;
  sidebarDensity: "comfortable" | "compact";
  paperPreset: "snow" | "ivory" | "sepia" | "sage" | "slate";
  assistantFontSize: number;
  favorites: FavoritePage[];
  shortcuts: Record<string, string>;
  language: "zh-CN" | "zh-TW" | "en";
  minimap: boolean;
}

export interface StyleConfig {
  accent?: string | null;
  fontSize?: number | null;
  lineHeight?: number | null;
  fontFamily?: string | null;
  paper?: string | null;
  vars?: Record<string, string>;
}

export interface StylePayload {
  style: StyleConfig | null;
  error: string | null;
}

export interface TemplateInfo {
  name: string;
  preview: string;
  bytes: number;
  modifiedMs: number;
}

export type AiWriteAction =
  | "continue"
  | "rewrite"
  | "translate"
  | "summarize"
  | "expand"
  | "custom";

export interface AiActionStreamPayload {
  requestId: string;
  event: string;
  data: Record<string, unknown>;
}

/** Only the complete paragraphs labelled in this request's model context. */
export interface OrganizeSourceSnapshot {
  path: string;
  pageId: string | null;
  paragraphs: string[];
}

export interface AgentRequestPayload {
  requestId: string;
  method: string;
  params: Record<string, unknown> | null;
}

export interface CardInfo {
  path: string;
  title: string;
  cover: string | null;
  coverFit: string;
  coverX: number;
  coverY: number;
  excerpt: string;
}

export interface CardReference {
  path: string;
  title: string;
  count: number;
}

export type DbPropertyType =
  | "title"
  | "text"
  | "number"
  | "select"
  | "multi-select"
  | "date"
  | "checkbox"
  | "url"
  | "relation"
  | "rollup"
  | "formula";

export type DbViewType =
  | "table"
  | "board"
  | "calendar"
  | "gantt"
  | "list"
  | "gallery"
  | "chart"
  | "activity"
  | "form";

export interface DbPropertyDef {
  type: DbPropertyType;
  options?: string[];
  target?: string;
  expression?: string;
  relation?: string;
  property?: string;
  function?: string;
  [key: string]: unknown;
}

export interface DbSort {
  property: string;
  direction?: "asc" | "desc";
}

export interface DbFilter {
  property: string;
  operator?: string;
  value?: unknown;
}

export interface DbGroup {
  property: string;
  direction?: "asc" | "desc";
}

export interface DbView {
  id: string;
  name: string;
  type: DbViewType;
  sorts?: DbSort[];
  filters?: DbFilter[];
  groups?: DbGroup[];
  dateProperty?: string;
  startProperty?: string;
  endProperty?: string;
  groupProperty?: string;
  chartProperty?: string;
  columnWidths?: Record<string, number>;
  [key: string]: unknown;
}

export interface DbConfig {
  version: number;
  rowDir: string;
  properties: Record<string, DbPropertyDef>;
  views: DbView[];
  rows?: Array<{ id: string; properties: Record<string, unknown> }>;
  [key: string]: unknown;
}

export interface DbRow {
  id: string;
  path: string | null;
  inline: boolean;
  properties: Record<string, unknown>;
}

export interface DbData {
  path: string;
  title: string;
  body: string;
  config: DbConfig;
  rows: DbRow[];
}

export interface FavoritePage {
  spaceId: string;
  path: string;
  title: string;
}

export interface HistoryEntry {
  id: string;
  savedAtMs: number;
  bytes: number;
}

export interface HistorySnapshot {
  id: string;
  path: string;
  savedAtMs: number;
  content: string;
}

export interface TrashEntry {
  id: string;
  originalPath: string;
  deletedAtMs: number;
  isFolder: boolean;
}

export interface Bookmark {
  id: string;
  path: string;
  title: string;
  snippet: string;
  createdAtMs: number;
}

export interface Backlink {
  path: string;
  title: string;
  snippet: string;
  linkText: string;
}

export interface RelatedPage {
  path: string;
  title: string;
  sharedTag: string | null;
  sharedTarget: string | null;
  titleMatch: boolean;
}

export interface PageLinks {
  backlinks: Backlink[];
  tags: string[];
  outgoing: string[];
  related: RelatedPage[];
}

export interface Bootstrap {
  configDir: string;
  registry: SpaceRegistry;
  prefs: Prefs;
}

export interface TreeNode {
  name: string;
  path: string;
  kind: "folder" | "page";
  children?: TreeNode[];
}

export interface PageContent {
  path: string;
  content: string;
  hash: string;
  modifiedMs: number;
}

export interface WriteResult {
  path: string;
  hash: string;
}

export interface SavedAsset {
  /** Space-relative path of the stored file. */
  path: string;
  /** Markdown-relative src to use from the current page. */
  src: string;
}

export interface ImportedPage {
  path: string;
  title: string;
  kind: string;
  warning: string | null;
  originalPath: string | null;
}

export interface ImportPick {
  name: string;
  /** Desktop: path to read in Rust. */
  path?: string;
  /** Browser preview (or dropped file): file bytes. */
  dataBase64?: string;
}

export interface SearchHit {
  path: string;
  title: string;
  snippet: string;
  score: number;
  matchKind: "title" | "path" | "content";
}

export interface WordCount {
  cjk: number;
  words: number;
  total: number;
}

export interface IpcErrorPayload {
  code: string;
  message: string;
  currentHash?: string;
  conflictPath?: string;
}

export interface VaultChange {
  spaceId: string;
  paths: string[];
}

export type PageWidth = "narrow" | "standard" | "wide" | "full";

export interface AuthStatus {
  displayName?: string | null;
  modelSession?: boolean;
  loggedIn: boolean;
  prefix: string | null;
  memoryBase: string;
}

export type AiModelKind = "auto" | "account" | "custom" | "ollama" | "lmstudio";

export interface AiModelProfile {
  baseUrl: string;
  model: string;
  hasKey: boolean;
}

export interface AiModelConfig {
  kind: AiModelKind;
  accountModel: string;
  custom: AiModelProfile;
  ollama: AiModelProfile;
  lmstudio: AiModelProfile;
}

export interface LocalAiStatus {
  kind?: AiModelKind;
  historyScope?: string;
  available: boolean;
  provider: string | null;
  model: string | null;
  reason: string | null;
}

/** A snapshot at send time. "current" always carries the actual page path. */
export interface AskScope {
  kind: "space" | "current" | "selected";
  paths: string[];
  compare: boolean;
}

export interface AskSource {
  index: number;
  bankId: string;
  bankName: string;
  kind?: "memory" | "library";
  filename?: string;
  page?: number | null;
  passageIndex?: number | null;
  accountKey?: string;
  title?: string;
  text: string;
  type: string | null;
  score: number | null;
  link: string;
  documentId: string | null;
  path?: string;
  pageId?: string | null;
  paragraphs?: string[];
  truncated?: boolean;
}

export interface AskHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AskStreamPayload {
  requestId: string;
  event: string;
  data: Record<string, unknown>;
}

export interface SyncItem {
  documentId?: string;
  detached?: boolean;
  uncertain?: boolean;
  path: string;
  action: "upsert" | "delete";
  revision: string;
  failed: boolean;
  state: "pending" | "uploading" | "processing" | "synced" | "failed";
  remote: boolean;
  error: string | null;
}

export interface SyncSpaceStatus {
  spaceId: string;
  pending: number;
  uploading: number;
  processing: number;
  failed: number;
  synced: number;
  lastError: string | null;
}

export interface SyncStatePayload {
  spaces: SyncSpaceStatus[];
  unauthorized: boolean;
}
