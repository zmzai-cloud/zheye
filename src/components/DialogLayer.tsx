import { useEffect, useRef, useState } from "react";

import { useAppStore, type ConfirmState, type PromptState } from "../store/app";
import { isImeComposing } from "../lib/keyboard";

function PromptDialog({ prompt }: { prompt: PromptState }) {
  const closePrompt = useAppStore((s) => s.closePrompt);
  const [value, setValue] = useState(prompt.initial);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(prompt.initial);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
  }, [prompt]);

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    closePrompt();
    void prompt.onSubmit(trimmed);
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closePrompt();
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label={prompt.title}>
        <h3>{prompt.title}</h3>
        <input
          ref={inputRef}
          className="modal-input"
          value={value}
          placeholder={prompt.placeholder}
          spellCheck={false}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              closePrompt();
            }
          }}
        />
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={closePrompt}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={submit}>
            {prompt.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function ConfirmDialog({ confirm }: { confirm: ConfirmState }) {
  const closeConfirm = useAppStore((s) => s.closeConfirm);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const target = confirm.danger ? cancelRef.current : confirmRef.current;
    target?.focus();
  }, [confirm]);

  useEffect(() => {
    const cancel = () => {
      const onCancel = confirm.onCancel;
      closeConfirm();
      void onCancel?.();
    };
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [closeConfirm, confirm]);

  const submit = () => {
    closeConfirm();
    void confirm.onConfirm();
  };
  const cancel = () => {
    const onCancel = confirm.onCancel;
    closeConfirm();
    void onCancel?.();
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div className="modal-card" role="alertdialog" aria-modal="true" aria-label={confirm.title}>
        <h3>{confirm.title}</h3>
        <p className="modal-message">{confirm.message}</p>
        <div className="modal-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-ghost"
            onClick={cancel}
          >
            取消
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`btn ${confirm.danger ? "btn-danger" : "btn-primary"}`}
            onClick={submit}
          >
            {confirm.confirmLabel ?? "确定"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ContextMenu() {
  const menu = useAppStore((s) => s.menu);
  const closeMenu = useAppStore((s) => s.closeMenu);

  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu();
      }
    };
    const onScroll = () => closeMenu();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [menu, closeMenu]);

  if (!menu) return null;
  const width = 218;
  const estimatedHeight =
    menu.items.reduce((sum, item) => sum + (item.separator ? 7 : 30), 12) + 12;
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - width - 8));
  const top = Math.max(
    8,
    Math.min(menu.y, window.innerHeight - estimatedHeight - 8),
  );
  return (
    <div className="menu-backdrop" onMouseDown={closeMenu} onContextMenu={(event) => event.preventDefault()}>
      <div
        className="glass-menu"
        style={menu.above ? { left, bottom: window.innerHeight - menu.y, width } : { left, top, width }}
        role="menu"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {menu.items.map((item, index) =>
          item.separator ? (
            <div key={`sep-${index}`} className="glass-menu-sep" role="separator" />
          ) : (
            <button
              key={`${item.label}-${index}`}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={`glass-menu-item${item.danger ? " is-danger" : ""}`}
              onClick={() => {
                closeMenu();
                item.onSelect?.();
              }}
            >
              <span>{item.label}</span>
              {item.hint && <span className="menu-hint">{item.hint}</span>}
            </button>
          ),
        )}
      </div>
    </div>
  );
}

export function DialogLayer() {
  const prompt = useAppStore((s) => s.prompt);
  const confirm = useAppStore((s) => s.confirm);
  return (
    <>
      <ContextMenu />
      {confirm && <ConfirmDialog confirm={confirm} />}
      {prompt && <PromptDialog prompt={prompt} />}
    </>
  );
}
