import { AccountButton } from "./AccountButton";
import { ChatHistory } from "./ChatHistory";
import { activeChat, emptyBook } from "../store/chatHistory";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Cloud,
  FilePlus2,
  Plug,
  MessageSquareText,
  Plus,
  Sparkles,
  X,
} from "lucide-react";

import { AskComposer } from "./AskComposer";
import type { OpenSource } from "./AskAnswer";
import { AssistantMessage } from "./AskMessage";
import { AskMemoryPanel } from "./AskMemory";
import { openMemoryAsk, useMemoryAsk } from "../store/memoryAsk";
import { ReviewBar, sourceReview, type SourceReview } from "./SourceReview";
import { isAskPage } from "../lib/ask";
import { AiChannel, AiProgress } from "./AiStatus";
import { findRangeForText, flashRangeHighlight, scrollRangeIntoView } from "../lib/domSearch";
import { pageDocumentId } from "../lib/docId";
import { ipc } from "../lib/ipc";
import { useT } from "../lib/i18n";
import type { AskScope, TreeNode } from "../lib/types";
import { canUseAi, useAppStore } from "../store/app";

function collectPagePaths(nodes: TreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.kind === "page") out.push(node.path);
    if (node.children?.length) collectPagePaths(node.children, out);
  }
  return out;
}

export function AiPanel() {
  const memory = useMemoryAsk(s => s.session);
  return memory ? <AskMemoryPanel /> : <NotesPanel />;
}

