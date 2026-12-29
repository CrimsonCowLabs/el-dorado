// Drawings (#160): marks the User places on a chart at prices and times. Each belongs to the
// User and one symbol, is kept on the server (server/src/drawings.ts, which checks the same
// shape), and shows on every chart of that symbol at any Bar Interval, since its points are
// absolute times (Unix seconds) and prices, never bar indexes or pixels.
//
// A Drawing is one shape for every tool: its tool, its points, its style and whether it is locked
// or hidden, plus the options of the two tools that have their own (a Fib retracement's levels, a
// text's words and size). What a tool draws from its points is drawingGeometry.ts's; selecting,
// moving, restyling, storage and undo work on any Drawing alike.

import type { PriceAlertInput } from "./priceAlerts";

/** The line tools (#160). */
export const LINE_TOOLS = ["trend", "ray", "extended", "hline", "hray", "vline"] as const;
/** The rest of the first set (#161). */
export const OTHER_TOOLS = ["rect", "fib", "channel", "text", "measure"] as const;
/** Every tool, in the Drawings toolbar's order. */
export const DRAWING_TOOLS = [...LINE_TOOLS, ...OTHER_TOOLS] as const;
export type DrawingTool = (typeof DRAWING_TOOLS)[number];

export type DrawingPoint = { time: number; price: number };

export const DRAWING_DASHES = ["solid", "dashed", "dotted"] as const;
export type DrawingDash = (typeof DRAWING_DASHES)[number];
export const DRAWING_WIDTHS = [1, 2, 3, 4] as const;
export type DrawingWidth = (typeof DRAWING_WIDTHS)[number];

export type DrawingStyle = { color: string; width: DrawingWidth; dash: DrawingDash };

/** A Fib retracement's level: its ratio (0 at the second anchor, 1 at the first) and whether it
 * is drawn. */
export type FibLevel = { ratio: number; on: boolean };

/** What only some tools have: a fib's levels, a text's words and size (its colour is the style's). */
export type DrawingOptions = { levels?: FibLevel[]; text?: string; size?: number };

export type Drawing = {
  /** Made by the browser that placed it, so an undo can put a deleted Drawing back as itself. */
  id: string;
  symbol: string;
  tool: DrawingTool;
  points: DrawingPoint[];
  style: DrawingStyle;
  /** A locked Drawing can be selected, restyled and deleted, but not moved. */
  locked: boolean;
  /** A hidden Drawing isn't drawn; the Drawings list shows it again. */
  hidden: boolean;
  /** Only on a fib (its levels) and a text (its words and size). */
  options?: DrawingOptions;
};

export type ToolInfo = {
  label: string;
  /** How many points placing it takes: a click or tap each (a drag places the first two). */
  points: 1 | 2 | 3;
  /** Its keyboard shortcut, as TradingView's. */
  shortcut?: string;
  /** False for a tool drawn with no line, whose width and dash mean nothing (text). */
  lines?: false;
};

export const TOOLS: Record<DrawingTool, ToolInfo> = {
  trend: { label: "Trend line", points: 2, shortcut: "Alt+T" },
  ray: { label: "Ray", points: 2 },
  extended: { label: "Extended line", points: 2 },
  hline: { label: "Horizontal line", points: 1, shortcut: "Alt+H" },
  hray: { label: "Horizontal ray", points: 1 },
  vline: { label: "Vertical line", points: 1 },
  rect: { label: "Rectangle", points: 2 },
  fib: { label: "Fib retracement", points: 2 },
  channel: { label: "Parallel channel", points: 3 },
  text: { label: "Text", points: 1, lines: false },
  measure: { label: "Measure", points: 2 },
};

/** TradingView's Fib retracement levels: the usual seven on, the extensions past 1 off. */
export const DEFAULT_FIB_LEVELS: readonly FibLevel[] = [
  { ratio: 0, on: true },
  { ratio: 0.236, on: true },
  { ratio: 0.382, on: true },
  { ratio: 0.5, on: true },
  { ratio: 0.618, on: true },
  { ratio: 0.786, on: true },
  { ratio: 1, on: true },
  { ratio: 1.618, on: false },
  { ratio: 2.618, on: false },
  { ratio: 3.618, on: false },
  { ratio: 4.236, on: false },
];
/** The most levels a fib has, and how far past its anchors one sits (the server's too). */
export const FIB_MAX_LEVELS = 24;
export const FIB_MAX_RATIO = 100;

/** A text's sizes in pixels, as its menu offers them, within what the server takes. */
export const TEXT_SIZES = [10, 12, 14, 16, 20, 24, 28, 32, 40, 48] as const;
export const TEXT_MIN_SIZE = 8;
export const TEXT_MAX_SIZE = 72;
export const TEXT_MAX_LENGTH = 1000;
export const DEFAULT_TEXT = { text: "Text", size: 16 } as const;

/** The options a tool starts with, or none. */
function defaultOptions(tool: DrawingTool): DrawingOptions | undefined {
  if (tool === "fib") return { levels: DEFAULT_FIB_LEVELS.map((l) => ({ ...l })) };
  if (tool === "text") return { ...DEFAULT_TEXT };
  return undefined;
}

/** The colours a Drawing can be given, from DESIGN.md's palette and the chart's own. */
export const DRAWING_COLORS = ["#4fc3f7", "#ffb020", "#f0706a", "#00c853", "#ba68c8", "#ebe8e0"] as const;

export const DEFAULT_STYLE: DrawingStyle = { color: DRAWING_COLORS[0], width: 2, dash: "solid" };

