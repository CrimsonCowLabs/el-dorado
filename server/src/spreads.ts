// Spread Charts (#210): a chart's symbol typed as an expression of symbols and numbers
// (`AAPL/SPY`, `AAPL-MSFT`, `2*AAPL-GOOG`), charted as a symbol of its own. This module is the
// one place an expression is read: parseChartSymbol() parses and normalizes one, and
// evaluateSpread() works it out for a set of values. Its Price Bars (spreadBars()) are worked out
// only where every symbol has a bar, and its quote (spreadQuote()) only when every symbol has a
// price. Never `eval`: a small recursive-descent parser over the grammar
//
//   expression := term (("+" | "-") term)*
//   term       := unary (("*" | "/") unary)*
//   unary      := "-" unary | primary
//   primary    := number | symbol | "(" expression ")"
//
// A symbol is a run of the characters a ticker has (A-Z, 0-9, `.`, `^`, `=`, `&`), so `BRK.B`,
// `^VIX`, `0700.HK` and `EURUSD=X` are symbols. `-` is subtraction, except straight after a
// symbol, unspaced, before `A`, `B` or `USD` that ends it (`BRK-B`, `BTC-USD`), which is part
// of it. `/` is always division: crypto is written as the chart names it (`BTC`, or Yahoo's
// `BTC-USD`), so `BTC/ETH` is Bitcoin in Ether.

import type { Candle, Quote } from "./providers/yahoo.js";

/** The longest normalized expression, in characters. */
export const MAX_SPREAD_LENGTH = 100;
/** The longest text read as one, before it is normalized. */
const MAX_INPUT_LENGTH = 200;
/** The most distinct symbols one expression names. */
export const MAX_SPREAD_SYMBOLS = 5;

/** The characters of a symbol in an expression, as a ticker has them (SYMBOL_RE's, but `-`). */
const SYMBOL_CHAR = /[A-Z0-9.^=&]/;
/** A ticker, as the Watchlist, Drawings and Price Alerts check one. */
const SYMBOL_RE = /^(?=.*[A-Z0-9])[A-Z0-9.\-^=&]{1,20}$/;
const NUMBER_RE = /^(\d+(\.\d*)?|\.\d+)$/;
/** What, straight after a symbol, is the rest of it: a share class (A or B) or a dollar pair.
 * Any other letter after `-` is a symbol subtracted (GM-F is GM minus Ford), as is anything
 * after a spaced `-` (BRK - B). */
const HYPHEN_SUFFIX = /^-(?:[AB]|USD)(?![A-Z0-9.^=&])/;

/** An expression that can't be read; its message says why, for the User. */
export class SpreadError extends Error {
  readonly code = "bad_spread";
  constructor(message: string) {
    super(message);
    this.name = "SpreadError";
  }
}

export type SpreadNode =
  | { kind: "number"; value: number }
  | { kind: "symbol"; symbol: string }
  | { kind: "binary"; op: "+" | "-" | "*" | "/"; left: SpreadNode; right: SpreadNode };

/** A parsed expression: its normalized text (the key it is kept and fetched under), the
 * distinct symbols it names in the order they first appear, and its tree. */
export type Spread = { expression: string; symbols: string[]; tree: SpreadNode };

type Token = { kind: "number"; value: number; text: string } | { kind: "symbol"; text: string } | { kind: "op"; text: string };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const c = input[i];
    if (/\s/.test(c)) {
      i++;
    } else if ("+-*/()".includes(c)) {
      tokens.push({ kind: "op", text: c });
      i++;
    } else if (SYMBOL_CHAR.test(c)) {
      let j = i;
      while (j < input.length && SYMBOL_CHAR.test(input[j])) j++;
      let text = input.slice(i, j);
      if (NUMBER_RE.test(text)) {
        tokens.push({ kind: "number", value: Number(text), text });
      } else {
        const suffix = HYPHEN_SUFFIX.exec(input.slice(j));
        if (suffix) {
          text += suffix[0];
          j += suffix[0].length;
        }
        if (!SYMBOL_RE.test(text) || !/[A-Z]/.test(text)) throw new SpreadError(`"${text}" isn't a symbol or a number.`);
        tokens.push({ kind: "symbol", text });
      }
      i = j;
    } else {
      throw new SpreadError(`"${c}" can't be in an expression: use symbols, numbers, + - * / and brackets.`);
    }
  }
  return tokens;
}

