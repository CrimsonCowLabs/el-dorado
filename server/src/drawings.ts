// Drawings (#160): the marks a User places on a chart at prices and times, such as a trend line
// or a horizontal line. Each belongs to that User and one symbol and is kept here, in terminal.db
// beside their Workspace, so it shows on every chart of the symbol, on every device they sign in
// to, and on no other User's. Its points are times and prices, never bars, so it stays put when
// the Bar Interval changes.
//
// The web app makes a Drawing's id, so undoing a delete puts the same Drawing back. The server
// checks the shape every tool shares (web/lib/drawings.ts, which checks it too), the number of
// points each tool takes and the options of the tools that have them (a Fib retracement's levels,
// a text's words and size): Price Alerts on line Drawings (#166) read them here at every check,
// with no browser open.
import type Database from "better-sqlite3";
import { isSpreadExpression } from "./spreads.js";
import { USER_ID_COLUMN_DDL } from "./users.js";

/** Every tool and how many points it takes: the line tools (#160), then the rest (#161). */
export const DRAWING_TOOL_POINTS: Record<string, number> = {
  trend: 2,
  ray: 2,
  extended: 2,
  hline: 1,
  hray: 1,
  vline: 1,
  rect: 2,
  fib: 2,
  channel: 3,
  text: 1,
  measure: 2,
};

/** The most levels a Fib retracement has, and how far past its anchors one may sit. */
export const FIB_MAX_LEVELS = 24;
export const FIB_MAX_RATIO = 100;
/** A text's longest words, and its sizes in pixels. */
export const TEXT_MAX_LENGTH = 1000;
export const TEXT_MIN_SIZE = 8;
export const TEXT_MAX_SIZE = 72;

export const DRAWING_DASHES = ["solid", "dashed", "dotted"] as const;
export const DRAWING_WIDTHS = [1, 2, 3, 4] as const;

/** The most Drawings a User keeps on one symbol. */
export const DRAWINGS_PER_SYMBOL = 500;

export interface DrawingPoint {
  time: number;
  price: number;
}

export interface FibLevel {
  ratio: number;
  on: boolean;
}

/** What only some tools have: a Fib retracement's levels, a text's words and size. */
export interface DrawingOptions {
  levels?: FibLevel[];
  text?: string;
  size?: number;
}

