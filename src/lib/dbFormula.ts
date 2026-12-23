/**
 * Safe formula evaluator for `.db.md` formula properties. Supports property
 * references (bare identifiers or `prop("名称")`), arithmetic, comparisons,
 * logic and a small set of functions. Never evaluates JavaScript.
 */

export type FormulaResult = { value: unknown; error?: string };

type TokenType = "number" | "string" | "ident" | "op" | "lparen" | "rparen" | "comma";
interface Token {
  type: TokenType;
  value: string;
}

class FormulaError extends Error {}

const OPERATORS = ["==", "!=", "<=", ">=", "&&", "||", "+", "-", "*", "/", "%", "^", "!", "=", "<", ">"];

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < expression.length) {
    const ch = expression[index];
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen", value: ch });
      index += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen", value: ch });
      index += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma", value: ch });
      index += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = "";
      index += 1;
      while (index < expression.length && expression[index] !== quote) {
        if (expression[index] === "\\" && index + 1 < expression.length) {
          value += expression[index + 1];
          index += 2;
        } else {
          value += expression[index];
          index += 1;
        }
      }
      if (expression[index] !== quote) throw new FormulaError("字符串未闭合");
      index += 1;
      tokens.push({ type: "string", value });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(expression[index + 1] ?? ""))) {
      let value = "";
      while (index < expression.length && /[0-9.]/.test(expression[index])) {
        value += expression[index];
        index += 1;
      }
      tokens.push({ type: "number", value });
      continue;
    }
    const two = expression.slice(index, index + 2);
    if (OPERATORS.includes(two)) {
      tokens.push({ type: "op", value: two });
      index += 2;
      continue;
    }
    if (OPERATORS.includes(ch)) {
      tokens.push({ type: "op", value: ch });
      index += 1;
      continue;
    }
    // Identifiers may contain CJK characters and property punctuation; stop at
    // operators and whitespace.
    let ident = "";
    while (
      index < expression.length &&
      !/\s/.test(expression[index]) &&
      !["(", ")", ",", '"', "'"].includes(expression[index]) &&
      !["+", "-", "*", "/", "%", "^", "!", "=", "<", ">", "&", "|"].includes(expression[index])
    ) {
      ident += expression[index];
      index += 1;
    }
    if (!ident) throw new FormulaError(`无法解析字符：${ch}`);
    tokens.push({ type: "ident", value: ident });
  }
  return tokens;
}

function isNumeric(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function toNumber(value: unknown): number {
  if (value == null || value === "") return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + toNumber(item), 0);
  return 0;
}

function flatten(args: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const arg of args) {
    if (Array.isArray(arg)) out.push(...flatten(arg));
    else out.push(arg);
  }
  return out;
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "number") return value !== 0;
  return Boolean(value);
}

function compare(left: unknown, right: unknown): number {
  if (isNumeric(left) && isNumeric(right)) return left - right;
  const nl = Number(left);
  const nr = Number(right);
  if (
    left !== "" &&
    right !== "" &&
    left != null &&
    right != null &&
    Number.isFinite(nl) &&
    Number.isFinite(nr)
  ) {
    return nl - nr;
  }
  return String(left ?? "").localeCompare(String(right ?? ""), "zh-CN");
}

