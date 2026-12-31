import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerCoreIndicators } from "../indicators/builtins.js";
import { createIndicatorRegistry, defineIndicator } from "../indicators/registry.js";
import { NoPriceDataError, type HistoryResult } from "../priceHistory.js";

// The Backtest's HTTP API (#204), over real HTTP behind the real requireApiKey. The bars are a fake
// history, so no provider is called.

const API_KEY = "backtests-test-key";
const ORIGINAL_ENV = { ...process.env };
const DAY = 86_400;
const D0 = Date.parse("2026-03-02T00:00:00Z") / 1000;
const ann = { "x-api-key": API_KEY, "x-session-id": "ann-session" };
let tmpDir: string;
let mountBacktestRoutes: (typeof import("./backtests.js"))["mountBacktestRoutes"];
let app: express.Express;
let readDaily: (symbol: string) => Promise<HistoryResult>;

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

// Closes 10, 12, 9, 11 on days 0 to 3, each bar opening at its close.
const CLOSES = [10, 12, 9, 11];
const fakeDaily = async (symbol: string): Promise<HistoryResult> => {
  if (symbol !== "ACME") throw new NoPriceDataError(symbol);
  return { candles: CLOSES.map((close, i) => ({ time: D0 + i * DAY, open: close, high: close, low: close, close, volume: 0 })), asOf: 0, stale: false };
};

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-backtests-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  (await import("../auth.js")).setSessionUserLookup((id) => (id === "ann-session" ? { id: 1, role: "admin" } : null));
  ({ mountBacktestRoutes } = await import("./backtests.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  exampleOn = true;
  readDaily = fakeDaily;
  app = express();
  app.use(express.json());
  mountBacktestRoutes(app, { indicators, readDaily: (s) => readDaily(s), now: () => Date.parse("2026-12-30T22:00:00Z") });
});

async function run(backtest: unknown, headers: Record<string, string> = ann) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/backtests/run`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ backtest }),
    });
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

const above11 = { condition: "greater-than", price: 11 };
const below10 = { condition: "less-than", price: 10 };
const ok = { symbol: "ACME", side: "long", entry: [above11], exit: [below10], quantity: 1, commission: 1 };
const momentum = { condition: "greater-than", price: 0, target: { kind: "indicator", of: { indicator: "example:momentum", params: {}, output: "value" }, against: "level" } };

describe("the Backtest API", () => {
  it("answers 401 without the API key", async () => {
    expect((await run(ok, {})).status).toBe(401);
  });

  it("runs a Backtest, answering its trades, summary and equity curve", async () => {
    // Day 1 closes above 11: buy at day 2's open, 9. Day 2 closes below 10: sell at day 3's, 11.
    const { status, body } = await run(ok);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      symbol: "ACME",
      side: "long",
      quantity: 1,
      commission: 1,
      slippagePercent: 0,
      capital: 10_000,
      entry: [above11],
      exit: [below10],
      interval: "1D",
      ranAt: "2026-12-30T22:00:00.000Z",
      range: { from: D0, to: D0 + 3 * DAY, bars: 4 },
      warmup: { bars: 0, short: false },
      trades: [{ id: 1, side: "long", entryTime: D0 + 2 * DAY, entryPrice: 9, exitTime: D0 + 3 * DAY, exitPrice: 11, open: false, pnl: 0 }],
      summary: { netPnl: 0, closedTrades: 1, wins: 0, losses: 1, winRate: 0, openTrade: false },
      equity: [
        { time: D0, value: 10_000 },
        { time: D0 + DAY, value: 10_000 },
        { time: D0 + 2 * DAY, value: 9_999 },
        { time: D0 + 3 * DAY, value: 10_000 },
      ],
    });
  });

  it("names a rule's Indicators' lines", async () => {
    const { status, body } = await run({ ...ok, entry: [momentum] });
    expect(status).toBe(200);
    expect(body.entry[0].indicator).toMatchObject({ of: expect.stringMatching(/Momentum/), against: null, paused: null });
    expect(body.warmup).toEqual({ bars: 10, short: true });
  });

  it("refuses what isn't a Backtest, an Indicator that isn't registered, or one switched off", async () => {
    expect(await run({ ...ok, side: "flat" })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/long" or "short/) } });
    const unknown = { ...momentum, target: { ...momentum.target, of: { indicator: "nope", params: {}, output: "value" } } };
    expect(await run({ ...ok, exit: [unknown] })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^Exit: /) } });
    exampleOn = false;
    expect(await run({ ...ok, entry: [momentum] })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^Entry: It can't run now/) } });
  });

  it("answers 404 for a symbol with no Price Bars, 422 for a range too short, 502 when the bars can't be read", async () => {
    expect((await run({ ...ok, symbol: "NONE" })).status).toBe(404);
    expect(await run({ ...ok, from: "2026-03-05" })).toMatchObject({ status: 422, body: { error: expect.stringMatching(/at least two/) } });
    readDaily = async () => {
      throw new Error("every provider failed");
    };
    expect(await run(ok)).toMatchObject({ status: 502, body: { error: expect.stringMatching(/every provider failed/) } });
  });

  it("runs one Backtest of a User's at a time", async () => {
    let release!: () => void;
    readDaily = (s) => new Promise((r) => (release = () => r(fakeDaily(s))));
    const first = run(ok);
    await new Promise((r) => setTimeout(r, 50));
    expect((await run(ok)).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });
});
