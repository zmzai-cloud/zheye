import { AccountButton } from "./AccountButton";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  FilePlus2,
  LockKeyhole,
  MessageSquareText,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";

import { AiChannel, AiProgress } from "./AiStatus";
import { findRangeForText, flashRangeHighlight, scrollRangeIntoView } from "../lib/domSearch";
import { pageDocumentId } from "../lib/docId";
import { ipc } from "../lib/ipc";
import type { AskSource, TreeNode } from "../lib/types";
import { useAppStore, type AiTurn } from "../store/app";

function collectPagePaths(nodes: TreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.kind === "page") out.push(node.path);
    if (node.children?.length) collectPagePaths(node.children, out);
  }
  return out;
}

function renderAnswer(
  content: string,
  sources: AskSource[] | undefined,
  onCite: (source: AskSource) => void,
): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /\[(\d+)\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    if (match.index > last) {
      parts.push(<span key={`text-${last}`}>{content.slice(last, match.index)}</span>);
    }
    const index = Number(match[1]);
    const source = sources?.find((candidate) => candidate.index === index);
    if (source) {
      parts.push(
        <button
          key={`cite-${match.index}-${index}`}
          type="button"
          className="ai-cite"
          title={source.text.slice(0, 120)}
          onClick={() => onCite(source)}
        >
          [{index}]
        </button>,
      );
    } else {
      parts.push(<span key={`plain-${match.index}`}>[{index}]</span>);
    }
    last = pattern.lastIndex;
  }
  if (last < content.length) {
    parts.push(<span key={`tail-${last}`}>{content.slice(last)}</span>);
  }
  return parts;
}

