import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Pipette } from "lucide-react";
import { overlayHost } from "../lib/portal";

const PRESET_COLORS = [
  "#284ebc",
  "#4355b9",
  "#6d4aff",
  "#c23b75",
  "#d25b38",
  "#c98a18",
  "#4f7d5f",
  "#1e8e6e",
  "#1d7fa3",
  "#4c6482",
  "#525965",
  "#1f242e",
];

interface ColorPickerProps {
  value: string;
  label?: string;
  onChange: (hex: string) => void;
}

function normalizeHex(raw: string): string | null {
  const trimmed = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed
      .split("")
      .map((c) => c + c)
      .join("")
      .toLowerCase()}`;
  }
  return null;
}

export function ColorPicker({ value, label, onChange }: ColorPickerProps) {
  const fieldRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const hexRef = useRef<HTMLInputElement>(null);
  const nativeRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const lastEmitted = useRef(normalizeHex(value));
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  const emit = useCallback(
    (hex: string) => {
      if (lastEmitted.current === hex) return;
      lastEmitted.current = hex;
      onChange(hex);
    },
    [onChange],
  );

  const commitDraft = useCallback(() => {
    const valid = normalizeHex(draftRef.current);
    if (!valid) return;
    emit(valid);
    if (draftRef.current !== valid) {
      draftRef.current = valid;
      setDraft(valid);
    }
  }, [emit]);

  useEffect(() => {
    const normalized = normalizeHex(value);
    if (!open) {
      setDraft(value);
      draftRef.current = value;
      lastEmitted.current = normalized;
      return;
    }
    // Parent updates caused by our own hex draft must not rewrite what the user is typing.
    if (normalized && normalized !== normalizeHex(draftRef.current)) {
      setDraft(value);
      draftRef.current = value;
      lastEmitted.current = normalized;
    }
  }, [open, value]);

  const close = useCallback((restoreFocus = true) => {
    commitDraft();
    setOpen(false);
    setPos(null);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    }
  }, [commitDraft]);

  const updatePosition = useCallback(() => {
    const anchor = fieldRef.current ?? triggerRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = 228;
    const estHeight = 164;
    const pad = 10;
    const gap = 8;
    const spaceBelow = window.innerHeight - rect.bottom - pad - gap;
    const top =
      spaceBelow < estHeight && rect.top > estHeight + pad
        ? Math.max(pad, rect.top - gap - (popoverRef.current?.offsetHeight ?? estHeight))
        : Math.min(window.innerHeight - pad - 120, rect.bottom + gap);
    const left = Math.max(pad, Math.min(rect.left, window.innerWidth - width - pad));
    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const id = requestAnimationFrame(updatePosition);
    return () => cancelAnimationFrame(id);
  }, [open, updatePosition]);

  useLayoutEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      updatePosition();
      hexRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      close(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    const onResize = () => updatePosition();
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      updatePosition();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [close, open, updatePosition]);

  const normalizedCurrent = normalizeHex(value) ?? "#284ebc";

  return (
    <div ref={fieldRef} className="theme-color-field">
      <button
        ref={triggerRef}
        type="button"
        className={`ui-color-trigger${open ? " is-open" : ""}`}
        aria-label={label ? `选择${label}` : "选择颜色"}
        aria-expanded={open}
        aria-haspopup="dialog"
        style={{ backgroundColor: normalizedCurrent }}
        onClick={() => {
          if (open) close(true);
          else {
            setPortalTarget(overlayHost(triggerRef.current));
            setDraft(value);
            draftRef.current = value;
            lastEmitted.current = normalizeHex(value);
            setOpen(true);
          }
        }}
      />
      {label && <span>{label}</span>}
      {open &&
        portalTarget &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={label ? `${label}选择器` : "颜色选择器"}
            className="ui-color-popover"
            style={
              pos
                ? { top: pos.top, left: pos.left }
                : { top: -9999, left: -9999, visibility: "hidden" }
            }
          >
            <div className="ui-color-swatches">
              {PRESET_COLORS.map((hex) => {
                const active = normalizedCurrent === hex;
                return (
                  <button
                    key={hex}
                    type="button"
                    className={`ui-color-swatch${active ? " is-selected" : ""}`}
                    style={{ backgroundColor: hex }}
                    aria-label={hex}
                    aria-pressed={active}
                    onClick={() => {
                      draftRef.current = hex;
                      setDraft(hex);
                      emit(hex);
                    }}
                  >
                    {active && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <div className="ui-color-footer">
              <span className="ui-color-dot" style={{ backgroundColor: normalizedCurrent }} />
              <input
                ref={hexRef}
                type="text"
                className="ui-color-hex"
                aria-label="颜色十六进制值"
                value={draft}
                maxLength={7}
                spellCheck={false}
                onBlur={commitDraft}
                onChange={(event) => {
                  const next = event.target.value;
                  draftRef.current = next;
                  setDraft(next);
                  const digits = next.trim().replace(/^#/, "");
                  if (/^[0-9a-fA-F]{6}$/.test(digits)) {
                    emit(`#${digits.toLowerCase()}`);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    const valid = normalizeHex(draft);
                    if (valid) {
                      emit(valid);
                      close(true);
                    }
                  }
                }}
              />
              <button
                type="button"
                className="ui-color-native-btn"
                title="更多颜色"
                aria-label="打开更多颜色"
                onClick={() => nativeRef.current?.click()}
              >
                <Pipette size={13} />
              </button>
              <input
                ref={nativeRef}
                type="color"
                className="ui-color-native-input"
                tabIndex={-1}
                aria-hidden="true"
                value={normalizedCurrent}
                onChange={(event) => {
                  const next = event.target.value.toLowerCase();
                  draftRef.current = next;
                  setDraft(next);
                  emit(next);
                }}
              />
            </div>
          </div>,
          portalTarget,
        )}
    </div>
  );
}
