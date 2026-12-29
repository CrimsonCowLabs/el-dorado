// Drawings (#160): marks the User places on a chart at prices and times. Each belongs to the
// User and one symbol, is kept on the server (server/src/drawings.ts, which checks the same
// shape), and shows on every chart of that symbol at any Bar Interval, since its points are
// absolute times (Unix seconds) and prices, never bar indexes or pixels.
//
// A Drawing is one shape for every tool: its tool, its points, its style and whether it is locked
// or hidden. What a tool draws from its points is drawingGeometry.ts's; selecting, moving,
// restyling, storage and undo work on any Drawing alike, so the tools of #161 add a TOOLS entry
// and a shape, not another framework.

export const LINE_TOOLS = ["trend", "ray", "extended", "hline", "hray", "vline"] as const;
export type DrawingTool = (typeof LINE_TOOLS)[number];

export type DrawingPoint = { time: number; price: number };

export const DRAWING_DASHES = ["solid", "dashed", "dotted"] as const;
export type DrawingDash = (typeof DRAWING_DASHES)[number];
export const DRAWING_WIDTHS = [1, 2, 3, 4] as const;
export type DrawingWidth = (typeof DRAWING_WIDTHS)[number];

export type DrawingStyle = { color: string; width: DrawingWidth; dash: DrawingDash };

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
};

export type ToolInfo = {
  label: string;
  /** How many points placing it takes: two clicks (or a drag), or one. */
  points: 1 | 2;
  /** Its keyboard shortcut, as TradingView's. */
  shortcut?: string;
};

export const TOOLS: Record<DrawingTool, ToolInfo> = {
  trend: { label: "Trend line", points: 2, shortcut: "Alt+T" },
  ray: { label: "Ray", points: 2 },
  extended: { label: "Extended line", points: 2 },
  hline: { label: "Horizontal line", points: 1, shortcut: "Alt+H" },
  hray: { label: "Horizontal ray", points: 1 },
  vline: { label: "Vertical line", points: 1 },
};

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
  return { id: newDrawingId(), symbol, tool, points: points.slice(0, TOOLS[tool].points), style: { ...style }, locked: false, hidden: false };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A Drawing read from the server, or null when it isn't one this browser can draw (another
 * version's tool, say), which is then left out rather than shown wrong. */
export function readDrawing(value: unknown): Drawing | null {
  if (!isObject(value)) return null;
  const { id, symbol, tool, points, style, locked, hidden } = value;
  if (typeof id !== "string" || !ID_RE.test(id) || typeof symbol !== "string" || symbol === "") return null;
  if (typeof tool !== "string" || !(LINE_TOOLS as readonly string[]).includes(tool)) return null;
  const info = TOOLS[tool as DrawingTool];
  if (!Array.isArray(points) || points.length !== info.points) return null;
  if (!points.every((p) => isObject(p) && isFiniteNumber(p.time) && isFiniteNumber(p.price))) return null;
  if (!isObject(style)) return null;
  const color = typeof style.color === "string" && COLOR_RE.test(style.color) ? style.color : DEFAULT_STYLE.color;
  const width = (DRAWING_WIDTHS as readonly unknown[]).includes(style.width) ? (style.width as DrawingWidth) : DEFAULT_STYLE.width;
  const dash = (DRAWING_DASHES as readonly unknown[]).includes(style.dash) ? (style.dash as DrawingDash) : DEFAULT_STYLE.dash;
  return {
    id,
    symbol,
    tool: tool as DrawingTool,
    points: (points as DrawingPoint[]).map((p) => ({ time: p.time, price: p.price })),
    style: { color, width, dash },
    locked: locked === true,
    hidden: hidden === true,
  };
}

// ---- undo and redo ----

/** One edit: the Drawing before it and after it, null where there was none (placed) or is none
 * any more (deleted). Undoing puts `before` back; redoing puts `after`. */
export type DrawingEdit = { before: Drawing | null; after: Drawing | null };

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
