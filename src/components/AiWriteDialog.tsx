import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle, AlignLeft, ArrowDown, ArrowLeft, ArrowUp, Check, Copy,
  Languages, Maximize2, MessageSquare, PenLine, Replace, RotateCcw, Sparkles, Square, Wand2, X,
} from "lucide-react";
import { getEditorSelection } from "../lib/editorBridge";
import { isMacPlatform } from "../lib/shortcuts";
import type { AiWriteAction } from "../lib/types";
import { useAppStore, type AiWriteState } from "../store/app";
import { AiChannel, AiProgress } from "./AiStatus";

const actions = [
  { id: "rewrite", label: "改写", icon: Wand2, hint: "保持原意，让表达更清晰" },
  { id: "continue", label: "续写", icon: PenLine, hint: "从选区末尾自然续写" },
  { id: "summarize", label: "总结", icon: AlignLeft, hint: "提炼关键信息" },
  { id: "expand", label: "扩写", icon: Maximize2, hint: "补充细节和例子" },
  { id: "translate", label: "翻译", icon: Languages, hint: "选择目标语言" },
  { id: "custom", label: "自定义", icon: MessageSquare, hint: "输入写作要求" },
] as const;

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export function AiWriteDialog() {
  const state = useAppStore((s) => s.aiWrite);
  return state ? <WritePopover state={state} /> : null;
}