function parseTokens(tokens: Token[]): SpreadNode {
  let at = 0;
  const peek = () => tokens[at];
  const isOp = (t: Token | undefined, ops: string): t is Token & { kind: "op" } => t?.kind === "op" && ops.includes(t.text);

  function expression(): SpreadNode {
    let left = term();
    while (isOp(peek(), "+-")) {
      const op = tokens[at++].text as "+" | "-";
      left = { kind: "binary", op, left, right: term() };
    }
    return left;
  }
  function term(): SpreadNode {
    let left = unary();
    while (isOp(peek(), "*/")) {
      const op = tokens[at++].text as "*" | "/";
      left = { kind: "binary", op, left, right: unary() };
    }
    return left;
  }
  function unary(): SpreadNode {
    if (isOp(peek(), "-")) {
      at++;
      const operand = unary();
      // A negated number is that number; anything else is it times -1, as it is written.
      return operand.kind === "number"
        ? { kind: "number", value: -operand.value }
        : { kind: "binary", op: "*", left: { kind: "number", value: -1 }, right: operand };
    }
    return primary();
  }
  function primary(): SpreadNode {
    const t = tokens[at++];
    if (t === undefined) throw new SpreadError("The expression ends too soon.");
    if (t.kind === "number") return { kind: "number", value: t.value };
    if (t.kind === "symbol") return { kind: "symbol", symbol: t.text };
    if (t.text === "(") {
      const inner = expression();
      if (!isOp(peek(), ")")) throw new SpreadError("A bracket isn't closed.");
      at++;
      return inner;
    }
    throw new SpreadError(`"${t.text}" is out of place.`);
  }

  const tree = expression();
  if (at < tokens.length) throw new SpreadError(`"${tokens[at].text}" is out of place.`);
  return tree;
}

const PRECEDENCE = { "+": 1, "-": 1, "*": 2, "/": 2 } as const;

function precedence(node: SpreadNode): number {
  if (node.kind === "binary") return PRECEDENCE[node.op];
  // A negative number reads as a negation.
  return node.kind === "number" && node.value < 0 ? 3 : 4;
}

function numberText(value: number): string {
  const text = String(value);
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new SpreadError(`${text} is too large or too small a number.`);
  return text;
}

/** The normalized text: upper-case symbols, numbers as JavaScript writes them, one space each
 * side of a binary operator, and brackets only where the tree needs them. A negated symbol or
 * bracket is read as `-1 * X` and written so, so every Spread's text holds a space and never
 * reads as a ticker. */
function print(node: SpreadNode): string {
  switch (node.kind) {
    case "number":
      return numberText(node.value);
    case "symbol":
      return node.symbol;
    case "binary": {
      const p = PRECEDENCE[node.op];
      const left = precedence(node.left) < p ? `(${print(node.left)})` : print(node.left);
      // The right side keeps its brackets at the same precedence unless the operator is + or *
      // and the side is the same kind (a + (b + c), a * (b * c)), which read the same without.
      const rp = precedence(node.right);
      const sameKind = node.right.kind === "binary" && (node.op === "+" ? node.right.op === "+" : node.op === "*" && node.right.op === "*");
      const right = rp < p || (rp === p && !sameKind) ? `(${print(node.right)})` : print(node.right);
      return `${left} ${node.op} ${right}`;
    }
  }
}

