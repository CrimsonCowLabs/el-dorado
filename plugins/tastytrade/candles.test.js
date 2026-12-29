import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { candleSymbol, createPriceBarSource } from "./candles.js";

const BEGIN = 0x04;
const END = 0x08;
const SNIP = 0x10;
const REMOVE = 0x02;

/** A stand-in for one consumer of the shared DXLink stream. */
function fakeConsumer() {
  const consumer = {
    subscriptions: [],
    history: [],
    onEvent: null,
    state: "ready",
    error: undefined,
    setSymbols: () => {},
    setSubscriptions(subs) {
      consumer.subscriptions = [...subs];
      consumer.history.push(consumer.subscriptions);
    },
    status: () => consumer.state,
    lastError: () => consumer.error,
    close: vi.fn(),
    candle(symbol, time, [open, high, low, close, volume], flags = 0) {
      consumer.onEvent({ type: "Candle", symbol, eventFlags: flags, time, open, high, low, close, volume });
    },
  };
  return consumer;
}

function setup(options = {}) {
  const stream = fakeConsumer();
  const source = createPriceBarSource({
    createStream: (onEvent) => {
      stream.onEvent = onEvent;
      return stream;
    },
    ...options,
  });
  return { stream, source };
}

const T0 = 1_714_400_000; // 2024-04-29T14:13:20Z
const at = (sec) => sec * 1000;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("tastytrade Price Bars", () => {
  it("names regular-hours candles at each Bar Interval the core stores", () => {
    expect(candleSymbol("AAPL", "1m")).toBe("AAPL{=1m,tho=true}");
    expect(candleSymbol("AAPL", "5m")).toBe("AAPL{=5m,tho=true}");
    expect(candleSymbol("AAPL", "1h")).toBe("AAPL{=1h,a=s,tho=true}");
    expect(candleSymbol("BRK/B", "1d")).toBe("BRK/B{=1d,tho=true}");
  });

  it("subscribes from the range's start, answers once the snapshot ends, oldest first, and unsubscribes", async () => {
    const { stream, source } = setup();
    const pending = source.priceBars({ symbol: "AAPL", interval: "5m", from: T0 });
    expect(stream.subscriptions).toEqual([{ type: "Candle", symbol: "AAPL{=5m,tho=true}", fromTime: at(T0) }]);
    // dxFeed sends a snapshot newest first.
    stream.candle("AAPL{=5m,tho=true}", at(T0 + 600), [3, 4, 2, 3.5, 30], BEGIN);
    stream.candle("AAPL{=5m,tho=true}", at(T0 + 300), [2, 3, 1, 2.5, 20]);
    stream.candle("AAPL{=5m,tho=true}", at(T0), [1, 2, 0.5, 1.5, 10], END);
    await expect(pending).resolves.toEqual([
      { time: T0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
      { time: T0 + 300, open: 2, high: 3, low: 1, close: 2.5, volume: 20 },
      { time: T0 + 600, open: 3, high: 4, low: 2, close: 3.5, volume: 30 },
    ]);
    expect(stream.subscriptions).toEqual([]);
  });

  it("matches DXLink's spelling of the candle symbol, whatever order its attributes come in", async () => {
    const { stream, source } = setup();
    const pending = source.priceBars({ symbol: "AAPL", interval: "1h", from: T0 });
    stream.candle("AAPL{=h,tho=true,a=s}", at(T0), [1, 2, 0.5, 1.5, 10], BEGIN | END);
    await expect(pending).resolves.toEqual([{ time: T0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }]);
  });

  it("keeps only bars in the range, drops removed and empty candles, and starts again on a new snapshot", async () => {
    const { stream, source } = setup();
    const pending = source.priceBars({ symbol: "AAPL", interval: "5m", from: T0, to: T0 + 600 });
    const sym = "AAPL{=5m,tho=true}";
    stream.candle(sym, at(T0 + 900), [9, 9, 9, 9, 9], BEGIN);
    // A reconnect resubscribes, and the snapshot starts over.
    stream.candle(sym, at(T0 + 600), [3, 4, 2, 3.5, 30], BEGIN);
    stream.candle(sym, at(T0 + 300), [2, 3, 1, 2.5, 20]);
    stream.candle(sym, at(T0 + 300), [null, null, null, null, null], REMOVE);
    stream.candle(sym, at(T0), [1, 2, 0.5, 1.5, null], END);
    await expect(pending).resolves.toEqual([{ time: T0, open: 1, high: 2, low: 0.5, close: 1.5, volume: null }]);
  });

  it("stamps a 1d bar with the UTC midnight of its trading day", async () => {
    const { stream, source } = setup();
    const day = Date.UTC(2024, 3, 29) / 1000;
    const pending = source.priceBars({ symbol: "AAPL", interval: "1d", from: day });
    // dxFeed may stamp a daily Candle at midnight New York time.
    stream.candle("AAPL{=1d,tho=true}", at(day + 4 * 3600), [1, 2, 0.5, 1.5, 10], BEGIN | END);
    await expect(pending).resolves.toEqual([{ time: day, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }]);
  });

  it("fails a snapshot DXLink cut short, so the core doesn't store a part of the history as all of it", async () => {
    const { stream, source } = setup();
    const pending = source.priceBars({ symbol: "IBM", interval: "1d", from: 0 });
    stream.candle("IBM{=1d,tho=true}", at(Date.UTC(1994, 0, 3) / 1000), [1, 2, 0.5, 1.5, 10], BEGIN | SNIP);
    await expect(pending).rejects.toThrow(/cut short/);
    expect(stream.subscriptions).toEqual([]);
  });

  it("fails, and unsubscribes, when the snapshot doesn't end before its deadline", async () => {
    const { stream, source } = setup({ waitMs: 4_000 });
    const pending = source.priceBars({ symbol: "AAPL", interval: "5m", from: T0 });
    const sharing = source.priceBars({ symbol: "AAPL", interval: "5m", from: T0 + 300 });
    stream.candle("AAPL{=5m,tho=true}", at(T0 + 300), [2, 3, 1, 2.5, 20], BEGIN);
    const settled = expect(pending).rejects.toThrow(/didn't finish within 4s/);
    const sharedSettled = expect(sharing).rejects.toThrow(/didn't finish within 4s/);
    await vi.advanceTimersByTimeAsync(4_000);
    await settled;
    await sharedSettled;
    expect(stream.subscriptions).toEqual([]);
  });

  it("answers nothing for a symbol it doesn't serve, and never subscribes", async () => {
    const { stream, source } = setup();
    await expect(source.priceBars({ symbol: "^GSPC", interval: "1d", from: T0 })).resolves.toEqual([]);
    expect(stream.history).toEqual([]);
  });

  it("fails at once with the stream's reason while it can't connect", async () => {
    const { stream, source } = setup();
    stream.state = "failed";
    stream.error = new Error("Set the production client secret and refresh token in Settings › tastytrade.");
    await expect(source.priceBars({ symbol: "AAPL", interval: "1d", from: T0 })).rejects.toThrow(/client secret/);
  });

  it("holds at most maxCandles Candle subscriptions at once, under tastytrade's 100", async () => {
    const { stream, source } = setup({ maxCandles: 2 });
    const a = source.priceBars({ symbol: "AAPL", interval: "5m", from: T0 });
    const b = source.priceBars({ symbol: "MSFT", interval: "5m", from: T0 });
    await expect(source.priceBars({ symbol: "TSLA", interval: "5m", from: T0 })).rejects.toThrow(/Candle subscriptions/);
    expect(stream.subscriptions.map((s) => s.symbol)).toEqual(["AAPL{=5m,tho=true}", "MSFT{=5m,tho=true}"]);
    stream.candle("AAPL{=5m,tho=true}", at(T0), [1, 2, 0.5, 1.5, 10], BEGIN | END);
    stream.candle("MSFT{=5m,tho=true}", at(T0), [1, 2, 0.5, 1.5, 10], BEGIN | END);
    await Promise.all([a, b]);
    expect(stream.subscriptions).toEqual([]);
  });

  it("shares a request already collecting the same candles from as far back", async () => {
    const { stream, source } = setup();
    const first = source.priceBars({ symbol: "AAPL", interval: "5m", from: T0 });
    const second = source.priceBars({ symbol: "AAPL", interval: "5m", from: T0 + 300 });
    expect(stream.subscriptions).toHaveLength(1);
    stream.candle("AAPL{=5m,tho=true}", at(T0 + 300), [2, 3, 1, 2.5, 20], BEGIN);
    stream.candle("AAPL{=5m,tho=true}", at(T0), [1, 2, 0.5, 1.5, 10], END);
    expect(await first).toHaveLength(2);
    expect(await second).toEqual([{ time: T0 + 300, open: 2, high: 3, low: 1, close: 2.5, volume: 20 }]);
  });
});
