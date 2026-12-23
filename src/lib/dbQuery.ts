import { computeRowValues } from "./dbFormula";
import type { DbConfig, DbFilter, DbPropertyDef, DbRow, DbView } from "./types";

export interface ComputedDbRow {
  row: DbRow;
  values: Record<string, unknown>;
  errors: Record<string, string>;
}

export function computeDbRows(rows: DbRow[], properties: Record<string, DbPropertyDef>): ComputedDbRow[] {
  return rows.map((row) => {
    const { values, errors } = computeRowValues(row.properties, properties);
    return { row, values, errors };
  });
}

function valueAsText(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(valueAsText).join(", ");
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function valueAsNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  return null;
}

function isEmpty(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export function matchesFilter(value: unknown, filter: DbFilter): boolean {
  const operator = filter.operator ?? "contains";
  const target = filter.value;
  const text = valueAsText(value).toLowerCase();
  const targetText = valueAsText(target).toLowerCase();
  switch (operator) {
    case "equals":
    case "is":
      return text === targetText;
    case "notEquals":
    case "isNot":
      return text !== targetText;
    case "empty":
    case "isEmpty":
      return isEmpty(value);
    case "notEmpty":
    case "isNotEmpty":
      return !isEmpty(value);
    case "gt":
      return (valueAsNumber(value) ?? 0) > (valueAsNumber(target) ?? 0);
    case "gte":
      return (valueAsNumber(value) ?? 0) >= (valueAsNumber(target) ?? 0);
    case "lt":
      return (valueAsNumber(value) ?? 0) < (valueAsNumber(target) ?? 0);
    case "lte":
      return (valueAsNumber(value) ?? 0) <= (valueAsNumber(target) ?? 0);
    case "contains":
    default:
      if (Array.isArray(value)) {
        return value.some((item) => valueAsText(item).toLowerCase().includes(targetText));
      }
      return text.includes(targetText);
  }
}

function sortValue(value: unknown): number | string | null {
  if (isEmpty(value)) return null;
  if (Array.isArray(value)) return valueAsText(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return value;
  const number = Number(value);
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(number)) return number;
  return valueAsText(value);
}

export function applyView(rows: ComputedDbRow[], view: DbView, properties: Record<string, DbPropertyDef>): ComputedDbRow[] {
  let result = rows.slice();
  const filters = view.filters ?? [];
  if (filters.length > 0) {
    result = result.filter((entry) =>
      filters.every((filter) => {
        if (!filter?.property) return true;
        return matchesFilter(entry.values[filter.property], filter);
      }),
    );
  }
  const sorts = view.sorts ?? [];
  if (sorts.length > 0) {
    result.sort((a, b) => {
      for (const sort of sorts) {
        if (!sort?.property) continue;
        const direction = sort.direction === "desc" ? -1 : 1;
        const left = sortValue(a.values[sort.property]);
        const right = sortValue(b.values[sort.property]);
        if (left == null && right == null) continue;
        if (left == null) return 1;
        if (right == null) return -1;
        if (typeof left === "number" && typeof right === "number") {
          if (left !== right) return (left - right) * direction;
          continue;
        }
        const comparison = String(left).localeCompare(String(right), "zh-CN");
        if (comparison !== 0) return comparison * direction;
      }
      return 0;
    });
  }
  void properties;
  return result;
}

export function groupProperty(view: DbView, properties: Record<string, DbPropertyDef>): string {
  if (typeof view.groupProperty === "string" && view.groupProperty) return view.groupProperty;
  const group = view.groups?.[0]?.property;
  if (group) return group;
  const selectProp = Object.entries(properties).find(([, def]) => def.type === "select");
  return selectProp?.[0] ?? "";
}

export function groupRows(
  rows: ComputedDbRow[],
  property: string,
  properties: Record<string, DbPropertyDef>,
): Array<{ key: string; rows: ComputedDbRow[] }> {
  const definition = properties[property];
  const keys: string[] = [];
  if (definition?.type === "select" && Array.isArray(definition.options)) {
    for (const option of definition.options) keys.push(String(option));
  }
  const groups = new Map<string, ComputedDbRow[]>();
  for (const key of keys) groups.set(key, []);
  const uncategorized: ComputedDbRow[] = [];
  for (const entry of rows) {
    const value = property ? entry.values[property] : null;
    const key = isEmpty(value) ? "未分组" : valueAsText(value);
    if (!property) {
      uncategorized.push(entry);
      continue;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(entry);
  }
  if (!property) return [{ key: "全部", rows: uncategorized }];
  if (uncategorized.length > 0) {
    if (!groups.has("未分组")) groups.set("未分组", []);
    groups.get("未分组")!.push(...uncategorized);
  }
  return Array.from(groups.entries()).map(([key, grouped]) => ({ key, rows: grouped }));
}

export function datePropertyFor(view: DbView, properties: Record<string, DbPropertyDef>): string {
  if (typeof view.dateProperty === "string" && view.dateProperty) return view.dateProperty;
  const dateProp = Object.entries(properties).find(([, def]) => def.type === "date");
  return dateProp?.[0] ?? "";
}

export function computeConfigRowCount(config: DbConfig): number {
  return config.rows?.length ?? 0;
}
