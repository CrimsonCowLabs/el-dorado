import type { Candle } from "./api";

/**
 * The server's Indicators API (#162, ADR-0028). Every Indicator the chart can show is registered
 * on the server, the core's own and each Plugin's, and calculated there: the chart lists them,
 * asks how many warmup bars they need, and posts its bars to have their values calculated, so
 * what it draws is what the server's own calculations (a Price Alert, #171) see.
 */

export type IndicatorParameterInfo = {
  key: string;
  label: string;
  type: "integer" | "number";
  default: number;
  min?: number;
  max?: number;
  step?: number;
  /** The key of another parameter this one must be less than, as MACD's fast length is its slow
   * one's (#174). */
  lessThan?: string;
};

export type IndicatorOutputInfo = {
  key: string;
  label: string;
  /** A line breaks where it has no value; dots are drawn at each value with no line (#163). */
  kind: "line" | "histogram" | "dots";
  /** `#rrggbb`: a new copy's colour. */
  color: string;
  /** A histogram's colour below zero. */
  negativeColor?: string;
};

/** An area shaded between two of an Indicator's outputs (#163): in `color` where `from` is at or
 * above `to`, else in `negativeColor` when given. */
export type IndicatorFillInfo = {
  key: string;
  label: string;
  from: string;
  to: string;
  color: string;
  negativeColor?: string;
};

/** A registered Indicator, as GET /api/indicators lists it: everything but its code. */
export type IndicatorInfo = {
  /** "sma" for the core's own, "<plugin id>:<id>" for a Plugin's. */
  key: string;
  pluginId?: string;
  name: string;
  shortName: string;
  description?: string;
  placement: "price" | "pane";
  parameters: IndicatorParameterInfo[];
  outputs: IndicatorOutputInfo[];
  /** Left out when it has none. */
  fills?: IndicatorFillInfo[];
};

/** One Indicator a request names, with its parameters, and the other Indicator's output it is
 * calculated from when it isn't the price (#209), which the server calculates first. */
export type IndicatorSpec = { indicator: string; params: Record<string, number>; source?: IndicatorSpec & { output: string } };

/** One Indicator's answer: each output's values, one per bar posted and any past the last bar
 * (Ichimoku's cloud, #163), or why it has none. */
export type IndicatorResult = { values: Record<string, (number | null)[]> } | { error: string };

async function json(res: Response): Promise<unknown> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json();
}

const post = (path: string, body: unknown) =>
  fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Every Indicator usable now: a Plugin's only while it is switched on. */
export async function fetchIndicators(): Promise<IndicatorInfo[]> {
  const body = (await json(await fetch("/api/indicators"))) as { indicators?: unknown };
  if (!Array.isArray(body?.indicators)) throw new Error("The server listed no Indicators.");
  return body.indicators as IndicatorInfo[];
}

/** The warmup bars to load before the first drawn bar: the longest lookback among `specs`. */
export async function fetchLookback(specs: readonly IndicatorSpec[]): Promise<number> {
  const body = (await json(await post("/api/indicators/lookback", { indicators: specs }))) as { bars?: unknown };
  if (typeof body?.bars !== "number") throw new Error("The server gave no lookback.");
  return body.bars;
}

/**
 * Each of `specs` calculated over `bars` (oldest first), in order. `anchor` is the time of the
 * Chart Window's first bar, where an anchored Indicator (VWAP) starts.
 */
export async function calculateIndicators(
  bars: readonly Candle[],
  anchor: number | undefined,
  specs: readonly IndicatorSpec[]
): Promise<IndicatorResult[]> {
  const rows = bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume ?? 0]);
  const body = (await json(await post("/api/indicators/calculate", { bars: rows, anchor, indicators: specs }))) as {
    results?: unknown;
  };
  if (!Array.isArray(body?.results) || body.results.length !== specs.length) throw new Error("The server calculated no Indicators.");
  return body.results as IndicatorResult[];
}
