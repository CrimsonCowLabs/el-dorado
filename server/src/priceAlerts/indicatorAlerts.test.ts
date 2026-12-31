import Database from "better-sqlite3";
import express from "express";
import type { AddressInfo } from "node:net";
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCoreIndicators } from "../indicators/builtins.js";
import type { ReadHistory } from "../indicators/forSymbol.js";
import { createIndicatorRegistry, defineIndicator } from "../indicators/registry.js";
import type { HistoryResult } from "../priceHistory.js";
import { indicatorsRouter } from "../routes/indicators.js";
import { conditionProblem, type AlertFire, type IndicatorLineRef } from "./alerts.js";
import { listed, type OneConditionAlert } from "./alerts.testSupport.js";
import { alertHistorySessions, indicatorAlertCalculator, indicatorAlertPause, resolveIndicatorTarget, withLiveTick } from "./indicatorAlerts.js";
import { checkPriceAlerts, type JobQuote, type PriceAlertJobDeps } from "./job.js";
import { openPriceAlertStore, type PriceAlertStore } from "./store.js";

// Price Alerts on Indicators (#171), checked by the job as it runs on the server: the bars are a
// fake history, the quotes a fake feed, and nothing is delivered (no channel is set up), so no
// provider, ntfy or Telegram is called and no browser is open. The values that fire are compared
// with what the chart is answered for the same bars by the Indicators API it posts them to.

const ANN = 1;
const DAY = 86_400;
const sma = (length: number): IndicatorLineRef => ({ indicator: "sma", params: { length }, output: "sma" });

/** `n` weekdays' UTC midnights (as daily bars are timed) ending on `last` ("2026-12-29"),
 * skipping Christmas Day. */
function tradingDays(n: number, last: string): number[] {
  const days: number[] = [];
  for (let t = Date.parse(`${last}T00:00:00Z`) / 1000; days.length < n; t -= DAY) {
    const date = new Date(t * 1000);
    const weekday = date.getUTCDay();
    if (weekday === 0 || weekday === 6 || date.toISOString().startsWith("2026-12-25")) continue;
    days.unshift(t);
  }
  return days;
}

/** Closes that fall slowly for 80 bars, then climb: SMA 20 crosses up through SMA 50 once. */
const CLOSES = Array.from({ length: 140 }, (_, i) => (i < 80 ? 150 - i * 0.5 : 110 + (i - 80) * 1.5));

let db: Database.Database;
let store: PriceAlertStore;
let registry: ReturnType<typeof createIndicatorRegistry>;
let exampleOn: boolean;
let history: { bars: IndicatorBar[]; windowStart: number };
let reads: Array<{ symbol: string; window: string; sessions: string; warmup: number }>;
let quote: JobQuote | null;
let now: number;
let fires: AlertFire[];
/** Runs once as the next history is read, in the middle of a check. */
let duringRead: (() => void) | null;

const readHistory: ReadHistory = async (symbol, window, sessions, warmup) => {
  reads.push({ symbol, window, sessions, warmup });
  const during = duringRead;
  duringRead = null;
  during?.();
  // As the history service serves warmup bars: up to `warmup` before the window's first bar.
  const first = history.bars.findIndex((b) => b.time >= history.windowStart);
  const candles = history.bars.slice(Math.max(0, first - warmup));
  return { candles, asOf: now, stale: false, windowStart: history.windowStart } satisfies HistoryResult;
};

const deps = (): PriceAlertJobDeps => ({
  store,
  drawing: () => null,
  watchlist: () => null,
  quotes: async (symbols) => new Map(quote ? symbols.map((s) => [s, quote!]) : []),
  allHours: () => false,
  channels: () => ({}),
  deliver: async () => {
    throw new Error("nothing is delivered in these tests");
  },
  sendWebhook: async () => {
    throw new Error("no webhook is sent in these tests");
  },
  indicators: { registry, readHistory },
  now: () => now,
  log: () => {},
});

