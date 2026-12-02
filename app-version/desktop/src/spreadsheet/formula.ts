/** Small spreadsheet formula engine: numbers, cell refs (A1), ranges inside
 * SUM/AVERAGE/MIN/MAX/COUNT, + - * / and parentheses. A hand-written parser,
 * never eval(), so a cell's text can't run code. */

export type Grid = string[][];

export function colName(index: number): string {
  let name = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function parseRef(ref: string): [number, number] {
  const m = ref.toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!m) throw new Error("bad ref");
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, col - 1];
}

type Token = { t: "num"; v: number } | { t: "ref"; v: string } | { t: "fn"; v: string } | { t: "op"; v: string };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (/[\d.]/.test(ch)) {
      const m = src.slice(i).match(/^\d*\.?\d+/)!;
      tokens.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
    } else if (/[A-Za-z]/.test(ch)) {
      const m = src.slice(i).match(/^[A-Za-z]+\d*/)!;
      const word = m[0].toUpperCase();
      tokens.push(/\d$/.test(word) ? { t: "ref", v: word } : { t: "fn", v: word });
      i += m[0].length;
    } else if ("+-*/(),:".includes(ch)) {
      tokens.push({ t: "op", v: ch });
      i++;
    } else {
      throw new Error(`unexpected ${ch}`);
    }
  }
  return tokens;
}

const FUNCTIONS: Record<string, (values: number[]) => number> = {
  SUM: (v) => v.reduce((a, b) => a + b, 0),
  AVERAGE: (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0),
  MIN: (v) => (v.length ? Math.min(...v) : 0),
  MAX: (v) => (v.length ? Math.max(...v) : 0),
  COUNT: (v) => v.length,
};

export class FormulaError extends Error {}

/** Evaluate every cell; formula cells show their result, errors show #ERR / #CYCLE. */
export function evaluateGrid(grid: Grid): string[][] {
  const cache = new Map<string, number | string>();
  const visiting = new Set<string>();

  function cellValue(r: number, c: number): number | string {
    const key = `${r},${c}`;
    if (cache.has(key)) return cache.get(key)!;
    const raw = (grid[r]?.[c] ?? "").trim();
    let value: number | string;
    if (!raw.startsWith("=")) {
      value = raw !== "" && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
    } else {
      if (visiting.has(key)) throw new FormulaError("#CYCLE");
      visiting.add(key);
      try {
        value = evalFormula(raw.slice(1));
      } finally {
        visiting.delete(key);
      }
    }
    cache.set(key, value);
    return value;
  }

  function numeric(v: number | string): number {
    if (typeof v === "number") return v;
    if (v === "") return 0;
    throw new FormulaError("#ERR");
  }

  function evalFormula(src: string): number {
    const tokens = tokenize(src);
    let pos = 0;
    const peek = () => tokens[pos];
    const take = (v?: string) => {
      const tok = tokens[pos++];
      if (!tok || (v !== undefined && tok.v !== v)) throw new FormulaError("#ERR");
      return tok;
    };

    function rangeValues(from: string, to: string): number[] {
      const [r1, c1] = parseRef(from);
      const [r2, c2] = parseRef(to);
      const out: number[] = [];
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
        for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
          const v = cellValue(r, c);
          if (typeof v === "number") out.push(v);
        }
      }
      return out;
    }

    function primary(): number {
      const tok = take();
      if (tok.t === "num") return tok.v;
      if (tok.t === "ref") return numeric(cellValue(...parseRef(tok.v)));
      if (tok.t === "op" && tok.v === "(") {
        const v = expr();
        take(")");
        return v;
      }
      if (tok.t === "op" && tok.v === "-") return -primary();
      if (tok.t === "fn" && FUNCTIONS[tok.v]) {
        take("(");
        const values: number[] = [];
        while (peek() && peek().v !== ")") {
          const a = peek();
          if (a.t === "ref" && tokens[pos + 1]?.v === ":") {
            pos += 2;
            const b = take();
            if (b.t !== "ref") throw new FormulaError("#ERR");
            values.push(...rangeValues(a.v as string, b.v));
          } else {
            values.push(expr());
          }
          if (peek()?.v === ",") pos++;
        }
        take(")");
        return FUNCTIONS[tok.v](values);
      }
      throw new FormulaError("#ERR");
    }

    function term(): number {
      let v = primary();
      while (peek() && (peek().v === "*" || peek().v === "/")) {
        const op = take().v;
        const rhs = primary();
        if (op === "/" && rhs === 0) throw new FormulaError("#DIV/0");
        v = op === "*" ? v * rhs : v / rhs;
      }
      return v;
    }

    function expr(): number {
      let v = term();
      while (peek() && (peek().v === "+" || peek().v === "-")) {
        const op = take().v;
        v = op === "+" ? v + term() : v - term();
      }
      return v;
    }

    const result = expr();
    if (pos !== tokens.length) throw new FormulaError("#ERR");
    return Math.round(result * 1e10) / 1e10;
  }

  return grid.map((row, r) =>
    row.map((_, c) => {
      try {
        const v = cellValue(r, c);
        return typeof v === "number" ? String(v) : v;
      } catch (err) {
        return err instanceof FormulaError ? err.message : "#ERR";
      }
    }),
  );
}
