import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  Copy,
  Replace,
  Sparkles,
  Square,
  X,
} from "lucide-react";

import { AiChannel, AiProgress } from "./AiStatus";
import type { AiWriteAction } from "../lib/types";
import { useAppStore } from "../store/app";

export const AI_WRITE_ACTIONS: Array<{
  id: AiWriteAction;
  label: string;
  hint: string;
}> = [
  { id: "continue", label: "续写", hint: "从选区末尾自然续写" },
  { id: "rewrite", label: "改写", hint: "让表达更清晰流畅，保持原意" },
  { id: "translate", label: "翻译", hint: "翻译为指定目标语言" },
  { id: "summarize", label: "总结", hint: "提炼选区关键信息与结论" },
  { id: "expand", label: "扩写", hint: "补充细节、例子与解释" },
  { id: "custom", label: "自定义", hint: "按自定义指令处理选区" },
];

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
  const aiWrite = useAppStore((state) => state.aiWrite);
  const setFields = useAppStore((state) => state.setAiWriteFields);
  const startAiWrite = useAppStore((state) => state.startAiWrite);
  const stopAiWrite = useAppStore((state) => state.stopAiWrite);
  const closeAiWrite = useAppStore((state) => state.closeAiWrite);
  const applyAiWrite = useAppStore((state) => state.applyAiWrite);
  const local = useAppStore((s) => s.localAi);
  const loggedIn = useAppStore((s) => s.auth?.loggedIn);
  const login = useAppStore((s) => s.login);
  const authBusy = useAppStore((s) => s.authBusy);
  const [copied, setCopied] = useState(false);

  const dialog = useRef<HTMLDivElement>(null);
  const generate = useRef<HTMLButtonElement>(null);
  const open = Boolean(aiWrite);

  useEffect(() => {
    const modal = dialog.current;
    if (!open || !modal) return;
    if (!modal.contains(document.activeElement)) {
      modal.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && event.metaKey) {
        event.preventDefault();
        generate.current?.click();
        return;
      }
      if (event.key === "Tab") {
        const controls = modal.querySelectorAll<HTMLElement>("button:enabled, input:enabled");
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!modal.contains(document.activeElement) ||
            document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeAiWrite();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeAiWrite]);

  if (!aiWrite) return null;
  const streaming = aiWrite.status === "streaming";
  const hasResult = aiWrite.result.length > 0;
  const connected = local?.available || loggedIn;
  const canGenerate =
    connected &&
    (aiWrite.action !== "translate" || aiWrite.targetLang.trim().length > 0) &&
    aiWrite.selection.trim().length > 0 &&
    (aiWrite.action !== "custom" || aiWrite.instruction.trim().length > 0);
  const meta = AI_WRITE_ACTIONS.find((item) => item.id === aiWrite.action);
  const generateLabel =
    aiWrite.status === "error" || aiWrite.status === "stopped"
      ? "重试"
      : aiWrite.status === "done"
        ? "重新生成"
        : "生成";

  const copyResult = async () => {
    if (!aiWrite.result) return;
    const ok = await copyText(aiWrite.result);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } else {
      useAppStore.getState().toast("复制失败", "error");
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !streaming) closeAiWrite();
      }}
    >
      <div ref={dialog} className="modal-card ai-write-modal" role="dialog" aria-modal="true" aria-label="AI 写作">
        <header className="m4-dialog-head">
          <div className="m4-dialog-title">
            <Sparkles size={16} />
            <h3>AI 写作</h3>
            <span className="m4-dialog-sub">⌘Enter 生成预览 · 应用后 ⌘Z 撤销</span>
          </div>
          <button type="button" className="icon-btn" title="关闭 (Esc)" onClick={closeAiWrite}>
            <X size={16} />
          </button>
        </header>

        <AiChannel />
        {!connected && local && (
          <div className="ai-write-connect">
            在 ZMZAI Code 中配置模型后刷新，或
            <button className="ghost-btn" disabled={authBusy} onClick={() => void login()}>
              {authBusy ? "正在等待登录…" : "登录使用远程 Memory"}
            </button>
          </div>
        )}

        <div className="ai-write-actions" role="tablist" aria-label="写作动作">
          {AI_WRITE_ACTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={aiWrite.action === item.id}
              className={`ai-write-action${aiWrite.action === item.id ? " is-active" : ""}`}
              disabled={streaming}
              onClick={() => setFields({ action: item.id })}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="ai-write-hint">{meta?.hint}</div>

        {aiWrite.action === "translate" && (
          <label className="m4-field ai-write-field">
            <span>目标语言</span>
            <input
              autoFocus
              value={aiWrite.targetLang}
              disabled={streaming}
              placeholder="English / 日本語 / …"
              onChange={(event) => setFields({ targetLang: event.target.value })}
            />
          </label>
        )}
        {aiWrite.action === "custom" && (
          <label className="m4-field ai-write-field">
            <span>自定义指令</span>
            <input
              autoFocus
              value={aiWrite.instruction}
              disabled={streaming}
              placeholder="例如：改成更正式的语气"
              onChange={(event) => setFields({ instruction: event.target.value })}
            />
          </label>
        )}

        <div className="ai-write-selection-label">选区</div>
        <div className="ai-write-selection">{aiWrite.selection || "（未选择文本）"}</div>

        {aiWrite.error && (
          <div className="m4-inline-error" role="alert">
            <AlertTriangle size={14} />
            <span>{aiWrite.error}</span>
          </div>
        )}

        <div className={`ai-write-result is-${aiWrite.status}`} aria-live="polite">
          {hasResult ? (
            <>
              {aiWrite.result}
              {streaming && <span className="stream-caret" />}
            </>
          ) : streaming ? (
            <AiProgress label={local?.available ? "Code 正在生成预览" : "Memory 正在生成预览"} />
          ) : (
            <span className="ai-write-placeholder">{aiWrite.status === "editing" ? "生成的内容会显示在这里，原文保持不变。" : "原文未改动。"}</span>
          )}
        </div>

        <footer className="ai-write-footer">
          <div className="ai-write-footer-left">
            {streaming ? (
              <button type="button" className="btn btn-ghost ai-write-stop" onClick={stopAiWrite}>
                <Square size={12} /> 停止
              </button>
            ) : (
              <button
                type="button"
                ref={generate}
                className="btn btn-primary ai-write-generate"
                title="生成预览 (⌘Enter)"
                disabled={!canGenerate}
                onClick={() => void startAiWrite()}
              >
                {generateLabel}
              </button>
            )}
            {aiWrite.status === "stopped" && (
              <span className="ai-write-note">已停止生成。</span>
            )}
          </div>
          <div className="ai-write-footer-right">
            {hasResult && aiWrite.status === "done" && (
              <>
                <button type="button" className="btn btn-ghost ai-write-copy" onClick={() => void copyResult()}>
                  {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "已复制" : "复制"}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost ai-write-replace"
                  disabled={aiWrite.from == null || aiWrite.to == null}
                  onClick={() => applyAiWrite("replace")}
                >
                  <Replace size={12} /> 替换选区
                </button>
                <button
                  type="button"
                  className="btn btn-primary ai-write-insert"
                  onClick={() => applyAiWrite("insertBelow")}
                >
                  <ArrowDown size={12} /> 插入下方
                </button>
              </>
            )}
            <button type="button" className="btn btn-ghost ai-write-close" onClick={closeAiWrite}>
              {streaming ? "停止并关闭" : "关闭"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
