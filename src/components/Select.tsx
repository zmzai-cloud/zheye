import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { overlayHost } from "../lib/portal";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export type SelectVariant =
  | "default"
  | "share"
  | "code"
  | "cell"
  | "compact"
  | "dashed"
  | "field"
  | "library";

export interface SelectProps {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  variant?: SelectVariant;
  align?: "start" | "end";
  /** 选中后按钮仍保持 placeholder 文案（如「+ 视图」动作下拉） */
  keepPlaceholder?: boolean;
  /** 不显示下拉箭头 */
  hideChevron?: boolean;
  /** 透传到触发按钮的 data-value，便于测试或样式读取 */
  name?: string;
}

interface MenuPosition {
  top: number;
  left: number;
  minWidth: number;
  maxHeight: number;
  above: boolean;
  alignEnd: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function firstEnabledIndex(options: readonly SelectOption[]): number {
  return options.findIndex((item) => !item.disabled);
}

function stepEnabledIndex(
  options: readonly SelectOption[],
  current: number,
  delta: 1 | -1,
): number {
  const len = options.length;
  if (len === 0) return -1;
  let idx = current < 0 ? (delta > 0 ? -1 : 0) : current;
  for (let i = 0; i < len; i += 1) {
    idx = (idx + delta + len) % len;
    if (!options[idx].disabled) return idx;
  }
  return -1;
}

export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = "请选择",
  disabled = false,
  className = "",
  menuClassName = "",
  variant = "default",
  align = "start",
  keepPlaceholder = false,
  hideChevron = false,
  name,
}: SelectProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const typeaheadRef = useRef({ query: "", timer: 0 });
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [pos, setPos] = useState<MenuPosition | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  const selectedOption = useMemo(
    () => (keepPlaceholder ? undefined : options.find((opt) => opt.value === value)),
    [keepPlaceholder, options, value],
  );

  const displayLabel = keepPlaceholder
    ? placeholder
    : selectedOption?.label ?? (value ? value : placeholder);

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    setPos(null);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        if (triggerRef.current?.isConnected) {
          triggerRef.current.focus({ preventScroll: true });
        }
      });
    }
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const pad = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const spaceBelow = vh - rect.bottom - pad - gap;
    const spaceAbove = rect.top - pad - gap;
    const estHeight = Math.min(280, Math.max(44, options.length * 32 + 12));
    const above = spaceBelow < Math.min(estHeight, 180) && spaceAbove > spaceBelow;
    const maxHeight = clamp(above ? spaceAbove : spaceBelow, 120, 300);

    const measuredWidth = menuRef.current?.offsetWidth ?? 0;
    const minWidth = Math.max(rect.width, variant === "share" ? 96 : 112);
    const width = Math.max(measuredWidth, minWidth);

    const alignEnd = align === "end" || (align === "start" && rect.left + width > vw - pad && rect.right - width >= pad);
    const rawLeft = alignEnd ? rect.right - width : rect.left;
    const left = clamp(rawLeft, pad, Math.max(pad, vw - width - pad));
    const top = above ? Math.max(pad, rect.top - gap - Math.min(measuredWidth ? menuRef.current!.offsetHeight : estHeight, maxHeight)) : Math.min(vh - pad - 40, rect.bottom + gap);

    setPos({ top, left, minWidth, maxHeight, above, alignEnd });
  }, [align, options.length]);

  const openMenu = useCallback(
    (prefer?: "selected" | "first" | "last") => {
      if (disabled || options.length === 0) return;
      const target = overlayHost(triggerRef.current);
      setPortalTarget(target);
      const selectedIdx = keepPlaceholder
        ? -1
        : options.findIndex((opt) => opt.value === value && !opt.disabled);
      let nextIdx = selectedIdx;
      if (prefer === "first") nextIdx = firstEnabledIndex(options);
      else if (prefer === "last") {
        nextIdx = -1;
        for (let i = options.length - 1; i >= 0; i -= 1) {
          if (!options[i].disabled) {
            nextIdx = i;
            break;
          }
        }
      } else if (nextIdx < 0) {
        nextIdx = firstEnabledIndex(options);
      }
      setActiveIndex(nextIdx);
      setOpen(true);
    },
    [disabled, keepPlaceholder, options, value],
  );

  // 打开后立即定位，并在菜单尺寸渲染后修正一次（避免向上展开时位置偏差）
  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const id = requestAnimationFrame(() => {
      updatePosition();
      const activeEl = menuRef.current?.querySelector<HTMLElement>('[data-active="true"]');
      activeEl?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(id);
  }, [open, updatePosition]);

  // 监听外部点击、Escape（捕获阶段优先关闭下拉，避免误关外层 dialog）、滚动与窗口缩放
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (event.key === "Tab") {
        close(false);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((prev) => stepEnabledIndex(options, prev, 1));
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((prev) => stepEnabledIndex(options, prev, -1));
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(firstEnabledIndex(options));
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        for (let i = options.length - 1; i >= 0; i -= 1) {
          if (!options[i].disabled) {
            setActiveIndex(i);
            break;
          }
        }
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        const item = options[activeIndex];
        if (item && !item.disabled) {
          if (!keepPlaceholder && item.value === value) {
            close(true);
            return;
          }
          onChange(item.value);
          close(true);
        }
        return;
      }
      // 输入字符快速定位匹配项（如代码块语言下拉按 t 跳 TypeScript）
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        const ch = event.key.toLowerCase();
        window.clearTimeout(typeaheadRef.current.timer);
        const prevQuery = typeaheadRef.current.query;
        const query = prevQuery === ch ? ch : prevQuery + ch;
        typeaheadRef.current.query = query;
        typeaheadRef.current.timer = window.setTimeout(() => {
          typeaheadRef.current.query = "";
        }, 650);
        const start = query.length === 1 ? activeIndex + 1 : 0;
        for (let offset = 0; offset < options.length; offset += 1) {
          const idx = (start + offset) % options.length;
          const opt = options[idx];
          if (opt.disabled) continue;
          if (opt.label.toLowerCase().startsWith(query) || opt.value.toLowerCase().startsWith(query)) {
            setActiveIndex(idx);
            break;
          }
        }
      }
    };
    const onResize = () => updatePosition();
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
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
  }, [activeIndex, close, keepPlaceholder, onChange, open, options, updatePosition, value]);

  // Reset the pending typeahead sequence only when the menu closes/unmounts.
  // Active-option changes must not cancel the timer while the user is typing.
  useEffect(() => {
    if (open) return;
    window.clearTimeout(typeaheadRef.current.timer);
    typeaheadRef.current.timer = 0;
    typeaheadRef.current.query = "";
  }, [open]);

  useEffect(
    () => () => {
      window.clearTimeout(typeaheadRef.current.timer);
    },
    [],
  );

  // 键盘切换时自动滚动可见
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const item = menuRef.current?.children.item(activeIndex) as HTMLElement | null;
    item?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  // 禁用时自动关闭
  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (open || disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      openMenu("selected");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openMenu("last");
    }
  };

  const pick = (opt: SelectOption) => {
    if (opt.disabled) return;
    if (!keepPlaceholder && opt.value === value) {
      close(true);
      return;
    }
    onChange(opt.value);
    close(true);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        name={name}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined}
        data-value={value}
        data-variant={variant}
        disabled={disabled}
        className={`ui-select-trigger is-${variant}${open ? " is-open" : ""}${!keepPlaceholder && !value && !selectedOption ? " is-placeholder" : ""}${className ? ` ${className}` : ""}`}
        onMouseDown={(event) => {
          // 代码块工具栏等处于编辑器内时，避免点击下拉抢走 ProseMirror 状态异常
          if (variant === "code") event.stopPropagation();
        }}
        onClick={() => {
          if (open) close(true);
          else openMenu("selected");
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="ui-select-label">{displayLabel}</span>
        {!hideChevron && <ChevronDown size={13} className="ui-select-chevron" aria-hidden="true" />}
      </button>
      {open &&
        portalTarget &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            className={`ui-select-menu${pos?.above ? " is-above" : ""}${pos?.alignEnd ? " is-end" : ""}${menuClassName ? ` ${menuClassName}` : ""}`}
            style={
              pos
                ? {
                    top: pos.top,
                    left: pos.left,
                    minWidth: pos.minWidth,
                    maxHeight: pos.maxHeight,
                  }
                : { top: -9999, left: -9999, visibility: "hidden" }
            }
            onMouseDown={(event) => {
              // 保留触发按钮焦点，避免外层输入失焦提交异常
              event.preventDefault();
            }}
          >
            {options.map((opt, idx) => {
              const selected = !keepPlaceholder && opt.value === value;
              const active = idx === activeIndex;
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  id={`${listboxId}-${idx}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  disabled={opt.disabled}
                  aria-selected={selected}
                  data-value={opt.value}
                  data-active={active ? "true" : undefined}
                  className={`ui-select-option${selected ? " is-selected" : ""}${active ? " is-active" : ""}`}
                  onMouseEnter={() => {
                    if (!opt.disabled) setActiveIndex(idx);
                  }}
                  onClick={() => pick(opt)}
                >
                  <span className="ui-select-option-label">{opt.label}</span>
                  {selected && <Check size={13} className="ui-select-check" aria-hidden="true" />}
                </button>
              );
            })}
          </div>,
          portalTarget,
        )}
    </>
  );
}