function AssistantMessage({
  turn,
  onCite,
  onRetry,
  canRetry,
  onSave,
}: {
  turn: AiTurn;
  onCite: (source: AskSource) => void;
  onRetry: () => void;
  canRetry: boolean;
  onSave: () => void;
}) {
  const sources = turn.sources ?? [];
  const hasContent = Boolean(turn.content.trim());
  const local = turn.channel === "local" || sources[0]?.bankId === "local";
  return (
    <div className="ai-msg ai-msg-assistant">
      <div className="ai-avatar" aria-hidden="true">
        <Sparkles size={13} />
      </div>
      <div className="ai-answer">
        {sources.length > 0 && (
          <div className="ai-sources">
            <div className="ai-sources-head">
              <span>{local ? `检索到 ${sources.length} 个本地页面` : `检索到 ${sources.length} 条远程记忆`}</span>
            </div>
            <div className="ai-source-list">
              {sources.map((source) => (
                <button
                  key={source.index}
                  type="button"
                  className="ai-source-chip"
                  title={source.text}
                  onClick={() => onCite(source)}
                >
                  <span className="ai-source-index">{source.index}</span>
                  <span className="ai-source-text">
                    {source.title || source.path || source.text.replace(/\s+/g, " ").slice(0, 80)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
        {hasContent ? (
          <div className="ai-content">
            {renderAnswer(turn.content, sources, onCite)}
            {turn.streaming && <span className="stream-caret" />}
          </div>
        ) : turn.streaming ? (
          <AiProgress label={turn.sources
            ? local ? "Code 正在生成回答" : "Memory 正在生成回答"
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
        {hasContent && !turn.streaming && !turn.error && (
          <div className="ai-answer-actions">
            <button
              type="button"
              className="ghost-btn ai-save-page-btn"
              onClick={onSave}
            >
              <FilePlus2 size={12} /> 存为页面
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function AiPanel() {
  const auth = useAppStore((state) => state.auth);
  const localAi = useAppStore((state) => state.localAi);
  const activeSpaceId = useAppStore((state) => state.activeSpaceId);
  const tree = useAppStore((state) => state.tree);
  const turns = useAppStore((state) => state.aiTurns[activeSpaceId ?? ""]) ?? [];
  const request = useAppStore((state) => state.aiRequest);
  const bankId = useAppStore((state) =>
    state.activeSpaceId ? (state.bankIds[state.activeSpaceId] ?? null) : null,
  );
  const bankError = useAppStore((state) =>
    state.activeSpaceId ? (state.bankErrors[state.activeSpaceId] ?? "") : "",
  );
  const settings = useAppStore((state) => state.setSettingsOpen);
  const readSpaceBank = useAppStore((state) => state.readSpaceBank);
  const sendAiMessage = useAppStore((state) => state.sendAiMessage);
  const stopAi = useAppStore((state) => state.stopAi);
  const newAiChat = useAppStore((state) => state.newAiChat);
  const retryAi = useAppStore((state) => state.retryAi);
  const newPage = useAppStore((state) => state.newPage);
  const saveAnswerAsPage = useAppStore((state) => state.saveAnswerAsPage);
  const toggleAi = useAppStore((state) => state.toggleAi);
  const openPage = useAppStore((state) => state.openPage);
  const [input, setInput] = useState("");
  const [docMap, setDocMap] = useState<Record<string, string>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const busy = request !== null && request.spaceId === activeSpaceId;
  const otherStreaming = request !== null && request.spaceId !== activeSpaceId;
  const localReady = Boolean(localAi?.available);
  const canChat = localReady || Boolean(auth?.loggedIn);
  const hasPages = useMemo(() => collectPagePaths(tree).some((path) => !path.endsWith(".db.md")), [tree]);
  const empty = localReady && !hasPages;
  const ready = !empty && (localReady || Boolean(bankId)) && !otherStreaming;
  const follow = useRef(true);

  useEffect(() => {
    follow.current = true;
    setInput("");
    setDocMap({});
  }, [activeSpaceId]);

  useEffect(() => {
    if (!localReady && auth?.loggedIn && activeSpaceId && !bankId) {
      void readSpaceBank(activeSpaceId);
    }
  }, [localReady, auth?.loggedIn, activeSpaceId, bankId, readSpaceBank]);

  useEffect(() => {
    let cancelled = false;
    if (!activeSpaceId) return;
    void ipc
      .vaultPageIds(activeSpaceId)
      .then((map) => {
        const pairs = Object.entries(map).map(([path, docId]) => [docId, path] as const);
        if (!cancelled) setDocMap(Object.fromEntries(pairs));
      })
      .catch(() => {
        const paths = collectPagePaths(tree);
        void Promise.all(
          paths.map(async (path) => [await pageDocumentId(activeSpaceId, path), path] as const),
        )
          .then((pairs) => {
            if (!cancelled) setDocMap(Object.fromEntries(pairs));
          })
          .catch(() => {});
      });
    return () => {
      cancelled = true;
    };
  }, [activeSpaceId, tree]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [turns, busy]);

  useEffect(() => {
    if (canChat && ready) inputRef.current?.focus();
  }, [canChat, ready, activeSpaceId]);

  const dismissOverlay = () => {
    const panel = scrollRef.current?.closest(".ai-panel");
    if (panel && getComputedStyle(panel).getPropertyValue("--overlay-panel").trim() === "1") {
      toggleAi(false);
    }
  };

  const openSource = async (source: AskSource) => {
    const path =
      (source.documentId ? docMap[source.documentId] : undefined) ?? source.path;
    if (!path) {
      useAppStore.getState().toast("找不到对应页面，可能已移走或删除", "info");
      return;
    }
    dismissOverlay();
    await openPage(path);
    const snippet = source.text;
    const started = Date.now();
    const attempt = () => {
      const state = useAppStore.getState();
      if (state.activeSpaceId !== activeSpaceId || state.page?.path !== path) return;
      const root = document.querySelector("#editor-scroll .tome-prose") as HTMLElement | null;
      if (root) {
        const range = findRangeForText(root, snippet);
        if (range) {
          scrollRangeIntoView(range);
          flashRangeHighlight(range);
          return;
        }
      }
      if (Date.now() - started < 2000) window.setTimeout(attempt, 120);
    };
    window.setTimeout(attempt, 120);
  };

  const canSend =
    Boolean(input.trim()) &&
    canChat &&
    Boolean(activeSpaceId) &&
    ready &&
    !busy;

  const submit = () => {
    const text = input.trim();
    if (!canSend || !text) return;
    follow.current = true;
    setInput("");
    void sendAiMessage(text);
  };

  const sample = useAppStore((s) => s.prefs.guide?.spaceId === s.activeSpaceId);
  const suggestions = useMemo(
    () => [
      sample ? "杭州半日游，怎么安排西湖路线？" : "这个空间主要写了什么？",
      "总结一下这里的主题",
      "有哪些待办或下一步？",
    ],
    [sample],
  );

  return (
    <aside className="ai-panel" aria-label="问这个空间">
      <header className="ai-header">
        <div className="ai-title">
          <Sparkles size={15} />
          <span>问这个空间</span>
        </div>
        <div className="ai-header-actions">
          <button
            type="button"
            className="icon-btn"
            title="新对话"
            disabled={turns.length === 0}
            onClick={() => { setInput(""); follow.current = true; newAiChat(); inputRef.current?.focus(); }}
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="关闭 (⌘J)"
            onClick={() => toggleAi(false)}
          >
            <X size={16} />
          </button>
        </div>
        <AiChannel />
      </header>

      {!localAi ? (
        <div className="ai-empty"><AiProgress label="正在检测 AI 服务" /></div>
      ) : !canChat ? (
        <div className="ai-empty ai-empty-auth">
          <div className="ai-empty-icon">
            <LockKeyhole size={22} />
          </div>
          <h3>连接 AI 后提问</h3>
          <p>
            在 ZMZAI Code 中配置模型后，点上方刷新即可提问，无需登录折页。
          </p>
          <AccountButton compact />
          <p className="ai-fine">
            也可以登录后手动同步当前空间，再使用远程 Memory。
          </p>
        </div>
      ) : (
        <>
          <div className="ai-scroll" ref={scrollRef} onScroll={({ currentTarget: el }) => {
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}>
            {!localReady && bankError && !bankId ? (
              <div className="ai-bank-error">
                <AlertCircle size={15} />
                <p>无法连接记忆库：{bankError}</p>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => void readSpaceBank()}
                >
                  重试
                </button>
              </div>
            ) : !localReady && !bankId ? (
              <div className="ai-empty">
                <h3>使用远程问答</h3>
                <p>先选择要同步的空间，确认上传到 ZMZAI Memory 的页面。配置本地 Code 后可直接提问。</p>
                <button className="primary-btn" onClick={() => settings(true, "sync")}>同步管理</button>
              </div>
            ) : empty && !turns.length ? (
              <div className="ai-empty">
                <FilePlus2 size={22} />
                <h3>还没有可检索的页面</h3>
                <p>先写一页 Markdown，再来提问。数据库不参与本地检索。</p>
                <button className="primary-btn" onClick={() => void newPage()}>新建页面</button>
              </div>
            ) : turns.length === 0 ? (
              <div className="ai-empty">
                <div className="ai-empty-icon">
                  <MessageSquareText size={22} />
                </div>
                <h3>从笔记里找答案</h3>
                <p>
                  {localReady
                    ? "折页在本地检索 Markdown 页面，将相关片段交给 Code 配置的模型。点 [编号] 回到原文。"
                    : "回答会引用这里已同步的页面，点引用或来源就能跳回原文。"}
                </p>
                <div className="ai-suggestions">
                  {suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="ai-suggestion"
                      disabled={busy || !ready}
                      onClick={() => void sendAiMessage(suggestion)}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((turn) =>
                turn.role === "user" ? (
                  <div className="ai-msg ai-msg-user" key={turn.id}>
                    <div className="ai-bubble">{turn.content}</div>
                  </div>
                ) : (
                  <AssistantMessage
                    key={turn.id}
                    turn={turn}
                    onCite={(source) => void openSource(source)}
                    canRetry={!request && ready}
                    onRetry={() => { follow.current = true; void retryAi(turn.id); }}
                    onSave={() => { dismissOverlay(); void saveAnswerAsPage(turn.id); }}
                  />
                ),
              )
            )}
          </div>
          <div className="ai-composer-wrap">
            {otherStreaming && (
              <div className="ai-other-stream">另一个空间正在生成回答…</div>
            )}
            <div className="ai-composer">
              <textarea
                ref={inputRef}
                value={input}
                rows={1}
                placeholder={empty ? "请先创建 Markdown 页面" : "问这个空间里的任何事…"}
                disabled={!ready}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
              {busy ? (
                <button
                  type="button"
                  className="ai-send is-stop"
                  title="停止生成"
                  onClick={() => stopAi()}
                >
                  <Square size={11} fill="currentColor" /> 停止
                </button>
              ) : (
                <button
                  type="button"
                  className="ai-send"
                  title="发送 (Enter)"
                  disabled={!canSend}
                  onClick={submit}
                >
                  <Send size={15} />
                </button>
              )}
            </div>
            <div className="ai-disclaimer">
              Enter 发送 · ⇧ Enter 换行 · 请核对原文
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