// An alert of one condition, written with its fields on the alert itself; kept as a condition
// list of that one (alerts.testSupport.ts).
const input = (target: OneConditionAlert["target"], change: Partial<OneConditionAlert> = {}): OneConditionAlert => ({
  symbol: "AAPL",
  condition: "crossing-up",
  price: 0,
  target,
  firing: "once",
  interval: "1D",
  sessions: ["core"],
  note: "",
  status: "active",
  ...change,
});

/** The daily bars up to and including the bar `index` of CLOSES, that bar dated `day`, and the
 * time now 10:00 ET that day, with the last close quoted. */
function dailyUpTo(index: number, day: string) {
  const times = tradingDays(index + 1, day);
  const bars = times.map((time, i) => ({ time, open: CLOSES[i], high: CLOSES[i] + 1, low: CLOSES[i] - 1, close: CLOSES[i], volume: 1000 }));
  // The 1Y window's first bar: 60 bars in, so 50 warmup bars before it are there to serve.
  history = { bars, windowStart: bars[Math.min(60, bars.length - 1)].time };
  now = Date.parse(`${day}T15:00:00Z`);
  quote = { price: CLOSES[index], source: "nasdaq", time: null };
}

/** What the chart is answered for the bars it posts (POST /api/indicators/calculate). */
async function chartValues(bars: readonly IndicatorBar[], anchor: number, specs: Array<{ indicator: string; params: Record<string, number> }>) {
  const app = express();
  app.use("/api/indicators", express.json({ limit: "4mb" }), indicatorsRouter(registry, readHistory));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/indicators/calculate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bars: bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]), anchor, indicators: specs }),
    });
    const body = (await res.json()) as { results: Array<{ values: Record<string, (number | null)[]> }> };
    return body.results.map((r) => r.values);
  } finally {
    server.close();
  }
}

/** The bar SMA 20 crosses up through SMA 50 on, as the server calculates them. */
async function crossIndex(): Promise<number> {
  const bars = CLOSES.map((close, i) => ({ time: i * DAY, open: close, high: close, low: close, close, volume: 0 }));
  const [fast, slow] = await chartValues(bars, 0, [sma(20), sma(50)]);
  const index = fast.sma.findIndex((v, i) => i > 0 && v !== null && slow.sma[i] !== null && fast.sma[i - 1]! < slow.sma[i - 1]! && v >= slow.sma[i]!);
  expect(index).toBeGreaterThan(60);
  return index;
}

beforeEach(() => {
  db = new Database(":memory:");
  store = openPriceAlertStore(db);
  registry = createIndicatorRegistry();
  registerCoreIndicators(registry);
  exampleOn = true;
  registry.register({
    key: "example:momentum",
    pluginId: "example",
    enabled: () => exampleOn,
    definition: defineIndicator({
      id: "momentum",
      name: "Momentum",
      placement: "pane",
      parameters: [{ key: "length", label: "Length", type: "integer", default: 10, min: 1 }],
      outputs: [{ key: "value", label: "Momentum", color: "#ffffff" }],
      lookback: (p) => p.length,
      calculate: ({ bars, params }) => ({ value: bars.map((b, i) => (i >= params.length ? b.close - bars[i - params.length].close : null)) }),
    }),
  });
  reads = [];
  fires = [];
  duringRead = null;
  const recordFire = store.recordFire.bind(store);
  vi.spyOn(store, "recordFire").mockImplementation((checked, state, fire, message) => {
    fires.push(fire);
    return recordFire(checked, state, fire, message);
  });
});
afterEach(() => db.close());