const COLOR_RE = /^#[0-9a-f]{6}$/i;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function newDrawingId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A fresh Drawing of the tool, placed at its points. */
export function newDrawing(symbol: string, tool: DrawingTool, points: DrawingPoint[], style: DrawingStyle = DEFAULT_STYLE): Drawing {
  const drawing: Drawing = { id: newDrawingId(), symbol, tool, points: points.slice(0, TOOLS[tool].points), style: { ...style }, locked: false, hidden: false };
  const options = defaultOptions(tool);
  if (options) drawing.options = options;
  return drawing;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const isLevel = (l: unknown): l is FibLevel =>
  isObject(l) && isFiniteNumber(l.ratio) && Math.abs(l.ratio) <= FIB_MAX_RATIO && typeof l.on === "boolean";

/** A fib's or a text's options as read, the tool's defaults where they aren't usable; none on
 * another tool. The server (server/src/drawings.ts) checks the same. */
function readOptions(tool: DrawingTool, value: unknown): DrawingOptions | undefined {
  const options = isObject(value) ? value : {};
  if (tool === "fib") {
    const { levels } = options;
    const ok = Array.isArray(levels) && levels.length > 0 && levels.length <= FIB_MAX_LEVELS && levels.every(isLevel);
    return ok ? { levels: levels.map((l: FibLevel) => ({ ratio: l.ratio, on: l.on })) } : defaultOptions(tool);
  }
  if (tool === "text") {
    const { text, size } = options;
    const ok =
      typeof text === "string" && text.trim() !== "" && text.length <= TEXT_MAX_LENGTH && Number.isInteger(size) && (size as number) >= TEXT_MIN_SIZE && (size as number) <= TEXT_MAX_SIZE;
    return ok ? { text, size: size as number } : defaultOptions(tool);
  }
  return undefined;
}

/** A Drawing read from the server, or null when it isn't one this browser can draw (another
 * version's tool, say), which is then left out rather than shown wrong. */
export function readDrawing(value: unknown): Drawing | null {
  if (!isObject(value)) return null;
  const { id, symbol, tool, points, style, locked, hidden } = value;
  if (typeof id !== "string" || !ID_RE.test(id) || typeof symbol !== "string" || symbol === "") return null;
  if (typeof tool !== "string" || !(DRAWING_TOOLS as readonly string[]).includes(tool)) return null;
  const info = TOOLS[tool as DrawingTool];
  if (!Array.isArray(points) || points.length !== info.points) return null;
  if (!points.every((p) => isObject(p) && isFiniteNumber(p.time) && isFiniteNumber(p.price))) return null;
  if (!isObject(style)) return null;
  const color = typeof style.color === "string" && COLOR_RE.test(style.color) ? style.color : DEFAULT_STYLE.color;
  const width = (DRAWING_WIDTHS as readonly unknown[]).includes(style.width) ? (style.width as DrawingWidth) : DEFAULT_STYLE.width;
  const dash = (DRAWING_DASHES as readonly unknown[]).includes(style.dash) ? (style.dash as DrawingDash) : DEFAULT_STYLE.dash;
  const drawing: Drawing = {
    id,
    symbol,
    tool: tool as DrawingTool,
    points: (points as DrawingPoint[]).map((p) => ({ time: p.time, price: p.price })),
    style: { color, width, dash },
    locked: locked === true,
    hidden: hidden === true,
  };
  const options = readOptions(tool as DrawingTool, value.options);
  if (options) drawing.options = options;
  return drawing;
}

// ---- undo and redo ----

/** One edit: the Drawing before it and after it, null where there was none (placed) or is none
 * any more (deleted). Undoing puts `before` back; redoing puts `after`.
 *
 * Deleting a Drawing with Price Alerts on it (#166) deletes them too, and `alerts` keeps what they
 * were, so undoing the delete makes them again on the Drawing put back; or, with `keepAlerts`, it
 * keeps them as alerts on the price, which undoing leaves as they are. Redoing does as the delete did. */
export type DrawingEdit = {
  before: Drawing | null;
  after: Drawing | null;
  alerts?: PriceAlertInput[];
  keepAlerts?: boolean;
};

export type DrawingHistory = { past: DrawingEdit[]; future: DrawingEdit[] };

export const EMPTY_HISTORY: DrawingHistory = { past: [], future: [] };

/** How many edits a symbol's undo goes back. */
export const HISTORY_LIMIT = 100;

/** The history after an edit: it can be undone, and what had been undone can't be redone. */
export function recordEdit(history: DrawingHistory, edit: DrawingEdit): DrawingHistory {
  if (sameDrawing(edit.before, edit.after)) return history;
  return { past: [...history.past, edit].slice(-HISTORY_LIMIT), future: [] };
}

/** The edit undoing goes back over, and the history after it; null with nothing to undo. */
export function undoEdit(history: DrawingHistory): { edit: DrawingEdit; history: DrawingHistory } | null {
  const edit = history.past.at(-1);
  if (!edit) return null;
  return { edit, history: { past: history.past.slice(0, -1), future: [...history.future, edit] } };
}

/** The edit redoing makes again, and the history after it; null with nothing to redo. */
export function redoEdit(history: DrawingHistory): { edit: DrawingEdit; history: DrawingHistory } | null {
  const edit = history.future.at(-1);
  if (!edit) return null;
  return { edit, history: { past: [...history.past, edit], future: history.future.slice(0, -1) } };
}

function sameDrawing(a: Drawing | null, b: Drawing | null): boolean {
  if (a === null || b === null) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}
