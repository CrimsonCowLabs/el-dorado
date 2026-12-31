import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerCoreIndicators } from "../indicators/builtins.js";
import type { ReadHistory } from "../indicators/forSymbol.js";
import { createIndicatorRegistry, defineIndicator } from "../indicators/registry.js";
import { NoPriceDataError } from "../priceHistory.js";
import { openSavedScreenStore, type SavedScreenResult, type SavedScreenStore } from "../screener/saved.js";
import { openWatchlistStore, type Watchlist, type WatchlistStore } from "../watchlists.js";

// The Screener's HTTP API (#202), over real HTTP behind the real requireApiKey. Ann and Bea are two
// Users of one server: a screen runs over the User's own Watchlist only. The bars are a fake
// history, so no provider is called.

const API_KEY = "screens-test-key";
const ORIGINAL_ENV = { ...process.env };
const ANN = 1;
const BEA = 2;
const DAY = 86_400;
const LAST = Date.parse("2026-12-30T00:00:00Z") / 1000;
let tmpDir: string;
let mountScreenRoutes: (typeof import("./screens.js"))["mountScreenRoutes"];
let sqlite: Database.Database;
let watchlists: WatchlistStore;
let saved: SavedScreenStore;
let app: express.Express;
let reads: string[];
let readHistory: ReadHistory;

const as = (session: string) => ({ "x-api-key": API_KEY, "x-session-id": session });
const ann = as("ann-session");
const bea = as("bea-session");

let exampleOn = true;
const indicators = createIndicatorRegistry();
registerCoreIndicators(indicators);
indicators.register({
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
    calculate: ({ bars }) => ({ value: bars.map(() => 0) }),
  }),
});

/** Closes rising from 100 for UP, falling from 300 for DOWN; NEW has a month's; GONE none. */
const CLOSES: Record<string, number[]> = {
  UP: Array.from({ length: 250 }, (_, i) => 100 + i),
  DOWN: Array.from({ length: 250 }, (_, i) => 300 - i),
  NEW: Array.from({ length: 20 }, (_, i) => 100 + i),
};
const fakeHistory: ReadHistory = async (symbol, window, sessions, warmup) => {
  reads.push(`${symbol}|${window}|${sessions}|${warmup}`);
  const closes = CLOSES[symbol];
  if (!closes) throw new NoPriceDataError(symbol);
  const candles = closes.map((close, i) => ({ time: LAST - (closes.length - 1 - i) * DAY, open: close, high: close, low: close, close, volume: 1 }));
  return { candles, asOf: 0, stale: false, windowStart: candles[0].time };
};

const sma200 = { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: { indicator: "sma", params: { length: 200 }, output: "sma" } } };

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-screens-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  (await import("../auth.js")).setSessionUserLookup((id) =>
    id === "ann-session" ? { id: ANN, role: "admin" } : id === "bea-session" ? { id: BEA, role: "user" } : null
  );
  ({ mountScreenRoutes } = await import("./screens.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  watchlists = openWatchlistStore(sqlite);
  saved = openSavedScreenStore(sqlite, () => Date.parse("2026-12-30T22:00:00Z"));
  reads = [];
  exampleOn = true;
  readHistory = fakeHistory;
  app = express();
  app.use(express.json());
  mountScreenRoutes(app, {
    watchlist: watchlists.get,
    indicators,
    saved,
    readHistory: (...args) => readHistory(...args),
    sp500: ["UP", "DOWN", "NEW", "GONE"],
    now: () => Date.parse("2026-12-30T22:00:00Z"),
  });
});

afterEach(() => sqlite.close());

async function call(path: string, headers: Record<string, string>, body?: unknown, method = "POST") {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}
const run = (screen: unknown, headers: Record<string, string> = ann) => call("/api/screens/run", headers, { screen });

