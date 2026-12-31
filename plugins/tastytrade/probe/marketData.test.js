import { describe, expect, it, vi } from "vitest";
import { fakeFetch, fakeWebSocketClass, json, quoteTokenResponse, tokenResponse } from "../testing/fakeTastytrade.js";
import { createSecretKeeper } from "./secrets.js";
import { createMarketDataApi, PROBE_EVENT_FIELDS, readCurrentSession, readMarketDataByType, runMarketData } from "./marketData.js";

const CREDENTIALS = { clientSecret: "fake-client-secret-123", refreshToken: "fake-refresh-token-456" };
// Monday 2026-12-14, 11:00 ET.
const NOW = new Date("2026-12-14T16:00:00Z");

/** One COMPACT event in PROBE_EVENT_FIELDS' order. */
function compact(type, values) {
  return PROBE_EVENT_FIELDS[type].map((field) => values[field] ?? (field === "eventType" ? type : "NaN"));
}

function routes(over = {}) {
  return fakeFetch({
    "POST /oauth/token": () => tokenResponse("fake-access-token-789"),
    "GET /api-quote-tokens": () => quoteTokenResponse("fake-quote-token-000"),
    "GET /market-data/by-type": () =>
      json(200, {
        data: {
          items: [
            {
              symbol: "SPY",
              "instrument-type": "Equity",
              last: "600.1",
              "last-ext": "601.5",
              "last-mkt": "600.1",
              open: "598.0",
              "day-high-price": "602.0",
              "day-low-price": "597.5",
              volume: "1234567",
              "summary-date": "2026-12-14",
              "updated-at": "2026-12-14T16:00:00.000Z",
              "last-trade-time": 1765728000000,
              bid: "600.0",
            },
          ],
        },
      }),
    "GET /market-time/equities/sessions/current": () =>
      json(200, {
        data: {
          "start-at": "2026-12-14T09:00:00.000Z",
          "open-at": "2026-12-14T14:30:00.000Z",
          "close-at": "2026-12-14T21:00:00.000Z",
          "close-at-ext": "2026-12-15T01:00:00.000Z",
          state: "Open",
          instrument: "Equity",
          "next-session": { "start-at": "2026-12-15T09:00:00.000Z", "open-at": "2026-12-15T14:30:00.000Z", "close-at": "2026-12-15T21:00:00.000Z", "close-at-ext": "2026-12-16T01:00:00.000Z" },
          "previous-session": { "start-at": "2026-12-11T09:00:00.000Z", "open-at": "2026-12-11T14:30:00.000Z", "close-at": "2026-12-11T21:00:00.000Z", "close-at-ext": "2026-12-12T01:00:00.000Z" },
        },
      }),
    ...over,
  });
}

