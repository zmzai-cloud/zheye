import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  FileText,
  Download,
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
import { ReviewBar, sourceReview, type SourceReview } from "./SourceReview";
import { isImeComposing } from "../lib/keyboard";
import { displayName } from "../lib/markdown";
import { REPORT_OUTLINE, reportInstruction, reportSelection } from "../lib/report";
import "./ReportSetup.css";
import {
  buildOrganizedPageContent,
  buildOrganizedStandaloneHtml,
  citationPreviewHtml,
  ensureTitleHeading,
  normalizeOrganizedMarkdown,
  organizedMarkdownHtml,
  pageCitations,
  titleFromMarkdown,
} from "../lib/organize";
import type { AiActionStreamPayload, OrganizeSourceSnapshot } from "../lib/types";
import { canUseAi, useAppStore, type AiOrganizeSeed } from "../store/app";
import { AiChannel } from "./AiStatus";

type OrganizeStatus = "idle" | "running" | "done" | "error" | "canceled";

export function AiOrganizeDialog() {
  const seed = useAppStore((s) => s.aiOrganize);
  const activeSpace = useAppStore((s) => s.activeSpaceId);
  if (!seed || seed.spaceId !== activeSpace) return null;
  return <OrganizeModal key={JSON.stringify(seed)} seed={seed} />;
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
  return <div ref={host} data-modal-shadow="" className="organize-html-preview" role="region" aria-label="HTML 预览" />;
}