describe("the Screener API", () => {
  it("answers 401 without the API key", async () => {
    expect((await run({ universe: { kind: "sp500" }, conditions: [sma200] }, {})).status).toBe(401);
  });

  it("runs a screen over the S&P 500, answering the matches with their values and the missing with why", async () => {
    const { status, body } = await run({ universe: { kind: "sp500" }, conditions: [sma200, { condition: "less-than", price: 400 }] });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      universe: { kind: "sp500", name: "S&P 500", symbols: 4 },
      interval: "1D",
      ranAt: "2026-12-30T22:00:00.000Z",
      timedOut: false,
      matches: [{ symbol: "UP", barTime: LAST, values: [{ value: 349, level: 249.5, met: true }, { value: 349, level: 400, met: true }] }],
      missing: [
        { symbol: "NEW", reason: "Condition 1: too little history for SMA 200" },
        { symbol: "GONE", reason: "no Price Bars for GONE" },
      ],
      counts: { symbols: 4, matched: 1, notMatched: 1, missing: 2 },
    });
    // Each condition as kept, an Indicator's named.
    expect(body.conditions[0]).toMatchObject({ indicator: { of: null, against: "SMA 200", paused: null } });
    expect(body.conditions[1]).toEqual({ condition: "less-than", price: 400 });
  });

  it("runs over the User's own Watchlist, as it is now, and never another's", async () => {
    const list = watchlists.create(ANN, "Tech", ["DOWN", "UP"]) as Watchlist;
    const { status, body } = await run({ universe: { kind: "watchlist", watchlistId: list.id }, conditions: [sma200] });
    expect(status).toBe(200);
    expect(body.universe).toEqual({ kind: "watchlist", watchlistId: list.id, name: "Tech", symbols: 2 });
    expect(body.matches.map((m: { symbol: string }) => m.symbol)).toEqual(["UP"]);
    expect(reads.every((r) => r.startsWith("DOWN|") || r.startsWith("UP|"))).toBe(true);

    expect(await run({ universe: { kind: "watchlist", watchlistId: list.id }, conditions: [sma200] }, bea)).toEqual({
      status: 400,
      body: { error: "There's no such Watchlist of yours." },
    });
  });

  it("refuses a screen that isn't one, a line Drawing, or an Indicator that isn't registered", async () => {
    expect((await run({ universe: { kind: "sp500" }, conditions: [] })).status).toBe(400);
    expect((await run({ universe: { kind: "sp500" }, conditions: [{ condition: "crossing", price: 1, target: { kind: "drawing", drawingId: "d1" } }] })).body.error).toMatch(/line Drawing/);
    const nope = { ...sma200, target: { ...sma200.target, against: { indicator: "nope", params: {}, output: "x" } } };
    expect(await run({ universe: { kind: "sp500" }, conditions: [nope] })).toEqual({ status: 400, body: { error: `There's no Indicator "nope".` } });
    expect(reads).toEqual([]);
  });

  it("won't run on a switched-off Plugin's Indicator, saying why", async () => {
    exampleOn = false;
    const momentum = { condition: "greater-than", price: 0, target: { kind: "indicator", of: { indicator: "example:momentum", params: {}, output: "value" }, against: "level" } };
    expect(await run({ universe: { kind: "sp500" }, conditions: [momentum] })).toEqual({
      status: 409,
      body: { error: "It can't run now: the example Plugin is switched off." },
    });
  });

  it("runs one screen of a User's at a time", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    readHistory = async (...args) => {
      await held;
      return fakeHistory(...args);
    };
    const first = run({ universe: { kind: "sp500" }, conditions: [{ condition: "greater-than", price: 1 }] });
    // Bea's runs beside Ann's; Ann's second waits for her first.
    await new Promise((r) => setTimeout(r, 50));
    expect((await run({ universe: { kind: "sp500" }, conditions: [{ condition: "greater-than", price: 1 }] })).status).toBe(409);
    const beas = run({ universe: { kind: "sp500" }, conditions: [{ condition: "greater-than", price: 1 }] }, bea);
    release();
    expect((await first).status).toBe(200);
    expect((await beas).status).toBe(200);
    expect((await run({ universe: { kind: "sp500" }, conditions: [{ condition: "greater-than", price: 1 }] })).status).toBe(200);
  });

  it("holds a User's next run until the reads of one that ran out of time are done", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    readHistory = async (symbol, ...rest) => {
      if (symbol === "DOWN") await held;
      return fakeHistory(symbol, ...rest);
    };
    app = express();
    app.use(express.json());
    mountScreenRoutes(app, { watchlist: watchlists.get, indicators, saved, readHistory: (...args) => readHistory(...args), sp500: ["UP", "DOWN"], timeBoundMs: 50, concurrency: 1 });
    const price = { universe: { kind: "sp500" }, conditions: [{ condition: "greater-than", price: 1 }] };
    const first = await run(price);
    expect(first.body).toMatchObject({ timedOut: true, missing: [{ symbol: "DOWN", reason: expect.stringMatching(/^not read in time/) }] });
    expect((await run(price)).body.error).toMatch(/still running or reading its bars/);
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect((await run(price)).status).toBe(200);
  });
});