function symbolsOf(node: SpreadNode, out: string[] = []): string[] {
  if (node.kind === "symbol" && !out.includes(node.symbol)) out.push(node.symbol);
  if (node.kind === "binary") {
    symbolsOf(node.left, out);
    symbolsOf(node.right, out);
  }
  return out;
}

/** Whether `raw` has a character only an expression has: an operator, a bracket or a space. */
function mayBeExpression(raw: string): boolean {
  return /[+\-*/()\s]/.test(raw);
}

/**
 * A chart's symbol as typed: a plain symbol (`AAPL`, `BRK-B`, `(AAPL)`), or a Spread with its
 * normalized expression as `symbol`. Text with no operator, bracket or space is a symbol as it
 * was before #210, upper-cased. Throws SpreadError for an expression that can't be read: over
 * MAX_SPREAD_LENGTH characters once normalized, a character it can't hold, out of place, naming no symbol or more than
 * MAX_SPREAD_SYMBOLS.
 */
export function parseChartSymbol(raw: string): { symbol: string; spread: Spread | null } {
  const input = raw.trim().toUpperCase();
  if (!mayBeExpression(input)) return { symbol: input, spread: null };
  if (input.length > MAX_INPUT_LENGTH) throw new SpreadError(`An expression is at most ${MAX_SPREAD_LENGTH} characters.`);
  const tokens = tokenize(input);
  if (tokens.length === 0) throw new SpreadError("Type a symbol or an expression.");
  const parsed = parseTokens(tokens);
  if (parsed.kind === "symbol") return { symbol: parsed.symbol, spread: null };
  const symbols = symbolsOf(parsed);
  if (symbols.length === 0) throw new SpreadError("An expression names at least one symbol.");
  if (symbols.length > MAX_SPREAD_SYMBOLS) throw new SpreadError(`An expression names at most ${MAX_SPREAD_SYMBOLS} symbols.`);
  const expression = print(parsed);
  // Checked as normalized, so the key it is kept under reads again whatever spacing was typed.
  if (expression.length > MAX_SPREAD_LENGTH) throw new SpreadError(`An expression is at most ${MAX_SPREAD_LENGTH} characters, written as ${expression}.`);
  // The tree is the normalized text's own, so the key alone says how it is worked out.
  const tree = parseTokens(tokenize(expression));
  return { symbol: expression, spread: { expression, symbols, tree } };
}

/** The Spread `raw` is, or null for a plain symbol or text that isn't one (no throw). */
export function spreadOf(raw: string): Spread | null {
  try {
    return parseChartSymbol(raw).spread;
  } catch {
    return null;
  }
}

/**
 * The Spread worked out with each symbol's value from `valueOf`: null when a symbol has none
 * (or one that isn't finite), on a division by zero, or for a result that isn't finite.
 */
export function evaluateSpread(spread: Spread | SpreadNode, valueOf: (symbol: string) => number | null | undefined): number | null {
  const node = "tree" in spread ? spread.tree : spread;
  switch (node.kind) {
    case "number":
      return node.value;
    case "symbol": {
      const v = valueOf(node.symbol);
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    }
    case "binary": {
      const a = evaluateSpread(node.left, valueOf);
      if (a === null) return null;
      const b = evaluateSpread(node.right, valueOf);
      if (b === null) return null;
      if (node.op === "/" && b === 0) return null;
      const v = node.op === "+" ? a + b : node.op === "-" ? a - b : node.op === "*" ? a * b : a / b;
      return Number.isFinite(v) ? v : null;
    }
  }
}

/**
 * A Spread's Price Bars from its symbols' bars at one Bar Interval: one at each bar time every
 * symbol has a bar at, oldest first. Its open, high, low and close are the expression worked out
 * over each symbol's open, high, low and close, then its high is the greatest of those four and
 * its low the least (the high of A - B isn't high(A) - high(B), so the bar is kept well-formed
 * rather than exact). It has no volume (0). A bar time where it can't be worked out (a division
 * by zero) has no bar.
 */
