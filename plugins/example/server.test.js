import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupFakeServerPluginApis, fakeServerPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api/testing";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import registerExamplePlugin, { MOMENTUM_INDICATOR, PROVERB_MONTHS, PROVERBS_OVERLAY, proverbEvents, STARTS_FILE, readStarts, recordStart } from "./server.js";
import { DEMO_SYMBOL, demoBars, demoOptionChain, demoQuote } from "./demoQuotes.js";
import { pickProverb } from "./proverbs.js";

// Each fake's own temporary dataDir is removed once its test is done.
afterEach(cleanupFakeServerPluginApis);

/**
 * The core as the plugin meets it: the Plugin API's fake ServerPluginApi (#152), whose hosted-API
 * client answers whatever `hostedGet` says for the path, by default a proverb. The real client's
 * own cache/purge/classify behavior is tested in isolation in server/src/plugins/hostedApiClient.test.ts,
 * so here we only check that this plugin's /proverb route maps a HostedApiResult onto the right
 * HTTP status and JSON body.
 *
 * @param {{ hostedGet?: (path: string) => import("@crimsoncowlabs/el-dorado-plugin-api").HostedApiResult<any>; settings?: Record<string, string>; dataDir?: string }} [opts]
 */
function fakeApi({ hostedGet = () => ({ ok: true, data: { proverb: "stub", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: false }), ...opts } = {}) {
  return fakeServerPluginApi({ pluginId: "example", hostedApi: ({ path }) => hostedGet(path), ...opts });
}

/** Mounts `router` at root and GETs `path` (e.g. "/proverb?topic=crowd"). */
async function get(router, path) {
  const app = express();
  app.use(router);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

describe("example plugin server entry", () => {
  describe("its connection check and setup steps (Plugin API 2.4.0, #42)", () => {
    it("checks that the hosted API serves a proverb, saying why not when it doesn't", async () => {
      const ok = fakeApi();
      await registerExamplePlugin(ok.api);
      expect(await ok.connectionChecks[0]()).toEqual({ ok: true, message: "The hosted API answered with a proverb." });
      expect(ok.hostedApiCalls.at(-1)?.path).toBe("/proverb");
      const down = fakeApi({ hostedGet: () => ({ ok: false, reason: "unreachable", deprecated: false }) });
      await registerExamplePlugin(down.api);
      expect(await down.connectionChecks[0]()).toEqual({ ok: false, message: "The hosted API didn't answer with a proverb: unreachable." });
    });

    it("declares one setup step of each kind, once", async () => {
      const { api, setupSteps } = fakeApi();
      await registerExamplePlugin(api);
      expect(setupSteps).toHaveLength(1);
      const [info, settings, connected] = setupSteps[0];
      expect(info).toEqual({ text: expect.any(String), url: "https://github.com/CrimsonCowLabs/el-dorado#try-the-example-plugin" });
      expect(settings).toMatchObject({ settings: ["signature"] });
      expect(connected).toMatchObject({ connected: true });
    });

    it("still loads on a core without registerSetupSteps (Plugin API 2.3)", async () => {
      const { api, aiTools: tools } = fakeApi();
      delete (/** @type {any} */ (api)).registerSetupSteps;
      await registerExamplePlugin(api);
      expect(tools).toHaveLength(1);
    });
  });

  it("registers the example_market_proverb tool, which returns a proverb on the asked topic", async () => {
    const { api, aiTools: tools } = fakeApi();
    await registerExamplePlugin(api);
    expect(tools.map((t) => t.def.name)).toEqual(["example_market_proverb"]);
    const result = await tools[0].run({ topic: "risk" });
    expect(result).toMatchObject({ topic: "risk", source: "El Dorado example plugin" });
    expect(typeof result.proverb).toBe("string");
  });

  describe("its Proverb topic Setting (Plugin API 1.1.0, eodgooch/OpenTerminal#177)", () => {
    it("declares a select of every topic, defaulting to any, required (Plugin API 2.4.0, #40)", async () => {
      const { api, settingDefinitions: settings } = fakeApi();
      await registerExamplePlugin(api);
      expect(settings[0]).toEqual(
        {
          key: "topic",
          label: "Proverb topic",
          description: expect.any(String),
          type: "select",
          options: [
            { value: "any", label: "Any topic" },
            "risk",
            "trend",
            "patience",
            "crowd",
          ],
          default: "any",
          required: true,
          helpUrl: "https://github.com/CrimsonCowLabs/el-dorado/blob/main/plugins/example/proverbs.js",
        }
      );
    });

    it("picks the AI tool's topic when the model doesn't ask for one, read on every call", async () => {
      const { api, aiTools: tools, settings: values } = fakeApi({ settings: { topic: "crowd" } });
      await registerExamplePlugin(api);
      expect(await tools[0].run({})).toMatchObject({ topic: "crowd" });
      values.topic = "patience";
      expect(await tools[0].run({})).toMatchObject({ topic: "patience" });
      expect(await tools[0].run({ topic: "risk" })).toMatchObject({ topic: "risk" });
    });

    it("picks the widget route's topic when the request doesn't name one", async () => {
      const { api, routers, hostedApiCalls: hostedCalls } = fakeApi({ settings: { topic: "trend" } });
      await registerExamplePlugin(api);
      await get(routers[0], "/proverb");
      await get(routers[0], "/proverb?topic=risk");
      expect(hostedCalls.map((c) => c.path)).toEqual(["/proverb?topic=trend", "/proverb?topic=risk"]);
    });
  });

  describe("its signature Settings (Plugin API 2.4.0, #40: required when another Setting says so)", () => {
    it("declares a boolean to sign proverbs, and a signature required only while it is on", async () => {
      const { api, settingDefinitions: settings } = fakeApi();
      await registerExamplePlugin(api);
      expect(settings.slice(1).map((s) => [s.key, s.type, s.required])).toEqual([
        ["sign_proverbs", "boolean", undefined],
        ["signature", "text", { when: { setting: "sign_proverbs", is: "true" } }],
      ]);
    });

    it("signs the AI tool's proverbs with the signature while signing is on", async () => {
      const { api, aiTools: tools, settings: values } = fakeApi();
      await registerExamplePlugin(api);
      expect(await tools[0].run({})).not.toHaveProperty("signedBy");
      values.sign_proverbs = "true";
      values.signature = "Ada";
      expect(await tools[0].run({})).toMatchObject({ signedBy: "Ada" });
      values.sign_proverbs = "false";
      expect(await tools[0].run({})).not.toHaveProperty("signedBy");
    });
  });

  describe("GET /proverb (ADR-0008, eodgooch/OpenTerminal#146: proxied through the plugin's hosted-API client)", () => {
    it("declares the hosted stub's /status as its client's statusPath (Plugin API 1.1.0, eodgooch/OpenTerminal#180)", () => {
      const { api, hostedApiClients } = fakeApi();
      registerExamplePlugin(api);
      expect(hostedApiClients.map((c) => c.options)).toEqual([{ statusPath: "/status" }]);
    });

    it("forwards the topic query to the hosted client and returns its data as status ok", async () => {
      const { api, routers, hostedApiCalls: hostedCalls } = fakeApi({
        hostedGet: () => ({ ok: true, data: { topic: "crowd", proverb: "buy the rumour", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: false }),
      });
      await registerExamplePlugin(api);
      const { status, body } = await get(routers[0], "/proverb?topic=crowd");
      expect(status).toBe(200);
      expect(body).toEqual({ status: "ok", topic: "crowd", proverb: "buy the rumour", servedAt: "2024-01-01T00:00:00.000Z", deprecated: false });
      expect(hostedCalls).toEqual([{ baseUrl: expect.any(String), method: "GET", path: "/proverb?topic=crowd" }]);
    });

    it("omits the topic query when none is given", async () => {
      const { api, routers, hostedApiCalls: hostedCalls } = fakeApi();
      await registerExamplePlugin(api);
      await get(routers[0], "/proverb");
      expect(hostedCalls).toEqual([{ baseUrl: expect.any(String), method: "GET", path: "/proverb" }]);
    });

    it.each([
      ["missing-key", 503],
      ["invalid-key", 401],
      ["rate-limited", 429],
      ["unreachable", 503],
    ])("maps hosted-client reason %s to HTTP %i, with no proverb data in the body", async (reason, httpStatus) => {
      const { api, routers } = fakeApi({ hostedGet: () => ({ ok: false, reason, deprecated: false }) });
      await registerExamplePlugin(api);
      const { status, body } = await get(routers[0], "/proverb");
      expect(status).toBe(httpStatus);
      expect(body).toEqual({ status: reason, deprecated: false });
    });

    it("passes a deprecated:true result through to the browser on success", async () => {
      const { api, routers } = fakeApi({
        hostedGet: () => ({ ok: true, data: { topic: "risk", proverb: "cut losses", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: true }),
      });
      await registerExamplePlugin(api);
      const { body } = await get(routers[0], "/proverb");
      expect(body.deprecated).toBe(true);
    });

    it("passes a deprecated:true result through to the browser on a classified failure", async () => {
      const { api, routers } = fakeApi({ hostedGet: () => ({ ok: false, reason: "rate-limited", deprecated: true }) });
      await registerExamplePlugin(api);
      const { body } = await get(routers[0], "/proverb");
      expect(body).toEqual({ status: "rate-limited", deprecated: true });
    });
  });
});

// Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#193, eodgooch/OpenTerminal#194). How the core asks it first and falls back is
// covered end-to-end with this plugin in server/src/plugins/exampleMarketDataSource.test.ts.
describe("its demo Market Data Source", () => {
  it("serves quotes, Price Bars and option chains, only for the made-up demo symbol", async () => {
    const { api, marketDataSources: sources } = fakeApi();
    await registerExamplePlugin(api);
    expect(sources).toHaveLength(1);
    expect(Object.keys(sources[0])).toEqual(["quotes", "priceBars", "optionChains"]);
    const quotes = await sources[0].quotes?.([DEMO_SYMBOL, "AAPL"]);
    expect(quotes).toEqual([
      expect.objectContaining({ symbol: DEMO_SYMBOL, price: expect.any(Number), previousClose: 100, currency: "USD" }),
    ]);
    expect(await sources[0].quotes?.(["AAPL", "MSFT"])).toEqual([]);
    const from = Math.floor(Date.now() / 1000) - 30 * 86_400;
    expect((await sources[0].priceBars?.({ symbol: DEMO_SYMBOL, interval: "1d", from }))?.length).toBeGreaterThan(15);
    expect(await sources[0].priceBars?.({ symbol: "AAPL", interval: "1d", from })).toEqual([]);
    expect(await sources[0].optionChains({ symbol: DEMO_SYMBOL })).toMatchObject({ symbol: DEMO_SYMBOL, delayed: false });
    expect(await sources[0].optionChains({ symbol: "AAPL" })).toBeNull();
  });

  it("has daily bars on weekdays only, and intraday bars within the session, at their interval", () => {
    // Mon 2026-11-30 .. Sun 2026-12-06, asked on Mon 2026-12-07 at noon UTC.
    const now = Date.parse("2026-12-07T12:00:00Z");
    const daily = demoBars({ symbol: DEMO_SYMBOL, interval: "1d", from: Date.parse("2026-11-30") / 1000, to: Date.parse("2026-12-07") / 1000 }, now);
    expect(daily.map((b) => new Date(b.time * 1000).toISOString().slice(0, 10))).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
    ]);
    const hourly = demoBars({ symbol: DEMO_SYMBOL, interval: "1h", from: Date.parse("2026-12-04T00:00:00Z") / 1000, to: Date.parse("2026-12-05T00:00:00Z") / 1000 }, now);
    expect(hourly.map((b) => new Date(b.time * 1000).toISOString().slice(11, 16))).toEqual(["15:00", "16:00", "17:00", "18:00", "19:00", "20:00"]);
    const minutes = demoBars({ symbol: DEMO_SYMBOL, interval: "1m", from: Date.parse("2026-12-04T14:28:00Z") / 1000, to: Date.parse("2026-12-04T14:33:00Z") / 1000 }, now);
    expect(minutes.map((b) => new Date(b.time * 1000).toISOString().slice(11, 16))).toEqual(["14:30", "14:31", "14:32"]);
    for (const b of [...daily, ...hourly, ...minutes]) expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
  });

  it("has an option chain with greeks for each of its expirations, and none for another", () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    const chain = demoOptionChain({ symbol: DEMO_SYMBOL }, now);
    expect(chain?.expirationDates).toEqual(["2026-12-18", "2027-01-15", "2027-02-12"]);
    expect(chain?.expiration).toBe("2026-12-18");
    expect(chain?.calls.map((c) => c.strike)).toEqual([90, 95, 100, 105, 110]);
    for (const c of chain?.calls ?? []) {
      expect(c.delta).toBeGreaterThan(0);
      expect(c.delta).toBeLessThan(1);
      expect(c.gamma).toBeGreaterThan(0);
      expect(c.theta).toBeLessThan(0);
      expect(c.vega).toBeGreaterThan(0);
      expect(c.impliedVolatility).toBe(0.3);
    }
    for (const p of chain?.puts ?? []) expect(p.delta).toBeLessThan(0);
    expect(demoOptionChain({ symbol: DEMO_SYMBOL, expiry: "2027-01-15" }, now)?.expiration).toBe("2027-01-15");
    expect(demoOptionChain({ symbol: DEMO_SYMBOL, expiry: "2027-01-22" }, now)).toBeNull();
  });

  it("wobbles around 100 over time, with change and change percent from the 100 previous close", () => {
    expect(demoQuote(0)).toMatchObject({ symbol: DEMO_SYMBOL, price: 100, change: 0, changePercent: 0, time: 0 });
    const later = demoQuote(15 * 60_000);
    expect(later.price).toBe(105);
    expect(later.change).toBe(5);
    expect(later.changePercent).toBe(5);
  });
});

// Plugin API 2.12.0 (#150): a start-up count kept in its Plugin data directory.
describe("its start-up count", () => {
  it("adds one on every start, keeping when it first started, and serves it at /starts", async () => {
    const first = fakeApi();
    await registerExamplePlugin(first.api);
    const { count, firstStartedAt } = JSON.parse(readFileSync(join(first.api.dataDir(), STARTS_FILE), "utf8"));
    expect(count).toBe(1);
    const again = fakeApi({ dataDir: first.api.dataDir() });
    await registerExamplePlugin(again.api);
    expect(await get(again.routers[0], "/starts")).toEqual({ status: 200, body: { count: 2, firstStartedAt } });
  });

  it("starts over from a file it didn't write, and serves no count before its first start", async () => {
    const { api, routers } = fakeApi();
    const dir = api.dataDir();
    expect(readStarts(dir)).toBeNull();
    writeFileSync(join(dir, STARTS_FILE), "not json");
    expect(readStarts(dir)).toBeNull();
    expect(recordStart(dir, new Date("2026-12-28T00:00:00.000Z"))).toEqual({ count: 1, firstStartedAt: "2026-12-28T00:00:00.000Z" });
    await registerExamplePlugin(api);
    writeFileSync(join(dir, STARTS_FILE), "{}");
    expect(await get(routers[0], "/starts")).toEqual({ status: 200, body: { count: 0, firstStartedAt: null } });
  });
});

describe("its Indicator (Plugin API 2.12.0, #162)", () => {
  it("registers Momentum, in a pane of its own", async () => {
    const { api, indicators } = fakeApi();
    await registerExamplePlugin(api);
    expect(indicators).toEqual([MOMENTUM_INDICATOR]);
    expect(MOMENTUM_INDICATOR).toMatchObject({ id: "momentum", placement: "pane", parameters: [{ key: "length", default: 10 }] });
  });

  it("is each close less the close Length bars before, null until there is one", () => {
    const bars = [10, 11, 13, 12, 15].map((close, i) => ({ time: i, open: close, high: close, low: close, close, volume: 0 }));
    const { momentum } = /** @type {{ momentum: (number | null)[] }} */ (MOMENTUM_INDICATOR.calculate({ bars, params: { length: 2 }, anchor: 0 }));
    expect(momentum).toEqual([null, null, 3, 1, 2]);
    expect(MOMENTUM_INDICATOR.lookback({ length: 2 })).toBe(2);
  });
});

describe("its Chart Overlay (Plugin API 2.12.0, #164)", () => {
  it("registers Proverbs", async () => {
    const { api, chartOverlays } = fakeApi();
    await registerExamplePlugin(api);
    expect(chartOverlays).toEqual([PROVERBS_OVERLAY]);
    expect(PROVERBS_OVERLAY).toMatchObject({ id: "proverbs", label: "P" });
  });

  it("marks a proverb on the first day of each of the last twelve months", () => {
    const events = proverbEvents(new Date("2026-03-15T12:00:00Z"));
    expect(events).toHaveLength(PROVERB_MONTHS);
    expect(events[0]).toEqual({
      date: "2025-04-01",
      title: "A crowd proverb",
      details: ["Be fearful when others are greedy, and greedy when others are fearful."],
    });
    expect(events.at(-1)?.date).toBe("2026-03-01");
    expect(events.map((e) => e.date)).toEqual([...events.map((e) => e.date)].sort());
  });
});

describe("pickProverb", () => {
  it("falls back to any topic for an unknown one", () => {
    expect(pickProverb("nonsense", () => 0)).toEqual({ topic: "risk", proverb: "Cut your losses short and let your winners run." });
  });
});
