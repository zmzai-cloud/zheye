/**
 * A tiny non-reactive bridge between the React shell and the active Tiptap
 * editor instance. The store needs to flush the latest editor content on page
 * switches / app blur, and outline items need to scroll the editor.
 */
import type { MindMapNode } from "./mindmap";

let getMarkdownFn: (() => string) | null = null;
let scrollToHeadingFn: ((pos: number) => void) | null = null;
export type ParagraphTarget = HTMLElement | "loading" | "changed" | "ambiguous" | "unsupported";
type FindParagraph = (version: number, markdown: string) => ParagraphTarget;
let findParagraphFn: FindParagraph | null = null;
let getBlockSnippetFn: (() => string | null) | null = null;
let replaceInPageFn: ((query: string, replacement: string, ranges: Range[]) => number) | null = null;
let getSelectionFn: (() => EditorSelectionInfo | null) | null = null;
let applyAiResultFn:
  | ((
      from: number | null,
      to: number | null,
      text: string,
      mode: "replace" | "insertBelow",
      expected: string,
    ) => boolean)
  | null = null;
let applyAgentWriteFn:
  | ((content: string, mode: "overwrite" | "append") => boolean)
  | null = null;
let getDocumentTreeFn: (() => MindMapNode | null) | null = null;
let revealMindMapNodeFn: ((node: MindMapNode) => void) | null = null;
let getEditorJsonFn: (() => unknown) | null = null;
type InsertWhiteboard = (src: string, alt: string) => (() => void) | null;
let insertWhiteboardFn: InsertWhiteboard | null = null;
let insertQuoteFn: ((excerpt: string, attribution: string) => boolean) | null = null;
const documentTreeListeners = new Set<() => void>();

export interface EditorSelectionInfo {
  domRange: Range | null;
  text: string;
  from: number;
  to: number;
  context: string;
}

export function setEditorBridge(bridge: {
  getMarkdown: () => string;
  scrollToHeading: (pos: number) => void;
  findParagraph: FindParagraph;
  getBlockSnippet: () => string | null;
  replaceInPage: (query: string, replacement: string, ranges: Range[]) => number;
  getSelection: () => EditorSelectionInfo | null;
  applyAiResult: (
    from: number | null,
    to: number | null,
    text: string,
    mode: "replace" | "insertBelow",
    expected: string,
  ) => boolean;
  applyAgentWrite: (content: string, mode: "overwrite" | "append") => boolean;
  getDocumentTree: () => MindMapNode | null;
  revealMindMapNode: (node: MindMapNode) => void;
  getEditorJson: () => unknown;
  insertWhiteboard: InsertWhiteboard;
  insertQuote: (excerpt: string, attribution: string) => boolean;
}) {
  getMarkdownFn = bridge.getMarkdown;
  scrollToHeadingFn = bridge.scrollToHeading;
  findParagraphFn = bridge.findParagraph;
  getBlockSnippetFn = bridge.getBlockSnippet;
  replaceInPageFn = bridge.replaceInPage;
  getSelectionFn = bridge.getSelection;
  applyAiResultFn = bridge.applyAiResult;
  applyAgentWriteFn = bridge.applyAgentWrite;
  getDocumentTreeFn = bridge.getDocumentTree;
  revealMindMapNodeFn = bridge.revealMindMapNode;
  getEditorJsonFn = bridge.getEditorJson;
  insertWhiteboardFn = bridge.insertWhiteboard;
  insertQuoteFn = bridge.insertQuote;
  emitDocumentTreeChange();
}

export function clearEditorBridge() {
  getMarkdownFn = null;
  scrollToHeadingFn = null;
  findParagraphFn = null;
  getBlockSnippetFn = null;
  replaceInPageFn = null;
  getSelectionFn = null;
  applyAiResultFn = null;
  applyAgentWriteFn = null;
  getDocumentTreeFn = null;
  revealMindMapNodeFn = null;
  getEditorJsonFn = null;
  insertWhiteboardFn = null;
  insertQuoteFn = null;
  emitDocumentTreeChange();
}

export function getEditorMarkdown(): string | null {
  return getMarkdownFn ? getMarkdownFn() : null;
}

export function scrollToHeading(pos: number) {
  scrollToHeadingFn?.(pos);
}

export function findEditorParagraph(version: number, markdown: string): ParagraphTarget {
  return findParagraphFn?.(version, markdown) ?? "loading";
}

export function getCurrentBlockSnippet(): string | null {
  return getBlockSnippetFn ? getBlockSnippetFn() : null;
}

export function replaceInPage(query: string, replacement: string, ranges: Range[]): number {
  return replaceInPageFn ? replaceInPageFn(query, replacement, ranges) : 0;
}

export function getEditorSelection(): EditorSelectionInfo | null {
  return getSelectionFn ? getSelectionFn() : null;
}

export function applyAiResultToEditor(
  from: number | null,
  to: number | null,
  text: string,
  mode: "replace" | "insertBelow",
  expected: string,
): boolean {
  return applyAiResultFn ? applyAiResultFn(from, to, text, mode, expected) : false;
}

export function applyAgentWrite(content: string, mode: "overwrite" | "append"): boolean {
  return applyAgentWriteFn ? applyAgentWriteFn(content, mode) : false;
}

export function getDocumentTree(): MindMapNode | null {
  return getDocumentTreeFn ? getDocumentTreeFn() : null;
}

export function revealMindMapNode(node: MindMapNode): void {
  revealMindMapNodeFn?.(node);
}

export function subscribeDocumentTree(listener: () => void): () => void {
  documentTreeListeners.add(listener);
  return () => {
    documentTreeListeners.delete(listener);
  };
}

export function emitDocumentTreeChange() {
  documentTreeListeners.forEach((listener) => listener());
}

export function getEditorJson(): unknown | null {
  return getEditorJsonFn ? getEditorJsonFn() : null;
}

export function insertWhiteboardToEditor(src: string, alt: string) {
  return insertWhiteboardFn?.(src, alt) ?? null;
}

export function insertQuote(excerpt: string, attribution: string) {
  return insertQuoteFn?.(excerpt, attribution) ?? false;
}