function OrganizeModal({ seed }: { seed: AiOrganizeSeed }) {
  const close = useAppStore((s) => s.closeAiOrganize);
  const refreshLocalAi = useAppStore((s) => s.refreshLocalAi);
  const refreshTree = useAppStore((s) => s.refreshTree);
  const openPage = useAppStore((s) => s.openPage);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const toast = useAppStore((s) => s.toast);

  const report = seed.report;
  const [topic, setTopic] = useState(report?.topic ?? "");
  const [selected, setSelected] = useState(() => report?.pageIds.map(Boolean) ?? []);
  const [instruction, setInstruction] = useState(report ? REPORT_OUTLINE : "帮我整理一下这几篇页面的思路，形成结构清晰的文档。");
  const topicInput = useRef<HTMLInputElement>(null);
  const sourceCount = report ? selected.filter(Boolean).length : seed.paths.length;
  const submittedCount = useRef(sourceCount);
  const [mode, setMode] = useState<"doc" | "html">("doc");
  const [title, setTitle] = useState("");
  const [result, setResult] = useState("");
  const [status, setStatus] = useState<OrganizeStatus>("idle");
  const [error, setError] = useState("");
  const [review, setReview] = useState<SourceReview | null>(null);
  const snapshots = useRef<Promise<OrganizeSourceSnapshot[]> | null>(null);
  const [paths, setPaths] = useState(seed.paths);
  const lastCitation = useRef<HTMLElement | null>(null);
  const openingSource = useRef(false);
  const [saving, setSaving] = useState(false);
  const requestRef = useRef<string | null>(null);
  const resultRef = useRef("");
  const submittedInstruction = useRef("");
  const titleEditedRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  const localAi = useAppStore((s) => s.localAi);
  const available = useAppStore(canUseAi);
  const connected = report ? Boolean(localAi?.available && localAi.historyScope) : available;
  const editingReport = report && status !== "running" && status !== "done";
  const canStart = connected && !saving && !!instruction.trim() && (!report || (!!sourceCount && !!topic.trim()));
  const isActive = () => {
    const state = useAppStore.getState();
    return state.activeSpaceId === seed.spaceId && state.aiOrganize === seed;
  };

  useEffect(() => {
    (topicInput.current ?? textareaRef.current)?.focus();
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
          if (derived) setTitle(pageCitations(derived, submittedCount.current));
        }
      } else if (payload.event === "done") {
        requestRef.current = null;
        const clean = normalizeOrganizedMarkdown(resultRef.current);
        if (!clean) {
          setStatus("error");
          setError("模型没有返回内容，请重试");
          return;
        }
        resultRef.current = clean;
        setResult(clean);
        setStatus("done");
        if (!titleEditedRef.current) {
          setTitle(pageCitations(titleFromMarkdown(clean, report ? "专题报告" : "整理结果"), submittedCount.current));
        }
      } else if (payload.event === "error") {
        requestRef.current = null;
        const message =
          typeof payload.data.message === "string"
            ? payload.data.message
            : "生成失败，请重试";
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
  const displayTitle = (title.trim() || pageCitations(titleFromMarkdown(cleanResult), paths.length)).slice(0, 80);
  const docHtml = useMemo(() => {
    if (!cleanResult) return "";
    try {
      if (status !== "done") return organizedMarkdownHtml(pageCitations(cleanResult, paths.length));
      const html = organizedMarkdownHtml(ensureTitleHeading(cleanResult, displayTitle));
      return citationPreviewHtml(html, paths);
    } catch {
      return "";
    }
  }, [cleanResult, displayTitle, status, paths]);

  // A source may be moved while its preview is open. Never regenerate from
  // an unrelated file that has since taken the original path.
  const resolvePaths = async (forRetry: boolean) => {
    const sources = await snapshots.current;
    if (!sources) return paths;
    return Promise.all(sources.map(async (source, index) => {
      if (!source.pageId) return paths[index];
      const path = await ipc.aiOrganizeSourcePath(seed.spaceId, source.pageId);
      if (!path && (forRetry || report)) throw new Error(`找不到来源页：${paths[index]}`);
      return path ?? paths[index];
    }));
  };

  const checkSource = async (index: number, trigger: HTMLElement) => {
    if (!paths[index] || saving || openingSource.current || !isActive()) return;
    openingSource.current = true;
    try {
      const source = (await snapshots.current)?.[index];
      const path = source?.pageId
        ? await ipc.aiOrganizeSourcePath(seed.spaceId, source.pageId)
        : paths[index];
      if (!isActive()) return;
      if (!path) {
        toast("找不到来源页，可能已移动或删除", "info");
        return;
      }
      const samePage = useAppStore.getState().page?.path === path;
      // An already-open page may have changed on disk before its watcher fires.
      const disk = samePage ? await ipc.vaultRead(seed.spaceId, path) : null;
      if (!isActive()) return;
      await openPage(path);
      const state = useAppStore.getState();
      if (!isActive() || state.page?.path !== path) return;
      lastCitation.current = trigger;
      setReview(sourceReview(
        path, state.page.version, source?.paragraphs, Number(trigger.dataset.paragraph),
        !!disk && disk.hash !== state.page.hash,
      ));
    } catch {
      if (isActive()) toast("无法读取来源页，请检查文件是否存在", "error");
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
    setReview(null);
    requestAnimationFrame(() => lastCitation.current?.focus({ preventScroll: true }));
  };

  const start = async () => {
    if (requestRef.current || saving || openingSource.current || !isActive()) return;
    if (report && !canStart) return;
    const text = report ? reportInstruction(topic, instruction) : instruction.trim();
    if (!text) {
      setError("请先写一句想怎么整理");
      setStatus("error");
      return;
    }
    if (!connected) {
      setError("请先在「AI 与模型」中选择模型");
      setStatus("error");
      return;
    }
    const id = `organize-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    requestRef.current = id;
    submittedInstruction.current = report ? topic.trim() : text;
    submittedCount.current = sourceCount;
    resultRef.current = "";
    setResult("");
    setError("");
    setTitle("");
    titleEditedRef.current = false;
    try {
      const selection = report ? reportSelection(seed, selected) : null;
      if (selection) setPaths(selection.paths);
      setStatus("running");
      await useAppStore.getState().flushSave();
      if (requestRef.current !== id || !isActive()) return;
      if (useAppStore.getState().page?.dirty) {
        requestRef.current = null;
        setStatus("error");
        setError("页面尚未保存，请先处理保存失败或冲突");
        return;
      }
      const currentPaths = selection?.paths ?? await resolvePaths(true);
      if (requestRef.current !== id || !isActive()) return;
      const historyScope = localAi?.historyScope;
      if (selection && (!historyScope || historyScope !== useAppStore.getState().localAi?.historyScope)) {
        throw new Error("模型已变更，请核对当前模型后重新生成");
      }
      setPaths(currentPaths);
      const previous = snapshots.current;
      const request = selection && historyScope
        ? ipc.aiOrganizeStart(id, seed.spaceId, currentPaths, text, mode, { historyScope, pageIds: selection.pageIds })
        : ipc.aiOrganizeStart(id, seed.spaceId, currentPaths, text, mode);
      snapshots.current = request;
      try {
        await request;
      } catch (error) {
        if (snapshots.current === request) snapshots.current = previous;
        throw error;
      }
    } catch (caught) {
      const payload = await isIpcError(caught);
      if (requestRef.current === id) {
        requestRef.current = null;
        setStatus("error");
        setError(caught instanceof Error ? caught.message : payload?.message ?? "无法开始生成");
        void refreshLocalAi();
      }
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
    if (status !== "done" || saving || openingSource.current || !isActive()) return;
    const markdown = normalizeOrganizedMarkdown(resultRef.current);
    if (!markdown) return;
    const pageTitle = displayTitle;
    setSaving(true);
    setError("");
    try {
      const sourcePaths = await resolvePaths(false);
      if (!isActive()) return;
      const first = sourcePaths[0] ?? "";
      const parent = first.includes("/") ? first.slice(0, first.lastIndexOf("/")) : null;
      const created = await ipc.vaultCreatePage(seed.spaceId, parent, pageTitle);
      const content = buildOrganizedPageContent({
        markdown,
        title: pageTitle,
        sourcePaths,
        instruction: submittedInstruction.current,
        report: Boolean(report),
      });
      try {
        await ipc.vaultWrite(seed.spaceId, created.path, content, created.hash);
      } catch (caught) {
        const payload = await isIpcError(caught);
        setError(payload?.message ?? "页面已创建，但写入整理结果失败");
        setSaving(false);
        return;
      }
      if (!isActive()) return;
      await refreshTree();
      if (!isActive()) return;
      if (!report) clearSelection();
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
    if (status !== "done" || saving || !isActive()) return;
    const markdown = normalizeOrganizedMarkdown(resultRef.current);
    if (!markdown) return;
    const pageTitle = displayTitle;
    setSaving(true);
    try {
      const destination = await pickSavePath(`${pageTitle.replace(/[\\/:*?"<>|]/g, "-")}.html`, "html");
      if (!destination || !isActive()) return;
      const html = buildOrganizedStandaloneHtml(pageTitle, markdown, katexCss, paths.length, report ? paths : undefined);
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
      if (!report && status !== "running") void start();
    }
  };

  const showResultArea = !editingReport && (status !== "idle" || Boolean(result));
  const startLabel = report
    ? status === "idle" ? "确认生成报告" : "重新生成报告"
    : status === "idle" ? "开始整理" : "重新整理";
  const hint = report
    ? sourceCount ? "先预览，再保存或导出。" : "请至少选择一篇来源页。"
    : "结果可存为新页面，或导出 HTML。不会覆盖已有笔记。";
  const exportHtmlDisabled = status !== "done" || !cleanResult;

  const modal = (
    <div
      className="organize-layer"
      hidden={Boolean(review)}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && status !== "running") handleClose();
      }}
    >
      <div
        className={`organize-modal${showResultArea ? " has-result" : ""}${report ? " report-modal" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={report ? "专题报告" : "AI 整理"}
        onKeyDown={onKeyDown}
      >
        <header className="organize-header">
          <span className="organize-mark" aria-hidden="true">
            {report ? <FileText size={15} /> : <Sparkles size={15} />}
          </span>
          <strong>{report ? "专题报告" : "AI 整理"}</strong>
          <AiChannel compact busy={status === "running" || Boolean(report && status === "done")} />
          <span className="organize-count">已选 {sourceCount} 篇页面</span>
          <button
            type="button"
            className="icon-btn organize-close"
            title={status === "running" ? "停止并关闭 (Esc)" : "关闭 (Esc)"}
            aria-label={report ? "关闭专题报告" : "关闭 AI 整理"}
            onClick={handleClose}
          >
            <X size={15} />
          </button>
        </header>

        <section className="organize-setup">
          {editingReport && report ? (
            <div className="report-setup">
              <label htmlFor="report-topic">报告主题</label>
              <input id="report-topic" ref={topicInput} value={topic} placeholder="填写要研究的问题"
                onChange={(event) => setTopic(event.target.value)} />
              <label htmlFor="report-outline">报告结构</label>
              <textarea id="report-outline" rows={4} value={instruction} placeholder="每行填写一个章节标题"
                onChange={(event) => setInstruction(event.target.value)} />
              <span id="report-sources">回答来源</span>
              <div className="report-sources" role="group" aria-labelledby="report-sources">
                {seed.paths.map((path, index) => (
                  <label key={path} className="report-source" title={path}>
                    <input type="checkbox" checked={selected[index]} disabled={!report.pageIds[index]}
                      onChange={() => setSelected((previous) => previous.map((value, i) => index === i ? !value : value))} />
                    <span>{path}</span>
                    {!report.pageIds[index] && <small>来源已失效</small>}
                  </label>
                ))}
              </div>
              <p>确认后，折页会重新读取勾选的页面，把主题、结构和页面节选发给上方模型。不会附带对话记录。</p>
            </div>
          ) : (
            <div className="organize-sources" role="group" aria-label={report ? "报告来源" : "整理来源"}>
              {paths.map((path, index) => (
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
          )}
          {!report && <textarea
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
          />}
          {editingReport && status === "error" && <div className="organize-error" role="alert">{error}</div>}
          {editingReport && status === "canceled" && <div className="organize-status-note" role="status">已停止生成，没有修改任何页面。</div>}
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
            <span className="organize-hint">{hint}</span>
            <span className="organize-spacer" />
            {report && status === "done" && (
              <button type="button" className="btn btn-ghost report-edit" disabled={saving}
                onClick={() => {
                  setStatus("idle");
                  setError("");
                  requestAnimationFrame(() => topicInput.current?.focus());
                }}>
                修改设置
              </button>
            )}
            {status === "running" ? (
              <button type="button" className="btn btn-ghost organize-stop" onClick={stop}>
                <Square size={12} /> 停止
              </button>
            ) : (
              <button
                type="button"
                className={`btn ${status === "done" || status === "error" ? "btn-ghost" : "btn-primary"} organize-start`}
                disabled={!canStart}
                onClick={() => void start()}
              >
                <Sparkles size={14} /> {startLabel}
              </button>
            )}
          </div>
          {!connected && (
            <div className="organize-connect" role="status">
              <AlertCircle size={14} />
              <span>{report ? "请为所选本地页面选择账号、自定义或本地模型。可在长期记忆中单独生成云端报告。" : "点上方「选择模型」连接 AI。自定义和本地模型无需登录。"}</span>
            </div>
          )}
        </section>

        {showResultArea && (
          <section className="organize-result-area" onClick={(event) => followCitation(event.nativeEvent)}>
            {status === "running" && (
              <div className="organize-progress" role="status">
                <span className="organize-spinner" aria-hidden="true" />
                <span>{report ? "正在撰写报告…" : cleanResult ? "正在整理…" : "正在读取所选页面并整理…"}</span>
                <span className="organize-progress-note">本地优先 · 只读取选中的 {sourceCount} 篇页面</span>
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
        {!report && status === "error" && (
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
      {review && <ReviewBar review={review} onReturn={returnToPreview} label={report ? "返回报告预览" : undefined} />}
    </>
  );
}
