import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { IndicatorDefinition } from "@crimsoncowlabs/el-dorado-plugin-api";
import { CORE_INDICATORS, registerCoreIndicators } from "../indicators/builtins.js";
import { sma } from "../indicators/maths.js";
import { alignPoints, createIndicatorRegistry, defineIndicator, type IndicatorRegistry } from "../indicators/registry.js";
import type { ReadHistory } from "../indicators/forSymbol.js";

// The Indicators HTTP API (#162): what the chart's dialog lists, the warmup it loads, and every
// value it draws, calculated on the server; and the server's own calculation for a symbol, with
// no browser open. auth.ts reads the API key at import time, so the routes are imported after the
// env is set.

const API_KEY = "indicators-test-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let routes: typeof import("./indicators.js");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-indicators-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  routes = await import("./indicators.js");
});
afterAll(() => {
  process.env = { ...ORIGINAL_ENV };
  rmSync(tmpDir, { recursive: true, force: true });
});

const DAY = 86_400;
const START = 1_700_006_400;
const bars = Array.from({ length: 40 }, (_, i) => {
  const close = 100 + Math.sin(i / 3) * 5 + i * 0.1;
  return { time: START + i * DAY, open: close - 1, high: close + 1, low: close - 2, close, volume: 1000 + i };
});
const rows = bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]);

/** A Plugin's Indicator, switched on or off by `on.value`. */
function pluginIndicator(registry: IndicatorRegistry, on: { value: boolean }, definition: Partial<IndicatorDefinition> = {}) {
  registry.register({
    key: "example:momentum",
    pluginId: "example",
    enabled: () => on.value,
    definition: defineIndicator({
      id: "momentum",
      name: "Momentum",
      placement: "pane",
      parameters: [{ key: "length", label: "Length", type: "integer", default: 10, min: 1 }],
      outputs: [{ key: "value", label: "Momentum", color: "#4fc3f7" }],
      lookback: (p) => p.length,
      calculate: ({ bars: b, params }) => ({ value: b.map((x, i) => (i >= params.length ? x.close - b[i - params.length].close : null)) }),
      ...definition,
    }),
  });
}

