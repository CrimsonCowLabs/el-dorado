import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEED_CHANNEL, QUOTE_TOKEN_RENEW_MS, createDxLinkStream, shareDxLinkStream } from "./dxlink.js";
import { fakeWebSocketClass } from "./testing/fakeTastytrade.js";

function setup({ quoteToken } = {}) {
  const { WebSocket, sockets } = fakeWebSocketClass();
  let n = 0;
  const tokens = quoteToken ?? vi.fn(async () => ({ token: `quote-${++n}`, url: "wss://dxlink.test/realtime", level: "api", delayed: false }));
  const events = [];
  const stream = createDxLinkStream({ quoteToken: tokens, WebSocket, onEvent: (e) => events.push(e), log: () => {} });
  return { stream, sockets, tokens, events };
}

/** Lets the stream's awaited quote-token fetch settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the DXLink stream", () => {
  it("doesn't connect until a symbol is wanted", async () => {
    const { sockets, tokens, stream } = setup();
    stream.setSymbols([]);
    await settle();
    expect(sockets).toHaveLength(0);
    expect(tokens).not.toHaveBeenCalled();
  });

  it("runs the handshake in order and subscribes the wanted symbols on a COMPACT feed channel", async () => {
    const { stream, sockets } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    const ws = sockets[0];
    expect(ws.url).toBe("wss://dxlink.test/realtime");
    ws.handshake();
    expect(ws.sent.map((m) => m.type)).toEqual(["SETUP", "AUTH", "CHANNEL_REQUEST", "FEED_SETUP", "FEED_SUBSCRIPTION"]);
    expect(ws.sent[0]).toMatchObject({ channel: 0, keepaliveTimeout: 60, acceptKeepaliveTimeout: 60 });
    expect(ws.sent[1]).toEqual({ type: "AUTH", channel: 0, token: "quote-1" });
    expect(ws.sent[2]).toEqual({ type: "CHANNEL_REQUEST", channel: FEED_CHANNEL, service: "FEED", parameters: { contract: "AUTO" } });
    expect(ws.sent[3]).toMatchObject({ channel: FEED_CHANNEL, acceptDataFormat: "COMPACT" });
    expect(ws.sent[4]).toEqual({
      type: "FEED_SUBSCRIPTION",
      channel: FEED_CHANNEL,
      reset: true,
      add: [
        { type: "Quote", symbol: "AAPL" },
        { type: "Trade", symbol: "AAPL" },
        { type: "Summary", symbol: "AAPL" },
      ],
    });
    expect(stream.status()).toBe("ready");
  });

  it("parses COMPACT FEED_DATA, several events to one batch, NaN as null", async () => {
    const { stream, sockets, events } = setup();
    stream.setSymbols(["AAPL", "MSFT"]);
    await settle();
    sockets[0].handshake();
    sockets[0].server({
      type: "FEED_DATA",
      channel: FEED_CHANNEL,
      data: [
        "Quote",
        ["Quote", "AAPL", 210.5, 210.6, 2, 1, "Quote", "MSFT", "NaN", 400.1, 0, 3],
        "Trade",
        ["Trade", "AAPL", 210.55, 35348839, 1714426405535],
      ],
    });
    expect(events).toEqual([
      { type: "Quote", symbol: "AAPL", bidPrice: 210.5, askPrice: 210.6, bidSize: 2, askSize: 1 },
      { type: "Quote", symbol: "MSFT", bidPrice: null, askPrice: 400.1, bidSize: 0, askSize: 3 },
      { type: "Trade", symbol: "AAPL", price: 210.55, dayVolume: 35348839, time: 1714426405535 },
    ]);
  });

  it("subscribes and unsubscribes only the difference when the wanted symbols change", async () => {
    const { stream, sockets } = setup();
    stream.setSymbols(["AAPL", "MSFT"]);
    await settle();
    const ws = sockets[0];
    ws.handshake();
    stream.setSymbols(["MSFT", "TSLA"]);
    const last = ws.sentOf("FEED_SUBSCRIPTION").at(-1);
    expect(last.add).toEqual([
      { type: "Quote", symbol: "TSLA" },
      { type: "Trade", symbol: "TSLA" },
      { type: "Summary", symbol: "TSLA" },
    ]);
    expect(last.remove).toEqual([
      { type: "Quote", symbol: "AAPL" },
      { type: "Trade", symbol: "AAPL" },
      { type: "Summary", symbol: "AAPL" },
    ]);
    expect(last.reset).toBeUndefined();
  });

  it("closes the session when no symbol is wanted any more", async () => {
    const { stream, sockets } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    sockets[0].handshake();
    stream.setSymbols([]);
    expect(sockets[0].readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
    expect(stream.status()).toBe("idle");
  });

  it("sends a KEEPALIVE every 30 seconds", async () => {
    const { stream, sockets } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    sockets[0].handshake();
    await vi.advanceTimersByTimeAsync(30_000);
    sockets[0].server({ type: "KEEPALIVE", channel: 0 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets[0].sentOf("KEEPALIVE")).toEqual([
      { type: "KEEPALIVE", channel: 0 },
      { type: "KEEPALIVE", channel: 0 },
    ]);
  });

  it("drops a session that has gone silent past the 60-second keepalive timeout, and reconnects", async () => {
    const { stream, sockets } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    sockets[0].handshake();
    await vi.advanceTimersByTimeAsync(95_000);
    expect(sockets[0].readyState).toBe(3);
    expect(sockets.length).toBeGreaterThan(1);
  });

  it("reconnects after a drop with the same quote token, and resubscribes", async () => {
    const { stream, sockets, tokens } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    sockets[0].handshake();
    sockets[0].drop();
    expect(stream.status()).toBe("connecting");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(2);
    sockets[1].handshake();
    expect(sockets[1].sentOf("AUTH")[0].token).toBe("quote-1");
    expect(sockets[1].sentOf("FEED_SUBSCRIPTION")[0]).toMatchObject({ reset: true, add: expect.arrayContaining([{ type: "Quote", symbol: "AAPL" }]) });
    expect(tokens).toHaveBeenCalledTimes(1);
  });

  it("renews the quote token before its 24 hours are up, on a fresh session", async () => {
    expect(QUOTE_TOKEN_RENEW_MS).toBeLessThan(24 * 3_600_000);
    const { stream, sockets, tokens } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    // Keep the session talking, so only the renewal ends it.
    const chatter = setInterval(() => sockets.at(-1).server({ type: "KEEPALIVE", channel: 0 }), 20_000);
    sockets[0].handshake();
    await vi.advanceTimersByTimeAsync(QUOTE_TOKEN_RENEW_MS + 1_000);
    clearInterval(chatter);
    expect(tokens).toHaveBeenCalledTimes(2);
    expect(sockets[0].readyState).toBe(3);
    sockets.at(-1).handshake();
    expect(sockets.at(-1).sentOf("AUTH")[0].token).toBe("quote-2");
  });

  it("gets a new quote token when DXLink refuses the one it has", async () => {
    const { stream, sockets, tokens } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    const ws = sockets[0];
    ws.open();
    ws.server({ type: "AUTH_STATE", channel: 0, state: "UNAUTHORIZED" });
    ws.server({ type: "AUTH_STATE", channel: 0, state: "UNAUTHORIZED" });
    expect(ws.readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tokens).toHaveBeenCalledTimes(2);
  });

  it("reports why it can't connect, and keeps retrying with backoff", async () => {
    const err = Object.assign(new Error("Set the production client secret and refresh token in Settings › tastytrade."), {
      reason: "missing-credentials",
    });
    const quoteToken = vi.fn(async () => {
      throw err;
    });
    const { stream, sockets } = setup({ quoteToken });
    stream.setSymbols(["AAPL"]);
    await settle();
    expect(stream.status()).toBe("failed");
    expect(stream.lastError()).toBe(err);
    expect(sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(quoteToken).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(quoteToken).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(quoteToken).toHaveBeenCalledTimes(3);
  });

  it("stops for good on close()", async () => {
    const { stream, sockets } = setup();
    stream.setSymbols(["AAPL"]);
    await settle();
    sockets[0].handshake();
    stream.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].readyState).toBe(3);
  });

  it("asks for Candle and Greeks fields too, and parses a Candle with its snapshot flags", async () => {
    const { stream, sockets, events } = setup();
    stream.setSubscriptions("bars", [{ type: "Candle", symbol: "AAPL{=5m,tho=true}", fromTime: 1_714_400_000_000 }]);
    await settle();
    const ws = sockets[0];
    ws.handshake();
    const setupMessage = ws.sentOf("FEED_SETUP")[0];
    expect(setupMessage.acceptEventFields.Candle).toEqual(["eventType", "eventSymbol", "eventFlags", "time", "open", "high", "low", "close", "volume"]);
    expect(setupMessage.acceptEventFields.Greeks).toEqual(["eventType", "eventSymbol", "volatility", "delta", "gamma", "theta", "vega"]);
    expect(ws.sentOf("FEED_SUBSCRIPTION")[0].add).toEqual([{ type: "Candle", symbol: "AAPL{=5m,tho=true}", fromTime: 1_714_400_000_000 }]);
    ws.server({
      type: "FEED_DATA",
      channel: FEED_CHANNEL,
      data: ["Candle", ["Candle", "AAPL{=5m,tho=true}", 12, 1714426200000, 210, 211, 209.5, 210.5, 12000]],
    });
    expect(events).toEqual([
      { type: "Candle", symbol: "AAPL{=5m,tho=true}", eventFlags: 12, time: 1714426200000, open: 210, high: 211, low: 209.5, close: 210.5, volume: 12000 },
    ]);
  });

  it("subscribes the union of what every consumer wants, and releases only one consumer's part", async () => {
    const { WebSocket, sockets } = fakeWebSocketClass();
    const quoteToken = async () => ({ token: "q", url: "wss://dxlink.test/realtime", level: "api", delayed: false });
    const feed = shareDxLinkStream((onEvent) => createDxLinkStream({ quoteToken, WebSocket, onEvent, log: () => {} }));
    const seenByQuotes = [];
    const seenByOptions = [];
    const quotes = feed.consumer((e) => seenByQuotes.push(e));
    const options = feed.consumer((e) => seenByOptions.push(e));
    quotes.setSymbols(["SPY"]);
    options.setSubscriptions([
      { type: "Quote", symbol: "SPY" },
      { type: "Greeks", symbol: ".SPY250117C500" },
    ]);
    await settle();
    expect(sockets).toHaveLength(1);
    const ws = sockets[0];
    ws.handshake();
    expect(ws.sentOf("FEED_SUBSCRIPTION")[0].add).toEqual([
      { type: "Quote", symbol: "SPY" },
      { type: "Trade", symbol: "SPY" },
      { type: "Summary", symbol: "SPY" },
      { type: "Greeks", symbol: ".SPY250117C500" },
    ]);
    ws.server({ type: "FEED_DATA", channel: FEED_CHANNEL, data: ["Quote", ["Quote", "SPY", 500, 500.1, 1, 1]] });
    expect(seenByQuotes).toHaveLength(1);
    expect(seenByOptions).toHaveLength(1);

    // SPY's Quote is still wanted by the quote consumer, so only the Greeks go.
    options.close();
    expect(ws.sentOf("FEED_SUBSCRIPTION").at(-1)).toEqual({
      type: "FEED_SUBSCRIPTION",
      channel: FEED_CHANNEL,
      remove: [{ type: "Greeks", symbol: ".SPY250117C500" }],
    });
    ws.server({ type: "FEED_DATA", channel: FEED_CHANNEL, data: ["Quote", ["Quote", "SPY", 500, 500.1, 1, 1]] });
    expect(seenByOptions).toHaveLength(1);
    quotes.setSymbols([]);
    expect(ws.readyState).toBe(3);
  });

  it("says whether its quote token is for the delayed feed, to every consumer", async () => {
    const { WebSocket } = fakeWebSocketClass();
    const quoteToken = async () => ({ token: "q", url: "wss://dxlink.test/delayed", level: "demo", delayed: true });
    const feed = shareDxLinkStream((onEvent) => createDxLinkStream({ quoteToken, WebSocket, onEvent, log: () => {} }));
    const options = feed.consumer(() => {});
    expect(options.delayed()).toBeNull();
    options.setSubscriptions([{ type: "Greeks", symbol: ".SPY250117C500" }]);
    await settle();
    expect(options.delayed()).toBe(true);
    feed.close();
  });
});
