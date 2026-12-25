import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { overlayHost } from "../lib/portal";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function formatDate(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseIsoDate(raw: string): { year: number; month: number; day: number } | null {
  const match = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const probe = new Date(year, month, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month || probe.getDate() !== day) {
    return null;
  }
  return { year, month, day };
}

function buildMonthGrid(year: number, month: number): Array<{ iso: string; day: number; outside: boolean }> {
  const first = new Date(year, month, 1);
  // 周一作为每周起点
  const startOffset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();
  const cells: Array<{ iso: string; day: number; outside: boolean }> = [];

  for (let i = startOffset - 1; i >= 0; i -= 1) {
    const d = prevMonthDays - i;
    const prevDate = new Date(year, month - 1, d);
    cells.push({
      iso: formatDate(prevDate.getFullYear(), prevDate.getMonth(), d),
      day: d,
      outside: true,
    });
  }
  for (let d = 1; d <= daysInMonth; d += 1) {
    cells.push({ iso: formatDate(year, month, d), day: d, outside: false });
  }
  const rest = (7 - (cells.length % 7)) % 7;
  for (let d = 1; d <= rest; d += 1) {
    const nextDate = new Date(year, month + 1, d);
    cells.push({
      iso: formatDate(nextDate.getFullYear(), nextDate.getMonth(), d),
      day: d,
      outside: true,
    });
  }
  return cells;
}

interface DatePickerCellProps {
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onCommit: (value: string | null) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onBlur: () => void;
}

export function DatePickerCell({
  value,
  disabled = false,
  onChange,
  onCommit,
  onKeyDown,
  onBlur,
}: DatePickerCellProps) {
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const [focusIso, setFocusIso] = useState("");
  const dayFocusPending = useRef(false);

  const todayIso = useMemo(() => {
    const now = new Date();
    return formatDate(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);

  const initialCursor = useMemo(() => {
    const parsed = parseIsoDate(value);
    if (parsed) return { year: parsed.year, month: parsed.month };
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  }, [value]);

  const [cursor, setCursor] = useState(initialCursor);

  const cells = useMemo(() => buildMonthGrid(cursor.year, cursor.month), [cursor.year, cursor.month]);

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    setPos(null);
    if (restoreFocus) {
      requestAnimationFrame(() => btnRef.current?.focus({ preventScroll: true }));
    }
  }, []);

  const focusDay = useCallback((iso: string) => {
    const target = popRef.current?.querySelector<HTMLElement>(
      `.ui-date-day[data-iso="${iso}"]`,
    );
    if (!target) return false;
    target.focus({ preventScroll: true });
    return true;
  }, []);

  const updatePosition = useCallback(() => {
    const anchor = wrapRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = 252;
    const estHeight = 278;
    const pad = 10;
    const gap = 6;
    const spaceBelow = window.innerHeight - rect.bottom - pad - gap;
    const spaceAbove = rect.top - pad - gap;
    const actualHeight = popRef.current?.offsetHeight ?? estHeight;
    const above = spaceBelow < Math.min(actualHeight, 240) && spaceAbove > spaceBelow + 24;
    const top = above
      ? Math.max(pad, rect.top - gap - actualHeight)
      : Math.max(pad, Math.min(window.innerHeight - pad - actualHeight, rect.bottom + gap));
    const left = Math.max(pad, Math.min(rect.left, window.innerWidth - width - pad));
    setPos({ top, left, above });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const id = requestAnimationFrame(() => {
      updatePosition();
      focusDay(focusIso);
    });
    return () => cancelAnimationFrame(id);
    // focusIso is captured for the initial focus; later changes use the pending-focus effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusDay, open, updatePosition]);

  useLayoutEffect(() => {
    if (!open || !dayFocusPending.current) return;
    dayFocusPending.current = false;
    focusDay(focusIso);
  }, [cursor, focusDay, focusIso, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (wrapRef.current?.contains(target) || popRef.current?.contains(target)) return;
      close(false);
    };
    const onKeyDownGlobal = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    const onResize = () => updatePosition();
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popRef.current?.contains(event.target)) return;
      updatePosition();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDownGlobal, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDownGlobal, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [close, open, updatePosition]);

  const shiftMonth = (delta: number) => {
    const next = new Date(cursor.year, cursor.month + delta, 1);
    const year = next.getFullYear();
    const month = next.getMonth();
    const day = Math.min(
      parseIsoDate(focusIso)?.day ?? 1,
      new Date(year, month + 1, 0).getDate(),
    );
    dayFocusPending.current = true;
    setCursor({ year, month });
    setFocusIso(formatDate(year, month, day));
  };

  const selectDate = (iso: string) => {
    onChange(iso);
    onCommit(iso);
    close(true);
  };

  const handleGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!target.classList.contains("ui-date-day")) return;
    const source = target.dataset.iso;
    const parsed = source ? parseIsoDate(source) : null;
    if (!parsed) return;
    let delta = 0;
    const date = new Date(parsed.year, parsed.month, parsed.day);
    if (event.key === "ArrowLeft") delta = -1;
    else if (event.key === "ArrowRight") delta = 1;
    else if (event.key === "ArrowUp") delta = -7;
    else if (event.key === "ArrowDown") delta = 7;
    else if (event.key === "Home") delta = -((date.getDay() + 6) % 7);
    else if (event.key === "End") delta = 6 - ((date.getDay() + 6) % 7);
    else return;
    event.preventDefault();
    event.stopPropagation();
    const next = new Date(parsed.year, parsed.month, parsed.day + delta);
    const nextIso = formatDate(next.getFullYear(), next.getMonth(), next.getDate());
    dayFocusPending.current = true;
    setFocusIso(nextIso);
    if (!cells.some((cell) => cell.iso === nextIso)) {
      setCursor({ year: next.getFullYear(), month: next.getMonth() });
    }
  };

  const openPopover = () => {
    const grid = buildMonthGrid(initialCursor.year, initialCursor.month);
    const parsed = parseIsoDate(value);
    const preferred = parsed ? value.trim() : todayIso;
    const fallback = grid.find((cell) => !cell.outside)?.iso ?? grid[0]?.iso ?? "";
    dayFocusPending.current = false;
    setCursor(initialCursor);
    setFocusIso(grid.some((cell) => cell.iso === preferred) ? preferred : fallback);
    setPortalTarget(overlayHost(btnRef.current));
    setOpen(true);
  };

  return (
    <span ref={wrapRef} className="ui-date-cell">
      <input
        className="db-cell-input ui-date-input"
        type="text"
        data-type="date"
        value={value}
        disabled={disabled}
        placeholder="YYYY-MM-DD"
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
      />
      {!disabled && (
        <button
          ref={btnRef}
          type="button"
          className={`ui-date-trigger${open ? " is-open" : ""}`}
          aria-label="选择日期"
          aria-expanded={open}
          aria-haspopup="dialog"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (open) close(true);
            else openPopover();
          }}
        >
          <Calendar size={12} aria-hidden="true" />
        </button>
      )}
      {open &&
        portalTarget &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label="日历选择"
            className={`ui-date-popover${pos?.above ? " is-above" : ""}`}
            onKeyDown={handleGridKeyDown}
            style={
              pos
                ? { top: pos.top, left: pos.left }
                : { top: -9999, left: -9999, visibility: "hidden" }
            }
            onMouseDown={(event) => event.preventDefault()}
          >
            <div className="ui-date-header">
              <button type="button" className="ui-date-nav" aria-label="上个月" onClick={() => shiftMonth(-1)}>
                <ChevronLeft size={14} />
              </button>
              <span className="ui-date-title">
                {cursor.year} 年 {cursor.month + 1} 月
              </span>
              <button type="button" className="ui-date-nav" aria-label="下个月" onClick={() => shiftMonth(1)}>
                <ChevronRight size={14} />
              </button>
            </div>
            <div className="ui-date-weekdays" aria-hidden="true">
              {WEEKDAYS.map((day) => (
                <span key={day}>{day}</span>
              ))}
            </div>
            <div className="ui-date-grid">
              {cells.map((cell) => {
                const selected = value.trim() === cell.iso;
                const isToday = todayIso === cell.iso;
                const focusable = focusIso === cell.iso;
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    data-iso={cell.iso}
                    tabIndex={focusable ? 0 : -1}
                    className={`ui-date-day${cell.outside ? " is-outside" : ""}${isToday ? " is-today" : ""}${selected ? " is-selected" : ""}`}
                    aria-label={cell.iso}
                    aria-pressed={selected}
                    onFocus={() => setFocusIso(cell.iso)}
                    onClick={() => selectDate(cell.iso)}
                  >
                    {cell.day}
                  </button>
                );
              })}
            </div>
            <div className="ui-date-footer">
              <button type="button" className="ui-date-action" onClick={() => selectDate(todayIso)}>
                今天
              </button>
              <button
                type="button"
                className="ui-date-action is-muted"
                onClick={() => {
                  onChange("");
                  onCommit(null);
                  close(true);
                }}
              >
                清空
              </button>
            </div>
          </div>,
          portalTarget,
        )}
    </span>
  );
}