describe("saved screens (#203)", () => {
  const over = (universe: unknown, conditions: unknown[] = [sma200]) => ({ universe, conditions });
  const save = (body: unknown, headers = ann) => call("/api/screens/saved", headers, body);
  const list = (headers = ann) => call("/api/screens/saved", headers, undefined, "GET");

  it("saves, lists, edits and deletes a User's screens, never another's", async () => {
    const created = await save({ name: " Uptrend ", screen: over({ kind: "sp500" }), extra: 1 });
    expect(created.status).toBe(201);
    const id = created.body.screen.id;
    expect(created.body.screen).toMatchObject({ name: "Uptrend", runAfterClose: true, lastRun: null, screen: { universe: { kind: "sp500" } } });
    expect((await list()).body.screens.map((s: { id: string }) => s.id)).toEqual([id]);
    expect((await list(bea)).body.screens).toEqual([]);

    const edited = await call(`/api/screens/saved/${id}`, ann, { name: "Up", screen: over({ kind: "sp500" }), runAfterClose: false }, "PUT");
    expect(edited.body.screen).toMatchObject({ id, name: "Up", runAfterClose: false });
    expect((await call(`/api/screens/saved/${id}`, bea, { name: "Mine", screen: over({ kind: "sp500" }) }, "PUT")).status).toBe(404);
    expect((await call(`/api/screens/saved/${id}`, bea, undefined, "DELETE")).status).toBe(404);
    expect((await call(`/api/screens/saved/${id}`, ann, undefined, "DELETE")).status).toBe(204);
    expect((await list()).body.screens).toEqual([]);
  });

  it("refuses a saved screen that isn't one, names another's Watchlist or no name; keeps one on a switched-off Plugin's Indicator", async () => {
    expect((await save({ name: "", screen: over({ kind: "sp500" }) })).status).toBe(400);
    expect((await save({ name: "x", screen: over({ kind: "sp500" }, []) })).status).toBe(400);
    expect((await save({ name: "x", screen: over({ kind: "sp500" }), runAfterClose: "yes" })).status).toBe(400);
    const beas = watchlists.create(BEA, "Hers", ["UP"]) as Watchlist;
    expect(await save({ name: "x", screen: over({ kind: "watchlist", watchlistId: beas.id }) })).toEqual({ status: 400, body: { error: "There's no such Watchlist of yours." } });
    exampleOn = false;
    const momentum = { condition: "greater-than", price: 0, target: { kind: "indicator", of: { indicator: "example:momentum", params: {}, output: "value" }, against: "level" } };
    expect((await save({ name: "Momentum", screen: over({ kind: "sp500" }, [momentum]) })).status).toBe(201);
  });

  it("answers a saved screen's last results, null before its first run", async () => {
    const id = (await save({ name: "Uptrend", screen: over({ kind: "sp500" }) })).body.screen.id;
    expect((await call(`/api/screens/saved/${id}/results`, ann, undefined, "GET")).body).toEqual({ result: null });
    expect((await call(`/api/screens/saved/${id}/results`, bea, undefined, "GET")).status).toBe(404);

    const result = { date: "2026-12-30", newMatches: ["UP"], matching: ["UP"], counts: { symbols: 4, matched: 1, notMatched: 1, missing: 2 }, ranAt: "2026-12-30T22:00:00.000Z" } as SavedScreenResult;
    saved.recordAttempt(ANN, id, "2026-12-30", "2026-12-30T22:00:00.000Z");
    saved.finishRun(ANN, id, "2026-12-30", "2026-12-30T22:01:00.000Z", result);
    expect((await call(`/api/screens/saved/${id}/results`, ann, undefined, "GET")).body).toEqual({ result });
    expect((await list()).body.screens[0].lastRun).toEqual({ date: "2026-12-30", ranAt: "2026-12-30T22:00:00.000Z", matched: 1, newMatches: 1 });
  });

  it("refuses a User's 51st saved screen", async () => {
    for (let i = 0; i < 50; i++) saved.create(ANN, { name: `s${i}`, screen: over({ kind: "sp500" }) as never, runAfterClose: true });
    expect((await save({ name: "one more", screen: over({ kind: "sp500" }) })).status).toBe(409);
  });
});
