import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownUp,
  Table2,
  Columns3,
  List,
  CalendarDays,
  Download,
  ExternalLink,
  Filter,
  FolderOpen,
  Lock,
  Plus,
  Settings2,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { ipc, isIpcError } from "../lib/ipc";
import { isImeComposing } from "../lib/keyboard";
import { countWords } from "../lib/markdown";
import { Select } from "./Select";
import { DatePickerCell, parseIsoDate } from "./DatePicker";
import {
  applyView,
  computeDbRows,
  datePropertyFor,
  groupProperty,
  groupRows,
  type ComputedDbRow,
} from "../lib/dbQuery";
import type {
  DbConfig,
  DbData,
  DbPropertyDef,
  DbPropertyType,
  DbRow,
  DbView,
  DbViewType,
} from "../lib/types";
import { useAppStore } from "../store/app";

const VIEW_LABELS: Record<DbViewType, string> = {
  table: "表格",
  board: "看板",
  calendar: "日历",
  gantt: "甘特",
  list: "列表",
  gallery: "画廊",
  chart: "图表",
  activity: "动态",
  form: "表单",
};

const PROPERTY_TYPE_LABELS: Record<DbPropertyType, string> = {
  title: "标题",
  text: "文本",
  number: "数字",
  select: "单选",
  "multi-select": "多选",
  date: "日期",
  checkbox: "复选框",
  url: "链接",
  relation: "关联",
  rollup: "汇总",
  formula: "公式",
};

const PROPERTY_TYPES = Object.keys(PROPERTY_TYPE_LABELS) as DbPropertyType[];
const VIEW_TYPES = Object.keys(VIEW_LABELS) as DbViewType[];

function columnWidth(type: DbPropertyType) {
  switch (type) {
    case "checkbox": return 78;
    case "select": return 96;
    case "number": return 106;
    case "title": return 140;
    case "text": return 178;
    default: return 156;
  }
}

function displayText(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(displayText).join(", ");
  if (typeof value === "boolean") return value ? "✓" : "—";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    return String(Number(value.toFixed(6)));
  }
  return String(value);
}

function titlePropertyName(properties: Record<string, DbPropertyDef>): string {
  return (
    Object.entries(properties).find(([, def]) => def.type === "title")?.[0] ??
    Object.keys(properties)[0] ??
    ""
  );
}

function rowTitle(entry: ComputedDbRow, properties: Record<string, DbPropertyDef>): string {
  const name = titlePropertyName(properties);
  return displayText(entry.values[name]) || "未命名";
}

interface CellProps {
  wrap?: boolean;
  definition: DbPropertyDef;
  value: unknown;
  error?: string;
  readOnly: boolean;
  onCommit: (value: unknown) => void | Promise<void>;
}

function CellEditor({ wrap, definition, value, error, readOnly, onCommit }: CellProps) {
  const text = displayText(value);
  const [draft, setDraft] = useState(text);
  const cancelling = useRef(false);
  useEffect(() => {
    setDraft(text);
  }, [text]);

  if (definition.type === "formula" || definition.type === "rollup") {
    return (
      <span className={`db-computed${error ? " is-error" : ""}`} title={error ?? "计算属性"}>
        {error ? "#ERROR" : displayText(value) || "—"}
      </span>
    );
  }
  if (definition.type === "checkbox") {
    return (
      <input
        type="checkbox"
        className="db-checkbox"
        checked={Boolean(value)}
        disabled={readOnly}
        onChange={(event) => void onCommit(event.target.checked)}
      />
    );
  }
  if (definition.type === "select") {
    const options = definition.options ?? [];
    const selectOptions = [
      { value: "", label: "—" },
      ...options.map((option) => ({ value: option, label: option })),
      ...(text && !options.includes(text) ? [{ value: text, label: text }] : []),
    ];
    return (
      <Select
        className="db-cell-select"
        variant="cell"
        ariaLabel="选择选项"
        value={text}
        disabled={readOnly}
        options={selectOptions}
        onChange={(next) => void onCommit(next || null)}
      />
    );
  }
  const commit = () => {
    if (cancelling.current || readOnly || draft === text) return;
    if (definition.type === "number") {
      const trimmed = draft.trim();
      if (!trimmed) {
        void onCommit(null);
        return;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        setDraft(text);
        return;
      }
      void onCommit(parsed);
      return;
    }
    if (definition.type === "date") {
      const trimmed = draft.trim();
      if (!trimmed) {
        void onCommit(null);
        return;
      }
      if (!parseIsoDate(trimmed)) {
        setDraft(text);
        return;
      }
      void onCommit(trimmed);
      return;
    }
    if (definition.type === "multi-select") {
      const items = draft
        .split(/[,;，]/)
        .map((item) => item.trim())
        .filter(Boolean);
      void onCommit(items);
      return;
    }
    if (definition.type === "url" || definition.type === "relation") {
      void onCommit(draft.trim() || null);
      return;
    }
    void onCommit(draft);
  };
  const handleKey = (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Enter" && !(event.shiftKey && event.currentTarget.tagName === "TEXTAREA")) {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      cancelling.current = true;
      setDraft(text);
      event.currentTarget.blur();
      cancelling.current = false;
    }
  };
  if (wrap && (definition.type === "title" || definition.type === "text")) {
    return (
      <span className="db-wrapped-text" data-value={draft}>
        <textarea
          rows={1}
          className="db-cell-input"
          value={draft}
          disabled={readOnly}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={handleKey}
        />
      </span>
    );
  }
  if (definition.type === "url" && !readOnly) {
    return (
      <span className="db-url-cell">
        <input
          className="db-cell-input"
          type="text"
          value={draft}
          placeholder="https://"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={handleKey}
        />
        {/^https?:\/\//.test(draft) && (
          <button
            type="button"
            className="db-icon-btn"
            title="打开链接"
            onClick={() => window.open(draft, "_blank", "noopener")}
          >
            <ExternalLink size={12} />
          </button>
        )}
      </span>
    );
  }
  if (definition.type === "date") {
    return (
      <DatePickerCell
        value={draft}
        disabled={readOnly}
        onChange={setDraft}
        onCommit={(next) => void onCommit(next)}
        onBlur={commit}
        onKeyDown={handleKey}
      />
    );
  }
  return (
    <input
      className="db-cell-input"
      type={definition.type === "number" ? "number" : "text"}
      value={draft}
      disabled={readOnly}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={handleKey}
    />
  );
}

