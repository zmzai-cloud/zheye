import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, FileText, GitCompareArrows, Plus, Search, Send, Square, X } from "lucide-react";

import { MAX_ASK_PAGES, SPACE_SCOPE, scopeError } from "../lib/ask";
import { askMentionAt, askPageIndex, type AskMention } from "../lib/askMentions";
import { isImeComposing } from "../lib/keyboard";
import { dirname } from "../lib/markdown";
import type { AskScope } from "../lib/types";
import { currentChatDraft, useAppStore } from "../store/app";
import "./AskComposer.css";

interface Props {
  scope: AskScope;
  onScopeChange: (scope: AskScope) => void;
  onSend: (text: string, scope: AskScope) => void;
  ready: boolean;
  busy: boolean;
  otherStreaming: boolean;
  empty: boolean;
  direct: boolean;
}

const COMPARE_QUESTION = "请比较这些页面的共同点、差异和相互矛盾之处，并标明依据。";
const PICKER_BATCH = 48;
type Picker = { kind: "search"; query: string } | ({ kind: "mention" } & AskMention);

// Retain dates and revision numbers when several long titles share a prefix.
function PageLabel({ label }: { label: string }) {
  const chars = Array.from(label);
  const suffix = chars.length > 6 ? chars.splice(-3).join("") : "";
  return <span className="ask-page-label"><span>{chars.join("")}</span>{suffix}</span>;
}

