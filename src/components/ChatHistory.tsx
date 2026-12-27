import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, History, MessagesSquare, PencilLine, Search, Trash2, X } from "lucide-react";
import { isImeComposing } from "../lib/keyboard";
import "./ChatHistory.css";

type Conversation = { id: string; title: string; updatedAt: number; count: number };
type Action = { id: string; kind: "rename" | "delete" };

function limitTitle(value: string) {
  return Array.from(value).slice(0, 60).join("");
}

interface Props {
  items: Conversation[];
  activeId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

function lastActivity(timestamp: number) {
  const when = new Date(timestamp);
  const today = new Date();
  const monthDay = `${when.getMonth() + 1}月${when.getDate()}日`;
  if (when.getFullYear() !== today.getFullYear()) return when.getFullYear() + "年" + monthDay;
  if (when.toDateString() !== today.toDateString()) return monthDay;
  return "今天 " + when.toTimeString().slice(0, 5);
}

export function ChatHistory({ items, activeId, busy, onSelect, onRename, onDelete }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const [draft, setDraft] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const menu = popover.current;
    if (!open || !menu) return;
    search.current?.focus();
    const panel = menu.closest(".ai-panel");
    const resize = () => {
      const bottom = panel?.getBoundingClientRect().bottom ?? window.innerHeight;
      menu.style.maxHeight = Math.min(424, bottom - menu.getBoundingClientRect().top - 10) + "px";
    };
    resize();
    const observer = new ResizeObserver(resize);
    if (panel) observer.observe(panel);
    const header = menu.closest(".ai-header");
    if (header) observer.observe(header);
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !menu.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open]);

  useLayoutEffect(() => { list.current?.scrollTo(0, 0); }, [query]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function select(chat: Conversation) {
    if (busy) return;
    close();
    if (chat.id !== activeId) onSelect(chat.id);
  }

  function finishEdit(targetId: string) {
    setAction(null);
    requestAnimationFrame(() => {
      const buttons = popover.current?.querySelectorAll<HTMLButtonElement>("[data-chat-select]");
      const target = buttons && Array.from(buttons).find((b) => b.dataset.chatSelect === targetId);
      (target ?? search.current)?.focus();
    });
  }

  function edit(chat: Conversation, kind: Action["kind"]) {
    setDraft(chat.title);
    setAction({ id: chat.id, kind });
  }

  function save(chat: Conversation) {
    if (busy || !draft.trim()) return;
    if (draft.trim() !== chat.title) onRename(chat.id, draft.trim());
    finishEdit(chat.id);
  }

  const term = query.trim().normalize().toLowerCase();
  const visible = open && term ? items.filter((item) => item.title.normalize().toLowerCase().includes(term)) : items;

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") event.stopPropagation();
    if (isImeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (action) finishEdit(action.id);
      else close();
      return;
    }
    if (action || busy || !visible.length) return;
    if (event.target === search.current && event.key === "Enter") {
      event.preventDefault();
      select(visible[0]);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-chat-select]"));
    const current = buttons.findIndex((button) => button.parentElement?.contains(event.target as Node));
    const next = current + (event.key === "ArrowDown" ? 1 : -1);
    if (current < 0 && next < 0) buttons.at(-1)?.focus();
    else (buttons[next] ?? search.current)?.focus();
  }

  return (
    <>
      <button type="button" ref={trigger} className={`icon-btn${open ? " is-active" : ""}`}
        data-chat-history title="历史对话" aria-label="历史对话" aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? id : undefined}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") { event.stopPropagation(); close(); }
        }}
        onClick={() => {
          if (open) return close();
          setQuery("");
          setAction(null);
          setOpen(true);
        }}>
        <History size={16} aria-hidden />
      </button>
      {open && (
        <div ref={popover} id={id} role="dialog" aria-label="历史对话" data-chat-popover onKeyDown={handleKey}>
          <div className="chat-history-head">
            <strong>历史对话</strong>
            <span aria-live="polite">{term ? `${visible.length} / ${items.length}` : items.length}</span>
            <button type="button" className="chat-action" aria-label="关闭历史对话" onClick={close}>
              <X size={15} />
            </button>
          </div>
          <div className="chat-history-search">
            <Search size={14} aria-hidden />
            <input ref={search} data-chat-search placeholder="搜索对话标题" aria-label="搜索对话标题"
              value={query} onFocus={() => setAction(null)} onChange={(event) => setQuery(event.target.value)} />
            {query && (
              <button type="button" className="chat-action" aria-label="清空搜索"
                onClick={() => { setQuery(""); search.current?.focus(); }}><X size={13} /></button>
            )}
          </div>
          {busy && <div className="chat-history-busy" role="status">回答生成中，结束后可管理对话</div>}
          {!visible.length ? (
            <div className="chat-history-empty" role="status">
              <MessagesSquare size={22} aria-hidden />
              {items.length ? "没有匹配的对话" : "还没有历史对话"}
            </div>
          ) : (
            <div className="chat-history-list" role="list" ref={list}>
              {visible.map((chat, i) => {
                const mode = action?.id === chat.id ? action.kind : null;
                const active = chat.id === activeId;
                return (
                  <div role="listitem" key={chat.id + ":" + mode} data-chat-row={chat.id} className={active ? "is-current" : undefined}>
                    {mode === "rename" ? (
                      <>
                        <input data-chat-title aria-label="对话标题" placeholder="输入标题" disabled={busy}
                          autoFocus value={draft} onFocus={(event) => event.target.select()}
                          onCompositionEnd={(event) => setDraft(limitTitle(event.currentTarget.value))}
                          onChange={(event) => setDraft((event.nativeEvent as InputEvent).isComposing
                            ? event.target.value : limitTitle(event.target.value))}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && !isImeComposing(event)) {
                              event.preventDefault();
                              save(chat);
                            }
                          }} />
                        <button type="button" data-chat-save className="chat-action" title="保存标题" aria-label="保存标题"
                          disabled={busy || !draft.trim()} onClick={() => save(chat)}><Check size={15} /></button>
                        <button type="button" data-chat-cancel className="chat-action" title="取消" aria-label="取消重命名"
                          onClick={() => finishEdit(chat.id)}><X size={15} /></button>
                      </>
                    ) : mode === "delete" ? (
                      <>
                        <div className="chat-history-confirm" title={chat.title}>
                          删除此对话？<small>{chat.title}</small>
                        </div>
                        <button type="button" data-chat-confirm-delete disabled={busy} onClick={() => {
                          if (busy) return;
                          onDelete(chat.id);
                          finishEdit(visible[i + 1]?.id ?? visible[i - 1]?.id ?? "");
                        }}>删除</button>
                        <button type="button" data-chat-cancel autoFocus onClick={() => finishEdit(chat.id)}>取消</button>
                      </>
                    ) : (
                      <>
                        <button type="button" data-chat-select={chat.id} title={chat.title} disabled={busy}
                          aria-current={active || undefined} onClick={() => select(chat)}>
                          <span>{chat.title}</span>
                          <small>{active && <b>当前</b>}{lastActivity(chat.updatedAt)} · {chat.count} 个问题</small>
                        </button>
                        <button type="button" data-chat-rename={chat.id} className="chat-action" title="重命名"
                          aria-label={`重命名「${chat.title}」`} disabled={busy} onClick={() => edit(chat, "rename")}>
                          <PencilLine size={13} />
                        </button>
                        <button type="button" data-chat-delete={chat.id} className="chat-action" title="删除"
                          aria-label={`删除「${chat.title}」`} disabled={busy} onClick={() => edit(chat, "delete")}>
                          <Trash2 size={13} />
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
}