interface TableProps {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  view: DbView;
  readOnly: boolean;
  onUpdateCell: (rowId: string, property: string, value: unknown) => void;
  onOpenRow: (row: DbRow) => void;
  onDeleteRow: (row: DbRow) => void;
  onSort: (property: string) => void;
  onResize: (property: string) => void;
}

function TableView({
  rows,
  properties,
  view,
  readOnly,
  onUpdateCell,
  onOpenRow,
  onDeleteRow,
  onSort,
  onResize,
}: TableProps) {
  const columns = Object.keys(properties);
  const groupProp = groupProperty(view, properties);
  const grouped = groupProp && (view.groups?.length ?? 0) > 0;
  const sections = grouped
    ? groupRows(rows, groupProp, properties)
    : [{ key: "", rows }];
  const widths = view.columnWidths ?? {};
  const sort = view.sorts?.[0];

  return (
    <div className="db-table-wrap">
      <table className="db-table">
        <thead>
          <tr>
            {columns.map((name) => {
              const def = properties[name];
              const activeSort = sort?.property === name;
              return (
                <th key={name} style={{ width: widths[name] ?? columnWidth(def.type) }}>
                  <div className="db-th-inner">
                    <button
                      type="button"
                      className="db-th-btn"
                      onClick={() => onSort(name)}
                      title={`${name} · ${PROPERTY_TYPE_LABELS[def.type]} · 点击切换排序`}
                    >
                      <span className="db-col-name">{name}</span>
                      {activeSort && (
                        <span className="db-sort-mark">
                          {sort?.direction === "desc" ? "↓" : "↑"}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="db-col-resize"
                      title="点击切换列宽"
                      onClick={() => onResize(name)}
                    >
                      ↔
                    </button>
                  </div>
                </th>
              );
            })}
            <th className="db-actions-col">操作</th>
          </tr>
        </thead>
        {sections.map((section) => (
          <tbody key={section.key || "all"}>
            {grouped && (
              <tr className="db-group-row">
                <td colSpan={columns.length + 1}>
                  {section.key} <span className="db-group-count">{section.rows.length}</span>
                </td>
              </tr>
            )}
            {section.rows.map((entry) => (
              <tr key={entry.row.id}>
                {columns.map((name) => (
                  <td key={name}>
                    <CellEditor
                      wrap
                      definition={properties[name]}
                      value={entry.values[name]}
                      error={entry.errors[name]}
                      readOnly={readOnly}
                      onCommit={(value) => onUpdateCell(entry.row.id, name, value)}
                    />
                  </td>
                ))}
                <td className="db-actions-col">
                  {entry.row.path && (
                    <button
                      type="button"
                      className="db-icon-btn"
                      title="打开行页面"
                      onClick={() => onOpenRow(entry.row)}
                    >
                      <ExternalLink size={12} />
                    </button>
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      className="db-icon-btn is-danger"
                      title="删除行"
                      onClick={() => onDeleteRow(entry.row)}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      {rows.length === 0 && <p className="db-empty">还没有行，点击下方按钮添加第一行。</p>}
    </div>
  );
}

function BoardView({
  rows,
  properties,
  view,
  readOnly,
  onUpdateCell,
  onOpenRow,
  onCreateRow,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  view: DbView;
  readOnly: boolean;
  onUpdateCell: (rowId: string, property: string, value: unknown) => void;
  onOpenRow: (row: DbRow) => void;
  onCreateRow: (properties: Record<string, unknown>) => void;
}) {
  const groupProp = groupProperty(view, properties);
  const groups = groupRows(rows, groupProp, properties);
  const titleName = titlePropertyName(properties);
  return (
    <div className="db-board">
      {groups.map((group) => (
        <section key={group.key} className="db-board-column">
          <header>
            <span>{group.key || "未分组"}</span>
            <span className="db-group-count">{group.rows.length}</span>
          </header>
          <div className="db-board-cards">
            {group.rows.map((entry) => (
              <article key={entry.row.id} className="db-board-card">
                <div className="db-board-card-head">
                  <strong>{rowTitle(entry, properties)}</strong>
                  {entry.row.path && (
                    <button
                      type="button"
                      className="db-icon-btn"
                      title="打开行页面"
                      onClick={() => onOpenRow(entry.row)}
                    >
                      <ExternalLink size={12} />
                    </button>
                  )}
                </div>
                {Object.entries(properties)
                  .filter(([name, def]) => name !== titleName && def.type !== "formula" && def.type !== "rollup")
                  .map(([name, def]) => (
                    <div key={name} className="db-board-field">
                      <span>{name}</span>
                      <CellEditor
                        definition={def}
                        value={entry.values[name]}
                        readOnly={readOnly}
                        onCommit={(value) => onUpdateCell(entry.row.id, name, value)}
                      />
                    </div>
                  ))}
                {(entry.errors && Object.keys(entry.errors).length > 0) && (
                  <div className="db-board-formula">
                    {Object.entries(entry.errors).map(([name, error]) => (
                      <span key={name} title={error}>
                        {name}: #ERROR
                      </span>
                    ))}
                  </div>
                )}
              </article>
            ))}
            {!readOnly && groupProp && group.key !== "未分组" && (
              <button
                type="button"
                className="db-board-add"
                onClick={() => onCreateRow({ [groupProp]: group.key })}
              >
                <Plus size={13} /> 新建卡片
              </button>
            )}
          </div>
        </section>
      ))}
      {!readOnly && !groupProp && (
        <button type="button" className="btn btn-ghost" onClick={() => onCreateRow({})}>
          <Plus size={13} /> 新建行
        </button>
      )}
    </div>
  );
}

function CalendarView({
  rows,
  properties,
  view,
  onOpenRow,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  view: DbView;
  onOpenRow: (row: DbRow) => void;
}) {
  const dateProp = datePropertyFor(view, properties);
  const initial = (() => {
    for (const entry of rows) {
      const value = String(entry.values[dateProp] ?? "");
      const match = /^(\d{4})-(\d{2})/.exec(value);
      if (match) return { year: Number(match[1]), month: Number(match[2]) - 1 };
    }
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  })();
  const [cursor, setCursor] = useState(initial);
  useEffect(() => {
    setCursor(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateProp]);
  const byDate = new Map<string, ComputedDbRow[]>();
  for (const entry of rows) {
    const value = String(entry.values[dateProp] ?? "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      if (!byDate.has(value)) byDate.set(value, []);
      byDate.get(value)!.push(entry);
    }
  }
  const first = new Date(cursor.year, cursor.month, 1);
  const startWeekday = first.getDay();
  const daysInMonth = new Date(cursor.year, cursor.month + 1, 0).getDate();
  const cells = Array.from({ length: 42 }, (_, index) => {
    const day = index - startWeekday + 1;
    if (day < 1 || day > daysInMonth) return null;
    const iso = `${cursor.year}-${String(cursor.month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return { day, iso };
  });
  const shift = (delta: number) =>
    setCursor((current) => {
      const date = new Date(current.year, current.month + delta, 1);
      return { year: date.getFullYear(), month: date.getMonth() };
    });
  return (
    <div className="db-calendar">
      <div className="db-calendar-head">
        <button type="button" className="btn btn-ghost" onClick={() => shift(-1)}>
          ‹ 上月
        </button>
        <strong>
          {cursor.year} 年 {cursor.month + 1} 月
        </strong>
        <button type="button" className="btn btn-ghost" onClick={() => shift(1)}>
          下月 ›
        </button>
      </div>
      {!dateProp && <p className="db-empty">添加一个日期属性后即可在日历中查看。</p>}
      <div className="db-calendar-grid">
        {["日", "一", "二", "三", "四", "五", "六"].map((label) => (
          <div key={label} className="db-calendar-weekday">
            {label}
          </div>
        ))}
        {cells.map((cell, index) => (
          <div key={index} className={`db-calendar-cell${cell ? "" : " is-empty"}`}>
            {cell && (
              <>
                <span className="db-calendar-day">{cell.day}</span>
                {(byDate.get(cell.iso) ?? []).map((entry) => (
                  <button
                    key={entry.row.id}
                    type="button"
                    className="db-calendar-pill"
                    title={rowTitle(entry, properties)}
                    onClick={() => entry.row.path && onOpenRow(entry.row)}
                  >
                    {rowTitle(entry, properties)}
                  </button>
                ))}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function GanttView({
  rows,
  properties,
  view,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  view: DbView;
}) {
  const dateProps = Object.entries(properties)
    .filter(([, def]) => def.type === "date")
    .map(([name]) => name);
  const startProp =
    (typeof view.startProperty === "string" && view.startProperty) || dateProps[0] || "";
  const endProp =
    (typeof view.endProperty === "string" && view.endProperty) || dateProps[1] || startProp;
  const items = rows
    .map((entry) => {
      const start = Date.parse(String(entry.values[startProp] ?? ""));
      const end = Date.parse(String(entry.values[endProp] ?? ""));
      if (!Number.isFinite(start)) return null;
      return { entry, start, end: Number.isFinite(end) && end >= start ? end : start + 86400000 };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  if (!startProp) return <p className="db-empty">添加日期属性后即可查看甘特图。</p>;
  if (items.length === 0) return <p className="db-empty">没有可显示的日期行。</p>;
  const min = Math.min(...items.map((item) => item.start));
  const max = Math.max(...items.map((item) => item.end));
  const span = Math.max(1, max - min);
  const days = Math.ceil(span / 86400000);
  return (
    <div className="db-gantt">
      <div className="db-gantt-axis">
        {Array.from({ length: 6 }, (_, index) => {
          const time = min + (span * index) / 5;
          return (
            <span key={index} style={{ left: `${(index / 5) * 100}%` }}>
              {new Date(time).toISOString().slice(5, 10)}
            </span>
          );
        })}
        <em>{days} 天</em>
      </div>
      {items.map(({ entry, start, end }) => (
        <div key={entry.row.id} className="db-gantt-row">
          <span className="db-gantt-label">{rowTitle(entry, properties)}</span>
          <div className="db-gantt-track">
            <div
              className="db-gantt-bar"
              title={`${new Date(start).toISOString().slice(0, 10)} → ${new Date(end).toISOString().slice(0, 10)}`}
              style={{
                left: `${((start - min) / span) * 100}%`,
                width: `${Math.max(2, ((end - start) / span) * 100)}%`,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function ListView({
  rows,
  properties,
  readOnly,
  onUpdateCell,
  onOpenRow,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  readOnly: boolean;
  onUpdateCell: (rowId: string, property: string, value: unknown) => void;
  onOpenRow: (row: DbRow) => void;
}) {
  const columns = Object.keys(properties);
  return (
    <div className="db-list">
      {rows.map((entry) => (
        <div key={entry.row.id} className="db-list-row">
          <div className="db-list-title">
            <strong>{rowTitle(entry, properties)}</strong>
            {entry.row.path && (
              <button
                type="button"
                className="db-icon-btn"
                title="打开行页面"
                onClick={() => onOpenRow(entry.row)}
              >
                <ExternalLink size={12} />
              </button>
            )}
          </div>
          <div className="db-list-fields">
            {columns
              .filter((name) => name !== titlePropertyName(properties))
              .map((name) => (
                <label key={name} className="db-list-field">
                  <span>{name}</span>
                  <CellEditor
                    definition={properties[name]}
                    value={entry.values[name]}
                    error={entry.errors[name]}
                    readOnly={readOnly}
                    onCommit={(value) => onUpdateCell(entry.row.id, name, value)}
                  />
                </label>
              ))}
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="db-empty">没有匹配的行。</p>}
    </div>
  );
}

function GalleryView({
  rows,
  properties,
  onOpenRow,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  onOpenRow: (row: DbRow) => void;
}) {
  const columns = Object.keys(properties);
  return (
    <div className="db-gallery">
      {rows.map((entry) => (
        <button
          key={entry.row.id}
          type="button"
          className="db-gallery-card"
          onClick={() => entry.row.path && onOpenRow(entry.row)}
        >
          <div className="db-gallery-cover">{rowTitle(entry, properties).slice(0, 1) || "·"}</div>
          <strong>{rowTitle(entry, properties)}</strong>
          <dl>
            {columns
              .filter((name) => name !== titlePropertyName(properties))
              .slice(0, 4)
              .map((name) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{displayText(entry.values[name]) || "—"}</dd>
                </div>
              ))}
          </dl>
        </button>
      ))}
      {rows.length === 0 && <p className="db-empty">没有可显示的卡片。</p>}
    </div>
  );
}

function ChartView({
  rows,
  properties,
  view,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  view: DbView;
}) {
  const chartProp =
    (typeof view.chartProperty === "string" && view.chartProperty) ||
    groupProperty(view, properties);
  if (!chartProp) return <p className="db-empty">添加单选属性后即可按选项统计图表。</p>;
  const groups = groupRows(rows, chartProp, properties);
  const max = Math.max(1, ...groups.map((group) => group.rows.length));
  return (
    <div className="db-chart">
      {groups.map((group) => (
        <div key={group.key} className="db-chart-row">
          <span className="db-chart-label">{group.key || "未分组"}</span>
          <div className="db-chart-track">
            <div
              className="db-chart-bar"
              style={{ width: `${(group.rows.length / max) * 100}%` }}
            />
          </div>
          <span className="db-chart-value">{group.rows.length}</span>
        </div>
      ))}
    </div>
  );
}

function ActivityView({
  rows,
  properties,
  view,
  onOpenRow,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  view: DbView;
  onOpenRow: (row: DbRow) => void;
}) {
  const dateProp = datePropertyFor(view, properties);
  const sorted = rows.slice().sort((a, b) => {
    const left = String(a.values[dateProp] ?? "");
    const right = String(b.values[dateProp] ?? "");
    return right.localeCompare(left);
  });
  return (
    <div className="db-activity">
      {sorted.map((entry) => (
        <div key={entry.row.id} className="db-activity-item">
          <span className="db-activity-dot" />
          <div className="db-activity-main">
            <div className="db-activity-head">
              <strong>{rowTitle(entry, properties)}</strong>
              <span>{displayText(entry.values[dateProp]) || "无日期"}</span>
            </div>
            <div className="db-activity-meta">
              {Object.entries(properties)
                .filter(([name, def]) => name !== titlePropertyName(properties) && def.type !== "date")
                .slice(0, 3)
                .map(([name]) => (
                  <span key={name}>
                    {name}：{displayText(entry.values[name]) || "—"}
                  </span>
                ))}
            </div>
          </div>
          {entry.row.path && (
            <button
              type="button"
              className="db-icon-btn"
              title="打开行页面"
              onClick={() => onOpenRow(entry.row)}
            >
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      ))}
      {rows.length === 0 && <p className="db-empty">没有匹配的行。</p>}
    </div>
  );
}

function FormView({
  rows,
  properties,
  readOnly,
  onUpdateCell,
  onCreateRow,
}: {
  rows: ComputedDbRow[];
  properties: Record<string, DbPropertyDef>;
  readOnly: boolean;
  onUpdateCell: (rowId: string, property: string, value: unknown) => void;
  onCreateRow: () => void;
}) {
  const [selectedId, setSelectedId] = useState("");
  const selected = rows.find((entry) => entry.row.id === selectedId) ?? rows[0] ?? null;
  useEffect(() => {
    if (selectedId && !rows.some((entry) => entry.row.id === selectedId)) setSelectedId("");
  }, [rows, selectedId]);
  return (
    <div className="db-form">
      <div className="db-form-toolbar">
        <label>
          选择记录
          <Select
            ariaLabel="选择记录"
            variant="compact"
            value={selected?.row.id ?? ""}
            options={rows.map((entry) => ({
              value: entry.row.id,
              label: rowTitle(entry, properties),
            }))}
            onChange={setSelectedId}
          />
        </label>
        {!readOnly && (
          <button type="button" className="btn btn-primary" onClick={onCreateRow}>
            <Plus size={13} /> 新建一行
          </button>
        )}
      </div>
      {selected ? (
        <div className="db-form-fields">
          {Object.entries(properties).map(([name, def]) => (
            <label key={name} className="db-form-field">
              <span>
                {name}
                <em>{PROPERTY_TYPE_LABELS[def.type]}</em>
              </span>
              <CellEditor
                definition={def}
                value={selected.values[name]}
                error={selected.errors[name]}
                readOnly={readOnly}
                onCommit={(value) => onUpdateCell(selected.row.id, name, value)}
              />
            </label>
          ))}
        </div>
      ) : (
        <p className="db-empty">还没有记录，点击「新建一行」开始填写。</p>
      )}
    </div>
  );
}

interface PropDraft {
  name: string;
  type: DbPropertyType;
  options: string;
  target: string;
  expression: string;
  relation: string;
  property: string;
  function: string;
}

const EMPTY_DRAFT: PropDraft = {
  name: "",
  type: "text",
  options: "",
  target: "",
  expression: "",
  relation: "",
  property: "",
  function: "sum",
};

export function DatabaseView() {
  const page = useAppStore((s) => s.page);
  const spaceId = useAppStore((s) => s.activeSpaceId);
  const readonlyPaths = useAppStore((s) => s.readonlyPaths);
  const setStats = useAppStore((s) => s.setStats);
  const refreshTree = useAppStore((s) => s.refreshTree);
  const openPage = useAppStore((s) => s.openPage);
  const askConfirm = useAppStore((s) => s.askConfirm);
  const pagePath = page?.path ?? "";
  const readOnly = Boolean(page && readonlyPaths[page.path]);

  const [data, setData] = useState<DbData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [activeViewId, setActiveViewId] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [propPanelOpen, setPropPanelOpen] = useState(false);
  const [draft, setDraft] = useState<PropDraft>(EMPTY_DRAFT);
  const [editingProp, setEditingProp] = useState<string | null>(null);
  const [ioMode, setIoMode] = useState<null | "export-csv" | "import-csv" | "export-notion" | "import-notion">(null);
  const [ioText, setIoText] = useState("");
  const [ioError, setIoError] = useState("");
  const [filterDraft, setFilterDraft] = useState("");

  const load = useCallback(async () => {
    if (!spaceId || !pagePath) return;
    setLoading(true);
    try {
      const result = await ipc.databaseLoad(spaceId, pagePath);
      setData(result);
      setLoadError(null);
      setActiveViewId((previous) =>
        result.config.views.some((view) => view.id === previous)
          ? previous
          : result.config.views[0]?.id ?? "",
      );
      setStats(result.title || "数据库", countWords(result.body));
    } catch (error) {
      const payload = await isIpcError(error);
      setLoadError(payload?.message ?? "数据库文件损坏，已进入只读错误状态");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [spaceId, pagePath, setStats]);

  useEffect(() => {
    void load();
  }, [load, page?.hash]);

  useEffect(() => {
    setLoadError(null);
    setNotice(null);
    setPropPanelOpen(false);
    setIoMode(null);
  }, [pagePath]);

  const config = data?.config;
  const activeView = useMemo(() => {
    if (!config) return null;
    return config.views.find((view) => view.id === activeViewId) ?? config.views[0] ?? null;
  }, [config, activeViewId]);

  useEffect(() => {
    const filter = activeView?.filters?.[0];
    setFilterDraft(filter?.value == null ? "" : displayText(filter.value));
  }, [activeViewId, activeView?.filters]);

  const computed = useMemo(
    () => (data ? computeDbRows(data.rows, data.config.properties) : []),
    [data],
  );
  const visibleRows = useMemo(
    () =>
      data && activeView
        ? applyView(computed, activeView, data.config.properties)
        : computed,
    [computed, activeView, data],
  );

  const guard = async (task: () => Promise<DbData | void>) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await task();
      if (next) setData(next);
    } catch (error) {
      const payload = await isIpcError(error);
      setNotice(payload?.message ?? "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const saveConfig = (next: DbConfig) => {
    if (!data || !spaceId) return Promise.resolve();
    return guard(() => ipc.databaseSaveConfig(spaceId, data.path, next, null));
  };

  const updateView = (patch: Partial<DbView>) => {
    if (!data || !activeView) return;
    const next: DbConfig = {
      ...data.config,
      views: data.config.views.map((view) =>
        view.id === activeView.id ? { ...view, ...patch } : view,
      ),
    };
    void saveConfig(next);
  };

  const addView = (type: DbViewType) => {
    if (!data) return;
    const existingNames = data.config.views.map((view) => view.name);
    let base = VIEW_LABELS[type];
    let name = base;
    let counter = 2;
    while (existingNames.includes(name)) name = `${base} ${counter++}`;
    const id = `v_${type}_${Date.now().toString(36)}`;
    base = name;
    const view: DbView = {
      id,
      name: base,
      type,
      sorts: [],
      filters: [],
      groups: [],
    };
    const next: DbConfig = { ...data.config, views: [...data.config.views, view] };
    setActiveViewId(id);
    void saveConfig(next);
  };

  const removeView = (id: string) => {
    if (!data || data.config.views.length <= 1) {
      setNotice("至少保留一个视图");
      return;
    }
    const nextViews = data.config.views.filter((view) => view.id !== id);
    if (activeViewId === id) setActiveViewId(nextViews[0]?.id ?? "");
    void saveConfig({ ...data.config, views: nextViews });
  };

  const updateCell = (rowId: string, property: string, value: unknown) => {
    if (!data || !spaceId || readOnly) return;
    void guard(() => ipc.databaseUpdateRow(spaceId, data.path, rowId, { [property]: value }));
  };

  const createRow = (properties: Record<string, unknown> = {}) => {
    if (!data || !spaceId || readOnly) return;
    void guard(async () => {
      const next = await ipc.databaseCreateRow(spaceId, data.path, properties);
      void refreshTree();
      return next;
    });
  };

  const deleteRow = (row: DbRow) => {
    if (!data || !spaceId || readOnly) return;
    askConfirm({
      title: `删除「${rowTitle(computed.find((entry) => entry.row.id === row.id) ?? { row, values: {}, errors: {} }, data.config.properties)}」？`,
      message: row.inline
        ? "内联行会从数据库元数据中移除。"
        : "外部行页面会移入最近删除，可在资料库中恢复。",
      confirmLabel: "删除行",
      danger: true,
      onConfirm: async () => {
        await guard(async () => {
          const next = await ipc.databaseDeleteRow(spaceId, data.path, row.id);
          void refreshTree();
          return next;
        });
      },
    });
  };

  const openRow = (row: DbRow) => {
    if (row.path) void openPage(row.path);
  };

  const cycleSort = (property: string) => {
    if (!activeView) return;
    const current = activeView.sorts?.[0];
    if (!current || current.property !== property) {
      updateView({ sorts: [{ property, direction: "asc" }] });
    } else if (current.direction !== "desc") {
      updateView({ sorts: [{ property, direction: "desc" }] });
    } else {
      updateView({ sorts: [] });
    }
  };

  const cycleWidth = (property: string) => {
    if (!activeView) return;
    const widths = { ...(activeView.columnWidths ?? {}) };
    const current = widths[property] ?? columnWidth(properties[property].type);
    widths[property] = current >= 260 ? 120 : current + 70;
    updateView({ columnWidths: widths });
  };

  const setGroup = (property: string) => {
    if (!activeView) return;
    if (!property) {
      updateView({ groups: [], groupProperty: "" });
    } else {
      updateView({ groups: [{ property }], groupProperty: property });
    }
  };

  const setSortProperty = (property: string) => {
    if (!activeView) return;
    if (!property) updateView({ sorts: [] });
    else updateView({ sorts: [{ property, direction: activeView.sorts?.[0]?.direction ?? "asc" }] });
  };

  const setFilterProperty = (property: string) => {
    if (!activeView) return;
    if (!property) updateView({ filters: [] });
    else updateView({ filters: [{ property, operator: "contains", value: "" }] });
  };

  const setFilterOperator = (operator: string) => {
    if (!activeView) return;
    const current = activeView.filters?.[0];
    if (!current) return;
    updateView({ filters: [{ ...current, operator }] });
  };

  const commitFilterValue = () => {
    if (!activeView) return;
    const current = activeView.filters?.[0];
    if (!current) return;
    if (String(current.value ?? "") === filterDraft) return;
    updateView({ filters: [{ ...current, value: filterDraft }] });
  };

  const saveProperty = () => {
    if (!data) return;
    const name = draft.name.trim();
    if (!name) {
      setNotice("属性名不能为空");
      return;
    }
    if (name !== editingProp && name in data.config.properties) {
      setNotice(`属性「${name}」已存在`);
      return;
    }
    const def: DbPropertyDef = { type: draft.type };
    if (draft.type === "select" || draft.type === "multi-select") {
      def.options = draft.options
        .split(/[,，]/)
        .map((option) => option.trim())
        .filter(Boolean);
    }
    if (draft.type === "relation") def.target = draft.target.trim();
    if (draft.type === "formula") {
      if (!draft.expression.trim()) {
        setNotice("公式表达式不能为空");
        return;
      }
      def.expression = draft.expression.trim();
    }
    if (draft.type === "rollup") {
      def.relation = draft.relation.trim();
      def.property = draft.property.trim();
      def.function = draft.function || "sum";
    }
    const nextProps: Record<string, DbPropertyDef> = {};
    for (const [key, value] of Object.entries(data.config.properties)) {
      if (editingProp === key) nextProps[name] = def;
      else nextProps[key] = value;
    }
    if (!editingProp) nextProps[name] = def;
    setDraft(EMPTY_DRAFT);
    setEditingProp(null);
    void saveConfig({ ...data.config, properties: nextProps });
  };

  const deleteProperty = (name: string) => {
    if (!data) return;
    const nextProps = { ...data.config.properties };
    delete nextProps[name];
    if (editingProp === name) {
      setEditingProp(null);
      setDraft(EMPTY_DRAFT);
    }
    void saveConfig({ ...data.config, properties: nextProps });
  };

  const openIo = async (mode: NonNullable<typeof ioMode>) => {
    if (!data || !spaceId) return;
    setIoMode(mode);
    setIoError("");
    setIoText("");
    if (mode === "export-csv" || mode === "export-notion") {
      try {
        const text =
          mode === "export-csv"
            ? await ipc.databaseCsvExport(spaceId, data.path)
            : await ipc.databaseNotionExport(spaceId, data.path);
        setIoText(text);
      } catch (error) {
        const payload = await isIpcError(error);
        setIoError(payload?.message ?? "导出失败");
      }
    }
  };

  const confirmIo = async () => {
    if (!data || !spaceId || !ioMode) return;
    if (ioMode === "export-csv" || ioMode === "export-notion") {
      const blob = new Blob([ioText], {
        type: ioMode === "export-csv" ? "text/csv;charset=utf-8" : "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download =
        ioMode === "export-csv"
          ? `${data.title || "database"}.csv`
          : `${data.title || "database"}.notion.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setIoMode(null);
      return;
    }
    await guard(async () => {
      const next =
        ioMode === "import-csv"
          ? await ipc.databaseCsvImport(spaceId, data.path, ioText)
          : await ipc.databaseNotionImport(spaceId, data.path, ioText);
      void refreshTree();
      setIoMode(null);
      setNotice("导入完成");
      return next;
    });
  };

  if (loading && !data) {
    return <div className="db-view db-loading">正在载入数据库…</div>;
  }
  if (loadError || !data || !config || !activeView) {
    return (
      <div className="db-view db-error" role="alert">
        <Lock size={18} />
        <div>
          <h3>数据库只读错误状态</h3>
          <p>{loadError ?? "数据库无法读取"}</p>
          <p className="db-error-hint">
            折页不会覆盖损坏的数据库元数据。请回到源码/外部编辑器修复 <code>tome:db</code> 数据块后重试。
          </p>
          <button type="button" className="btn btn-ghost" onClick={() => void load()}>
            重新载入
          </button>
        </div>
      </div>
    );
  }

  const properties = config.properties;
  const columns = Object.entries(properties);
  const sortProperty = activeView.sorts?.[0]?.property ?? "";
  const filter = activeView.filters?.[0];
  const group = activeView.type === "table" && !activeView.groups?.length
    ? ""
    : groupProperty(activeView, properties);

  return (
    <div className={`db-view${busy ? " is-busy" : ""}`}>
      <header className="db-head">
        <div className="db-head-title">
          <Table2 className="db-head-icon" size={21} />
          <h2>{data.title}</h2>
          <span className="db-badge">
            数据库 · {data.rows.length} 行 · {columns.length} 列
          </span>
          {readOnly && <span className="db-badge is-locked">只读</span>}
        </div>
        <div className="db-actions">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={readOnly}
            onClick={() => {
              setPropPanelOpen(true);
              setEditingProp(null);
              setDraft(EMPTY_DRAFT);
            }}
          >
            <Settings2 size={13} /> 属性
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void openIo("export-csv")}>
            <Download size={13} /> 导出 CSV
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={readOnly}
            onClick={() => void openIo("import-csv")}
          >
            <Upload size={13} /> 导入 CSV
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void openIo("export-notion")}>
            <Download size={13} /> Notion 导出
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={readOnly}
            onClick={() => void openIo("import-notion")}
          >
            <Upload size={13} /> Notion 导入
          </button>
        </div>
      </header>
      {notice && (
        <div className="db-notice" role="status">
          {notice}
          <button type="button" className="db-icon-btn" title="关闭" onClick={() => setNotice(null)}>
            <X size={12} />
          </button>
        </div>
      )}
      <div className="db-views" role="tablist">
        {config.views.map((view) => (
          <div key={view.id} className="db-view-tab-wrap">
            <button
              type="button"
              role="tab"
              title={VIEW_LABELS[view.type]}
              aria-selected={view.id === activeView.id}
              className={`db-view-tab${view.id === activeView.id ? " is-active" : ""}`}
              onClick={() => setActiveViewId(view.id)}
            >
              {view.type === "table" && <Table2 size={14} />}
              {view.type === "board" && <Columns3 size={14} />}
              {view.type === "list" && <List size={14} />}
              {view.type === "calendar" && <CalendarDays size={14} />}
              {view.name}
            </button>
            {config.views.length > 1 && !readOnly && view.id === activeView.id && (
              <button
                type="button"
                className="db-view-remove"
                title="删除当前视图"
                onClick={() => removeView(view.id)}
              >
                <X size={11} />
              </button>
            )}
          </div>
        ))}
        {!readOnly && (
          <Select
            className="db-add-view"
            variant="dashed"
            ariaLabel="添加视图"
            placeholder="+ 视图"
            value=""
            keepPlaceholder
            hideChevron
            options={VIEW_TYPES.map((type) => ({
              value: type,
              label: VIEW_LABELS[type],
            }))}
            onChange={(next) => {
              if (next) addView(next as DbViewType);
            }}
          />
        )}
      </div>
      <div className="db-query-bar">
        <label>
          <ArrowDownUp size={13} /> 排序
          <Select
            ariaLabel="排序字段"
            variant="compact"
            value={sortProperty}
            disabled={readOnly}
            options={[
              { value: "", label: "无" },
              ...columns.map(([name]) => ({ value: name, label: name })),
            ]}
            onChange={setSortProperty}
          />
          {sortProperty && (
            <button
              type="button"
              className="db-dir-btn"
              title="切换升序/降序"
              onClick={() =>
                updateView({
                  sorts: [
                    {
                      property: sortProperty,
                      direction:
                        activeView.sorts?.[0]?.direction === "desc" ? "asc" : "desc",
                    },
                  ],
                })
              }
            >
              {activeView.sorts?.[0]?.direction === "desc" ? "↓" : "↑"}
            </button>
          )}
        </label>
        <label>
          <Filter size={13} /> 筛选
          <Select
            ariaLabel="筛选字段"
            variant="compact"
            value={filter?.property ?? ""}
            disabled={readOnly}
            options={[
              { value: "", label: "无" },
              ...columns.map(([name]) => ({ value: name, label: name })),
            ]}
            onChange={setFilterProperty}
          />
          {filter && (
            <>
              <Select
                ariaLabel="筛选条件"
                variant="compact"
                value={filter.operator ?? "contains"}
                disabled={readOnly}
                options={[
                  { value: "contains", label: "包含" },
                  { value: "equals", label: "等于" },
                  { value: "notEquals", label: "不等于" },
                  { value: "empty", label: "为空" },
                  { value: "notEmpty", label: "非空" },
                  { value: "gt", label: ">" },
                  { value: "lt", label: "<" },
                ]}
                onChange={setFilterOperator}
              />
              {!["empty", "notEmpty"].includes(filter.operator ?? "contains") && (
                <input
                  className="db-filter-input"
                  value={filterDraft}
                  disabled={readOnly}
                  placeholder="值"
                  onChange={(event) => setFilterDraft(event.target.value)}
                  onBlur={commitFilterValue}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key === "Enter") {
                      commitFilterValue();
                      event.currentTarget.blur();
                    }
                  }}
                />
              )}
            </>
          )}
        </label>
        <label>
          <FolderOpen size={13} /> 分组
          <Select
            ariaLabel="分组字段"
            variant="compact"
            value={group}
            disabled={readOnly}
            options={[
              { value: "", label: "无" },
              ...columns
                .filter(([, def]) => def.type === "select" || def.type === "text" || def.type === "title" || def.type === "checkbox")
                .map(([name]) => ({ value: name, label: name })),
            ]}
            onChange={setGroup}
          />
        </label>
      </div>
      <div className="db-view-body">
        {activeView.type === "table" && (
          <TableView
            rows={visibleRows}
            properties={properties}
            view={activeView}
            readOnly={readOnly}
            onUpdateCell={updateCell}
            onOpenRow={openRow}
            onDeleteRow={deleteRow}
            onSort={cycleSort}
            onResize={cycleWidth}
          />
        )}
        {activeView.type === "board" && (
          <BoardView
            rows={visibleRows}
            properties={properties}
            view={activeView}
            readOnly={readOnly}
            onUpdateCell={updateCell}
            onOpenRow={openRow}
            onCreateRow={(props) => createRow(props)}
          />
        )}
        {activeView.type === "calendar" && (
          <CalendarView
            rows={visibleRows}
            properties={properties}
            view={activeView}
            onOpenRow={openRow}
          />
        )}
        {activeView.type === "gantt" && (
          <GanttView rows={visibleRows} properties={properties} view={activeView} />
        )}
        {activeView.type === "list" && (
          <ListView
            rows={visibleRows}
            properties={properties}
            readOnly={readOnly}
            onUpdateCell={updateCell}
            onOpenRow={openRow}
          />
        )}
        {activeView.type === "gallery" && (
          <GalleryView rows={visibleRows} properties={properties} onOpenRow={openRow} />
        )}
        {activeView.type === "chart" && (
          <ChartView rows={visibleRows} properties={properties} view={activeView} />
        )}
        {activeView.type === "activity" && (
          <ActivityView
            rows={visibleRows}
            properties={properties}
            view={activeView}
            onOpenRow={openRow}
          />
        )}
        {activeView.type === "form" && (
          <FormView
            rows={visibleRows}
            properties={properties}
            readOnly={readOnly}
            onUpdateCell={updateCell}
            onCreateRow={() => createRow({})}
          />
        )}
      </div>
      {(activeView.type === "table" || activeView.type === "list" || activeView.type === "gallery") && !readOnly && (
        <div className="db-footer">
          <button type="button" className="btn btn-primary" onClick={() => createRow({})}>
            <Plus size={13} /> 新建行
          </button>
          <span className="db-footer-count">筛选后 {visibleRows.length} 行 / 共 {data.rows.length} 行</span>
        </div>
      )}

      {propPanelOpen && (
        <div
          className="db-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPropPanelOpen(false);
          }}
        >
          <div className="db-prop-panel" role="dialog" aria-label="数据库属性">
            <header>
              <h3>属性</h3>
              <button
                type="button"
                className="icon-btn"
                title="关闭"
                onClick={() => setPropPanelOpen(false)}
              >
                <X size={15} />
              </button>
            </header>
            <div className="db-prop-list">
              {columns.map(([name, def]) => (
                <div key={name} className="db-prop-row">
                  <span className="db-prop-name">{name}</span>
                  <span className="db-type-badge">{PROPERTY_TYPE_LABELS[def.type]}</span>
                  <button
                    type="button"
                    className="db-icon-btn"
                    title="编辑属性"
                    onClick={() => {
                      setEditingProp(name);
                      setDraft({
                        name,
                        type: def.type,
                        options: (def.options ?? []).join(", "),
                        target: def.target ?? "",
                        expression: def.expression ?? "",
                        relation: def.relation ?? "",
                        property: def.property ?? "",
                        function: def.function ?? "sum",
                      });
                    }}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="db-icon-btn is-danger"
                    title="删除属性"
                    onClick={() => deleteProperty(name)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
            <div className="db-prop-draft">
              <h4>{editingProp ? `编辑「${editingProp}」` : "新建属性"}</h4>
              <label>
                名称
                <input
                  value={draft.name}
                  placeholder="如：状态 / 预算"
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </label>
              <label>
                类型
                <Select
                  ariaLabel="属性类型"
                  variant="field"
                  value={draft.type}
                  options={PROPERTY_TYPES.map((type) => ({
                    value: type,
                    label: PROPERTY_TYPE_LABELS[type],
                  }))}
                  onChange={(next) =>
                    setDraft({ ...draft, type: next as DbPropertyType })
                  }
                />
              </label>
              {(draft.type === "select" || draft.type === "multi-select") && (
                <label>
                  选项（逗号分隔）
                  <input
                    value={draft.options}
                    placeholder="待办, 进行中, 完成"
                    onChange={(event) => setDraft({ ...draft, options: event.target.value })}
                  />
                </label>
              )}
              {draft.type === "relation" && (
                <label>
                  关联目标（页面/文件夹路径）
                  <input
                    value={draft.target}
                    placeholder="卡片/成员"
                    onChange={(event) => setDraft({ ...draft, target: event.target.value })}
                  />
                </label>
              )}
              {draft.type === "formula" && (
                <label>
                  公式表达式
                  <input
                    value={draft.expression}
                    placeholder="预算 * 1.1"
                    onChange={(event) => setDraft({ ...draft, expression: event.target.value })}
                  />
                </label>
              )}
              {draft.type === "rollup" && (
                <>
                  <label>
                    关联属性
                    <Select
                      ariaLabel="关联属性"
                      variant="field"
                      value={draft.relation}
                      options={[
                        { value: "", label: "选择关联属性" },
                        ...columns
                          .filter(([, def]) => def.type === "relation")
                          .map(([name]) => ({ value: name, label: name })),
                      ]}
                      onChange={(next) => setDraft({ ...draft, relation: next })}
                    />
                  </label>
                  <label>
                    汇总字段
                    <input
                      value={draft.property}
                      placeholder="目标页面 frontmatter 字段"
                      onChange={(event) => setDraft({ ...draft, property: event.target.value })}
                    />
                  </label>
                  <label>
                    汇总方式
                    <Select
                      ariaLabel="汇总方式"
                      variant="field"
                      value={draft.function}
                      options={[
                        { value: "sum", label: "求和" },
                        { value: "avg", label: "平均" },
                        { value: "min", label: "最小" },
                        { value: "max", label: "最大" },
                        { value: "count", label: "计数" },
                        { value: "values", label: "收集值" },
                        { value: "join", label: "连接文本" },
                      ]}
                      onChange={(next) => setDraft({ ...draft, function: next })}
                    />
                  </label>
                </>
              )}
              <div className="db-prop-actions">
                {editingProp && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setEditingProp(null);
                      setDraft(EMPTY_DRAFT);
                    }}
                  >
                    取消编辑
                  </button>
                )}
                <button type="button" className="btn btn-primary" onClick={saveProperty}>
                  {editingProp ? "保存属性" : "添加属性"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {ioMode && (
        <div
          className="db-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setIoMode(null);
          }}
        >
          <div className="db-io-panel" role="dialog" aria-label="导入导出">
            <header>
              <h3>
                {ioMode === "export-csv"
                  ? "导出 CSV"
                  : ioMode === "import-csv"
                    ? "导入 CSV"
                    : ioMode === "export-notion"
                      ? "Notion 导出包"
                      : "导入 Notion 导出包"}
              </h3>
              <button
                type="button"
                className="icon-btn"
                title="关闭"
                onClick={() => setIoMode(null)}
              >
                <X size={15} />
              </button>
            </header>
            <p className="db-io-hint">
              {ioMode === "export-csv" || ioMode === "export-notion"
                ? "可复制或下载以下内容。"
                : ioMode === "import-csv"
                  ? "粘贴 CSV（首行表头，UTF-8）。缺少的列会自动创建为文本/标题属性。"
                  : "粘贴 Notion 数据库导出 JSON，将导入属性与行。"}
            </p>
            {ioError && <p className="db-io-error">{ioError}</p>}
            <textarea
              className="db-io-textarea"
              value={ioText}
              readOnly={ioMode === "export-csv" || ioMode === "export-notion"}
              onChange={(event) => setIoText(event.target.value)}
              spellCheck={false}
            />
            <div className="db-io-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setIoMode(null)}>
                取消
              </button>
              {(ioMode === "export-csv" || ioMode === "export-notion") && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void navigator.clipboard?.writeText(ioText).catch(() => {})}
                >
                  复制
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={() => void confirmIo()}>
                {ioMode === "export-csv" || ioMode === "export-notion" ? "下载" : "导入"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
