import { describe, expect, it } from "vitest";

import { computeRowValues, evaluateExpression } from "./dbFormula";
import { applyView, computeDbRows, groupRows, matchesFilter } from "./dbQuery";
import type { DbPropertyDef, DbRow, DbView } from "./types";

describe("database formula engine", () => {
  it("evaluates arithmetic, property references, functions and logic", () => {
    const lookup = (name: string) => ({ 预算: 200, 状态: "完成", 数量: 3 } as Record<string, unknown>)[name] ?? null;
    expect(evaluateExpression("预算 * 1.1", lookup).value).toBeCloseTo(220);
    expect(evaluateExpression('prop("预算") + 数量 * 2', lookup).value).toBe(206);
    expect(evaluateExpression("sum(预算, 数量, 10)", lookup).value).toBe(213);
    expect(evaluateExpression("round(预算 / 3, 2)", lookup).value).toBe(66.67);
    expect(evaluateExpression('if(状态 == "完成", "✓", "…")', lookup).value).toBe("✓");
    expect(evaluateExpression('contains(状态, "完") && 预算 > 100', lookup).value).toBe(true);
    expect(evaluateExpression("unknownFn(1)", lookup).error).toContain("未知函数");
    expect(evaluateExpression("预算 / 0", lookup).error).toContain("除以 0");
  });

  it("resolves formula dependencies and reports cycles", () => {
    const defs: Record<string, DbPropertyDef> = {
      预算: { type: "number" },
      税: { type: "formula", expression: "预算 * 0.1" },
      总额: { type: "formula", expression: "预算 + 税" },
      坏: { type: "formula", expression: "坏 + 1" },
    };
    const computed = computeRowValues({ 预算: 100 }, defs);
    expect(computed.values["税"]).toBeCloseTo(10);
    expect(computed.values["总额"]).toBeCloseTo(110);
    expect(computed.errors["坏"]).toContain("循环");
  });
});

describe("database query helpers", () => {
  const properties: Record<string, DbPropertyDef> = {
    名称: { type: "title" },
    状态: { type: "select", options: ["待办", "完成"] },
    预算: { type: "number" },
  };
  const rows: DbRow[] = [
    { id: "1", path: "a.md", inline: false, properties: { 名称: "A", 状态: "待办", 预算: 30 } },
    { id: "2", path: "b.md", inline: false, properties: { 名称: "B", 状态: "完成", 预算: 10 } },
    { id: "3", path: "c.md", inline: false, properties: { 名称: "C", 状态: "待办", 预算: 20 } },
  ];

  it("filters, sorts and groups rows", () => {
    const computed = computeDbRows(rows, properties);
    const view: DbView = {
      id: "v",
      name: "表格",
      type: "table",
      filters: [{ property: "状态", operator: "equals", value: "待办" }],
      sorts: [{ property: "预算", direction: "desc" }],
      groups: [{ property: "状态" }],
    };
    const result = applyView(computed, view, properties);
    expect(result.map((entry) => entry.values["名称"])).toEqual(["A", "C"]);
    const groups = groupRows(computed, "状态", properties);
    expect(groups.map((group) => group.key)).toEqual(["待办", "完成"]);
    expect(groups[0].rows).toHaveLength(2);
    expect(matchesFilter("完成", { property: "状态", operator: "is", value: "完成" })).toBe(true);
    expect(matchesFilter("", { property: "状态", operator: "empty" })).toBe(true);
    expect(matchesFilter(25, { property: "预算", operator: "gt", value: 20 })).toBe(true);
  });
});
