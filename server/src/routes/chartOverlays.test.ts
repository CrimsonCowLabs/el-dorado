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

function withCore() {
  const registry = createChartOverlayRegistry();
  const insiderTrades = vi.fn(async (_symbol: string) => [] as never[]);
  registerCoreChartOverlays(registry, {
    earningsReports: async () => [{ fiscalQtrEnd: "Sep 2026", dateReported: Date.parse("2026-10-29T00:00:00Z") / 1000, eps: 1, consensusForecast: 1, surprisePercent: 0 }],
    nextEarnings: async () => null,
    insiderTrades,
    congressTrades: async () => [],
  });
  return { registry, insiderTrades };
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
      { key: "earnings", name: "Earnings", description: expect.any(String), label: "E", color: "#ffb020" },
      { key: "insider", name: "Insider trades", description: expect.any(String), label: "I", color: "#4fc3f7" },
      { key: "congress", name: "Congress trades", description: expect.any(String), label: "C", color: "#ba68c8" },
      { key: "example:proverbs", pluginId: "example", name: "Proverbs", label: "P", color: "#ffd966" },
    ]);
    on.value = false;
    expect((await call(registry, "/")).body.overlays.map((o: { key: string }) => o.key)).toEqual(["earnings", "insider", "congress"]);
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