export function spreadBars(spread: Spread, bars: ReadonlyMap<string, readonly Candle[]>): Candle[] {
  const bySymbol = spread.symbols.map((s) => new Map((bars.get(s) ?? []).map((b) => [b.time, b])));
  if (bySymbol.length === 0) return [];
  const out: Candle[] = [];
  for (const time of [...bySymbol[0].keys()].sort((a, b) => a - b)) {
    const at = bySymbol.map((m) => m.get(time));
    if (at.some((b) => b === undefined)) continue;
    const field = (f: "open" | "high" | "low" | "close") =>
      evaluateSpread(spread, (s) => at[spread.symbols.indexOf(s)]![f]);
    const open = field("open");
    const high = field("high");
    const low = field("low");
    const close = field("close");
    if (open === null || high === null || low === null || close === null) continue;
    out.push({ time, open, high: Math.max(open, high, low, close), low: Math.min(open, high, low, close), close, volume: 0 });
  }
  return out;
}

/**
 * A Spread's quote from its symbols' quotes (keyed by symbol): its price is the expression worked
 * out over their prices, and null (no quote) unless every symbol has one; its previous close,
 * open, high and low are worked out the same way where every symbol has one; its change from its
 * previous close; its time the oldest of theirs. Nothing else a ticker's quote has (volume, market
 * cap, bid and ask...) is given.
 */
export function spreadQuote(spread: Spread, quotes: ReadonlyMap<string, Quote>): Quote | null {
  const parts = spread.symbols.map((s) => quotes.get(s));
  if (parts.some((q) => q === undefined)) return null;
  const field = (f: "price" | "previousClose" | "open" | "high" | "low") => evaluateSpread(spread, (s) => quotes.get(s)?.[f]);
  const price = field("price");
  if (price === null) return null;
  const previousClose = field("previousClose");
  const change = previousClose === null ? null : price - previousClose;
  const times = parts.map((q) => q!.time).filter((t): t is number => typeof t === "number");
  const open = field("open");
  const high = field("high");
  const low = field("low");
  const known = [open, high, low, price].filter((v): v is number => v !== null);
  return {
    symbol: spread.expression,
    name: spread.expression,
    price,
    change,
    changePercent: change !== null && previousClose ? (change / Math.abs(previousClose)) * 100 : null,
    open,
    high: high === null ? null : Math.max(...known),
    low: low === null ? null : Math.min(...known),
    previousClose,
    bid: null,
    ask: null,
    volume: null,
    avgVolume: null,
    marketCap: null,
    pe: null,
    eps: null,
    dividendYield: null,
    week52High: null,
    week52Low: null,
    beta: null,
    sharesOutstanding: null,
    currency: null,
    exchange: null,
    marketState: parts.every((q) => q!.marketState === parts[0]!.marketState) ? parts[0]!.marketState : null,
    time: times.length === parts.length ? Math.min(...times) : null,
    source: "spread",
  };
}

/** The 400 a route answers for an expression it can't read. */
export function spreadErrorBody(err: SpreadError): { error: string; code: string } {
  return { error: err.message, code: err.code };
}

/**
 * Whether a value is a Spread's normalized expression (#211), the key its Drawings and Price
 * Alerts are kept under as a symbol's are: an expression as the server writes it, so one sent
 * any other way (spaced differently, lower-case) is refused rather than kept under a key no
 * chart reads.
 */
export function isSpreadExpression(v: unknown): v is string {
  return typeof v === "string" && spreadOf(v)?.expression === v;
}

/**
 * Whether `symbol` is watched at all hours, as `allHours` says of a ticker (crypto). A Spread
 * (#211) is only when every symbol it names is: one with a stock in it keeps the stock's
 * Market Sessions.
 */
export function spreadAllHours(symbol: string, allHours: (ticker: string) => boolean): boolean {
  const spread = spreadOf(symbol);
  return spread ? spread.symbols.every(allHours) : allHours(symbol);
}
