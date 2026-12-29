// Where a Drawing (#160) goes on a chart, and what a pointer over the chart is touching.
//
// A Drawing's points are times and prices. The chart places bars by their logical index (bar 0,
// 1, 2 … of what is drawn), so a time is turned into a fractional index between the bars either
// side of it, and beyond the first or last bar at the bars' usual spacing. The same time thus
// falls in the same place among any Bar Interval's bars, which is what keeps a Drawing put when
// the interval changes. Everything here is pure; the chart's own scales are passed in.
import type { Candle } from "./api";
import type { Drawing, DrawingPoint } from "./drawings";

export type ScreenPoint = { x: number; y: number };

/** The bars' times as a scale of fractional logical indexes, both ways. */
export type TimeIndex = {
  toLogical(time: number): number | null;
  toTime(logical: number): number | null;
};

export function timeIndex(times: readonly number[]): TimeIndex {
  const n = times.length;
  if (n === 0) return { toLogical: () => null, toTime: () => null };
  const spacing = typicalSpacing(times);
  const first = times[0];
  const last = times[n - 1];
  return {
    toLogical(time) {
      if (time <= first) return (time - first) / spacing;
      if (time >= last) return n - 1 + (time - last) / spacing;
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= time) lo = mid;
        else hi = mid;
      }
      return lo + (time - times[lo]) / (times[hi] - times[lo]);
    },
    toTime(logical) {
      if (logical <= 0) return first + logical * spacing;
      if (logical >= n - 1) return last + (logical - (n - 1)) * spacing;
      const i = Math.floor(logical);
      return times[i] + (logical - i) * (times[i + 1] - times[i]);
    },
  };
}

/** The bars' usual spacing in seconds: the median gap, so a weekend or a night doesn't count. */
function typicalSpacing(times: readonly number[]): number {
  if (times.length < 2) return 60;
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  gaps.sort((a, b) => a - b);
  return gaps[gaps.length >> 1] || 60;
}

/** The chart's scales for the price pane: a logical index's x, and a price's y, both ways. */
export type ChartScales = {
  xOf(logical: number): number | null;
  logicalOf(x: number): number | null;
  yOf(price: number): number | null;
  priceOf(y: number): number | null;
};

/** Turns a Drawing's points into the screen and back, over one chart's bars and scales. */
export type Projection = {
  toScreen(p: DrawingPoint): ScreenPoint | null;
  fromScreen(s: ScreenPoint): DrawingPoint | null;
};

export function projection(index: TimeIndex, scales: ChartScales): Projection {
  return {
    toScreen(p) {
      const l = index.toLogical(p.time);
      const x = l === null ? null : scales.xOf(l);
      const y = scales.yOf(p.price);
      return x === null || y === null ? null : { x, y };
    },
    fromScreen(s) {
      const l = scales.logicalOf(s.x);
      const time = l === null ? null : index.toTime(l);
      const price = scales.priceOf(s.y);
      return time === null || price === null ? null : { time, price };
    },
  };
}

/** What a tool draws, in screen coordinates. Lines only for now; #161 adds its own kinds. */
export type Shape = { kind: "line"; a: ScreenPoint; b: ScreenPoint };

export type PaneSize = { width: number; height: number };

/** How far past the pane a ray or extended line is carried, so it runs off every edge. */
function farEnd(from: ScreenPoint, through: ScreenPoint, size: PaneSize): ScreenPoint {
  const dx = through.x - from.x;
  const dy = through.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return through;
  const reach = (size.width + size.height) * 2 + Math.hypot(from.x, from.y);
  return { x: from.x + (dx / len) * reach, y: from.y + (dy / len) * reach };
}

/** The shapes a Drawing makes from its points on screen (in its tool's order). */
export function drawingShapes(drawing: Drawing, screen: ScreenPoint[], size: PaneSize): Shape[] {
  const [a, b] = screen;
  if (!a) return [];
  switch (drawing.tool) {
    case "trend":
      return b ? [{ kind: "line", a, b }] : [];
    case "ray":
      return b ? [{ kind: "line", a, b: farEnd(a, b, size) }] : [];
    case "extended":
      return b ? [{ kind: "line", a: farEnd(b, a, size), b: farEnd(a, b, size) }] : [];
    case "hline":
      return [{ kind: "line", a: { x: 0, y: a.y }, b: { x: size.width, y: a.y } }];
    case "hray":
      return [{ kind: "line", a, b: { x: Math.max(size.width, a.x), y: a.y } }];
    case "vline":
      return [{ kind: "line", a: { x: a.x, y: 0 }, b: { x: a.x, y: size.height } }];
  }
}

