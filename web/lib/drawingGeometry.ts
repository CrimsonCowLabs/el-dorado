// Where a Drawing (#160, #161) goes on a chart, and what a pointer over the chart is touching.
//
// A Drawing's points are times and prices. The chart places bars by their logical index (bar 0,
// 1, 2 … of what is drawn), so a time is turned into a fractional index between the bars either
// side of it, and beyond the first or last bar at the bars' usual spacing. The same time thus
// falls in the same place among any Bar Interval's bars, which is what keeps a Drawing put when
// the interval changes. Everything here is pure; the chart's own scales are passed in.
import { fmt, type Candle } from "./api";
import { DEFAULT_FIB_LEVELS, DEFAULT_TEXT, type Drawing, type DrawingDash, type DrawingPoint } from "./drawings";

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
  /** The bars' times it places by. */
  index: TimeIndex;
};

export function projection(index: TimeIndex, scales: ChartScales): Projection {
  return {
    index,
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

/** What a tool draws, in screen coordinates: a line (in the Drawing's dash unless it has its
 * own), a filled area, or a label (its lines of words from `at` down, at `size` pixels, `at`
 * being its left, middle or right as it is aligned; a boxed one is drawn on a box). */
export type Shape =
  | { kind: "line"; a: ScreenPoint; b: ScreenPoint; dash?: DrawingDash }
  | { kind: "area"; points: ScreenPoint[] }
  | { kind: "label"; at: ScreenPoint; lines: string[]; size: number; align: "left" | "center" | "right"; box: boolean };

export type LabelShape = Extract<Shape, { kind: "label" }>;

/** A label's line height and box padding, for its size. */
export const LABEL_LINE = 1.25;
export const LABEL_PAD = 4;
/** About how wide a character of the chart's font is, for its size: what hit-testing a label
 * goes by, since measuring words needs a canvas. */
const CHAR_WIDTH = 0.6;

/** The box a label covers. */
export function labelBox(label: LabelShape): { x: number; y: number; w: number; h: number } {
  const pad = label.box ? LABEL_PAD : 0;
  const w = Math.max(1, ...label.lines.map((l) => l.length)) * label.size * CHAR_WIDTH + pad * 2;
  const h = label.lines.length * label.size * LABEL_LINE + pad * 2;
  const x = label.align === "left" ? label.at.x : label.align === "right" ? label.at.x - w : label.at.x - w / 2;
  return { x, y: label.at.y, w, h };
}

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

// ---- #161's tools ----

/** A Fib retracement's levels and their prices: 1 at its first anchor, 0 at its second, each
 * other at its ratio along the way (or past an anchor). Off levels are included, marked off. */
export function fibLevelPrices(drawing: Drawing): { ratio: number; on: boolean; price: number }[] {
  const [a, b] = drawing.points;
  const levels = drawing.options?.levels ?? DEFAULT_FIB_LEVELS;
  return levels.map(({ ratio, on }) => ({ ratio, on, price: b.price + (a.price - b.price) * ratio }));
}

/** What a measure spans, from its first point to its second: the change in price, the percent
 * change (null from a price of 0), the bars as the chart draws them, and the seconds. */
export function measureOf(drawing: Drawing, index: TimeIndex): { change: number; percent: number | null; bars: number; seconds: number } {
  const [a, b] = drawing.points;
  const change = b.price - a.price;
  const la = index.toLogical(a.time);
  const lb = index.toLogical(b.time);
  return {
    change,
    percent: a.price === 0 ? null : (change / Math.abs(a.price)) * 100,
    bars: la === null || lb === null ? 0 : Math.round(lb - la),
    seconds: b.time - a.time,
  };
}

/** A time span in days, hours and minutes, as "1d 2h", "5h 30m" or "45m". */
export function formatSpan(seconds: number): string {
  const sign = seconds < 0 ? "-" : "";
  const total = Math.round(Math.abs(seconds) / 60);
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  const parts = d > 0 ? [`${d}d`, h ? `${h}h` : ""] : h > 0 ? [`${h}h`, m ? `${m}m` : ""] : [`${m}m`];
  return sign + parts.filter(Boolean).join(" ");
}

const signed = (n: number, text: string) => (n > 0 ? `+${text}` : text);

/** A parallel channel's parallel's ends on screen. It is as far in price off the line as the
 * third point is, as moveHandle keeps it, so on a logarithmic price scale too; without the
 * chart's projection, as far in pixels. */
function channelParallel(drawing: Drawing, a: ScreenPoint, b: ScreenPoint, c: ScreenPoint, proj?: Projection): [ScreenPoint, ScreenPoint] {
  const [pa, pb, pc] = drawing.points;
  if (proj) {
    const offset = pc.price - priceOnLine(pa, pb, pc.time, proj.index);
    const a2 = proj.toScreen({ time: pa.time, price: pa.price + offset });
    const b2 = proj.toScreen({ time: pb.time, price: pb.price + offset });
    if (a2 && b2) return [{ x: a.x, y: a2.y }, { x: b.x, y: b2.y }];
  }
  const dy = c.y - (b.x === a.x ? a.y : a.y + ((b.y - a.y) * (c.x - a.x)) / (b.x - a.x));
  return [shifted(a, dy), shifted(b, dy)];
}

const shifted = (p: ScreenPoint, dy: number): ScreenPoint => ({ x: p.x, y: p.y + dy });

function boxOf(a: ScreenPoint, b: ScreenPoint): ScreenPoint[] {
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
}

function edges(points: ScreenPoint[]): Shape[] {
  return points.map((p, i) => ({ kind: "line", a: p, b: points[(i + 1) % points.length] }));
}

/** The size of a Fib's level labels and a measure's numbers. */
const SMALL_LABEL = 11;

function fibShapes(drawing: Drawing, a: ScreenPoint, b: ScreenPoint, proj?: Projection): Shape[] {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const shapes: Shape[] = [];
  for (const level of fibLevelPrices(drawing)) {
    if (!level.on) continue;
    // A price scale may be logarithmic, so a level's height is the chart's, not a/b's share.
    const y = proj?.toScreen({ time: drawing.points[0].time, price: level.price })?.y ?? b.y + (a.y - b.y) * level.ratio;
    shapes.push({ kind: "line", a: { x: left, y }, b: { x: right, y } });
    shapes.push({
      kind: "label",
      at: { x: left + 2, y: y - SMALL_LABEL * LABEL_LINE },
      lines: [`${level.ratio} (${fmt(level.price)})`],
      size: SMALL_LABEL,
      align: "left",
      box: false,
    });
  }
  shapes.push({ kind: "line", a, b, dash: "dashed" });
  return shapes;
}

function measureShapes(drawing: Drawing, a: ScreenPoint, b: ScreenPoint, proj?: Projection): Shape[] {
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const shapes: Shape[] = [
    { kind: "area", points: boxOf(a, b) },
    { kind: "line", a: { x: a.x, y: mid.y }, b: { x: b.x, y: mid.y } },
    { kind: "line", a: { x: mid.x, y: a.y }, b: { x: mid.x, y: b.y } },
  ];
  if (!proj) return shapes;
  const m = measureOf(drawing, proj.index);
  const percent = m.percent === null ? "—" : `${signed(m.percent, fmt(m.percent))}%`;
  shapes.push({
    kind: "label",
    at: { x: mid.x, y: Math.max(a.y, b.y) + 6 },
    lines: [`${signed(m.change, fmt(m.change))} (${percent})`, `${m.bars} bars, ${formatSpan(m.seconds)}`],
    size: SMALL_LABEL + 1,
    align: "center",
    box: true,
  });
  return shapes;
}

/** The shapes a Drawing makes from its points on screen (in its tool's order). A Fib's levels
 * and a measure's bars are placed by `proj`, the chart's; without it a Fib's are shared out
 * between its anchors and a measure has no numbers. */
export function drawingShapes(drawing: Drawing, screen: ScreenPoint[], size: PaneSize, proj?: Projection): Shape[] {
  const [a, b, c] = screen;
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
    case "rect": {
      if (!b) return [];
      const box = boxOf(a, b);
      return [{ kind: "area", points: box }, ...edges(box)];
    }
    case "fib":
      return b ? fibShapes(drawing, a, b, proj) : [];
    case "channel": {
      if (!b || !c) return [];
      const [a2, b2] = channelParallel(drawing, a, b, c, proj);
      const middle = (p: ScreenPoint, q: ScreenPoint) => ({ x: p.x, y: (p.y + q.y) / 2 });
      return [
        { kind: "area", points: [a, b, b2, a2] },
        { kind: "line", a, b },
        { kind: "line", a: a2, b: b2 },
        { kind: "line", a: middle(a, a2), b: middle(b, b2), dash: "dashed" },
      ];
    }
    case "text": {
      const { text, size: px } = { ...DEFAULT_TEXT, ...drawing.options };
      return [{ kind: "label", at: a, lines: text.split("\n"), size: px, align: "left", box: false }];
    }
    case "measure":
      return b ? measureShapes(drawing, a, b, proj) : [];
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
    if (points) placed.set(d.id, { points, shapes: drawingShapes(d, points, size, proj) });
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

function insidePolygon(p: ScreenPoint, points: ScreenPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Whether a pointer is on a shape: near a line, inside an area, or over a label's words. */
function onShape(s: Shape, at: ScreenPoint, tolerance: number): boolean {
  if (s.kind === "line") return distanceToSegment(at, s.a, s.b) <= tolerance;
  if (s.kind === "area") return insidePolygon(at, s.points);
  const box = labelBox(s);
  return at.x >= box.x && at.x <= box.x + box.w && at.y >= box.y && at.y <= box.y + box.h;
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
    if (on.shapes.some((s) => onShape(s, at, tolerance))) return { id: d.id, handle: null };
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

/** The price on the line through a and b at a time, the line being straight among the bars
 * (by `index`) as the chart draws it, or in time with no bars. */
function priceOnLine(a: DrawingPoint, b: DrawingPoint, time: number, index?: TimeIndex): number {
  const at = (t: number) => index?.toLogical(t) ?? t;
  const la = at(a.time);
  const lb = at(b.time);
  return la === lb ? a.price : a.price + ((b.price - a.price) * (at(time) - la)) / (lb - la);
}

/** A Drawing with one of its points moved to `to`. A horizontal line's handle moves only its
 * price and a vertical line's only its time, as they are drawn. Moving an end of a parallel
 * channel's line keeps the channel as wide (its third point as far off the line, by `index`'s
 * bars); its third point's handle changes how wide it is. */
export function moveHandle(drawing: Drawing, handle: number, to: DrawingPoint, index?: TimeIndex): Drawing {
  const points = drawing.points.map((p, i) => {
    if (i !== handle) return p;
    if (drawing.tool === "hline") return { time: p.time, price: to.price };
    if (drawing.tool === "vline") return { time: to.time, price: p.price };
    return to;
  });
  if (drawing.tool === "channel" && handle < 2) {
    const [a, b, c] = drawing.points;
    const offset = c.price - priceOnLine(a, b, c.time, index);
    points[2] = { time: c.time, price: priceOnLine(points[0], points[1], c.time, index) + offset };
  }
  return { ...drawing, points };
}