function WritePopover({ state }: { state: AiWriteState }) {
  const setFields = useAppStore((s) => s.setAiWriteFields);
  const start = useAppStore((s) => s.startAiWrite);
  const stop = useAppStore((s) => s.stopAiWrite);
  const closeWrite = useAppStore((s) => s.closeAiWrite);
  const origin = useRef<HTMLElement | null>(null);
  const close = () => {
    closeWrite();
    origin.current?.focus({ preventScroll: true });
  };
  const apply = useAppStore((s) => s.applyAiWrite);
  const local = useAppStore((s) => s.localAi);
  const loggedIn = useAppStore((s) => s.auth?.loggedIn);
  const login = useAppStore((s) => s.login);
  const authBusy = useAppStore((s) => s.authBusy);
  const dialog = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const connected = local?.available || loggedIn;
  const streaming = state.status === "streaming";
  const done = state.status === "done";
  const editing = state.status === "editing";
  const choosing = editing && !configuring;
  const translate = state.action === "translate";
  const field = translate ? state.targetLang : state.instruction;
  const action = actions.find((item) => item.id === state.action)!;
  const insertFirst = state.action === "continue" || state.action === "summarize";
  const shortcut = isMacPlatform() ? "⌘" : "Ctrl+";

  // Keep the actual text highlighted even when a prompt field takes focus.
  useLayoutEffect(() => {
    const el = dialog.current!;
    const selection = getEditorSelection();
    const range = selection?.from === state.from && selection.to === state.to
      ? selection.domRange : null;
    const editor = range?.startContainer.parentElement?.closest<HTMLElement>(".tome-prose");
    origin.current = editor ?? null;
    if (range && CSS.highlights && typeof Highlight !== "undefined") {
      CSS.highlights.set("zheye-writing", new Highlight(range));
    }
    const position = () => {
      const rect = range?.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = el;
      const maxTop = window.innerHeight - height - 12;
      const maxLeft = window.innerWidth - width - 12;
      const anchored = rect && rect.height && rect.bottom > 0 && rect.top < window.innerHeight;
      const left = anchored ? rect.left : (window.innerWidth - width) / 2;
      let top = (window.innerHeight - height) / 2;
      if (anchored) {
        const above = rect.top - height - 10;
        const below = rect.bottom + 10;
        top = below <= maxTop || (above < 12 && rect.top < window.innerHeight - rect.bottom)
          ? below : above;
      }
      top = Math.max(12, Math.min(maxTop, top));
      el.style.transformOrigin = anchored && top < rect.top ? "30% bottom" : "30% top";
      el.style.top = top + "px";
      el.style.left = Math.max(12, Math.min(maxLeft, left)) + "px";
      el.classList.toggle("show-excerpt", !anchored || (top < rect.bottom && top + height > rect.top));
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    if (editor) observer.observe(editor);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      CSS.highlights?.delete("zheye-writing");
    };
  }, [state.from, state.to]);

  useLayoutEffect(() => {
    const el = dialog.current!;
    const target = el.querySelector<HTMLElement>("[data-primary]:enabled, input:enabled");
    (target ?? el).focus({ preventScroll: true });
    if (target instanceof HTMLInputElement && translate) target.select();
  }, [state.status, choosing, translate]);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1300);
    return () => window.clearTimeout(id);
  }, [copied]);

  const choose = (id: AiWriteAction) => {
    setFields({ action: id });
    if (id === "translate" || id === "custom") setConfiguring(true);
    else void start();
  };
  const back = () => {
    setConfiguring(false);
    setCopied(false);
    setFields({});
  };
  const onKey = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const el = dialog.current!;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (streaming) stop();
      else close();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!streaming && !event.repeat) el.querySelector<HTMLButtonElement>("[data-primary]:enabled")?.click();
    } else if (event.key === "Tab") {
      const buttons = el.querySelectorAll<HTMLElement>("button:enabled, input:enabled, [tabindex='0']");
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (document.activeElement === el || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  };
  const copy = async () => {
    if (await copyText(state.result)) setCopied(true);
    else useAppStore.getState().toast("复制失败", "error");
  };

  return (
    <div className="ai-write-layer" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !streaming) close();
    }}>
      <div className="ai-write-modal" role="dialog" aria-modal="true" aria-label="AI 写作"
        ref={dialog} tabIndex={-1} onKeyDown={onKey}>
        <header className="ai-write-header">
          {choosing || streaming ? <Sparkles size={16} /> : (
            <button className="icon-btn" aria-label="返回写作动作" title="返回写作动作" onClick={back}>
              <ArrowLeft size={16} />
            </button>
          )}
          <strong>{choosing ? "AI 写作" : action.label}</strong>
          <span>{done ? "预览" : "已选 " + Array.from(state.selection).length + " 字"}</span>
          <span className="ai-write-model" title={local?.available ? local.model ?? "默认模型" : local?.reason ?? undefined}>
            {local?.available ? "本地 Code" : loggedIn ? "远程 Memory" : ""}
          </span>
          <button className="icon-btn" title={streaming ? "停止并关闭" : "关闭 (Esc)"} aria-label="关闭 AI 写作" onClick={close}>
            <X size={15} />
          </button>
        </header>
        <div className="ai-write-selection">{state.selection}</div>
        {!connected && (
          <div className="ai-write-connect">
            <AiChannel />
            {local && <button className="ghost-btn" disabled={authBusy} onClick={() => void login()}>
              {authBusy ? "正在等待登录…" : "登录使用远程 Memory"}
            </button>}
          </div>
        )}
        {choosing && (
          <div className="ai-write-menu" role="group" aria-label="选择动作生成预览">
            {actions.map(({ id, label, hint, icon: Icon }) => (
              <button key={id} className="ai-write-menu-item" title={id === "custom" || id === "translate" ? hint : hint + " · 点击生成预览"}
                data-primary={id === state.action ? "" : undefined}
                disabled={!connected} onClick={() => choose(id)}>
                <Icon size={16} />{label}
              </button>
            ))}
          </div>
        )}
        {configuring && !streaming && !done && (
          <form className="ai-write-field" onSubmit={(event) => { event.preventDefault(); if (connected && field.trim()) void start(); }}>
            <label htmlFor="write-field">{translate ? "译为" : "要求"}</label>
            <input id="write-field" value={field}
              placeholder={translate ? "输入目标语言" : "例如，改成简洁的会议纪要"}
              onChange={(event) => setFields(translate ? { targetLang: event.target.value } : { instruction: event.target.value })} />
            <button className="btn btn-primary ai-write-generate" disabled={!connected || !field.trim()}
              title={editing ? "生成预览 (Enter)" : "重试 (Enter)"} aria-label="生成预览" data-primary>
              <ArrowUp size={16} />
            </button>
          </form>
        )}
        {state.error && <div className="m4-inline-error" role="alert"><AlertTriangle size={14} />{state.error}</div>}
        {state.result && <div className={"ai-write-result is-" + state.status} tabIndex={0}>
          {state.result}{streaming && <span className="stream-caret" />}
        </div>}
        {!editing && !(configuring && state.status === "error") && (
          <footer className="ai-write-footer">
            {streaming ? (
              <>
                <AiProgress label={"正在" + action.label} />
                <button className="btn btn-ghost ai-write-stop" data-primary onClick={stop}><Square size={12} />停止</button>
              </>
            ) : (
              <>
                {state.status === "stopped" && <span role="status">已停止，原文未改动</span>}
                {(done || !configuring) && (
                  <button className="btn btn-ghost ai-write-generate" disabled={!connected}
                    onClick={() => { setCopied(false); void start(); }}>
                    <RotateCcw size={14} />{done ? "重新生成" : "重试"}
                  </button>
                )}
                {done && (
                  <>
                    <button className="icon-btn ai-write-copy" title={copied ? "已复制" : "复制"}
                      aria-label={copied ? "已复制" : "复制"} onClick={() => void copy()}>
                      {copied ? <Check size={15} /> : <Copy size={15} />}
                    </button>
                    <span className="ai-write-spacer" />
                    {[insertFirst ? "replace" : "insertBelow", insertFirst ? "insertBelow" : "replace"].map((mode, i) => {
                      const replace = mode === "replace";
                      const label = replace ? "替换选区" : "插入下方";
                      return (
                        <button key={mode} data-primary={i ? "" : undefined}
                          className={"btn " + (i ? "btn-primary" : "btn-ghost") + (replace ? " ai-write-replace" : " ai-write-insert")}
                          title={i ? label + " (" + shortcut + "Enter)" : label}
                          disabled={replace && (state.from == null || state.to == null)}
                          onClick={() => apply(replace ? "replace" : "insertBelow")}>
                          {replace ? <Replace size={14} /> : <ArrowDown size={14} />}{label}
                        </button>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}