async function serve(registry: IndicatorRegistry, readHistory: ReadHistory = vi.fn()) {
  const app = express();
  app.use("/api/indicators", express.json({ limit: "4mb" }), routes.indicatorsRouter(registry, readHistory));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/indicators`;
  const call = async (path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { call, close: () => server.close() };
}

function coreRegistry() {
  const registry = createIndicatorRegistry();
  registerCoreIndicators(registry);
  return registry;
}

describe("GET /api/indicators", () => {
  it("lists every usable Indicator without its code, a Plugin's only while it is on", async () => {
    const registry = coreRegistry();
    const on = { value: true };
    pluginIndicator(registry, on);
    const { call, close } = await serve(registry);
    try {
      const { body } = await call("/");
      expect(body.indicators.map((i: { key: string }) => i.key)).toEqual([...CORE_INDICATORS.map((d) => d.id), "example:momentum"]);
      expect(body.indicators[0]).toEqual({
        key: "sma",
        name: "Simple Moving Average",
        shortName: "SMA",
        description: expect.any(String),
        placement: "price",
        parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1, max: 1000 }],
        outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
      });
      expect(body.indicators[CORE_INDICATORS.length]).toMatchObject({ key: "example:momentum", pluginId: "example", shortName: "Momentum" });

      // #163: a fill and its colours are listed too, for the chart to shade.
      expect(body.indicators.find((i: { key: string }) => i.key === "ichimoku")).toMatchObject({
        fills: [{ key: "cloud", label: "Cloud", from: "span_a", to: "span_b", color: "#43a047", negativeColor: "#f44336" }],
      });
      expect(body.indicators[0]).not.toHaveProperty("fills");

      on.value = false;
      expect((await call("/")).body.indicators.map((i: { key: string }) => i.key)).not.toContain("example:momentum");
    } finally {
      close();
    }
  });
});

describe("POST /api/indicators/lookback", () => {
  it("answers the longest lookback among the chart's Indicators, up to 200, skipping any it can't use", async () => {
    const { call, close } = await serve(coreRegistry());
    try {
      const lookback = async (indicators: unknown[]) => (await call("/lookback", { indicators })).body;
      expect(await lookback([])).toEqual({ bars: 0 });
      expect(await lookback([{ indicator: "sma", params: { length: 20 } }, { indicator: "sma", params: { length: 50 } }])).toEqual({ bars: 50 });
      expect(await lookback([{ indicator: "sma", params: { length: 900 } }])).toEqual({ bars: 200 });
      expect(await lookback([{ indicator: "sma" }, { indicator: "gone:away" }, { indicator: "rsi", params: { length: -3 } }])).toEqual({ bars: 20 });
      expect((await call("/lookback", { indicators: "sma" })).status).toBe(400);
    } finally {
      close();
    }
  });
});

describe("POST /api/indicators/calculate", () => {
  it("answers each Indicator's values, one per posted bar, in the order asked", async () => {
    const { call, close } = await serve(coreRegistry());
    try {
      const { status, body } = await call("/calculate", {
        bars: rows,
        anchor: bars[10].time,
        indicators: [{ indicator: "sma", params: { length: 5 } }, { indicator: "vwap" }, { indicator: "macd" }],
      });
      expect(status).toBe(200);
      const [s, v, m] = body.results;
      expect(s.values.sma).toEqual(alignPoints(bars, sma(bars, 5)));
      expect(s.values.sma).toHaveLength(bars.length);
      // VWAP starts at the anchor, the Chart Window's first bar.
      expect(v.values.vwap.slice(0, 10)).toEqual(Array(10).fill(null));
      const t = bars[10];
      expect(v.values.vwap[10]).toBeCloseTo((t.high + t.low + t.close) / 3, 10);
      expect(Object.keys(m.values).sort()).toEqual(["histogram", "macd", "signal"]);
    } finally {
      close();
    }
  });

  it("answers an Indicator's values past the last bar as well, as many as its ahead asks (#163)", async () => {
    const { call, close } = await serve(coreRegistry());
    try {
      const { body } = await call("/calculate", {
        bars: rows,
        indicators: [{ indicator: "ichimoku", params: { conversion: 3, base: 5, span_b: 8, displacement: 4 } }],
      });
      const { values } = body.results[0];
      for (const key of ["conversion", "base", "lagging", "span_a", "span_b"]) expect(values[key]).toHaveLength(bars.length + 3);
      // The cloud is drawn ahead of the last bar; the lines drawn at the bars end there.
      expect(values.span_a.slice(bars.length).every((v: number | null) => typeof v === "number")).toBe(true);
      expect(values.conversion.slice(bars.length)).toEqual([null, null, null]);
    } finally {
      close();
    }
  });

  it("answers one Indicator it can't calculate with an error in its place, the rest as usual", async () => {
    const registry = coreRegistry();
    const on = { value: false };
    pluginIndicator(registry, on);
    registry.register({
      key: "broken:nan",
      pluginId: "broken",
      enabled: () => true,
      definition: defineIndicator({
        id: "nan",
        name: "NaN",
        placement: "price",
        parameters: [],
        outputs: [{ key: "v", label: "V", color: "#ffffff" }],
        lookback: () => 0,
        calculate: ({ bars: b }) => ({ v: b.map(() => Number.NaN) }),
      }),
    });
    registry.register({
      key: "broken:throws",
      pluginId: "broken",
      enabled: () => true,
      definition: defineIndicator({
        id: "throws",
        name: "Throws",
        placement: "price",
        parameters: [],
        outputs: [{ key: "v", label: "V", color: "#ffffff" }],
        lookback: () => 0,
        calculate: () => {
          throw new Error("no data");
        },
      }),
    });
    const { call, close } = await serve(registry);
    try {
      const { body } = await call("/calculate", {
        bars: rows,
        indicators: [
          { indicator: "example:momentum" },
          { indicator: "broken:nan" },
          { indicator: "broken:throws" },
          { indicator: "sma", params: { length: 0 } },
          { indicator: "sma", params: { length: 2.5 } },
          { indicator: "rsi" },
          { indicator: "macd", params: { fast: 30, slow: 26 } },
        ],
      });
      const [off, nan, throws, tooShort, notWhole, rsi, macd] = body.results;
      expect(macd).toEqual({ error: "Fast length must be less than Slow length" });
      expect(off).toEqual({ error: 'There\'s no Indicator "example:momentum", or its Plugin is switched off.' });
      expect(nan.error).toMatch(/neither a finite number nor null/);
      expect(throws.error).toBe("its calculation failed: no data");
      expect(tooShort.error).toBe("Length must be from 1 to 1000");
      expect(notWhole.error).toBe("Length must be a whole number");
      expect(rsi.values.rsi).toHaveLength(bars.length);

      on.value = true;
      const [momentum] = (await call("/calculate", { bars: rows, indicators: [{ indicator: "example:momentum", params: { length: 3 } }] })).body.results;
      expect(momentum.values.value[3]).toBeCloseTo(bars[3].close - bars[0].close, 10);
    } finally {
      close();
    }
  });

  it("refuses bars that aren't rows of six finite numbers", async () => {
    const { call, close } = await serve(coreRegistry());
    try {
      for (const bad of [undefined, [[1, 2, 3]], [[1, 2, 3, 4, 5, "6"]], [[1, 2, 3, 4, 5, null]]]) {
        expect((await call("/calculate", { bars: bad, indicators: [{ indicator: "sma" }] })).status).toBe(400);
      }
    } finally {
      close();
    }
  });
});

describe("an Indicator on another's output (#209)", () => {
  const smaOfSma = { indicator: "sma", params: { length: 3 }, source: { indicator: "sma", params: { length: 5 }, output: "sma" } };

  it("is calculated over its source's values, its warmup the two lookbacks added up", async () => {
    const { call, close } = await serve(coreRegistry());
    try {
      expect((await call("/lookback", { indicators: [smaOfSma] })).body).toEqual({ bars: 8 });
      const { body } = await call("/calculate", { bars: rows, indicators: [smaOfSma.source, smaOfSma] });
      const [source, chained] = body.results.map((r: { values: Record<string, (number | null)[]> }) => r.values.sma);
      expect(chained).toHaveLength(bars.length);
      expect(chained.slice(0, 6)).toEqual(Array(6).fill(null));
      expect(chained[6]).toBeCloseTo((source[4] + source[5] + source[6]) / 3, 10);
    } finally {
      close();
    }
  });

  it("is an error in its place when its source can't be calculated, and refused when its sources aren't a chain", async () => {
    const registry = coreRegistry();
    const on = { value: false };
    pluginIndicator(registry, on);
    const { call, close } = await serve(registry);
    try {
      const { body } = await call("/calculate", { bars: rows, indicators: [{ indicator: "sma", source: { indicator: "example:momentum", output: "value" } }] });
      expect(body.results[0].error).toMatch(/^its source Momentum 10 can't be calculated: the example Plugin is switched off/);
      expect((await call("/calculate", { bars: rows, indicators: [{ indicator: "sma", source: { indicator: "rsi" } }] })).status).toBe(400);
      const deep = [1, 2, 3, 4, 5].reduce<Record<string, unknown>>((s) => ({ indicator: "sma", output: "sma", source: s }), { indicator: "sma", output: "sma" });
      expect((await call("/lookback", { indicators: [{ indicator: "sma", source: deep }] })).status).toBe(400);
    } finally {
      close();
    }
  });
});

describe("GET /api/indicators/:key/values", () => {
  it("calculates an Indicator for a symbol on the server, warmed up, over its Chart Window's bars", async () => {
    // As /history serves 6M with warmup bars: 25 before the window, its first marked.
    const readHistory = vi.fn<ReadHistory>(async (_symbol, _window, _sessions, warmup) => ({
      candles: bars.slice(25 - warmup),
      asOf: null,
      stale: false,
      windowStart: bars[25].time,
    }));
    const { call, close } = await serve(coreRegistry(), readHistory);
    try {
      const { status, body } = await call(`/sma/values?symbol=aapl&range=6M&params=${encodeURIComponent(JSON.stringify({ length: 10 }))}`);
      expect(status).toBe(200);
      expect(readHistory).toHaveBeenCalledWith("AAPL", "6M", "core", 10);
      expect(body.bars.map((b: { time: number }) => b.time)).toEqual(bars.slice(25).map((b) => b.time));
      // Warmed up: a value at the window's first bar, the average of it and the 9 before it.
      expect(body.values.sma[0]).toBeCloseTo(bars.slice(16, 26).reduce((s, b) => s + b.close, 0) / 10, 10);
      expect(body.values.sma).toHaveLength(15);
    } finally {
      close();
    }
  });

  it("answers 404 for an Indicator that isn't there and 400 for bad parameters or a bad interval", async () => {
    const readHistory = vi.fn<ReadHistory>();
    const { call, close } = await serve(coreRegistry(), readHistory);
    try {
      expect((await call("/nope/values?symbol=AAPL")).status).toBe(404);
      expect((await call(`/sma/values?symbol=AAPL&params=${encodeURIComponent('{"length":0}')}`)).status).toBe(400);
      // #174: a MACD whose fast length isn't shorter than its slow one, saying why.
      const macd = await call(`/macd/values?symbol=AAPL&params=${encodeURIComponent('{"fast":26,"slow":26}')}`);
      expect(macd.status).toBe(400);
      expect(macd.body).toEqual({ error: "Fast length must be less than Slow length" });
      expect((await call("/sma/values?symbol=AAPL&params=nope")).status).toBe(400);
      expect((await call("/sma/values?symbol=AAPL&range=6M&interval=1m")).status).toBe(400);
      expect((await call("/sma/values")).status).toBe(400);
      expect(readHistory).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });
});

describe("mountIndicatorRoutes", () => {
  it("is behind the API key", async () => {
    const app = express();
    routes.mountIndicatorRoutes(app, coreRegistry());
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/indicators`;
      expect((await fetch(url)).status).toBe(401);
    } finally {
      server.close();
    }
  });
});
