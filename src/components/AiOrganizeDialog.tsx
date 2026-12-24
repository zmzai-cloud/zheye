import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Download,
  ArrowLeft,
  RotateCcw,
  Save,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import katexCss from "katex/dist/katex.min.css?raw";

import {
  ipc,
  isIpcError,
  isTauri,
  mockOnAiOrganizeStream,
  onAiOrganizeStream,
  pickSavePath,
} from "../lib/ipc";
import { EXPORT_PRINT_CSS } from "../lib/exportDoc";
import { isImeComposing } from "../lib/keyboard";
import { displayName } from "../lib/markdown";
import {
  buildOrganizedPageContent,
  buildOrganizedStandaloneHtml,
  citationPreviewHtml,
  ensureTitleHeading,
  normalizeOrganizedMarkdown,
  organizedMarkdownHtml,
  titleFromMarkdown,
} from "../lib/organize";
import type { AiActionStreamPayload } from "../lib/types";
import { useAppStore, type AiOrganizeSeed } from "../store/app";

type OrganizeStatus = "idle" | "running" | "done" | "error" | "canceled";

export function AiOrganizeDialog() {
  const seed = useAppStore((s) => s.aiOrganize);
  if (!seed) return null;
  return <OrganizeModal key={`${seed.spaceId}:${seed.paths.join("|")}`} seed={seed} />;
}

// Scope print styles to the preview without a separate WebKit browsing context.
function HtmlPreview({ html }: { html: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const root = element.shadowRoot ?? element.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = EXPORT_PRINT_CSS.replace(/\bbody\b/g, ":host") + `
      .organize-citation { font: inherit; font-size: .88em; border: 0; border-radius: 4px;
        background: #edf2ff; color: #2548a8; padding: 0 4px; cursor: pointer; }
      .organize-citation:hover { background: #dae5ff; }
    `;
    const article = document.createElement("article");
    article.className = "tome-export";
    article.innerHTML = html;
    root.replaceChildren(style, article);
  }, [html]);
  return <div ref={host} className="organize-html-preview" role="region" aria-label="HTML 预览" />;
}