describe("an SMA 20 / SMA 50 cross alert", () => {
  it("fires on the bar where the cross happens, with no browser open, and on no other", async () => {
    const cross = await crossIndex();
    const alert = store.create(ANN, listed(input({ kind: "indicator", of: sma(20), against: sma(50) })))!;
    // A day at a time, the cross falling on 2026-12-29: the days before it and after it are quiet.
    const days = ["2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"];
    const fired: string[] = [];
    for (const [i, day] of days.entries()) {
      dailyUpTo(cross - 3 + i, day);
      if ((await checkPriceAlerts(deps())).length > 0) fired.push(day);
    }
    expect(fired).toEqual(["2026-12-29"]);
    expect(store.get(ANN, alert.id)!.status).toBe("triggered");
    // Read as the chart's 1D bars are: the 1Y window, 50 warmup bars, core.
    expect(reads[0]).toEqual({ symbol: "AAPL", window: "1Y", sessions: "core", warmup: 50 });
    expect(store.notices(ANN).notices[0].message).toMatch(/^AAPL's SMA 20 crossed up through its SMA 50 at [\d.]+: SMA 20 [\d.]+ on the 1D bar of 2026-12-29, price [\d.]+ from Nasdaq, real-time\.$/);
  });

  it("fires with the values the chart shows for that bar", async () => {
    const cross = await crossIndex();
    store.create(ANN, listed(input({ kind: "indicator", of: sma(20), against: sma(50) })));
    dailyUpTo(cross, "2026-12-29");
    expect(await checkPriceAlerts(deps())).toHaveLength(1);
    // The chart posts the bars it loaded for 1D, the 50 warmup bars included, anchored at the window's first.
    const posted = (await readHistory("AAPL", "1Y", "core", 50)).candles as IndicatorBar[];
    const [fast, slow] = await chartValues(posted, history.windowStart, [sma(20), sma(50)]);
    expect(fires).toHaveLength(1);
    expect(fires[0]).toMatchObject({ value: fast.sma.at(-1), level: slow.sma.at(-1), barTime: posted.at(-1)!.time, subject: "SMA 20", line: "SMA 50" });
  });

  it("never fires late for a cross on a bar before today's", async () => {
    const cross = await crossIndex();
    store.create(ANN, listed(input({ kind: "indicator", of: sma(20), against: sma(50) })));
    dailyUpTo(cross, "2026-12-29");
    // The next day, before its bar has come: the bars still end on the cross.
    now = Date.parse("2026-12-30T15:00:00Z");
    expect(await checkPriceAlerts(deps())).toEqual([]);
  });

  it("fires once per bar on each bar the condition holds when it fires once per bar", async () => {
    const cross = await crossIndex();
    store.create(ANN, listed(input({ kind: "indicator", of: sma(20), against: sma(50) }, { condition: "greater-than", firing: "once-per-bar" })));
    dailyUpTo(cross + 1, "2026-12-29");
    expect(await checkPriceAlerts(deps())).toHaveLength(1);
    expect(await checkPriceAlerts(deps())).toEqual([]);
    dailyUpTo(cross + 2, "2026-12-30");
    expect(await checkPriceAlerts(deps())).toHaveLength(1);
  });

  it("reads each history and calculates each Indicator once a round, however many alerts read them", async () => {
    const cross = await crossIndex();
    const calculate = vi.spyOn(registry.get("sma")!.definition, "calculate");
    for (let i = 0; i < 5; i++) store.create(ANN, listed(input({ kind: "indicator", of: sma(20), against: sma(50) })));
    dailyUpTo(cross, "2026-12-29");
    expect(await checkPriceAlerts(deps())).toHaveLength(5);
    expect(reads).toHaveLength(1);
    expect(calculate).toHaveBeenCalledTimes(2);
  });
});

describe("an alert whose lines are edited (#180)", () => {
  it("watches the new lines afresh, so moving it to lines on the other side never fires it", async () => {
    const cross = await crossIndex();
    const alert = store.create(ANN, listed(input({ kind: "indicator", of: sma(20), against: sma(50) })))!;
    // SMA 20 is under SMA 50 three bars before the cross: watched, no fire.
    dailyUpTo(cross - 3, "2026-12-23");
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(store.active()[0].state.conditions[0].lastPrice).not.toBeNull();
    // Edited to SMA 5 crossing up SMA 20, which SMA 5 is already above on this bar and the last:
    // the subject is now on the other side, but the new lines cross on no bar, so it doesn't fire.
    store.update(ANN, alert.id, listed(input({ kind: "indicator", of: sma(5), against: sma(20) })));
    expect(store.active()[0].state).toEqual({ lastFiredBar: null, conditions: [] });
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(store.get(ANN, alert.id)!.status).toBe("active");
  });

  it("never fires the old lines from a check that was running while it was edited", async () => {
    const cross = await crossIndex();
    const alert = store.create(ANN, listed(input({ kind: "indicator", of: sma(20), against: sma(50) })))!;
    dailyUpTo(cross, "2026-12-29");
    // The User edits it to SMA 5 crossing up SMA 20 while the check reads the bars for the old lines.
    duringRead = () => store.update(ANN, alert.id, listed(input({ kind: "indicator", of: sma(5), against: sma(20) })));
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(store.get(ANN, alert.id)).toMatchObject({ status: "active", lastFiredAt: null, conditions: [{ target: { of: sma(5), against: sma(20) } }] });
  });
});

describe("other alerts on an Indicator", () => {
  it("fires on the price crossing a line, the live quote moving the last bar as the chart moves it", async () => {
    // 5m bars on 2026-12-29 from 09:30 ET: the price under its SMA 3 until the quote jumps.
    const open = Date.parse("2026-12-29T14:30:00Z") / 1000;
    const bars = [100, 99, 98, 97, 96, 95].map((close, i) => ({ time: open + i * 300, open: close, high: close, low: close, close, volume: 10 }));
    history = { bars, windowStart: bars[0].time };
    now = (open + 5 * 300 + 120) * 1000;
    quote = { price: 99, source: "nasdaq", time: now };
    store.create(ANN, listed(input({ kind: "indicator", of: "price", against: sma(3) }, { interval: "5m" })));
    expect(await checkPriceAlerts(deps())).toHaveLength(1);
    expect(reads[0]).toMatchObject({ window: "1D", sessions: "core", warmup: 3 });
    // The chart's last bar, ticked by the quote, and its SMA 3 there.
    const ticked = withLiveTick(bars, { price: 99, source: "nasdaq", time: now }, "5m", now, false);
    expect(ticked.at(-1)).toMatchObject({ close: 99, high: 99, low: 95 });
    const [values] = await chartValues(ticked, bars[0].time, [sma(3)]);
    expect(fires[0]).toMatchObject({ price: 99, value: 99, level: values.sma.at(-1), line: "SMA 3" });
    expect(fires[0].subject).toBeUndefined();
  });

  it("fires on an Indicator crossing a level", async () => {
    const days = tradingDays(30, "2026-12-29");
    const closes = days.map((_, i) => (i < 29 ? 100 : 130));
    history = { bars: days.map((time, i) => ({ time, open: closes[i], high: closes[i], low: closes[i], close: closes[i], volume: 0 })), windowStart: days[15] };
    now = Date.parse("2026-12-29T15:00:00Z");
    quote = { price: 130, source: "nasdaq", time: null };
    const momentum = { indicator: "example:momentum", params: { length: 5 }, output: "value" };
    store.create(ANN, listed(input({ kind: "indicator", of: momentum, against: "level" }, { price: 20 })));
    const [notice] = await checkPriceAlerts(deps());
    expect(fires[0]).toMatchObject({ value: 30, level: 20, subject: "Momentum 5" });
    expect(notice.message).toBe("AAPL's Momentum 5 crossed up through 20.00: Momentum 5 30.00 on the 1D bar of 2026-12-29, price 130.00 from Nasdaq, real-time.");
  });

  it("waits while its Plugin is switched off, and fires once it is back on", async () => {
    const days = tradingDays(30, "2026-12-29");
    const closes = days.map((_, i) => (i < 29 ? 100 : 130));
    history = { bars: days.map((time, i) => ({ time, open: closes[i], high: closes[i], low: closes[i], close: closes[i], volume: 0 })), windowStart: days[15] };
    now = Date.parse("2026-12-29T15:00:00Z");
    quote = { price: 130, source: "nasdaq", time: null };
    const alert = store.create(ANN, listed(input({ kind: "indicator", of: { indicator: "example:momentum", params: { length: 5 }, output: "value" }, against: "level" }, { price: 20 })))!;
    exampleOn = false;
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(reads).toEqual([]);
    expect(store.get(ANN, alert.id)!.status).toBe("active");
    exampleOn = true;
    expect(await checkPriceAlerts(deps())).toHaveLength(1);
  });
});

describe("an alert on a switched-off Plugin's Indicator (#180)", () => {
  it("names the Plugin as the Plugins page does, not by its id", () => {
    registry.register({
      key: "cp:trades",
      pluginId: "cp",
      pluginName: "congress-pro",
      enabled: () => false,
      definition: defineIndicator({
        id: "trades",
        name: "Trades",
        placement: "pane",
        parameters: [],
        outputs: [{ key: "value", label: "Trades", color: "#ffffff" }],
        lookback: () => 0,
        calculate: ({ bars }) => ({ value: bars.map(() => 0) }),
      }),
    });
    const line: IndicatorLineRef = { indicator: "cp:trades", params: {}, output: "value" };
    expect(indicatorAlertPause(registry, { kind: "indicator", of: line, against: "level" })).toBe("paused: the congress-pro Plugin is switched off");
    // One no Plugin registered now is named by the only name it has, its key's.
    const gone: IndicatorLineRef = { indicator: "gone:thing", params: {}, output: "value" };
    expect(indicatorAlertPause(registry, { kind: "indicator", of: gone, against: "level" })).toBe("paused: the gone Plugin isn't loaded");
  });
});

describe("an alert kept with parameters its Indicator now refuses (#174)", () => {
  it("is paused, saying which rule, rather than failing each round", () => {
    const macd = (fast: number, slow: number): IndicatorLineRef => ({ indicator: "macd", params: { fast, slow, signal: 9 }, output: "macd" });
    expect(indicatorAlertPause(registry, { kind: "indicator", of: macd(30, 26), against: "level" })).toBe(
      "paused: MACD: Fast length must be less than Slow length"
    );
    expect(indicatorAlertPause(registry, { kind: "indicator", of: macd(12, 26), against: "level" })).toBeNull();
  });
});

describe("the bars an alert reads", () => {
  it("are in every session on an intraday window when the alert watches an extended one, as the chart's EXT asks", () => {
    expect(alertHistorySessions({ interval: "5m", sessions: ["core", "late"] })).toBe("all");
    expect(alertHistorySessions({ interval: "1h", sessions: ["core"] })).toBe("core");
    expect(alertHistorySessions({ interval: "1D", sessions: ["core", "late"] })).toBe("core");
  });

  it("aren't moved by a quote outside core or from another bar", () => {
    const open = Date.parse("2026-12-29T14:30:00Z") / 1000;
    const bars = [{ time: open, open: 10, high: 10, low: 10, close: 10, volume: 0 }];
    const inBar = (open + 60) * 1000;
    expect(withLiveTick(bars, { price: 11, source: "x", time: inBar }, "5m", inBar, false)[0].close).toBe(11);
    expect(withLiveTick(bars, { price: 11, source: "x", time: inBar + 600_000 }, "5m", inBar + 600_000, false)[0].close).toBe(10);
    expect(withLiveTick(bars, { price: 11, source: "x", time: inBar }, "1h", inBar, false)[0].close).toBe(10);
    const late = Date.parse("2026-12-29T21:30:00Z");
    expect(withLiveTick(bars, { price: 11, source: "x", time: late }, "5m", late, false)[0].close).toBe(10);
  });

  it("are calculated with the longest lookback of the alert's Indicators as warmup", async () => {
    history = { bars: [{ time: 0, open: 1, high: 1, low: 1, close: 1, volume: 0 }], windowStart: 0 };
    const seriesOf = indicatorAlertCalculator({ registry, readHistory });
    await seriesOf({ symbol: "AAPL", interval: "1W", sessions: ["core"], target: { kind: "indicator", of: sma(20), against: { indicator: "ema", params: { length: 9 }, output: "ema" } } }, null, 0, false);
    expect(reads).toEqual([{ symbol: "AAPL", window: "5Y", sessions: "core", warmup: 200 }]);
  });

  it("are read at a custom Bar Interval on the window the chart loads it on (#207)", async () => {
    history = { bars: [{ time: 0, open: 1, high: 1, low: 1, close: 1, volume: 0 }], windowStart: 0 };
    const seriesOf = indicatorAlertCalculator({ registry, readHistory });
    const target = { kind: "indicator" as const, of: sma(20), against: "level" as const };
    await seriesOf({ symbol: "AAPL", interval: "2h", sessions: ["core", "late"], target }, null, 0, false);
    await seriesOf({ symbol: "AAPL", interval: "2D", sessions: ["core"], target }, null, 0, false);
    expect(reads).toEqual([
      { symbol: "AAPL", window: "1M@2h", sessions: "all", warmup: 20 },
      { symbol: "AAPL", window: "1Y@2D", sessions: "core", warmup: 20 },
    ]);
  });

  it("move a custom intraday interval's last bar with the live quote, as the chart does (#207)", () => {
    const open = Date.parse("2026-12-29T14:30:00Z") / 1000;
    const bars = [{ time: open, open: 10, high: 10, low: 10, close: 10, volume: 0 }];
    const inBar = (open + 3600) * 1000;
    expect(withLiveTick(bars, { price: 11, source: "x", time: inBar }, "2h", inBar, false)[0].close).toBe(11);
    expect(withLiveTick(bars, { price: 11, source: "x", time: inBar }, "2D", inBar, false)[0].close).toBe(10);
  });
});

describe("an alert of several conditions (#200)", () => {
  // 29 days at 100, then 130 today: the price is above its SMA 5, and Momentum 5 crosses up through 20.
  const days = tradingDays(30, "2026-12-29");
  const momentum = { indicator: "example:momentum", params: { length: 5 }, output: "value" };
  const several = (price: { condition: "greater-than" | "less-than"; price: number }) => ({
    ...listed(input(undefined)),
    conditions: [
      { condition: "greater-than" as const, price: 0, target: { kind: "indicator" as const, of: "price" as const, against: sma(5) } },
      { condition: "crossing-up" as const, price: 20, target: { kind: "indicator" as const, of: momentum, against: "level" as const } },
      price,
    ],
  });
  beforeEach(() => {
    const closes = days.map((_, i) => (i < 29 ? 100 : 130));
    history = { bars: days.map((time, i) => ({ time, open: closes[i], high: closes[i], low: closes[i], close: closes[i], volume: 0 })), windowStart: days[15] };
    now = Date.parse("2026-12-29T15:00:00Z");
    quote = { price: 130, source: "nasdaq", time: null };
  });

  it("fires only when every condition holds on the bar, its message naming each one", async () => {
    store.create(ANN, several({ condition: "less-than", price: 120 }));
    expect(await checkPriceAlerts(deps())).toEqual([]);
    store.create(ANN, several({ condition: "greater-than", price: 120 }));
    const [notice] = await checkPriceAlerts(deps());
    expect(notice.message).toBe(
      "AAPL: price is above its SMA 5 at 106.00 and Momentum 5 at 30.00 crossed up through 20.00 and price is above 120.00 on the 1D bar of 2026-12-29: price 130.00 from Nasdaq, real-time."
    );
    expect(fires[0]).toMatchObject({ price: 130, barTime: days[29], conditions: [{ line: "SMA 5", level: 106 }, { subject: "Momentum 5", value: 30 }, {}] });
    // Every Indicator was read on the alert's one Bar Interval, from one history.
    expect(new Set(reads.map((r) => r.window))).toEqual(new Set(["1Y"]));
  });

  it("waits, as a whole, while one condition's Plugin is switched off", async () => {
    const alert = store.create(ANN, several({ condition: "greater-than", price: 120 }))!;
    exampleOn = false;
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(store.get(ANN, alert.id)!.status).toBe("active");
    exampleOn = true;
    expect(await checkPriceAlerts(deps())).toHaveLength(1);
  });
});

describe("an alert on an Indicator calculated from another's output (#209)", () => {
  const momentum5 = { indicator: "example:momentum", params: { length: 5 }, output: "value" };
  const smaOfMomentum: IndicatorLineRef = { indicator: "sma", params: { length: 3 }, output: "sma", source: momentum5 };

  function risingAtTheEnd() {
    const days = tradingDays(40, "2026-12-29");
    const closes = days.map((_, i) => (i < 37 ? 100 : 100 + (i - 36) * 10));
    history = { bars: days.map((time, i) => ({ time, open: closes[i], high: closes[i], low: closes[i], close: closes[i], volume: 0 })), windowStart: days[20] };
    now = Date.parse("2026-12-29T15:00:00Z");
    quote = { price: closes.at(-1)!, source: "nasdaq", time: null };
  }

  it("calculates the chain the chart draws, with its lookbacks added up as warmup, and keeps it", async () => {
    risingAtTheEnd();
    const alert = store.create(ANN, listed(input({ kind: "indicator", of: smaOfMomentum, against: "level" }, { price: 15 })))!;
    expect(store.get(ANN, alert.id)!.conditions[0].target).toEqual({ kind: "indicator", of: smaOfMomentum, against: "level" });
    const [notice] = await checkPriceAlerts(deps());
    expect(reads[0].warmup).toBe(8);
    const posted = (await readHistory("AAPL", "1Y", "core", 8)).candles as IndicatorBar[];
    const [chart] = await chartValues(posted, history.windowStart, [{ indicator: "sma", params: { length: 3 }, source: momentum5 } as never]);
    expect(fires[0]).toMatchObject({ value: chart.sma.at(-1), level: 15, subject: "SMA 3 (Momentum 5)" });
    expect(chart.sma.at(-1)).toBeCloseTo(20, 10);
    expect(notice.message).toMatch(/^AAPL's SMA 3 \(Momentum 5\) crossed up through 15\.00/);
  });

  it("waits while its source's Plugin is switched off", async () => {
    risingAtTheEnd();
    store.create(ANN, listed(input({ kind: "indicator", of: smaOfMomentum, against: "level" }, { price: 15 })));
    exampleOn = false;
    expect(indicatorAlertPause(registry, { kind: "indicator", of: smaOfMomentum, against: "level" })).toBe("paused: the example Plugin is switched off");
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(reads).toEqual([]);
    exampleOn = true;
    expect(await checkPriceAlerts(deps())).toHaveLength(1);
  });

  it("is kept with every Indicator along its chain resolved, and refused when one isn't right", () => {
    const resolve = (of: IndicatorLineRef) => resolveIndicatorTarget(registry, { kind: "indicator", of, against: "level" });
    expect(resolve({ indicator: "sma", params: {}, output: "sma", source: { indicator: "rsi", params: {}, output: "rsi" } })).toEqual({
      target: { kind: "indicator", of: { indicator: "sma", params: { length: 20 }, output: "sma", source: { indicator: "rsi", params: { length: 14 }, output: "rsi" } }, against: "level" },
    });
    expect(resolve({ ...smaOfMomentum, source: { ...momentum5, output: "nope" } })).toEqual({ error: 'Momentum has no output "nope": it has value.' });
    const deep = [1, 2, 3, 4, 5].reduce<IndicatorLineRef>((source) => ({ ...sma(2), source }), sma(2));
    expect(conditionProblem({ condition: "crossing", price: 1, target: { kind: "indicator", of: deep, against: "level" } }, "AAPL")).toMatch(/sources go at most 4 deep/);
  });
});