export interface Drawing {
  id: string;
  symbol: string;
  tool: string;
  points: DrawingPoint[];
  style: { color: string; width: number; dash: string };
  locked: boolean;
  hidden: boolean;
  /** Only on a fib (its levels) and a text (its words and size). */
  options?: DrawingOptions;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether a value is a Drawing's id, as an alert on one names it (#166). */
export const isDrawingId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
// The web app's symbols (web/lib/symbol.ts): AAPL, BRK-B, ^GSPC, EURUSD=X, M&M.NS.
const SYMBOL_RE = /^(?=.*[A-Z0-9])[A-Z0-9.\-^=&]{1,20}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Whether a value is a symbol a Drawing can be kept on: a ticker, or a Spread's normalized
 * expression (#211, `AAPL / SPY`), so it shows on every chart of that expression. An expression
 * not as the server normalizes it is refused, never kept under a key no chart reads. */
export const isDrawingSymbol = (v: unknown): v is string => (typeof v === "string" && SYMBOL_RE.test(v)) || isSpreadExpression(v);

/** Why a value isn't a Drawing, or null when it is one. */
export function drawingProblem(value: unknown): string | null {
  if (!isObject(value)) return "A Drawing is an object.";
  const { id, symbol, tool, points, style, locked, hidden } = value;
  if (typeof id !== "string" || !ID_RE.test(id)) return "A Drawing's id is 1 to 64 letters, digits, - or _.";
  if (!isDrawingSymbol(symbol)) return "A Drawing's symbol is an upper-case symbol, or a Spread's expression as the server normalizes it (AAPL / SPY).";
  if (typeof tool !== "string" || !Object.hasOwn(DRAWING_TOOL_POINTS, tool)) {
    return `A Drawing's tool is one of ${Object.keys(DRAWING_TOOL_POINTS).join(", ")}.`;
  }
  const count = DRAWING_TOOL_POINTS[tool];
  if (!Array.isArray(points) || points.length !== count) return `A ${tool} Drawing has ${count} point${count === 1 ? "" : "s"}.`;
  if (!points.every((p) => isObject(p) && isFiniteNumber(p.time) && isFiniteNumber(p.price))) {
    return "A Drawing's point has a time and a price.";
  }
  if (!isObject(style)) return "A Drawing has a style.";
  if (typeof style.color !== "string" || !COLOR_RE.test(style.color)) return "A Drawing's colour is #rrggbb.";
  if (!(DRAWING_WIDTHS as readonly unknown[]).includes(style.width)) return "A Drawing's width is 1, 2, 3 or 4.";
  if (!(DRAWING_DASHES as readonly unknown[]).includes(style.dash)) return "A Drawing's dash is solid, dashed or dotted.";
  if (typeof locked !== "boolean" || typeof hidden !== "boolean") return "A Drawing's locked and hidden are true or false.";
  return optionsProblem(tool, value.options);
}

/** Why a fib's or a text's options aren't theirs; other tools' are dropped, so never wrong. */
function optionsProblem(tool: string, options: unknown): string | null {
  if (tool === "fib") {
    const levels = isObject(options) ? options.levels : undefined;
    if (!Array.isArray(levels) || levels.length === 0 || levels.length > FIB_MAX_LEVELS) {
      return `A Fib retracement has 1 to ${FIB_MAX_LEVELS} levels.`;
    }
    const ok = (l: unknown) => isObject(l) && isFiniteNumber(l.ratio) && Math.abs(l.ratio) <= FIB_MAX_RATIO && typeof l.on === "boolean";
    if (!levels.every(ok)) return `A Fib level has a ratio from -${FIB_MAX_RATIO} to ${FIB_MAX_RATIO} and is on or off.`;
  }
  if (tool === "text") {
    if (!isObject(options)) return "A text Drawing has its words and size.";
    const { text, size } = options;
    if (typeof text !== "string" || text.trim() === "" || text.length > TEXT_MAX_LENGTH) {
      return `A text Drawing's words are 1 to ${TEXT_MAX_LENGTH} characters.`;
    }
    if (!Number.isInteger(size) || (size as number) < TEXT_MIN_SIZE || (size as number) > TEXT_MAX_SIZE) {
      return `A text Drawing's size is ${TEXT_MIN_SIZE} to ${TEXT_MAX_SIZE} pixels.`;
    }
  }
  return null;
}

/** Only a Drawing's own fields, so nothing else sent along is stored. */
function drawingOf(value: Drawing): Drawing {
  const { id, symbol, tool, points, style, locked, hidden, options } = value;
  const kept: Drawing = {
    id,
    symbol,
    tool,
    points: points.map(({ time, price }) => ({ time, price })),
    style: { color: style.color, width: style.width, dash: style.dash },
    locked,
    hidden,
  };
  if (tool === "fib") kept.options = { levels: options!.levels!.map(({ ratio, on }) => ({ ratio, on })) };
  if (tool === "text") kept.options = { text: options!.text, size: options!.size };
  return kept;
}

export interface DrawingStore {
  /** The User's Drawings on a symbol, oldest first, the order they are drawn in. */
  list(userId: number, symbol: string): Drawing[];
  /** One of the User's Drawings, or null when they have none by that id. */
  get(userId: number, id: string): Drawing | null;
  /** Places or replaces one of the User's Drawings. False when the symbol already has
   * DRAWINGS_PER_SYMBOL of them and this one isn't among them. */
  put(userId: number, drawing: Drawing): boolean;
  /** Deletes one of the User's Drawings; false when they have none by that id. */
  remove(userId: number, id: string): boolean;
}

const DRAWINGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS drawings (
  ${USER_ID_COLUMN_DDL},
  id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS drawings_by_symbol ON drawings (user_id, symbol);
`;

/** Opens the Drawings kept in `db`, making their table on first use. */
export function openDrawingStore(db: Database.Database, now: () => number = Date.now): DrawingStore {
  db.exec(DRAWINGS_TABLE_SQL);
  // Upserting keeps a row's rowid, so a moved or restyled Drawing keeps its place in the order.
  const select = db.prepare("SELECT data FROM drawings WHERE user_id = ? AND symbol = ? ORDER BY rowid");
  const getOne = db.prepare("SELECT data FROM drawings WHERE user_id = ? AND id = ?");
  const storedSymbol = db.prepare("SELECT symbol FROM drawings WHERE user_id = ? AND id = ?");
  const count = db.prepare("SELECT COUNT(*) AS n FROM drawings WHERE user_id = ? AND symbol = ?");
  const upsert = db.prepare(
    `INSERT INTO drawings (user_id, id, symbol, data, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, id) DO UPDATE SET symbol = excluded.symbol, data = excluded.data, updated_at = excluded.updated_at`
  );
  const del = db.prepare("DELETE FROM drawings WHERE user_id = ? AND id = ?");

  return {
    list(userId, symbol) {
      return (select.all(userId, symbol) as { data: string }[]).map((row) => JSON.parse(row.data) as Drawing);
    },
    get(userId, id) {
      const row = getOne.get(userId, id) as { data: string } | undefined;
      return row ? (JSON.parse(row.data) as Drawing) : null;
    },
    put: db.transaction((userId: number, drawing: Drawing) => {
      const kept = drawingOf(drawing);
      // A Drawing already on this symbol only changes; a new one, or one moved here from another
      // symbol, counts against the symbol's allowance.
      const was = storedSymbol.get(userId, kept.id) as { symbol: string } | undefined;
      if (was?.symbol !== kept.symbol && (count.get(userId, kept.symbol) as { n: number }).n >= DRAWINGS_PER_SYMBOL) return false;
      upsert.run(userId, kept.id, kept.symbol, JSON.stringify(kept), new Date(now()).toISOString());
      return true;
    }),
    remove(userId, id) {
      return del.run(userId, id).changes > 0;
    },
  };
}
