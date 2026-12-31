import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { Candle } from "./api";
import { indicatorLabel, type CopyValues, type ShownIndicator } from "./chartIndicators";
import { hasIntradayBars } from "./chartTime";

/**
 * A chart's loaded bars and its Indicators' values as CSV (#206), the chart's top bar's **CSV**.
 * Pure, so ChartWidget only hands it what it has and downloads the text.
 *
 * One row per bar, oldest first: its time, then the real bar's OHLCV (never a Heikin Ashi bar's,
 * which only the price series draws), then one column per output of each Indicator copy, in the
 * chart's order. A cell is empty where the copy has no value: its warmup, a gap, or a copy the
 * server couldn't calculate. Values an Indicator has past the last bar (Ichimoku's leading spans)
 * get rows of their own after it, at the times the chart draws them, with empty OHLCV.
 *
 * Times are ISO 8601 on New York's wall clock with its offset that day, for every symbol, crypto
 * included: New York is the app's one market time (ADR-0012). An intraday bar's time is its
 * moment; a daily or longer bar's (stamped at UTC midnight for its trading day) is midnight of
 * that day in New York.
 */

const MINUTE_MS = 60_000;

/** New York's offset from UTC at an instant, in minutes (-240 under EDT, -300 under EST). */
function offsetMinutesAt(ms: number): number {
  const clock = etClock(new Date(ms));
  const [y, m, d] = clock.date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d) + clock.minutes * MINUTE_MS;
  return Math.round((wall - Math.floor(ms / MINUTE_MS) * MINUTE_MS) / MINUTE_MS);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `+hh:mm` or `-hh:mm`. */
function offsetText(minutes: number): string {
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** A bar's time (seconds) as ISO 8601 in New York with its offset: an intraday bar's moment, or a
 * daily one's trading day at midnight there. */
export function isoInNewYork(time: number, intraday: boolean): string {
  let utcMs: number;
  if (intraday) {
    utcMs = time * 1000;
  } else {
    // The trading day's midnight in New York: the offset found where the UTC-midnight stamp
    // falls, then again at that midnight, in case the clocks changed between them.
    const nominal = time * 1000;
    utcMs = nominal - offsetMinutesAt(nominal) * MINUTE_MS;
    utcMs = nominal - offsetMinutesAt(utcMs) * MINUTE_MS;
  }
  const offset = offsetMinutesAt(utcMs);
  const wall = new Date(utcMs + offset * MINUTE_MS);
  const date = `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`;
  const clock = `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}:${pad(wall.getUTCSeconds())}`;
  return `${date}T${clock}${offsetText(offset)}`;
}

/** One CSV field, quoted when it holds a comma, a quote or a line break (RFC 4180). */
export function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const num = (n: number | undefined) => (n === undefined || !Number.isFinite(n) ? "" : String(n));

/** The CSV of `bars` (oldest first) and the copies' values, by copy id (valuesByCopy). */
export function chartCsv(bars: readonly Candle[], copies: readonly ShownIndicator[], values: ReadonlyMap<string, CopyValues> | null): string {
  const intraday = hasIntradayBars(bars);
  const columns: { name: string; byTime: ReadonlyMap<number, number> | undefined }[] = [];
  const taken = new Map<string, number>();
  for (const shown of copies) {
    const copyValues = values?.get(shown.copy.id);
    const label = indicatorLabel(shown);
    for (const output of shown.info.outputs) {
      const base = `${label}: ${output.label}`;
      const seen = (taken.get(base) ?? 0) + 1;
      taken.set(base, seen);
      columns.push({
        name: seen === 1 ? base : `${base} (${seen})`,
        byTime: copyValues && "outputs" in copyValues ? copyValues.outputs[output.key] : undefined,
      });
    }
  }

  // The rows past the last bar: every copy's times ahead of it, in order.
  const last = bars.at(-1)?.time ?? -Infinity;
  const ahead = new Set<number>();
  for (const copyValues of values?.values() ?? []) {
    if ("ahead" in copyValues) for (const t of copyValues.ahead) if (t > last) ahead.add(t);
  }

  const head = ["time", "open", "high", "low", "close", "volume", ...columns.map((c) => c.name)];
  const lines = [head.map(csvField).join(",")];
  const cells = (t: number) => columns.map((c) => num(c.byTime?.get(t)));
  for (const b of bars) {
    lines.push([isoInNewYork(b.time, intraday), num(b.open), num(b.high), num(b.low), num(b.close), num(b.volume), ...cells(b.time)].join(","));
  }
  for (const t of [...ahead].sort((a, b) => a - b)) lines.push([isoInNewYork(t, intraday), "", "", "", "", "", ...cells(t)].join(","));
  return lines.map((l) => `${l}\r\n`).join("");
}

/** `<symbol>_<Bar Interval>_<New York date>.csv`, each run of characters in the symbol other than
 * letters, digits, `.` and `-` made a `-` (BTC/USD, BTC-USD), none at either end (^VIX, VIX). */
export function chartCsvFileName(symbol: string, interval: string, now: Date): string {
  const name = symbol.replace(/[^A-Za-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "chart";
  return `${name}_${interval}_${etClock(now).date}.csv`;
}