/** A Drawing's points on screen, or null when one can't be placed (no bars yet). */
export function screenPoints(drawing: Drawing, proj: Projection): ScreenPoint[] | null {
  const out: ScreenPoint[] = [];
  for (const p of drawing.points) {
    const s = proj.toScreen(p);
    if (!s) return null;
    out.push(s);
  }
  return out;
}

/** Where a Drawing is on screen: its points (its handles) and the shapes it draws. */
export type Placed = { points: ScreenPoint[]; shapes: Shape[] };

/** Every Drawing that can be placed on screen, by id. One isn't while the chart has no bars. */
export function placeDrawings(drawings: readonly Drawing[], proj: Projection, size: PaneSize): Map<string, Placed> {
  const placed = new Map<string, Placed>();
  for (const d of drawings) {
    const points = screenPoints(d, proj);
    if (points) placed.set(d.id, { points, shapes: drawingShapes(d, points, size) });
  }
  return placed;
}

function distanceToSegment(p: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** What a pointer is on: a Drawing's handle (one of its points) or its body. */
export type Hit = { id: string; handle: number | null };

/** How near a pointer must be, in pixels: wider for a finger than a mouse. */
export const HIT_TOLERANCE = { mouse: 6, touch: 14 };

/**
 * The Drawing under the pointer, topmost (latest) first, with a handle before a body. Hidden
 * Drawings are never hit. `screen` gives each Drawing's points and shapes as drawn.
 */
export function hitTest(
  drawings: readonly Drawing[],
  placed: ReadonlyMap<string, Placed>,
  at: ScreenPoint,
  tolerance: number
): Hit | null {
  for (let i = drawings.length - 1; i >= 0; i--) {
    const d = drawings[i];
    if (d.hidden) continue;
    const on = placed.get(d.id);
    if (!on) continue;
    const handle = on.points.findIndex((p) => Math.hypot(p.x - at.x, p.y - at.y) <= tolerance);
    if (handle >= 0) return { id: d.id, handle };
    if (on.shapes.some((s) => distanceToSegment(at, s.a, s.b) <= tolerance)) return { id: d.id, handle: null };
  }
  return null;
}

/**
 * Magnet mode: a point moved onto the nearest bar's open, high, low or close, whichever price is
 * nearest, at that bar's time. A point off the bars (before the first or after the last) is left.
 */
export function magnetSnap(point: DrawingPoint, bars: readonly Candle[], index: TimeIndex): DrawingPoint {
  const l = index.toLogical(point.time);
  if (l === null || l < -0.5 || l > bars.length - 0.5) return point;
  const bar = bars[Math.min(bars.length - 1, Math.max(0, Math.round(l)))];
  const prices = [bar.open, bar.high, bar.low, bar.close];
  let price = prices[0];
  for (const p of prices) if (Math.abs(p - point.price) < Math.abs(price - point.price)) price = p;
  return { time: bar.time, price };
}

/**
 * A Drawing moved whole: every point by the same number of bars and the same price, as the
 * pointer moved from `from` to `to`. Counting bars rather than seconds keeps its shape on screen
 * across a night or a weekend.
 */
export function moveDrawing(drawing: Drawing, from: DrawingPoint, to: DrawingPoint, index: TimeIndex): Drawing {
  const l0 = index.toLogical(from.time);
  const l1 = index.toLogical(to.time);
  const dl = l0 === null || l1 === null ? 0 : l1 - l0;
  const dp = to.price - from.price;
  const points = drawing.points.map((p) => {
    const l = index.toLogical(p.time);
    const time = l === null ? p.time : (index.toTime(l + dl) ?? p.time);
    return { time, price: p.price + dp };
  });
  return { ...drawing, points };
}

/** A Drawing with one of its points moved to `to`. A horizontal line's handle moves only its
 * price and a vertical line's only its time, as they are drawn. */
export function moveHandle(drawing: Drawing, handle: number, to: DrawingPoint): Drawing {
  const points = drawing.points.map((p, i) => {
    if (i !== handle) return p;
    if (drawing.tool === "hline") return { time: p.time, price: to.price };
    if (drawing.tool === "vline") return { time: to.time, price: p.price };
    return to;
  });
  return { ...drawing, points };
}