/** Plays DXLink: the handshake, then each candle snapshot and a few trades. */
async function playDxLink(sockets) {
  await vi.waitFor(() => expect(sockets.length).toBe(1));
  const socket = sockets[0];
  socket.handshake();
  const sub = socket.sentOf("FEED_SUBSCRIPTION").at(-1);
  const candles = [
    // 2026-12-13 20:05 ET, Sunday evening: inside the 20:00–04:00 window.
    { eventSymbol: "SPY{=5m}", eventFlags: 4, time: Date.parse("2026-12-14T01:05:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 1200 },
    // 2026-12-14 03:55 ET: inside.
    { eventSymbol: "SPY{=5m}", eventFlags: 0, time: Date.parse("2026-12-14T08:55:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 300 },
    // 2026-12-14 10:00 ET: outside.
    { eventSymbol: "SPY{=5m}", eventFlags: 8, time: Date.parse("2026-12-14T15:00:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 90000 },
    { eventSymbol: "SPY{=d}", eventFlags: 12, time: Date.parse("2026-12-14T05:00:00Z"), open: 598, high: 602, low: 597, close: 600, volume: 5e7 },
    { eventSymbol: "SPY{=d,tho=true}", eventFlags: 12, time: Date.parse("2026-12-14T05:00:00Z"), open: 599, high: 601, low: 598, close: 600, volume: 4e7 },
    // 1h with a=s, echoed in dxFeed's spelling with the attributes reordered: on the half hour.
    { eventSymbol: "SPY{=h,tho=true,a=s}", eventFlags: 4, time: Date.parse("2026-12-14T14:30:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 5e6 },
    { eventSymbol: "SPY{=h,tho=true,a=s}", eventFlags: 0, time: Date.parse("2026-12-14T15:30:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 4e6 },
    { eventSymbol: "SPY{=h,tho=true,a=s}", eventFlags: 8, time: Date.parse("2026-12-15T14:30:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 5e6 },
    // 1h without a=s: on the clock hour.
    { eventSymbol: "SPY{=h,tho=true}", eventFlags: 4, time: Date.parse("2026-12-14T14:00:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 2e6 },
    { eventSymbol: "SPY{=h,tho=true}", eventFlags: 8, time: Date.parse("2026-12-14T15:00:00Z"), open: 600, high: 601, low: 599, close: 600.5, volume: 6e6 },
  ];
  socket.server({ type: "FEED_DATA", channel: 1, data: ["Candle", candles.flatMap((c) => compact("Candle", c))] });
  socket.server({ type: "FEED_DATA", channel: 1, data: ["TradeETH", compact("TradeETH", { eventSymbol: "SPY", price: 601.5, size: 10, time: 1 })] });
  socket.server({ type: "FEED_DATA", channel: 1, data: ["Trade", compact("Trade", { eventSymbol: "SPY", price: 600.1, size: 5, time: 2 })] });
  return { socket, sub };
}

async function run(fetch = routes()) {
  const { WebSocket, sockets } = fakeWebSocketClass();
  const running = runMarketData({ fetch, WebSocket, credentials: CREDENTIALS, now: () => NOW, tradeWaitMs: 30, candleWaitMs: 1_000 });
  const played = await playDxLink(sockets);
  return { result: await running, ...played, fetch };
}

describe("market-data mode", () => {
  it("sends every request through the guard, the two REST reads included", async () => {
    const { result, fetch } = await run();
    const paths = result.requests.map((r) => `${r.method} ${r.path}`);
    expect(paths).toEqual(expect.arrayContaining(["GET /market-data/by-type?equity=SPY", "GET /market-time/equities/sessions/current", "GET /api-quote-tokens", "POST /oauth/token"]));
    // Everything sent went through the guard: nothing reached fetch without being on its list.
    expect(fetch.calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`)).toEqual(paths);
  });

  it("makes the two REST reads on the same client that refuses an orders path", async () => {
    const fetch = routes({ "GET /accounts/5WT0001/orders/live": () => json(200, { data: { items: [] } }) });
    const exchanges = [];
    const api = createMarketDataApi({ fetch, credentials: CREDENTIALS, secrets: createSecretKeeper(CREDENTIALS), exchanges });
    expect((await readMarketDataByType(api)).fields.lastExt).toBe("601.5");
    expect((await readCurrentSession(api)).fields.state).toBe("Open");
    await expect(api.get("/accounts/5WT0001/orders/live", { backoff: false })).rejects.toThrow(/never requests an orders path/);
    expect(fetch.calls.map((c) => new URL(c.url).pathname)).toEqual(["/oauth/token", "/market-data/by-type", "/market-time/equities/sessions/current"]);
    expect(exchanges.map((e) => e.path)).not.toContain("/accounts/5WT0001/orders/live");
  });

  it("records the REST market data and tastytrade's current session", async () => {
    const { result } = await run();
    expect(result.marketDataByType.fields).toEqual({
      last: "600.1",
      lastExt: "601.5",
      lastMkt: "600.1",
      open: "598.0",
      dayHighPrice: "602.0",
      dayLowPrice: "597.5",
      volume: "1234567",
      summaryDate: "2026-12-14",
      updatedAt: "2026-12-14T16:00:00.000Z",
      lastTradeTime: 1765728000000,
    });
    expect(result.sessionsCurrent.fields).toEqual({
      "start-at": "2026-12-14T09:00:00.000Z",
      "open-at": "2026-12-14T14:30:00.000Z",
      "close-at": "2026-12-14T21:00:00.000Z",
      "close-at-ext": "2026-12-15T01:00:00.000Z",
      state: "Open",
      "next-session": { "start-at": "2026-12-15T09:00:00.000Z", "open-at": "2026-12-15T14:30:00.000Z", "close-at": "2026-12-15T21:00:00.000Z", "close-at-ext": "2026-12-16T01:00:00.000Z" },
      "previous-session": { "start-at": "2026-12-11T09:00:00.000Z", "open-at": "2026-12-11T14:30:00.000Z", "close-at": "2026-12-11T21:00:00.000Z", "close-at-ext": "2026-12-12T01:00:00.000Z" },
    });
  });

  it("asks for 5m bars without tho from the last Sunday 20:00 ET, and marks those from 20:00 to 04:00 ET", async () => {
    const { result, sub } = await run();
    expect(sub.add).toEqual(
      expect.arrayContaining([
        { type: "Candle", symbol: "SPY{=5m}", fromTime: Date.parse("2026-12-14T01:00:00Z") },
        expect.objectContaining({ type: "Candle", symbol: "SPY{=1d}" }),
        expect.objectContaining({ type: "Candle", symbol: "SPY{=1d,tho=true}" }),
        { type: "Trade", symbol: "SPY" },
        { type: "TradeETH", symbol: "SPY" },
      ])
    );
    const bars = result.candles["SPY{=5m}"].bars;
    expect(bars.map((b) => [b.et, b.volume, b.overnightWindow, b.marketSession])).toEqual([
      ["2026-12-13 20:05", 1200, true, "closed"],
      ["2026-12-14 03:55", 300, true, "overnight"],
      ["2026-12-14 10:00", 90000, false, "core"],
    ]);
    expect(result.candles["SPY{=5m}"].snapshot).toBe("complete");
    expect(result.candles["SPY{=1d}"].bars).toHaveLength(1);
    expect(result.candles["SPY{=1d,tho=true}"].bars[0].volume).toBe(4e7);
  });

  it("asks for the plugin's 1h bars beside 1h bars without a=s, and tallies the ET times they start at (#179)", async () => {
    const { result, sub } = await run();
    const sunday = Date.parse("2026-12-14T01:00:00Z");
    expect(sub.add).toEqual(
      expect.arrayContaining([
        { type: "Candle", symbol: "SPY{=1h,a=s,tho=true}", fromTime: sunday },
        { type: "Candle", symbol: "SPY{=1h,tho=true}", fromTime: sunday },
      ])
    );
    expect(result.candles["SPY{=1h,a=s,tho=true}"]).toMatchObject({ snapshot: "complete", startTimes: { "09:30": 2, "10:30": 1 } });
    expect(result.candles["SPY{=1h,tho=true}"]).toMatchObject({ snapshot: "complete", startTimes: { "09:00": 1, "10:00": 1 } });
    expect(result.candles["SPY{=1h,a=s,tho=true}"].bars.map((b) => b.marketSession)).toEqual(["core", "core", "core"]);
    expect(result.candles["SPY{=5m}"]).not.toHaveProperty("startTimes");
  });

  it("records the Trade and TradeETH events that arrive", async () => {
    const { result } = await run();
    expect(result.trades.TradeETH).toEqual([expect.objectContaining({ price: 601.5, size: 10 })]);
    expect(result.trades.Trade).toEqual([expect.objectContaining({ price: 600.1, size: 5 })]);
  });

  it("goes on with the rest when one REST read fails", async () => {
    const { result } = await run(routes({ "GET /market-data/by-type": () => json(404, { error: { code: "not_found", message: "Not found" } }) }));
    expect(result.marketDataByType.error).toMatch(/HTTP 404/);
    expect(result.sessionsCurrent.fields.state).toBe("Open");
  });
});