function NotesPanel() {
  const t = useT();
  const auth = useAppStore((state) => state.auth);
  const localAi = useAppStore((state) => state.localAi);
  const activeSpaceId = useAppStore((state) => state.activeSpaceId);
  const tree = useAppStore((state) => state.tree);
  const turns = useAppStore((state) => state.aiTurns[activeSpaceId ?? ""]) ?? [];
  const book = useAppStore((s) => s.aiBooks[activeSpaceId ?? ""] ?? emptyBook);
  const currentTitle = activeChat(book)?.title ?? t("问这个空间");
  const items = useMemo(() => book.chats.map(({ id, title, updatedAt, turns }) => ({
    id, title, updatedAt, count: turns.filter((turn) => turn.role === "user").length,
  })), [book]);
  const request = useAppStore((state) => state.aiRequest);
  const bankId = useAppStore((state) =>
    state.activeSpaceId ? (state.bankIds[state.activeSpaceId] ?? null) : null,
  );
  const settings = useAppStore((state) => state.setSettingsOpen);
  const sendAiMessage = useAppStore((state) => state.sendAiMessage);
  const scope = useAppStore((state) => state.askScope);
  const setScope = useAppStore((state) => state.setAskScope);
  const newAiChat = useAppStore((state) => state.newAiChat);
  const selectAiChat = useAppStore((s) => s.selectAiChat);
  const renameAiChat = useAppStore((s) => s.renameAiChat);
  const deleteAiChat = useAppStore((s) => s.deleteAiChat);
  const retryAi = useAppStore((state) => state.retryAi);
  const newPage = useAppStore((state) => state.newPage);
  const saveAnswerAsPage = useAppStore((state) => state.saveAnswerAsPage);
  const toggleAi = useAppStore((state) => state.toggleAi);
  const openPage = useAppStore((state) => state.openPage);
  const [review, setReview] = useState<SourceReview | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const sourceRequest = useRef(0);
  const [docMap, setDocMap] = useState<Record<string, string>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const needsDocMap = turns.some((turn) => turn.sources?.some((source) => source.documentId && !source.pageId));

  const busy = request !== null && request.spaceId === activeSpaceId;
  const otherStreaming = request !== null && request.spaceId !== activeSpaceId;
  const canChat = useAppStore(canUseAi);
  const hasPages = useMemo(() => collectPagePaths(tree).some(isAskPage), [tree]);
  const empty = !hasPages;
  const ready = canChat && !empty && !otherStreaming;
  const follow = useRef(true);

  useEffect(() => {
    follow.current = true;
    setReview(null);
    return () => { sourceRequest.current++; };
  }, [activeSpaceId, book.activeId]);

  useEffect(() => {
    let cancelled = false;
    setDocMap({});
    if (!activeSpaceId || !needsDocMap) return;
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
  }, [activeSpaceId, tree, needsDocMap]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [turns, busy]);

  const dismissOverlay = () => {
    const panel = scrollRef.current?.closest(".ai-panel");
    if (panel && getComputedStyle(panel).getPropertyValue("--overlay-panel").trim() === "1") {
      toggleAi(false);
    }
  };

  const openSource: OpenSource = async (source, button, paragraph) => {
    if (!activeSpaceId) return;
    const requestId = ++sourceRequest.current;
    const current = () => requestId === sourceRequest.current &&
      useAppStore.getState().activeSpaceId === activeSpaceId;
    const toast = useAppStore.getState().toast;
    try {
      const path = source.bankId === "local" && source.pageId
        ? await ipc.aiOrganizeSourcePath(activeSpaceId, source.pageId)
        : source.bankId === "local" ? source.path
        : source.bankId === bankId && source.documentId ? docMap[source.documentId] : undefined;
      if (!current()) return;
      if (!path) {
        toast("找不到对应页面，可能已移走或删除", "info");
        return;
      }
      const samePage = useAppStore.getState().page?.path === path;
      const disk = samePage ? await ipc.vaultRead(activeSpaceId, path) : null;
      if (!current()) return;
      await openPage(path);
      const page = useAppStore.getState().page;
      if (!current() || page?.path !== path) return;
      trigger.current = button;
      const next = sourceReview(path, page.version, source.paragraphs, paragraph, !!disk && disk.hash !== page.hash);
      setReview(next);
      // Preserve snippet-based navigation for legacy Memory answers.
      if (paragraph || next.note || !source.text || source.pageId) return;
      const deadline = performance.now() + 1500;
      const attempt = () => {
        if (!current() || useAppStore.getState().page?.path !== path) return;
        const root = document.querySelector<HTMLElement>("#editor-scroll .tome-prose");
        const range = root && findRangeForText(root, source.text);
        if (range) {
          scrollRangeIntoView(range);
          flashRangeHighlight(range);
        } else if (performance.now() < deadline) window.setTimeout(attempt, 120);
      };
      window.setTimeout(attempt, 120);
    } catch {
      if (current()) toast("无法读取来源页，请检查文件是否存在", "error");
    }
  };

  const returnToChat = () => {
    sourceRequest.current++;
    setReview(null);
    requestAnimationFrame(() => {
      if (trigger.current?.isConnected) {
        trigger.current.scrollIntoView({ block: "nearest" });
        trigger.current.focus({ preventScroll: true });
      }
    });
  };

  const send = (text: string, resolved: AskScope) => {
    setReview(null);
    follow.current = true;
    void sendAiMessage(text, resolved);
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
    <>
      <aside className={review ? "ai-panel is-reviewing" : "ai-panel"} aria-label={t("问这个空间")}>
        <header className="ai-header">
          <div className="ai-title">
            <Sparkles size={15} />
            <span title={currentTitle}>{currentTitle}</span>
          </div>
          <div className="ai-header-actions">
            <ChatHistory key={activeSpaceId} items={items} activeId={book.activeId} busy={busy}
              onSelect={selectAiChat} onRename={renameAiChat} onDelete={deleteAiChat} />
            <button
              type="button"
              className="icon-btn"
              title="新对话"
              aria-label="新对话"
              disabled={busy || !book.activeId}
              onClick={newAiChat}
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
          <div className="ask-channel-row">
            <AiChannel busy={Boolean(request)} />
            {auth?.loggedIn && (
              <button type="button" className="ask-memory-link" data-ask-memory disabled={!!request}
                title="向已同步的记忆和有权访问的资料库提问" onClick={() => void openMemoryAsk()}>
                <Cloud size={13} /> 记忆与资料
              </button>
            )}
          </div>
        </header>

        {book.issue && <div className="ai-history-warning" role="status">
          {book.issue === "unreadable" ? "无法读取旧对话。原记录已保留，新消息仅在本次运行中可见。" :
            "本机存储不足或不可用。最近的更改尚未保存，请先复制重要内容。"}
        </div>}
        {!localAi && !turns.length ? (
          <div className="ai-empty"><AiProgress label="正在检测 AI 服务" /></div>
        ) : !canChat && !turns.length ? (
          <div className="ai-empty ai-empty-auth ai-first-model">
            <div className="ai-empty-icon">
              <Plug size={22} aria-hidden />
            </div>
            <h3>{t("选择一个模型开始提问")}</h3>
            <p>{auth?.loggedIn ? t("从账号中选择模型，也可以使用本地模型或自定义接口。")
              : t("连接本机运行的 Ollama、LM Studio 或自定义接口。无需登录，也无需安装 ZMZAI Code。")}</p>
            <button type="button" className="primary-btn" data-ai-setup aria-haspopup="dialog"
              onClick={() => settings(true, "ai")}>
              {t(auth?.loggedIn ? "AI 与模型" : "连接本地或自定义模型")}
            </button>
            {!auth?.loggedIn && <AccountButton compact />}
            {!localAi?.kind && <p className="ai-fine">{localAi?.reason}</p>}
          </div>
        ) : (
          <>
            <div className="ai-scroll" ref={scrollRef} onScroll={({ currentTarget: el }) => {
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            }}>
              {empty && !turns.length ? (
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
                  <h3>{scope.compare ? "对比所选页面" : scope.kind === "space" ? "从笔记里找答案" : "只问指定的内容"}</h3>
                  <p>
                    {scope.compare ? "选择 2 至 6 篇笔记，直接发送或补充对比要求。点击引用核对每条结论。"
                      : scope.kind !== "space" ? "只使用下方所选页面及相同范围的近期对话。输入 @ 可添加页面。"
                      : "折页在本地检索 Markdown 页面，将相关片段及与该模型最近的对话发送给它。点 [编号] 回到原文。"}
                  </p>
                  {scope.kind === "space" && <div className="ai-suggestions">
                    {suggestions.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        className="ai-suggestion"
                        disabled={busy || !ready}
                        onClick={() => send(suggestion, scope)}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>}
                </div>
              ) : (
                turns.map((turn) =>
                  turn.role === "user" ? (
                    <div className="ai-msg ai-msg-user" key={turn.id}>
                      <div className="ai-bubble">
                        {turn.scope && turn.scope.kind !== "space" && (
                          <span className="ai-scope-summary" title={turn.scope.paths.join("\n")}>
                            {turn.scope.compare ? "文档对比" : turn.scope.kind === "current" ? "当前页" : "指定页"}
                            {" · "}{turn.scope.paths.map((path) => path.replace(/\.(md|markdown)$/i, "")).join("、")}
                          </span>
                        )}
                        {turn.content}
                      </div>
                    </div>
                  ) : (
                    <AssistantMessage
                      key={turn.id}
                      turn={turn}
                      onCite={openSource}
                      canRetry={!request && ready}
                      onRetry={() => { follow.current = true; void retryAi(turn.id); }}
                      onSave={() => { dismissOverlay(); void saveAnswerAsPage(turn.id); }}
                    />
                  ),
                )
              )}
            </div>
            {!canChat ? (
              <div className="ai-empty-auth ai-chat-resume">
                <span>已保存的对话可在本机查看</span>
                <button className="ghost-btn" type="button" onClick={() => settings(true, "ai")}>
                  选择模型继续提问
                </button>
                {!auth?.loggedIn && <AccountButton compact />}
              </div>
            ) : (
              <AskComposer key={activeSpaceId + ":" + book.activeId}
                scope={scope} onScopeChange={setScope} onSend={send}
                ready={ready} busy={busy} otherStreaming={otherStreaming} empty={empty} />
            )}
          </>
        )}
      </aside>
      {review && <ReviewBar review={review} onReturn={returnToChat} label="返回问答" />}
    </>
  );
}
