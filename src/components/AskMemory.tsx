import { Fragment, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Cloud, FileText, Library, Plus, Send, Square, X } from "lucide-react";
import { cloudKey, cloudScopeError, MAX_MEMORY_BANKS, MEMORY_REPORTS, memoryReport, type ReportKind } from "../lib/askMemory";
import type { CloudDirectory, CloudScope } from "../lib/cloudMemory";
import { isImeComposing } from "../lib/keyboard";
import { useAppStore } from "../store/app";
import {
  clearCloudTurns, closeMemoryAsk, openMemoryAsk, saveCloudAnswer, selectCloudScope,
  sendMemoryAsk, setCloudDraft, stopMemoryAsk, useMemoryAsk,
} from "../store/memoryAsk";
import { AssistantMessage } from "./AskMessage";
import { AiProgress } from "./AiStatus";
import { openMemorySource } from "./MemorySource";
import { Select } from "./Select";
import "./AskMemory.css";

const templates = [
  { value: "", label: "问答" },
  ...Object.entries(MEMORY_REPORTS).map(([value, label]) => ({ value, label })),
];
const suggestions = ["我之前为什么放弃这个方案？", "最近三个月有哪些变化？", "对比上周和本周会议的结论"];
const modes = { current: "空间记忆", memory: "其他记忆", library: "资料库" } as const;

function RangePicker({ dir, scope, locked }: { dir: CloudDirectory; scope: CloudScope; locked: boolean }) {
  const mode = scope.current ? "current" : scope.kind;
  const [expanded, setExpanded] = useState(false);
  const banks = dir.banks.filter(b => mode === "library" || b.bankId !== dir.currentBankId);
  const selected = scope.bankIds.map(id => dir.banks.find(b => b.bankId === id)?.name ?? "不可用");
  const open = mode !== "current" && (expanded || !selected.length);
  function choose(next: keyof typeof modes) {
    if (next === mode) return;
    const current = next === "current";
    selectCloudScope({
      ...scope, kind: next === "library" ? "library" : "memory", current,
      bankIds: current && dir.currentBankId ? [dir.currentBankId] : [],
    });
    setExpanded(false);
  }
  return (
    <div className="ask-cloud-range">
      <div className="ask-controls">
        <div className="segmented" role="group" aria-label="云端提问范围">
          {(Object.keys(modes) as (keyof typeof modes)[]).map(kind =>
            <button type="button" key={kind} data-memory-scope={kind} aria-pressed={mode === kind}
              disabled={locked || (kind === "library" && !dir.libraryAsk)} onClick={() => choose(kind)}>
              {modes[kind]}
            </button>)}
        </div>
      </div>
      {mode === "current" ? (
        !!selected.length && <span className="ask-bank-summary" title={selected[0]}>仅检索已同步内容 · {selected[0]}</span>
      ) : (
        <>
          <div className="ask-bank-line">
            <span className="ask-bank-summary" title={selected.join("、")}>{selected.join("、") || "选择要检索的库"}</span>
            {!!selected.length && <button className="ghost-btn" type="button" data-edit-banks aria-expanded={open}
              onClick={() => setExpanded(!open)} disabled={locked}>{open ? "完成" : "更改"}</button>}
          </div>
          {open && <div className="ask-bank-list" role="group" aria-label="选择库">
            {banks.map(bank => {
              const checked = scope.bankIds.includes(bank.bankId);
              const blocked = dir.strict && !checked && scope.bankIds.length >= MAX_MEMORY_BANKS;
              return (
                <button key={bank.bankId} type="button" data-ask-bank={bank.bankId} aria-pressed={checked}
                  disabled={locked || blocked} title={bank.name + " · " + bank.bankId}
                  onClick={() => {
                    const bankIds = checked ? scope.bankIds.filter(id => id !== bank.bankId)
                      : dir.strict ? [...scope.bankIds, bank.bankId] : [bank.bankId];
                    selectCloudScope({ ...scope, bankIds });
                    setExpanded(dir.strict);
                  }}>
                  <Check size={13} aria-hidden style={{ visibility: checked ? "visible" : "hidden" }} />
                  <span>{bank.name}</span>
                  <small>{bank.shared ? "共享" : bank.shared == null ? "范围未知" : "个人"}</small>
                </button>
              );
            })}
            {!banks.length && <p>没有其他可访问的库</p>}
          </div>}
        </>
      )}
      {!dir.strict && <div className="ai-note">旧版 Memory 仅支持单个记忆库问答。</div>}
    </div>
  );
}