export function AskComposer({ scope, onScopeChange, onSend, ready, busy, otherStreaming, empty, direct }: Props) {
  const tree = useAppStore((s) => s.tree);
  const page = useAppStore((s) => s.page?.path);
  const selection = useAppStore((s) => s.selectedPaths);
  const stop = useAppStore((s) => s.stopAi);
  const settings = useAppStore((s) => s.setSettingsOpen);
  const input = useAppStore((s) => currentChatDraft(s)?.text ?? "");
  const setInput = useAppStore((s) => s.setChatInput);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [active, setActive] = useState(0);
  const [limit, setLimit] = useState(PICKER_BATCH);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const listId = useId();
  const index = useMemo(() => askPageIndex(tree), [tree]);
  const current = page && index.pages.has(page) ? [page] : [];
  const paths = scope.kind === "current" ? current : scope.paths;
  const resolved = { ...scope, paths };
  const missing = paths.some((path) => !index.pages.has(path));
  const issue = missing ? "有页面已移动或删除，请移除后重选" : scopeError(resolved, direct);
  const sidebar = selection.filter((path) => index.pages.has(path) && !paths.includes(path));
  const capacity = MAX_ASK_PAGES - paths.length;
  const mention = picker?.kind === "mention";
  const matches = useMemo(() => picker ? index.search(picker.query) : [], [picker, index]);
  const results = useMemo(() => matches.slice(0, limit), [matches, limit]);
  const cursor = Math.min(active, results.length - 1);
  const text = input.trim() || (scope.compare ? COMPARE_QUESTION : "");
  const canSend = ready && !busy && !otherStreaming && !issue && !!text && !picker;

  useEffect(() => {
    if (ready && !textarea.current?.closest(".ai-panel")?.querySelector("[data-chat-popover]")) textarea.current?.focus();
    if (!ready || !direct) setPicker(null);
  }, [ready, direct]);

  useLayoutEffect(() => {
    const menu = popup.current;
    const wrapper = menu?.parentElement;
    if (!menu || !wrapper) return;
    if (picker?.kind === "search") menu.querySelector("input")?.focus();
    // The composer can grow to several lines, even in a small split pane.
    const resize = () => {
      const top = wrapper.closest(".ai-panel")?.getBoundingClientRect().top ?? 0;
      menu.style.maxHeight = Math.min(294, wrapper.getBoundingClientRect().top - top - 8) + "px";
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(wrapper);
    if (wrapper.parentElement) observer.observe(wrapper.parentElement);
    return () => observer.disconnect();
  }, [picker?.kind]);

  useLayoutEffect(() => {
    popup.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [cursor, matches]);

  function updatePicker(next: Picker | null) {
    setActive(0);
    setLimit(PICKER_BATCH);
    setPicker(next);
  }

  function closePicker() {
    updatePicker(null);
    textarea.current?.focus();
  }

  function setPages(next: string[], compare = scope.compare) {
    // An empty selection stays restricted until a broader scope is chosen explicitly.
    onScopeChange({ kind: "selected", paths: next, compare });
  }

  function choose(path: string) {
    if (!picker) return;
    const selected = paths.includes(path);
    if (!selected && capacity <= 0) return;
    if (!selected) setPages([...paths, path]);
    if (picker.kind === "search") {
      if (selected) setPages(paths.filter((p) => p !== path));
      return;
    }
    const { start, end } = picker;
    setInput(input.slice(0, start) + input.slice(end));
    closePicker();
    requestAnimationFrame(() => textarea.current?.setSelectionRange(start, start));
  }

  function updateMention(field: HTMLTextAreaElement) {
    const found = direct && field.selectionStart === field.selectionEnd
      ? askMentionAt(field.value, field.selectionStart) : null;
    updatePicker(found ? { kind: "mention", ...found } : null);
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (isImeComposing(event)) return;
    if (picker && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      if (results.length) setActive((cursor + (event.key === "ArrowUp" ? -1 : 1) + results.length) % results.length);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!picker) submit();
      else if (results[cursor]) choose(results[cursor]);
    } else if (mention && ["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(event.key)) {
      updatePicker(null);
    }
  }

  function submit() {
    if (!canSend) return;
    onSend(text, resolved);
    textarea.current?.focus();
  }

  const listProps = picker ? {
    "aria-controls": listId,
    "aria-autocomplete": "list" as const,
    "aria-activedescendant": cursor < 0 ? undefined : `${listId}-${cursor}`,
  } : {};

  return (
    <div className="ai-composer-wrap ask-composer"
      onMouseDown={(event) => {
        // WebKit blurs the search field before click without focusing buttons.
        if (picker && event.target instanceof Element && event.target.closest("button")) event.preventDefault();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) updatePicker(null);
      }}
      onKeyDown={(event) => {
        if (picker && event.key === "Escape") {
          event.stopPropagation();
          if (isImeComposing(event)) return;
          event.preventDefault();
          closePicker();
        }
      }}>
      {otherStreaming && <div className="ai-other-stream">另一个空间正在生成回答…</div>}
      {direct ? (
        <>
          <div className="ask-controls">
            <div className="segmented" role="group" aria-label="提问范围">
              <button type="button" data-ask-scope="space" aria-pressed={scope.kind === "space"}
                onClick={() => { onScopeChange(SPACE_SCOPE); closePicker(); }}>整个空间</button>
              <button type="button" data-ask-scope="current" aria-pressed={scope.kind === "current"}
                title={current[0] || "请先打开一篇 Markdown 页面"} disabled={!current.length}
                onClick={() => { onScopeChange({ kind: "current", paths: current, compare: false }); closePicker(); }}>
                当前页
              </button>
              <button type="button" data-ask-scope="selected" aria-pressed={scope.kind === "selected"}
                aria-expanded={picker?.kind === "search"} aria-haspopup="listbox" disabled={empty}
                onClick={() => {
                  if (picker?.kind === "search") return closePicker();
                  setPages(paths);
                  updatePicker({ kind: "search", query: "" });
                }}>
                指定页{scope.kind === "selected" && !!paths.length && ` ${paths.length}`} <ChevronDown size={12} aria-hidden />
              </button>
            </div>
            <button type="button" data-ask-compare aria-pressed={scope.compare} disabled={empty}
              title={`对比 2 至 ${MAX_ASK_PAGES} 页 · ${COMPARE_QUESTION}`}
              onClick={() => {
                setPages(paths, !scope.compare);
                if (!scope.compare && paths.length < 2) updatePicker({ kind: "search", query: "" });
                else closePicker();
              }}>
              <GitCompareArrows size={14} aria-hidden />对比
            </button>
          </div>
          {!!paths.length && (
            <div className="ask-pages" aria-label="提问页面">
              {paths.map((path) => (
                <button type="button" key={path} data-ask-remove={path}
                  title={path} aria-label={`移除 ${path}`} className={index.pages.has(path) ? "" : "is-missing"}
                  onClick={() => { setPages(paths.filter((item) => item !== path)); closePicker(); }}>
                  <FileText size={12} aria-hidden /><PageLabel label={index.label(path)} /><X size={12} aria-hidden />
                </button>
              ))}
            </div>
          )}
          {issue && !empty && <div className="ask-hint" role="status">{issue}</div>}
        </>
      ) : (
        <div className="ask-hint ask-memory">
          <span>Memory 仅检索已同步的空间内容</span>
          {issue ? (
            <button type="button" onClick={() => onScopeChange(SPACE_SCOPE)}>改用整个空间</button>
          ) : (
            <button type="button" onClick={() => settings(true, "ai")}>切换模型选页</button>
          )}
        </div>
      )}

      {picker && direct && (
        <div ref={popup} className="ask-picker">
          <div className="ask-picker-head">
            {mention ? <span>选择页面</span> : (
              <>
                <Search size={14} aria-hidden />
                <input className="ask-search" aria-label="搜索页面" placeholder="搜索标题或路径"
                  value={picker.query} {...listProps}
                  onChange={(event) => updatePicker({ kind: "search", query: event.target.value })}
                  onKeyDown={handleKey} />
              </>
            )}
            <span className="ask-count" aria-live="polite">{paths.length} / {MAX_ASK_PAGES}</span>
            <button type="button" data-ask-done onClick={closePicker}>{mention ? "取消" : "完成"}</button>
          </div>
          {!mention && !!sidebar.length && (
            <button type="button" data-ask-sidebar disabled={sidebar.length > capacity}
              onClick={() => { setPages([...paths, ...sidebar]); closePicker(); }}>
              <Plus size={13} aria-hidden />
              {sidebar.length > capacity ? `侧栏选中 ${sidebar.length} 页，还能添加 ${capacity} 页` : `添加侧栏选中的 ${sidebar.length} 页`}
            </button>
          )}
          <div className="ask-options" id={listId} role="listbox" aria-label="选择页面" aria-multiselectable
            onScroll={({ currentTarget: list }) => {
              if (limit < matches.length && list.scrollTop + list.clientHeight >= list.scrollHeight - 90) {
                setLimit(limit + PICKER_BATCH);
              }
            }}>
            {results.map((path, i) => {
              const selected = paths.includes(path);
              return (
                <button type="button" tabIndex={-1} key={path} data-ask-path={path} role="option"
                  aria-selected={selected} aria-disabled={!selected && capacity <= 0}
                  aria-setsize={matches.length} aria-posinset={i + 1}
                  data-active={cursor === i || undefined} title={path}
                  onClick={() => choose(path)}>
                  <FileText size={14} aria-hidden />
                  <span>{index.pages.get(path)?.name}<small>{index.label(path) === path ? path : dirname(path) || "/"}</small></span>
                  {selected && <Check size={14} aria-hidden />}
                </button>
              );
            })}
          </div>
          {!results.length && <p role="status">没有匹配的 Markdown 页面</p>}
        </div>
      )}

      <div className="ai-composer">
        <textarea ref={textarea} value={input} rows={1} aria-label="输入问题"
          placeholder={empty ? "请先创建 Markdown 页面" : !direct && issue ? "切换模型后可继续选页" : scope.compare ? "直接发送对比，或补充要求…" :
            direct ? "输入问题，@ 选择页面…" : "问这个空间里的任何事…"}
          disabled={!ready || (!direct && !!issue)} {...(mention ? listProps : {})}
          onFocus={() => { if (!mention) updatePicker(null); }}
          onClick={() => { if (mention) updatePicker(null); }}
          onChange={(event) => {
            setInput(event.target.value);
            if (!(event.nativeEvent as InputEvent).isComposing) updateMention(event.currentTarget);
          }}
          onCompositionEnd={(event) => updateMention(event.currentTarget)}
          onKeyDown={handleKey} />
        {busy ? (
          <button type="button" className="ai-send is-stop" title="停止生成" onClick={() => stop()}>
            <Square size={11} fill="currentColor" /> 停止
          </button>
        ) : (
          <button type="button" className="ai-send" title={scope.compare && !input.trim() ? COMPARE_QUESTION : "发送 (Enter)"}
            aria-label="发送" disabled={!canSend} onClick={submit}>
            <Send size={15} />
          </button>
        )}
      </div>
      <div className="ai-disclaimer">Enter 发送 · ⇧ Enter 换行 · 请核对原文</div>
    </div>
  );
}
