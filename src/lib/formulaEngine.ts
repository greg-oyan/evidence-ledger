import { cellKey, modelCellKey, type WorkbookModel } from "./workbookModel";

type Key = string;
type Ref = { sheet: string; col: number; row: number };
type Node = number | { ref: Key } | { range: Key[] } | { op: string; args: Node[] };
type CacheState = "matches Excel cache" | "differs from Excel cache" | "no Excel cache" | "not recalculated";
export type RecalculatedCell = { key: Key; value?: number; status: CacheState; detail?: string; hardcoded?: boolean; inputs?: Key[] };

const functions = new Set(["SUM", "MIN", "MAX", "AVERAGE", "PRODUCT", "ABS"]);
const refPattern = /^(?:(?:'((?:[^']|'')+)'|([A-Z_][A-Z0-9_.]*))!)?\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?![A-Z0-9_.(])/i;
const math = (message: string): never => { throw new Error(message); };

function columnNumber(letters: string): number {
  return [...letters.toUpperCase()].reduce((col, ch) => col * 26 + ch.charCodeAt(0) - 64, 0);
}

function columnLabel(col: number): string {
  let label = "";
  while (col > 0) {
    label = String.fromCharCode(65 + (col - 1) % 26) + label;
    col = Math.floor((col - 1) / 26);
  }
  return label;
}

function referenceKey(ref: Ref): Key {
  return cellKey(ref.sheet, columnLabel(ref.col) + ref.row);
}

