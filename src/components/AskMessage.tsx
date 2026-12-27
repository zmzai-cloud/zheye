import { AlertCircle, FilePlus2, FileText, RotateCcw, Sparkles } from "lucide-react";
import { openAnswerReport } from "../lib/report";
import { sourceLabel } from "../lib/askMemory";
import type { AiTurn } from "../store/app";
import { AskAnswer, type OpenSource } from "./AskAnswer";
import { AiProgress } from "./AiStatus";

export function AssistantMessage({
  turn,
  onCite,
  onRetry,
  canRetry,
  onSave,
  report,
  onReport,
}: {
  turn: AiTurn;
  onCite: OpenSource;
  onRetry: () => void;
  canRetry: boolean;
  onSave: () => void;
  report?: boolean;
  onReport?: () => void;
}) {
  const sources = turn.sources ?? [];
  const limited = sources.some((source) => source.truncated);
  const hasContent = Boolean(turn.content.trim());
  const local = turn.channel === "local" || (!turn.channel && sources[0]?.bankId === "local");
  return (
    <div className="ai-msg ai-msg-assistant">
      <div className="ai-avatar" aria-hidden="true">
        <Sparkles size={13} />
      </div>
      <div className="ai-answer">
        {sources.length > 0 && (
          <div className="ai-sources">
            <div className="ai-sources-head">
              <span>{turn.scope?.kind && turn.scope.kind !== "space"
                ? `${turn.scope.compare ? "对比" : "已读取"} ${sources.length} 篇文档`
                : local ? `检索到 ${sources.length} 个本地页面` : sources[0]?.kind === "library" ? `${sources.length} 处资料原文` : `${sources.length} 条长期记忆`}</span>
            </div>
            <div className="ai-source-list">
              {sources.map((source) => (
                <button
                  key={source.index}
                  type="button"
                  className="ai-source-chip"
                  title={[source.path, source.text].filter(Boolean).join("\n")}
                  onClick={(event) => onCite(source, event.currentTarget)}
                >
                  <span className="ai-source-index">{source.index}</span>
                  {source.kind ? (
                    <span className="ask-cloud-source">
                      <strong>{sourceLabel(source)}</strong>
                      <span>{source.text}</span>
                    </span>
                  ) : <span className="ai-source-text">
                    {(source.title && !sources.some((item) => item !== source && item.title === source.title) ? source.title : source.path) || source.title || source.text.replace(/\s+/g, " ").slice(0, 80)}
                  </span>}
                </button>
              ))}
            </div>
          </div>
        )}
        {limited && <div className="ai-note">部分页面过长，仅依据节选作答。</div>}
        {hasContent ? (
          <div className="ai-content">
            {turn.streaming ? turn.content : <AskAnswer text={turn.content} sources={sources} onCite={onCite} />}
            {turn.streaming && <span className="stream-caret" />}
          </div>
        ) : turn.streaming ? (
          <AiProgress label={turn.sources
            ? local ? "正在生成回答" : "Memory 正在生成回答"
            : local ? "正在检索本地页面" : "正在检索远程记忆"} />
        ) : null}
        {turn.llmDisabled && !turn.error && (
          <div className="ai-note">远程 Memory 未配置生成模型。{!sources.length && "没有找到相关记忆。"}</div>
        )}
        {(turn.error || turn.stopped) && (
          <div className={turn.error ? "ai-error" : "ai-note"} role="status">
            {turn.error && <AlertCircle size={14} />}
            <span>{turn.error || "已停止生成"}</span>
            <button type="button" className="ghost-btn" disabled={!canRetry} onClick={onRetry}>
              <RotateCcw size={12} /> 重试
            </button>
          </div>
        )}
        {hasContent && !turn.streaming && !turn.stopped && !turn.error && (
          <div className="ai-answer-actions">
            {(onReport || (local && sources.some((source) => source.path && source.pageId))) && (
              <button
                type="button"
                className="ghost-btn ai-report-btn"
                disabled={!canRetry}
                title={onReport ? "以此问题为主题，在所选范围重新检索并生成报告" : "选择本次回答的来源，生成专题报告"}
                onClick={onReport ?? (() => void openAnswerReport(turn.id))}
              >
                <FileText size={12} /> 专题报告
              </button>
            )}
            <button
              type="button"
              className="ghost-btn ai-save-page-btn"
              disabled={turn.channel === "memory" && !canRetry}
              onClick={onSave}
            >
              <FilePlus2 size={12} /> {report ? "确认存为新页面" : "存为页面"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