function equals(left: unknown, right: unknown): boolean {
  if (left == null && right == null) return true;
  if (typeof left === "boolean" || typeof right === "boolean") {
    return truthy(left) === truthy(right);
  }
  if (isNumeric(left) || isNumeric(right)) {
    return Number(left) === Number(right);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return String(left) === String(right);
}

const FUNCTIONS: Record<string, (args: unknown[]) => unknown> = {
  prop: (args) => args[0] ?? null,
  sum: (args) => flatten(args).reduce<number>((total, value) => total + toNumber(value), 0),
  avg: (args) => {
    const items = flatten(args).filter((value) => value != null && value !== "");
    if (items.length === 0) return 0;
    return items.reduce<number>((total, value) => total + toNumber(value), 0) / items.length;
  },
  min: (args) => {
    const items = flatten(args).map(toNumber);
    return items.length ? Math.min(...items) : 0;
  },
  max: (args) => {
    const items = flatten(args).map(toNumber);
    return items.length ? Math.max(...items) : 0;
  },
  abs: (args) => Math.abs(toNumber(args[0])),
  floor: (args) => Math.floor(toNumber(args[0])),
  ceil: (args) => Math.ceil(toNumber(args[0])),
  round: (args) => {
    const digits = args.length > 1 ? Math.trunc(toNumber(args[1])) : 0;
    const factor = 10 ** digits;
    return Math.round(toNumber(args[0]) * factor) / factor;
  },
  sqrt: (args) => Math.sqrt(toNumber(args[0])),
  pow: (args) => toNumber(args[0]) ** toNumber(args[1]),
  if: (args) => (truthy(args[0]) ? args[1] ?? null : args[2] ?? null),
  coalesce: (args) => args.find((value) => value != null && value !== "") ?? null,
  concat: (args) =>
    flatten(args)
      .map((value) => (value == null ? "" : String(value)))
      .join(""),
  len: (args) => {
    const value = args[0];
    if (Array.isArray(value)) return value.length;
    if (value == null) return 0;
    return String(value).length;
  },
  lower: (args) => String(args[0] ?? "").toLowerCase(),
  upper: (args) => String(args[0] ?? "").toUpperCase(),
  contains: (args) => {
    const haystack = args[0];
    const needle = String(args[1] ?? "");
    if (Array.isArray(haystack)) return haystack.some((item) => String(item) === needle);
    return String(haystack ?? "").includes(needle);
  },
  join: (args) => flatten(args).map((value) => String(value ?? "")).join(", "),
  not: (args) => !truthy(args[0]),
};

export function evaluateExpression(
  expression: string,
  lookup: (name: string) => unknown,
): FormulaResult {
  try {
    const tokens = tokenize(expression);
    let position = 0;
    const peek = () => tokens[position];
    const consume = () => tokens[position++];
    const parsePrimary = (): unknown => {
      const token = consume();
      if (!token) throw new FormulaError("表达式不完整");
      if (token.type === "number") return Number(token.value);
      if (token.type === "string") return token.value;
      if (token.type === "lparen") {
        const value = parseOr();
        const closing = consume();
        if (!closing || closing.type !== "rparen") throw new FormulaError("缺少右括号");
        return value;
      }
      if (token.type === "ident") {
        if (peek()?.type === "lparen") {
          consume();
          const args: unknown[] = [];
          if (peek()?.type !== "rparen") {
            while (true) {
              args.push(parseOr());
              const separator = peek();
              if (separator?.type === "comma") {
                consume();
                continue;
              }
              break;
            }
          }
          const closing = consume();
          if (!closing || closing.type !== "rparen") throw new FormulaError("函数调用缺少右括号");
          const name = token.value.toLowerCase();
          if (name === "prop" || name === "column") {
            const key = args[0];
            return key == null ? null : lookup(String(key));
          }
          const fn = FUNCTIONS[name];
          if (!fn) throw new FormulaError(`未知函数：${token.value}`);
          return fn(args);
        }
        const lower = token.value.toLowerCase();
        if (lower === "true") return true;
        if (lower === "false") return false;
        if (lower === "null") return null;
        return lookup(token.value);
      }
      throw new FormulaError(`意外的符号：${token.value}`);
    };

    const parseUnary = (): unknown => {
      if (peek()?.type === "op" && ["!", "-", "+"].includes(peek().value)) {
        const operator = consume().value;
        const operand = parseUnary();
        if (operator === "!") return !truthy(operand);
        if (operator === "-") return -toNumber(operand);
        return toNumber(operand);
      }
      return parsePrimary();
    };

    const parsePower = (): unknown => {
      const base = parseUnary();
      if (peek()?.type === "op" && peek().value === "^") {
        consume();
        return toNumber(base) ** toNumber(parsePower());
      }
      return base;
    };

    const parseMultiplicative = (): unknown => {
      let value = parsePower();
      while (peek()?.type === "op" && ["*", "/", "%"].includes(peek().value)) {
        const operator = consume().value;
        const right = parsePower();
        if (operator === "*") value = toNumber(value) * toNumber(right);
        else if (operator === "/") {
          const divisor = toNumber(right);
          if (divisor === 0) throw new FormulaError("除以 0");
          value = toNumber(value) / divisor;
        } else {
          const divisor = toNumber(right);
          if (divisor === 0) throw new FormulaError("除以 0");
          value = toNumber(value) % divisor;
        }
      }
      return value;
    };

    const parseAdditive = (): unknown => {
      let value = parseMultiplicative();
      while (peek()?.type === "op" && ["+", "-"].includes(peek().value)) {
        const operator = consume().value;
        const right = parseMultiplicative();
        if (operator === "-") {
          value = toNumber(value) - toNumber(right);
        } else if (
          (typeof value === "string" && !isNumeric(Number(value))) ||
          (typeof right === "string" && !isNumeric(Number(right)))
        ) {
          value = String(value ?? "") + String(right ?? "");
        } else {
          value = toNumber(value) + toNumber(right);
        }
      }
      return value;
    };

    const parseComparison = (): unknown => {
      let value = parseAdditive();
      while (
        peek()?.type === "op" &&
        ["<", "<=", ">", ">="].includes(peek().value)
      ) {
        const operator = consume().value;
        const right = parseAdditive();
        const diff = compare(value, right);
        value =
          operator === "<"
            ? diff < 0
            : operator === "<="
              ? diff <= 0
              : operator === ">"
                ? diff > 0
                : diff >= 0;
      }
      return value;
    };

    const parseEquality = (): unknown => {
      let value = parseComparison();
      while (peek()?.type === "op" && ["==", "=", "!="].includes(peek().value)) {
        const operator = consume().value;
        const right = parseComparison();
        const equal = equals(value, right);
        value = operator === "!=" ? !equal : equal;
      }
      return value;
    };

    const parseAnd = (): unknown => {
      let value = parseEquality();
      while (peek()?.type === "op" && peek().value === "&&") {
        consume();
        const right = parseEquality();
        value = truthy(value) && truthy(right);
      }
      return value;
    };

    const parseOr = (): unknown => {
      let value = parseAnd();
      while (peek()?.type === "op" && peek().value === "||") {
        consume();
        const right = parseAnd();
        value = truthy(value) || truthy(right);
      }
      return value;
    };

    if (tokens.length === 0) return { value: null, error: "公式为空" };
    const value = parseOr();
    if (position < tokens.length) {
      throw new FormulaError(`多余的符号：${tokens[position].value}`);
    }
    return { value };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Evaluate formula properties of one row, resolving formula→formula references. */
export function computeRowValues(
  raw: Record<string, unknown>,
  definitions: Record<string, { type?: string; expression?: string }>,
  seed?: Record<string, unknown>,
): { values: Record<string, unknown>; errors: Record<string, string> } {
  const values: Record<string, unknown> = { ...raw, ...(seed ?? {}) };
  const errors: Record<string, string> = {};
  const stack: string[] = [];

  const resolve = (name: string): unknown => {
    const definition = definitions[name];
    if (definition?.type === "formula" && typeof definition.expression === "string") {
      if (stack.includes(name)) {
        errors[name] = "公式循环引用";
        return 0;
      }
      if (stack.length === 0 && Object.prototype.hasOwnProperty.call(values, name) && values[name] != null) {
        return values[name];
      }
      if (Object.prototype.hasOwnProperty.call(values, name) && values[name] != null && stack[0] !== name) {
        return values[name];
      }
      stack.push(name);
      const result = evaluateExpression(definition.expression, resolve);
      stack.pop();
      if (result.error) {
        errors[name] = result.error;
        return 0;
      }
      values[name] = result.value;
      return result.value;
    }
    return values[name] ?? null;
  };

  for (const [name, definition] of Object.entries(definitions)) {
    if (definition.type !== "formula") continue;
    resolve(name);
  }
  return { values, errors };
}
