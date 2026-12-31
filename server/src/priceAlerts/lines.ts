// Price Alerts on line Drawings (#166): what a line Drawing's level is at an instant, so an alert
// on it is checked against the line where it is now. The checks read the Drawing as it is kept
// (drawings.ts) at every check, so moving it moves what is checked.
//
// A Drawing's points are times (Unix seconds) and prices. A line's price at a time is the straight
// line through its points, carried past them: a trend line and an extended line both ways (the
// chart draws a trend line between its points, but its alert follows the line on, as TradingView's
// does), a ray only on from its first point through its second. A horizontal line is its price at
// every time, a horizontal ray from its point on. Other tools have no one price at a time.
import type { Drawing } from "../drawings.js";
import { isSpreadExpression } from "../spreads.js";

/** The tools an alert can be on: each has one price at each time it reaches. */
export const ALERT_LINE_TOOLS = ["trend", "ray", "extended", "hline", "hray"] as const;
export type AlertLineTool = (typeof ALERT_LINE_TOOLS)[number];

const NAMES: Record<AlertLineTool, string> = {
  trend: "trend line",
  ray: "ray",
  extended: "extended line",
  hline: "horizontal line",
  hray: "horizontal ray",
};

/** Whether a Drawing of this tool can carry an alert. */
export const canCarryAlert = (tool: string): tool is AlertLineTool => (ALERT_LINE_TOOLS as readonly string[]).includes(tool);

/** The tool's name in an alert's message: "trend line". */
export const lineName = (tool: AlertLineTool): string => NAMES[tool];

/** The Drawing an alert on `symbol` is on, when it is a line on that symbol, else null: what
 * the checks read, and what an alert may be made on. */
export function alertLineOf(drawing: Drawing | null, symbol: string): (Drawing & { tool: AlertLineTool }) | null {
  if (!drawing || drawing.symbol !== symbol || !canCarryAlert(drawing.tool)) return null;
  return drawing as Drawing & { tool: AlertLineTool };
}

/**
 * The line's price at `atMs` (epoch ms), or null where it has none: before a ray or horizontal ray
 * starts, on a sloped line whose two points share a time, or on a tool that carries no alert.
 */
export function lineLevelAt(drawing: Pick<Drawing, "tool" | "points">, atMs: number): number | null {
  const t = atMs / 1000;
  const [a, b] = drawing.points;
  if (!a) return null;
  switch (drawing.tool) {
    case "hline":
      return a.price;
    case "hray":
      return t >= a.time ? a.price : null;
    case "trend":
    case "extended":
    case "ray": {
      if (!b || b.time === a.time) return null;
      // A ray runs from its first point the way its second lies, and no other way.
      if (drawing.tool === "ray" && (t - a.time) * (b.time - a.time) < 0) return null;
      return a.price + ((b.price - a.price) * (t - a.time)) / (b.time - a.time);
    }
    default:
      return null;
  }
}

/** Where the Drawing is, as a key: it changes when the Drawing is moved, never when it is
 * restyled, locked or hidden, so an alert starts watching afresh only on a move. */
export function lineKey(drawing: Pick<Drawing, "tool" | "points">): string {
  return `${drawing.tool}:${drawing.points.map((p) => `${p.time}@${p.price}`).join(",")}`;
}

/** A price as the chart picks one: cents from a dollar up, four significant figures below. */
function rounded(price: number): number {
  return Math.abs(price) >= 1 ? Math.round(price * 100) / 100 : Number(price.toPrecision(4));
}

/**
 * The price an alert on the line keeps as its own (`price`): the line's level at `at` (epoch ms),
 * rounded as the chart rounds a price, or where the line has none there (a ray not yet started)
 * or none above 0, its highest point's. Null when even that isn't above 0. On a Spread (#211),
 * whose value may be 0 or less, any level is one: the line's at `at`, else its highest point's.
 */
export function lineAlertPrice(drawing: Pick<Drawing, "tool" | "points"> & Partial<Pick<Drawing, "symbol">>, atMs: number): number | null {
  const signed = isSpreadExpression(drawing.symbol);
  const level = lineLevelAt(drawing, atMs);
  const price = level !== null && (signed || level > 0) ? level : Math.max(...drawing.points.map((p) => p.price));
  if (!Number.isFinite(price) || (!signed && price <= 0)) return null;
  const kept = rounded(price);
  return signed || kept > 0 ? kept : null;
}
