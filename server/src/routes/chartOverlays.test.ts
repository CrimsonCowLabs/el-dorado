import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { registerCoreChartOverlays } from "../chartOverlays/builtins.js";
import { createChartOverlayRegistry, defineChartOverlay, type ChartOverlayRegistry } from "../chartOverlays/registry.js";
import { actingUserId } from "../plugins/actingUser.js";

// The Chart Overlays HTTP API (#164): what the chart's Overlays menu lists, and a symbol's events
// from one Chart Overlay, checked, for the User whose chart asked. auth.ts reads the API key at
// import time, so it and the routes are imported after the env is set.

const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let actAs: typeof import("../auth.js").actAs;
let chartOverlaysRouter: typeof import("./chartOverlays.js").chartOverlaysRouter;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-chart-overlays-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = "chart-overlays-test-key";
  ({ actAs } = await import("../auth.js"));
  ({ chartOverlaysRouter } = await import("./chartOverlays.js"));
});
afterAll(() => {
  process.env = { ...ORIGINAL_ENV };
  rmSync(tmpDir, { recursive: true, force: true });
});

async function call(registry: ChartOverlayRegistry, path: string, user = { id: 7, role: "user" as const }) {
  const app = express();
  app.use("/api/chart-overlays", actAs(user), chartOverlaysRouter(registry));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chart-overlays${path}`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

// A chain with open interest and both sides priced at 100 and 110, nearest expiry 2099-01-16.
const CHAIN = {
  underlyingPrice: 104,
  expirationDates: ["2099-01-16", "2099-02-20"],
  selectedDate: "2099-01-16",
  calls: [
    { strike: 100, bid: 5, ask: 5.2, openInterest: 10 },
    { strike: 110, bid: 1, ask: 1.2, openInterest: 50 },
  ],
  puts: [
    { strike: 100, bid: 1.9, ask: 2.1, openInterest: 40 },
    { strike: 110, bid: 7, ask: 7.4, openInterest: 5 },
  ],
  source: "plugin:tastytrade",
  delayed: false,
};

function withCore() {
  const registry = createChartOverlayRegistry();
  const insiderTrades = vi.fn(async (_symbol: string) => [] as never[]);
  const optionChain = vi.fn(async (_symbol: string, expiry?: string) => ({ ...CHAIN, selectedDate: expiry ?? CHAIN.selectedDate }));
  registerCoreChartOverlays(registry, {
    earningsReports: async () => [{ fiscalQtrEnd: "Sep 2026", dateReported: Date.parse("2026-10-29T00:00:00Z") / 1000, eps: 1, consensusForecast: 1, surprisePercent: 0 }],
    nextEarnings: async () => null,
    insiderTrades,
    congressTrades: async () => [],
    optionChain,
    riskFreeRate: async () => 0.04,
    // #195: the past days are the asking User's own snapshots; User 7 has one, taken after the
    // close of 29 December and so drawn across the 30th.
    optionsLevelsHistory: async (symbol) =>
      actingUserId() === 7
        ? [{ userId: 7, symbol, date: "2026-12-29", expiry: "2026-12-31", underlyingPrice: 100, maxPain: 95, impliedMove: 3, callWall: 110, putWall: 90, gammaFlip: null, source: "nasdaq", delayed: true }]
        : [],
  });
  return { registry, insiderTrades, optionChain };
}

function withPlugin(registry: ChartOverlayRegistry, on: { value: boolean }, events: () => unknown) {
  registry.register({
    key: "example:proverbs",
    pluginId: "example",
    enabled: () => on.value,
    definition: defineChartOverlay({ id: "proverbs", name: "Proverbs", label: "P", color: "#ffd966", events: events as never }),
  });
}

describe("GET /api/chart-overlays", () => {
  it("lists every usable one without its code: the core's, then a switched-on Plugin's", async () => {
    const { registry } = withCore();
    const on = { value: true };
    withPlugin(registry, on, () => []);
    const { body } = await call(registry, "/");
    expect(body.overlays).toEqual([
      { key: "earnings", name: "Earnings", description: expect.any(String), label: "E", color: "#ffb020", kind: "events" },
      { key: "insider", name: "Insider trades", description: expect.any(String), label: "I", color: "#4fc3f7", kind: "events" },
      { key: "congress", name: "Congress trades", description: expect.any(String), label: "C", color: "#ba68c8", kind: "events" },
      {
        key: "options-levels",
        name: "Options Levels",
        description: expect.any(String),
        label: "OL",
        color: "#26c6da",
        kind: "levels",
        parts: [
          { id: "max-pain", name: "Max pain" },
          { id: "implied-move", name: "Implied move" },
          { id: "call-wall", name: "Call wall" },
          { id: "put-wall", name: "Put wall" },
          { id: "gamma-flip", name: "Zero-gamma flip" },
          { id: "open-interest", name: "Open interest" },
        ],
        choiceName: "Expiry",
      },
      { key: "example:proverbs", pluginId: "example", name: "Proverbs", label: "P", color: "#ffd966", kind: "events" },
    ]);
    on.value = false;
    expect((await call(registry, "/")).body.overlays.map((o: { key: string }) => o.key)).toEqual(["earnings", "insider", "congress", "options-levels"]);
  });
});

describe("GET /api/chart-overlays/:key/levels (#192)", () => {
  it("answers the Options Levels for the nearest expiry, labelled with the chain's source", async () => {
    const { registry, optionChain } = withCore();
    const { status, body } = await call(registry, "/options-levels/levels?symbol=aapl");
    expect(status).toBe(200);
    // Max pain: at 100 the 110 puts pay 5×10 = 50, at 110 the 100 calls pay 10×10 = 100.
    // The straddle nearest 104 is at 100: 5.1 + 2.0.
    expect(body).toEqual({
      lines: [{ part: "max-pain", price: 100, title: "Max pain 100", color: "#e040fb" }],
      bands: [{ part: "implied-move", halfWidth: expect.closeTo(7.1, 6), title: "Implied move ±7.10 (100 straddle)" }],
      histograms: [
        {
          part: "open-interest",
          title: "Open interest 2099-01-16",
          series: [
            { name: "Calls", color: "#ffb020" },
            { name: "Puts", color: "#9da3ab" },
          ],
          rows: [
            { price: 100, values: [10, 40] },
            { price: 110, values: [50, 5] },
          ],
        },
      ],
      history: [
        { part: "max-pain", color: "#e040fb", points: [{ date: "2026-12-30", price: 95 }] },
        { part: "implied-move", points: [{ date: "2026-12-30", price: 103 }] },
        { part: "implied-move", points: [{ date: "2026-12-30", price: 97 }] },
        { part: "call-wall", color: "#00c853", points: [{ date: "2026-12-30", price: 110 }] },
        { part: "put-wall", color: "#ff3d3d", points: [{ date: "2026-12-30", price: 90 }] },
      ],
      choices: ["2099-01-16", "2099-02-20"],
      choice: "2099-01-16",
      source: "plugin:tastytrade",
      delayed: false,
      // 2099's expiries are too far off for gamma exposure.
      notes: [{ part: ["call-wall", "put-wall", "gamma-flip"], text: "Gamma exposure unavailable: AAPL has no expiry within 45 days." }],
    });
    expect(optionChain).toHaveBeenCalledWith("AAPL", undefined);
    // Another User's chart draws none of User 7's.
    expect((await call(registry, "/options-levels/levels?symbol=AAPL", { id: 8, role: "user" })).body.history).toEqual([]);
  });

  it("asks for the expiry picked", async () => {
    const { registry, optionChain } = withCore();
    const { body } = await call(registry, "/options-levels/levels?symbol=AAPL&choice=2099-02-20");
    expect(body.choice).toBe("2099-02-20");
    expect(optionChain).toHaveBeenCalledWith("AAPL", "2099-02-20");
  });

  it("is 400 for one that marks events, and events are 400 for one that draws levels", async () => {
    const { registry } = withCore();
    expect((await call(registry, "/earnings/levels?symbol=AAPL")).status).toBe(400);
    expect((await call(registry, "/options-levels/events?symbol=AAPL")).status).toBe(400);
  });

  it("is 502 with the reason when the chain can't be had", async () => {
    const { registry, optionChain } = withCore();
    optionChain.mockRejectedValueOnce(new Error("every source failed"));
    expect(await call(registry, "/options-levels/levels?symbol=AAPL")).toEqual({ status: 502, body: { error: "its levels failed: every source failed" } });
  });
});

describe("GET /api/chart-overlays/:key/events", () => {
  it("answers a symbol's events, the symbol upper-cased", async () => {
    const { registry, insiderTrades } = withCore();
    expect(await call(registry, "/earnings/events?symbol=aapl")).toEqual({
      status: 200,
      body: { events: [{ date: "2026-10-29", title: "Earnings for the quarter ending Sep 2026", details: ["EPS 1 vs 1 forecast", "Surprise +0.0%"] }] },
    });
    expect(await call(registry, "/insider/events?symbol=msft")).toEqual({ status: 200, body: { events: [] } });
    expect(insiderTrades).toHaveBeenCalledWith("MSFT");
  });

  it("asks a Plugin's for the User whose chart asked", async () => {
    const { registry } = withCore();
    let asked: number | undefined;
    withPlugin(registry, { value: true }, () => {
      asked = actingUserId();
      return [{ date: "2026-01-02", title: "A proverb" }];
    });
    const { status, body } = await call(registry, `/${encodeURIComponent("example:proverbs")}/events?symbol=AAPL`, { id: 42, role: "user" });
    expect(status).toBe(200);
    expect(body.events).toEqual([{ date: "2026-01-02", title: "A proverb", details: [] }]);
    expect(asked).toBe(42);
  });

  it("is 404 for one that isn't registered or whose Plugin is switched off", async () => {
    const { registry } = withCore();
    withPlugin(registry, { value: false }, () => []);
    expect((await call(registry, "/example:proverbs/events?symbol=AAPL")).status).toBe(404);
    expect((await call(registry, "/nope/events?symbol=AAPL")).status).toBe(404);
  });

  it("is 400 with no symbol", async () => {
    const { registry } = withCore();
    expect((await call(registry, "/earnings/events")).status).toBe(400);
  });

  it("is 502 with the reason when its events fail or aren't the shape", async () => {
    const { registry } = withCore();
    withPlugin(registry, { value: true }, () => [{ title: "When?" }]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { status, body } = await call(registry, "/example:proverbs/events?symbol=AAPL");
    expect(status).toBe(502);
    expect(body.error).toMatch(/exactly one of date/);
  });
});
