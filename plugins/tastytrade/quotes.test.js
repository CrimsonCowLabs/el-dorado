import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQuoteSource, toStreamerSymbol } from "./quotes.js";

/** A stand-in DXLink stream: records what it was told to stream, and lets a test push events. */
function fakeStream() {
  const stream = {
    symbols: [],
    onEvent: null,
    state: "ready",
    error: undefined,
    setSymbols(symbols) {
      stream.symbols = [...symbols];
    },
    status: () => stream.state,
    lastError: () => stream.error,
    close: vi.fn(),
    emit(event) {
      stream.onEvent(event);
    },
  };
  return stream;
}

function setup(options = {}) {
  const stream = fakeStream();
  const source = createQuoteSource({
    createStream: (onEvent) => {
      stream.onEvent = onEvent;
      return stream;
    },
    waitMs: 2_000,
    ...options,
  });
  return { stream, source };
}

function aaplEvents(stream) {
  stream.emit({ type: "Summary", symbol: "AAPL", dayOpenPrice: 208.69, dayHighPrice: 212.24, dayLowPrice: 208.37, prevDayClosePrice: 200 });
  stream.emit({ type: "Quote", symbol: "AAPL", bidPrice: 210.5, askPrice: 210.6, bidSize: 2, askSize: 1 });
  stream.emit({ type: "Trade", symbol: "AAPL", price: 210, dayVolume: 35348839, time: 1714426405535 });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("tastytrade quotes", () => {
  it("maps plain US equity symbols to DXLink's and leaves out the rest", () => {
    expect(toStreamerSymbol("AAPL")).toBe("AAPL");
    expect(toStreamerSymbol("BRK-B")).toBe("BRK/B");
    expect(toStreamerSymbol("BRK.B")).toBe("BRK/B");
    for (const other of ["^GSPC", "BTC-USD", "EURUSD=X", "ES=F", "aapl", "TOOLONGSYMBOL", "7203.T"]) {
      expect(toStreamerSymbol(other)).toBeNull();
    }
  });

  it("subscribes only to the symbols the core asked for, and answers once their first events arrive", async () => {
    const { stream, source } = setup();
    const pending = source.quotes(["AAPL", "^GSPC"]);
    expect(stream.symbols).toEqual(["AAPL"]);
    aaplEvents(stream);
    await expect(pending).resolves.toEqual([
      {
        symbol: "AAPL",
        price: 210,
        bid: 210.5,
        ask: 210.6,
        open: 208.69,
        high: 212.24,
        low: 208.37,
        previousClose: 200,
        change: 10,
        changePercent: 5,
        volume: 35348839,
        currency: "USD",
        time: 1714426405535,
      },
    ]);
  });

  it("answers at once from the stream's latest values for a symbol already streaming", async () => {
    const { stream, source } = setup();
    const first = source.quotes(["AAPL"]);
    aaplEvents(stream);
    await first;
    stream.emit({ type: "Trade", symbol: "AAPL", price: 211, dayVolume: 35400000, time: 1714426406000 });
    const [quote] = await source.quotes(["AAPL"]);
    expect(quote).toMatchObject({ price: 211, volume: 35400000, change: 11 });
  });

  it("uses the bid/ask midpoint while there is no trade yet", async () => {
    const { stream, source } = setup();
    const pending = source.quotes(["MSFT"]);
    stream.emit({ type: "Quote", symbol: "MSFT", bidPrice: 400, askPrice: 401, bidSize: 1, askSize: 1 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await pending)[0]).toMatchObject({ symbol: "MSFT", price: 400.5 });
  });

  it("serves a class-share symbol under the core's own spelling", async () => {
    const { stream, source } = setup();
    const pending = source.quotes(["BRK-B"]);
    stream.emit({ type: "Trade", symbol: "BRK/B", price: 450, dayVolume: 1, time: 1 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await pending).map((q) => [q.symbol, q.price])).toEqual([["BRK-B", 450]]);
  });

  it("leaves out a symbol with no event within the wait, so the built-in sources serve it", async () => {
    const { stream, source } = setup();
    const pending = source.quotes(["AAPL", "ZZZZ"]);
    aaplEvents(stream);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await pending).map((q) => q.symbol)).toEqual(["AAPL"]);
  });

  it("throws the stream's reason when it can't connect, so the core falls back and records it", async () => {
    const { stream, source } = setup();
    stream.state = "failed";
    stream.error = new Error("Set the production client secret and refresh token in Settings › tastytrade.");
    const pending = source.quotes(["AAPL"]);
    const settled = expect(pending).rejects.toThrow(/client secret/);
    await vi.advanceTimersByTimeAsync(2_000);
    await settled;
  });

  it("doesn't wait again for a symbol already streaming that has never had a price", async () => {
    const { stream, source } = setup();
    const first = source.quotes(["AAPL", "ZZZZ"]);
    aaplEvents(stream);
    await vi.advanceTimersByTimeAsync(2_000);
    await first;
    // ZZZZ is still subscribed but silent: the next call answers at once, without it.
    let answered;
    void source.quotes(["AAPL", "ZZZZ"]).then((q) => (answered = q));
    await vi.advanceTimersByTimeAsync(0);
    expect(answered?.map((q) => q.symbol)).toEqual(["AAPL"]);
  });

  it("fails at once, without waiting, while the stream can't connect", async () => {
    const { stream, source } = setup();
    stream.state = "failed";
    stream.error = new Error("tastytrade rejected the client secret or refresh token.");
    let failed;
    source.quotes(["AAPL"]).catch((err) => (failed = err));
    await vi.advanceTimersByTimeAsync(0);
    expect(failed?.message).toMatch(/rejected/);
  });

  it("doesn't serve values from before a drop while the stream reconnects", async () => {
    const { stream, source } = setup();
    const first = source.quotes(["AAPL"]);
    aaplEvents(stream);
    await first;
    stream.state = "connecting";
    const pending = source.quotes(["AAPL"]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await pending).toEqual([]);
  });

  it("drops a symbol nobody has asked for in a while", async () => {
    const { stream, source } = setup({ idleMs: 5 * 60_000 });
    const first = source.quotes(["AAPL", "MSFT"]);
    aaplEvents(stream);
    await vi.advanceTimersByTimeAsync(2_000);
    await first;
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await source.quotes(["AAPL"]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(stream.symbols).toEqual(["AAPL"]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(stream.symbols).toEqual([]);
  });

  it("streams at most maxSymbols at once, leaving the newest beyond that to the built-in sources", async () => {
    const { stream, source } = setup({ maxSymbols: 2 });
    const pending = source.quotes(["AAPL", "MSFT", "TSLA"]);
    expect(stream.symbols).toEqual(["AAPL", "MSFT"]);
    await vi.advanceTimersByTimeAsync(2_000);
    await pending;
  });

  it("closes the stream on close()", () => {
    const { stream, source } = setup();
    source.close();
    expect(stream.close).toHaveBeenCalled();
  });
});