function OrganizeModal({ seed }: { seed: AiOrganizeSeed }) {
  const close = useAppStore((s) => s.closeAiOrganize);
  const localAi = useAppStore((s) => s.localAi);
  const auth = useAppStore((s) => s.auth);
  const authBusy = useAppStore((s) => s.authBusy);
  const refreshLocalAi = useAppStore((s) => s.refreshLocalAi);
  const login = useAppStore((s) => s.login);
  const refreshTree = useAppStore((s) => s.refreshTree);
  const openPage = useAppStore((s) => s.openPage);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const toast = useAppStore((s) => s.toast);

  const [instruction, setInstruction] = useState("帮我整理一下这几篇页面的思路，形成结构清晰的文档。");
  const [mode, setMode] = useState<"doc" | "html">("doc");
  const [title, setTitle] = useState("");
  const [result, setResult] = useState("");
  const [status, setStatus] = useState<OrganizeStatus>("idle");
  const [error, setError] = useState("");
  const [checkingSource, setCheckingSource] = useState(false);
  const lastCitation = useRef<HTMLElement | null>(null);
  const openingSource = useRef(false);
  const [saving, setSaving] = useState(false);
  const requestRef = useRef<string | null>(null);
  const resultRef = useRef("");
  const submittedInstruction = useRef("");
  const titleEditedRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  const localReady = Boolean(localAi?.available);
  const connected = localReady || Boolean(auth?.loggedIn);
  const channelLabel = localReady
    ? "本地 ZMZAI Code"
    : auth?.loggedIn
      ? "远程 Memory"
      : "未连接 AI";

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const handle = (payload: AiActionStreamPayload) => {
      if (!requestRef.current || payload.requestId !== requestRef.current) return;
      if (payload.event === "delta") {
        const text = typeof payload.data.text === "string" ? payload.data.text : "";
        if (!text) return;
        resultRef.current += text;
        setResult(resultRef.current);
        if (!titleEditedRef.current) {
          const derived = titleFromMarkdown(resultRef.current, "");
          if (derived) setTitle(derived);
        }
      } else if (payload.event === "done") {
        requestRef.current = null;
        const clean = normalizeOrganizedMarkdown(resultRef.current);
        if (!clean) {
          setStatus("error");
          setError("模型没有返回整理结果，请重试");
          return;
        }
        resultRef.current = clean;
        setResult(clean);
        setStatus("done");
        if (!titleEditedRef.current) setTitle(titleFromMarkdown(clean, "整理结果"));
      } else if (payload.event === "error") {
        requestRef.current = null;
        const message =
          typeof payload.data.message === "string"
            ? payload.data.message
            : "AI 整理失败，请重试";
        setStatus("error");
        setError(message);
      }
    };
    if (isTauri()) {
      void onAiOrganizeStream(handle).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    } else {
      unlisten = mockOnAiOrganizeStream(handle);
    }
    return () => {
      disposed = true;
      unlisten?.();
      const active = requestRef.current;
      if (active) {
        requestRef.current = null;
        void ipc.aiOrganizeCancel(active).catch(() => {});
      }
    };
  }, []);

  const cleanResult = useMemo(() => normalizeOrganizedMarkdown(result), [result]);
  const displayTitle = (title.trim() || titleFromMarkdown(cleanResult)).slice(0, 80);
  const docHtml = useMemo(() => {
    if (!cleanResult) return "";
    try {
      if (status !== "done") return organizedMarkdownHtml(cleanResult);
      const html = organizedMarkdownHtml(ensureTitleHeading(cleanResult, displayTitle));
      return citationPreviewHtml(html, seed.paths);
    } catch {
      return "";
    }
  }, [cleanResult, displayTitle, status, seed.paths]);
  const checkSource = async (index: number, trigger: HTMLElement) => {
    const path = seed.paths[index];
    if (!path || openingSource.current || useAppStore.getState().aiOrganize !== seed) return;
    openingSource.current = true;
    try {
      await openPage(path);
      const state = useAppStore.getState();
      if (state.aiOrganize !== seed || state.page?.path !== path) return;
      lastCitation.current = trigger;
      setCheckingSource(true);
    } finally {
      openingSource.current = false;
    }
  };

  const followCitation = (event: MouseEvent) => {
    const target = event.composedPath()[0];
    if (!(target instanceof Element)) return;
    if (target?.closest("a")) event.preventDefault();
    const button = target?.closest<HTMLElement>("button.organize-citation");
    if (button) void checkSource(Number(button.dataset.sourceIndex), button);
  };

  const returnToPreview = () => {
    setCheckingSource(false);
    requestAnimationFrame(() => lastCitation.current?.focus({ preventScroll: true }));
  };

  const start = async () => {
    if (requestRef.current || saving) return;
    const text = instruction.trim();
    if (!text) {
      setError("请先写一句想怎么整理");
      setStatus("error");
      return;
    }
    if (!connected) {
      setError("请先配置本地 ZMZAI Code，或登录后使用远程 Memory");
      setStatus("error");
      return;
    }
    const id = `organize-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    requestRef.current = id;
    submittedInstruction.current = text;
    resultRef.current = "";
    setResult("");
    setError("");
    setTitle("");
    titleEditedRef.current = false;
    setStatus("running");
    try {
      await useAppStore.getState().flushSave();
      if (requestRef.current !== id) return;
      if (useAppStore.getState().page?.dirty) {
        requestRef.current = null;
        setStatus("error");
        setError("页面尚未保存，请先处理保存失败或冲突再整理");
        return;
      }
      await ipc.aiOrganizeStart(id, seed.spaceId, seed.paths, text, mode);
    } catch (caught) {
      const payload = await isIpcError(caught);
      if (requestRef.current === id) {
        requestRef.current = null;
        setStatus("error");
        setError(payload?.message ?? "无法开始整理");
      }
      void refreshLocalAi();
    }
  };

  const stop = () => {
    const id = requestRef.current;
    if (!id) return;
    requestRef.current = null;
    void ipc.aiOrganizeCancel(id).catch(() => {});
    setStatus("canceled");
    setError("");
  };

  const handleClose = () => {
    if (saving) return;
    if (requestRef.current) stop();
    close();
  };

  const savePage = async () => {
    if (status !== "done" || saving) return;
    const markdown = normalizeOrganizedMarkdown(resultRef.current);
    if (!markdown) return;
    const pageTitle = displayTitle;
    setSaving(true);
    setError("");
    try {
      const first = seed.paths[0] ?? "";
      const parent = first.includes("/") ? first.slice(0, first.lastIndexOf("/")) : null;
      const created = await ipc.vaultCreatePage(seed.spaceId, parent, pageTitle);
      const content = buildOrganizedPageContent({
        markdown,
        title: pageTitle,
        sourcePaths: seed.paths,
        instruction: submittedInstruction.current,
      });
      try {
        await ipc.vaultWrite(seed.spaceId, created.path, content, created.hash);
      } catch (caught) {
        const payload = await isIpcError(caught);
        setError(payload?.message ?? "页面已创建，但写入整理结果失败");
        setSaving(false);
        return;
      }
      await refreshTree();
      clearSelection();
      close();
      await openPage(created.path);
      toast(`已保存为页面：${created.path}`, "success");
    } catch (caught) {
      const payload = await isIpcError(caught);
      setError(payload?.message ?? "保存页面失败");
      setSaving(false);
    }
  };

  const exportHtml = async () => {
    if (status !== "done") return;
    const markdown = normalizeOrganizedMarkdown(resultRef.current);
    if (!markdown) return;
    const pageTitle = displayTitle;
    setSaving(true);
    try {
      const destination = await pickSavePath(`${pageTitle.replace(/[\\/:*?"<>|]/g, "-")}.html`, "html");
      if (!destination) return;
      const html = buildOrganizedStandaloneHtml(pageTitle, markdown, katexCss);
      const finalPath = await ipc.exportHtml(destination, html);
      toast(`已导出 HTML：${finalPath}`, "success");
    } catch (caught) {
      const payload = await isIpcError(caught);
      toast(payload?.message ?? "导出 HTML 失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isImeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (status !== "running") void start();
    }
  };

  const showResultArea = status !== "idle" || Boolean(result);
  const exportHtmlDisabled = status !== "done" || !cleanResult;

  const modal = (
    <div
      className="organize-layer"
      hidden={checkingSource}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && status !== "running") handleClose();
      }}
    >
      <div
        className={`organize-modal${showResultArea ? " has-result" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="AI 整理"
        onKeyDown={onKeyDown}
      >
        <header className="organize-header">
          <span className="organize-mark" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <strong>AI 整理</strong>
          <span className="organize-channel">{channelLabel}</span>
          <span className="organize-count">已选 {seed.paths.length} 篇页面</span>
          <button
            type="button"
            className="icon-btn organize-close"
            title={status === "running" ? "停止并关闭 (Esc)" : "关闭 (Esc)"}
            aria-label="关闭 AI 整理"
            onClick={handleClose}
          >
            <X size={15} />
          </button>
        </header>

        <section className="organize-setup">
          <div className="organize-sources" role="group" aria-label="整理来源">
            {seed.paths.map((path, index) => (
              <button
                type="button"
                className="organize-source-chip"
                key={path}
                title={path}
                disabled={status !== "done" || saving}
                onClick={(event) => void checkSource(index, event.currentTarget)}
              >
                [{index + 1}] <span>{displayName(path)}</span>
              </button>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            className="organize-instruction"
            value={instruction}
            disabled={status === "running"}
            placeholder="例如：帮我整理一下这几页关于「XXX」的思路，做成文档…"
            onChange={(event) => {
              setInstruction(event.target.value);
              if (status === "error") {
                setStatus("idle");
                setError("");
              }
            }}
          />
          <div className="organize-controls">
            <div className="organize-mode" role="group" aria-label="输出形式">
              <button
                type="button"
                className={`organize-mode-btn${mode === "doc" ? " is-active" : ""}`}
                data-mode="doc"
                disabled={status === "running"}
                onClick={() => setMode("doc")}
              >
                文档
              </button>
              <button
                type="button"
                className={`organize-mode-btn${mode === "html" ? " is-active" : ""}`}
                data-mode="html"
                disabled={status === "running"}
                onClick={() => setMode("html")}
              >
                HTML 页面
              </button>
            </div>
            <span className="organize-hint">
              结果为普通 Markdown；可存为新页面，或导出 HTML。不会覆盖已有笔记。
            </span>
            <span className="organize-spacer" />
            {status === "running" ? (
              <button type="button" className="btn btn-ghost organize-stop" onClick={stop}>
                <Square size={12} /> 停止
              </button>
            ) : (
              <button
                type="button"
                className={`btn ${status === "done" || status === "error" ? "btn-ghost" : "btn-primary"} organize-start`}
                disabled={saving || !connected || !instruction.trim()}
                onClick={() => void start()}
              >
                <Sparkles size={14} /> {status === "done" || status === "canceled" || status === "error" ? "重新整理" : "开始整理"}
              </button>
            )}
          </div>
          {!connected && (
            <div className="organize-connect" role="status">
              <AlertCircle size={14} />
              <span>需要本地 ZMZAI Code 或登录 ZMZAI 账号使用远程 Memory。</span>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => void refreshLocalAi()}
              >
                重新检测
              </button>
              {!auth?.loggedIn && (
                <button
                  type="button"
                  className="ghost-btn"
                  disabled={authBusy}
                  onClick={() => void login()}
                >
                  {authBusy ? "等待登录…" : "登录"}
                </button>
              )}
            </div>
          )}
        </section>

        {showResultArea && (
          <section className="organize-result-area" onClick={(event) => followCitation(event.nativeEvent)}>
            {status === "running" && (
              <div className="organize-progress" role="status">
                <span className="organize-spinner" aria-hidden="true" />
                <span>{cleanResult ? "正在整理…" : "正在读取所选页面并整理…"}</span>
                <span className="organize-progress-note">本地优先 · 只读取选中的 {seed.paths.length} 篇页面</span>
              </div>
            )}
            {status === "canceled" && (
              <div className="organize-status-note" role="status">
                已停止整理，没有修改任何页面。可以重新整理。
              </div>
            )}
            {(status === "done" || (status === "running" && cleanResult)) && (
              <div className="organize-result-bar">
                <label htmlFor="organize-title">页面标题</label>
                <input
                  ref={titleInputRef}
                  id="organize-title"
                  className="organize-title-input"
                  maxLength={80}
                  value={title}
                  placeholder={titleFromMarkdown(cleanResult, "整理结果")}
                  onChange={(event) => {
                    titleEditedRef.current = true;
                    setTitle(event.target.value);
                  }}
                />
              </div>
            )}
            {cleanResult && (
              <>
                {mode === "html" && status === "done" && docHtml ? (
                  <HtmlPreview html={docHtml} />
                ) : docHtml ? (
                  <article
                    className={`organize-doc-preview${status === "running" ? " is-streaming" : ""}`}
                    dangerouslySetInnerHTML={{ __html: docHtml }}
                  />
                ) : (
                  <pre className="organize-raw-preview">{cleanResult}</pre>
                )}
              </>
            )}
            {status === "error" && (
              <div className="organize-error" role="alert">
                <AlertCircle size={14} />
                <span>{error || "AI 整理失败，请重试"}</span>
              </div>
            )}
          </section>
        )}
        {status === "done" && error && (
          <div className="organize-error is-setup" role="alert">{error}</div>
        )}
        {status === "done" && (
          <footer className="organize-footer">
            <span className="organize-footer-note">
              确认后保存为新页面；不会覆盖已有笔记。
            </span>
            <span className="organize-spacer" />
            <button
              type="button"
              className="btn btn-ghost organize-export"
              disabled={saving || exportHtmlDisabled}
              onClick={() => void exportHtml()}
            >
              <Download size={14} /> 导出 HTML
            </button>
            <button
              type="button"
              className="btn btn-primary organize-save"
              disabled={saving || !cleanResult}
              onClick={() => void savePage()}
            >
              <Save size={14} /> {saving ? "保存中…" : "存为新页面"}
            </button>
          </footer>
        )}
        {status === "error" && (
          <footer className="organize-footer">
            <span className="organize-footer-note">整理失败不会修改任何页面，可以重试。</span>
            <span className="organize-spacer" />
            <button
              type="button"
              className="btn btn-ghost organize-retry"
              onClick={() => void start()}
            >
              <RotateCcw size={14} /> 重试
            </button>
          </footer>
        )}
      </div>
    </div>
  );

  return (
    <>
      {modal}
      {checkingSource && (
        <button type="button" autoFocus className="btn btn-primary organize-return" onClick={returnToPreview}>
          <ArrowLeft size={14} /> 返回整理预览
        </button>
      )}
    </>
  );
}