function compile(formula: string, sheet: string, sheets: Set<string>): { root: Node; refs: Set<Key>; hardcoded: boolean } {
  if (!formula || formula.length > 320 || /[\r\n]/.test(formula)) math("Unsupported formula syntax.");
  let rest = formula.trim();
  const refs = new Set<Key>();
  let hardcoded = false;

  function take(token: string) {
    rest = rest.trimStart();
    if (!rest.startsWith(token)) return false;
    rest = rest.slice(token.length);
    return true;
  }

  function ref(defaultSheet: string): Ref | undefined {
    const match = refPattern.exec(rest.trimStart());
    if (!match) return;
    rest = rest.trimStart().slice(match[0].length);
    const ref = { sheet: (match[1]?.replace(/''/g, "'") ?? match[2] ?? defaultSheet).toUpperCase(),
      col: columnNumber(match[3]), row: Number(match[4]) };
    if (ref.col > 16384 || ref.row > 1048576 || !sheets.has(ref.sheet)) math("Invalid worksheet reference.");
    return ref;
  }

  function primary(): Node {
    if (take("(")) {
      const node = sum();
      if (!take(")")) math("Expected closing parenthesis.");
      return node;
    }
    const start = ref(sheet);
    if (start) {
      if (!take(":")) {
        const key = referenceKey(start);
        refs.add(key);
        return { ref: key };
      }
      const end = ref(start.sheet) ?? math("Invalid range.");
      const rows = Math.abs(start.row - end.row) + 1;
      const cols = Math.abs(start.col - end.col) + 1;
      if (start.sheet !== end.sheet || rows * cols > 256) math("Ranges must span at most 256 cells on one sheet.");
      const range: Key[] = [];
      for (let row = Math.min(start.row, end.row); row <= Math.max(start.row, end.row); row++) {
        for (let col = Math.min(start.col, end.col); col <= Math.max(start.col, end.col); col++) {
          const key = referenceKey({ sheet: start.sheet, col, row });
          refs.add(key);
          range.push(key);
        }
      }
      return { range };
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?/i.exec(rest);
    if (num) {
      rest = rest.slice(num[0].length);
      hardcoded = true;
      return Number(num[0]);
    }
    const fn = /^[A-Z][A-Z0-9_.]*/i.exec(rest)?.[0];
    const name = fn?.toUpperCase();
    if (!fn || !name || !functions.has(name)) return math("Unsupported formula or named range.");
    rest = rest.slice(fn.length);
    if (!take("(")) math("Expected function arguments.");
    const args = [sum()];
    while (take(",")) args.push(sum());
    if (!take(")") || (name === "ABS" && args.length !== 1)) math("Invalid function arguments.");
    return { op: name, args };
  }

  function unary(): Node {
    if (take("+")) return { op: "positive", args: [unary()] };
    if (take("-")) return { op: "negative", args: [unary()] };
    return primary();
  }
  function percent(): Node {
    let node = unary();
    while (take("%")) node = { op: "%", args: [node] };
    return node;
  }
  function chain(first: () => Node, operators: string[]): Node {
    let node = first();
    for (;;) {
      const op = operators.find(take);
      if (!op) return node;
      node = { op, args: [node, first()] };
    }
  }
  const power = () => chain(percent, ["^"]);
  const product = () => chain(power, ["*", "/"]);
  const sum = () => chain(product, ["+", "-"]);
  const root = sum();
  if (rest.trim()) math("Unsupported formula syntax.");
  return { root, refs, hardcoded };
}

export function excelNumbersEqual(a: number, b: number): boolean {
  if (a === b) return true;
  return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-14;
}

export function createFormulaEngine(workbook: WorkbookModel) {
  const sheets = new Set(workbook.sheets.map((sheet) => sheet.toUpperCase()));
  const cells = new Map(workbook.cells.map((cell) => [modelCellKey(cell), cell]));
  const parsed = new Map<Key, ReturnType<typeof compile> | Error>();
  for (const [key, cell] of cells) {
    if (cell.formula === undefined) continue;
    try {
      if (cell.unsupported) math("Non-numeric, shared or array formulas are not supported.");
      parsed.set(key, compile(cell.formula, cell.sheet, sheets));
    } catch (error) {
      parsed.set(key, error instanceof Error ? error : new Error("Formula could not be read."));
    }
  }

  function evaluate(overrides: ReadonlyMap<Key, number> = new Map()) {
    const memo = new Map<Key, number>();
    const active = new Set<Key>();
    let steps = 0;

    function get(key: Key, aggregate = false): number | null {
      if (++steps > 100_000) return math("Formula calculation limit reached.");
      if (memo.has(key)) return memo.get(key)!;
      if (overrides.has(key)) return overrides.get(key)!;
      const cell = cells.get(key);
      if (!cell) return aggregate ? null : 0;
      if (cell.error) return math("Excel errors and logical cells are not supported.");
      if (cell.formula === undefined) return cell.value ?? (aggregate ? null : math("Non-numeric cell reference."));
      if (active.has(key)) return math("Circular formula reference.");
      if (active.size >= 100) return math("Formula dependency chain is too deep.");
      const formula = parsed.get(key);
      if (!formula || formula instanceof Error) throw formula ?? new Error("Formula unavailable.");
      active.add(key);
      try {
        const value = scalar(formula.root);
        memo.set(key, value);
        return value;
      } finally {
        active.delete(key);
      }
    }

    function scalar(node: Node): number {
      if (++steps > 100_000) return math("Formula calculation limit reached.");
      const value = number(node);
      if (!Number.isFinite(value)) return math("Formula did not return a finite number.");
      return value;
    }

    function number(node: Node): number {
      if (typeof node === "number") return node;
      if ("ref" in node) return get(node.ref) ?? 0;
      if ("range" in node) return math("A range must be an argument to an aggregate function.");
      const [left, right] = node.args;
      switch (node.op) {
        case "+": return scalar(left) + scalar(right);
        case "-": return scalar(left) - scalar(right);
        case "*": return scalar(left) * scalar(right);
        case "/": return scalar(left) / scalar(right);
        case "^": return scalar(left) ** scalar(right);
        case "positive": return scalar(left);
        case "negative": return -scalar(left);
        case "%": return scalar(left) / 100;
        case "ABS": return Math.abs(scalar(left));
      }
      const values: number[] = [];
      for (const arg of node.args) {
        if (typeof arg !== "number" && ("range" in arg || "ref" in arg)) {
          for (const key of "ref" in arg ? [arg.ref] : arg.range) {
            const value = get(key, true);
            if (value !== null) values.push(value);
          }
        } else values.push(scalar(arg));
      }
      switch (node.op) {
        case "SUM": return values.reduce((a, b) => a + b, 0);
        case "MIN": return values.length ? Math.min(...values) : 0;
        case "MAX": return values.length ? Math.max(...values) : 0;
        case "AVERAGE": return values.reduce((a, b) => a + b, 0) / values.length;
        case "PRODUCT": return values.length ? values.reduce((a, b) => a * b, 1) : 0;
        default: return math("Unsupported function.");
      }
    }

    return (key: Key) => {
      steps = 0;
      return get(key) ?? 0;
    };
  }

  function upstream(target: Key): { inputs: Key[]; formulas: Key[] } {
    const inputs: Key[] = [];
    const formulas: Key[] = [];
    const pending = [target];
    const visited = new Set<Key>();
    while (pending.length) {
      const key = pending.pop()!;
      if (visited.has(key)) continue;
      visited.add(key);
      const result = parsed.get(key);
      const cell = cells.get(key);
      if (result && !(result instanceof Error)) {
        formulas.push(key);
        for (const ref of result.refs) pending.push(ref);
      } else if (cell?.formula !== undefined) formulas.push(key);
      else if (cell?.value !== undefined) inputs.push(key);
    }
    return { inputs: inputs.sort(), formulas };
  }

  function recalculate(): RecalculatedCell[] {
    const evaluateBaseline = evaluate();
    return Array.from(parsed, ([key, formula]) => {
      try {
        const value = evaluateBaseline(key);
        const cached = cells.get(key)?.value;
        return { key, value, hardcoded: !(formula instanceof Error) && formula.hardcoded,
          status: cached === undefined ? "no Excel cache" :
            excelNumbersEqual(value, cached) ? "matches Excel cache" : "differs from Excel cache" };
      } catch (error) {
        return { key, status: "not recalculated", detail: error instanceof Error ? error.message : "Calculation failed." };
      }
    });
  }

  return { evaluate, recalculate, upstream, cells };
}