function Conversation({ dir, scope }: { dir: CloudDirectory; scope: CloudScope }) {
  const { turns, request, saving, drafts } = useMemoryAsk();
  const settings = useAppStore(s => s.setSettingsOpen);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const viewport = useRef(0);
  const key = cloudKey(scope);
  const { text: query, template } = drafts[key] ?? { text: "", template: "" };
  const visible = turns.filter(pair => cloudKey(pair.scope) === key);
  const problem = cloudScopeError(dir, scope);
  const valid = !problem && !request && !saving;
  const text = query.trim();
  const report = template ? memoryReport(template, text) : null;
  const tooLong = text.length > 2000 || (report && report.instruction.length > 2000);
  const canSend = valid && !!text && !tooLong;
  useEffect(() => {
    if (scroll.current && follow.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [turns]);
  useEffect(() => {
    const panel = scroll.current;
    if (!panel) return;
    const observer = new ResizeObserver(() => {
      viewport.current = panel.clientHeight;
      if (follow.current) panel.scrollTop = panel.scrollHeight;
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  function submit() {
    if (!canSend) return;
    follow.current = true;
    void sendMemoryAsk(text, template || undefined);
  }
  function prepare(value: string, type: ReportKind | "" = "") {
    setCloudDraft(value, type);
    input.current?.focus();
  }
  return (
    <>
      <div className="ai-scroll" ref={scroll} onScroll={({ currentTarget: el }) => {
        // Resizing a split view can emit a scroll before the resize observer.
        // Don't interpret that scroll as the reader leaving the latest answer.
        if (el.clientHeight !== viewport.current) return;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}>
        {!!problem ? (
          <div className="ai-empty">
            <h3>{problem}</h3>
            {scope.current && <>
              <p>同步后可问这个空间的长期记忆。也可以选择其他记忆或资料库。</p>
              <button className="ghost-btn" type="button" onClick={() => settings(true, "sync")}>同步管理</button>
              <button className="ghost-btn" type="button" onClick={() => void openMemoryAsk()}>刷新范围</button>
            </>}
          </div>
        ) : !visible.length ? (
          <div className="ai-empty">
            <div className="ai-empty-icon" aria-hidden>{scope.kind === "library" ? <Library size={22} /> : <Cloud size={22} />}</div>
            <h3>{scope.kind === "library" ? "从原始资料找依据" : "从长期记忆找线索"}</h3>
            <p>{scope.kind === "library" ? "检索所选资料库中的文件，点引用查看原文和页码。" : "只检索选中的记忆库，点回答中的编号核对来源。"}</p>
            <div className="ai-suggestions">{suggestions.map(value =>
              <button type="button" key={value} className="ai-suggestion" onClick={() => prepare(value)}>{value}</button>)}</div>
          </div>
        ) : visible.map(pair => (
          <Fragment key={pair.id}>
            <div className="ai-msg ai-msg-user">
              <div className="ai-bubble">
                {pair.report && <span className="ai-scope-summary">报告预览 {pair.report.dates}</span>}
                {pair.report?.title || pair.query}
              </div>
            </div>
            <AssistantMessage turn={pair.answer} report={!!pair.report} onCite={source => openMemorySource(source)}
              canRetry={valid} onRetry={() => { follow.current = true; void sendMemoryAsk("", undefined, pair); }}
              onReport={!pair.report && dir.report ? () => prepare(pair.query, "synthesis") : undefined}
              onSave={() => void saveCloudAnswer(pair.id)} />
          </Fragment>
        ))}
      </div>
      <div className="ai-composer-wrap ask-composer">
        {dir.report && <div className="ask-report-row">
          <FileText size={13} aria-hidden />
          <Select variant="compact" name="memoryReport" ariaLabel="问答或专题报告" disabled={!valid}
            value={template} options={templates} onChange={next => prepare(query, next as ReportKind | "")} />
          <span>{report ? report.dates || "先预览，再存为新页面" : "可选专题报告"}</span>
        </div>}
        {tooLong && <div className="ask-hint" role="status">问题或报告主题过长，请缩短后再试</div>}
        <div className="ai-composer">
          <textarea ref={input} rows={1} aria-label={template ? "输入报告主题" : "输入云端问题"}
            placeholder={template ? "输入主题或项目名称…" : "向所选范围提问…"} value={query}
            disabled={!!problem || saving} onChange={e => setCloudDraft(e.target.value, template)} onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !isImeComposing(event)) {
                event.preventDefault();
                submit();
              }
            }} />
          {request ? (
            <button type="button" className="ai-send is-stop" onClick={stopMemoryAsk}>
              <Square size={11} fill="currentColor" /> 停止
            </button>
          ) : (
            <button type="button" className="ai-send" aria-label={report ? "生成报告预览" : "发送云端问题"}
              title={report ? "生成报告预览" : "发送 (Enter)"} disabled={!canSend} onClick={submit}><Send size={15} /></button>
          )}
        </div>
        <div className="ai-disclaimer" role="status">{saving ? "正在核对来源并存为新页面…" :
          (report ? "主题、报告要求" : "问题、同范围近期对话") + "和检索片段会发送给 Memory 及其模型。关闭后清空对话。"}</div>
      </div>
    </>
  );
}

export function AskMemoryPanel() {
  const { directory, scope, error, request, saving, turns } = useMemoryAsk();
  const toggle = useAppStore(s => s.toggleAi);
  const busy = !!request || saving;
  return (
    <aside className="ai-panel ask-cloud" aria-label="记忆与资料">
      <header className="ai-header">
        <div className="ai-title">
          <button type="button" className="icon-btn" title="返回笔记问答" aria-label="返回笔记问答" onClick={closeMemoryAsk}>
            <ArrowLeft size={15} />
          </button>
          <span>记忆与资料</span>
        </div>
        <div className="ai-header-actions">
          <button type="button" className="icon-btn" title="清空此范围的对话" aria-label="清空此范围的对话"
            disabled={busy || !scope || !turns.some(pair => cloudKey(pair.scope) === cloudKey(scope))}
            onClick={clearCloudTurns}>
            <Plus size={16} />
          </button>
          <button type="button" className="icon-btn" title="关闭 (⌘J)" onClick={() => toggle(false)}><X size={16} /></button>
        </div>
        {directory && scope && <RangePicker dir={directory} scope={scope} locked={busy} />}
      </header>
      {error ? <div className="ai-empty" role="status">
        <p>{error}</p>
        <button type="button" className="ghost-btn" onClick={() => void openMemoryAsk()}>重新选择范围</button>
      </div> : directory && scope ? <Conversation key={cloudKey(scope)} dir={directory} scope={scope} />
        : <div className="ai-empty"><AiProgress label="正在获取可访问的库" /></div>}
    </aside>
  );
}
