import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOptionChainSource } from "./options.js";
import { TastytradeError } from "./tastytradeApi.js";

/** GET /option-chains/SPY/nested's `data`, shaped like tastytrade's (NestedOptionChainSerializer). */
function spyChain() {
  const strikes = (date, prices) =>
    prices.map((p) => ({
      "strike-price": `${p}.0`,
      call: `SPY   ${date}C00${p}000`,
      "call-streamer-symbol": `.SPY${date}C${p}`,
      put: `SPY   ${date}P00${p}000`,
      "put-streamer-symbol": `.SPY${date}P${p}`,
    }));
  return {
    items: [
      {
        "underlying-symbol": "SPY",
        "root-symbol": "SPY",
        "option-chain-type": "Standard",
        "shares-per-contract": 100,
        expirations: [
          { "expiration-type": "Weekly", "expiration-date": "2025-01-10", "days-to-expiration": 3, "settlement-type": "PM", strikes: strikes("250110", [480, 490, 500, 510, 520]) },
          { "expiration-type": "Regular", "expiration-date": "2025-01-17", "days-to-expiration": 10, "settlement-type": "PM", strikes: strikes("250117", [500]) },
        ],
      },
      {
        "underlying-symbol": "SPY",
        "root-symbol": "SPY1",
        "option-chain-type": "Non-standard",
        "shares-per-contract": 100,
        expirations: [{ "expiration-type": "Regular", "expiration-date": "2025-02-21", "days-to-expiration": 45, "settlement-type": "PM", strikes: strikes("250221", [400]) }],
      },
    ],
  };
}

function fakeConsumer() {
  const consumer = {
    subscriptions: [],
    onEvent: null,
    state: "ready",
    error: undefined,
    setSymbols: () => {},
    setSubscriptions(subs) {
      consumer.subscriptions = [...subs];
    },
    status: () => consumer.state,
    lastError: () => consumer.error,
    close: vi.fn(),
    quote(symbol, bidPrice, askPrice) {
      consumer.onEvent({ type: "Quote", symbol, bidPrice, askPrice, bidSize: 1, askSize: 1 });
    },
    greeks(symbol, volatility, delta) {
      consumer.onEvent({ type: "Greeks", symbol, volatility, delta, gamma: 0.01, theta: -0.2, vega: 0.3 });
    },
  };
  return consumer;
}

function setup({ get, underlying = 501, ...options } = {}) {
  const stream = fakeConsumer();
  const api = { get: vi.fn(get ?? (async () => spyChain())) };
  const source = createOptionChainSource({
    api,
    createStream: (onEvent) => {
      stream.onEvent = onEvent;
      return stream;
    },
    underlyingPrice: vi.fn(async () => underlying),
    strikesPerChain: 2,
    ...options,
  });
  return { stream, api, source };
}

/** Lets the chain's REST answer and the underlying price settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("tastytrade option chains", () => {
  it("answers the nearest expiration with the strikes nearest the money, each with bid/ask and greeks from DXLink", async () => {
    const { stream, api, source } = setup();
    const pending = source.optionChains({ symbol: "SPY" });
    await settle();
    expect(api.get).toHaveBeenCalledWith("/option-chains/SPY/nested");
    // The two strikes nearest 501: 500 and 510.
    expect(stream.subscriptions).toEqual([
      { type: "Quote", symbol: ".SPY250110C500" },
      { type: "Greeks", symbol: ".SPY250110C500" },
      { type: "Quote", symbol: ".SPY250110P500" },
      { type: "Greeks", symbol: ".SPY250110P500" },
      { type: "Quote", symbol: ".SPY250110C510" },
      { type: "Greeks", symbol: ".SPY250110C510" },
      { type: "Quote", symbol: ".SPY250110P510" },
      { type: "Greeks", symbol: ".SPY250110P510" },
    ]);
    for (const [side, strike, bid, ask, delta] of [
      ["C", 500, 5.1, 5.2, 0.55],
      ["P", 500, 4.2, 4.3, -0.45],
      ["C", 510, 1.1, 1.2, 0.25],
      ["P", 510, 10.3, 10.4, -0.75],
    ]) {
      stream.quote(`.SPY250110${side}${strike}`, bid, ask);
      stream.greeks(`.SPY250110${side}${strike}`, 0.15, delta);
    }
    const chain = await pending;
    expect(chain.symbol).toBe("SPY");
    expect(chain.underlyingPrice).toBe(501);
    expect(chain.expiration).toBe("2025-01-10");
    // Only the standard chain's expirations: the adjusted SPY1 root is left out.
    expect(chain.expirationDates).toEqual(["2025-01-10", "2025-01-17"]);
    // Only the streamed strikes: 480, 490 and 520 are further from the money.
    expect(chain.calls.map((c) => c.strike)).toEqual([500, 510]);
    expect(chain.puts.map((c) => c.strike)).toEqual([500, 510]);
    expect(chain.calls[0]).toEqual({ strike: 500, bid: 5.1, ask: 5.2, delta: 0.55, gamma: 0.01, theta: -0.2, vega: 0.3, impliedVolatility: 0.15 });
    expect(chain.puts[1]).toEqual({ strike: 510, bid: 10.3, ask: 10.4, delta: -0.75, gamma: 0.01, theta: -0.2, vega: 0.3, impliedVolatility: 0.15 });
  });

  it("answers at the deadline with what has arrived, leaving greeks out where they haven't", async () => {
    const { stream, source } = setup({ waitMs: 4_000 });
    const pending = source.optionChains({ symbol: "SPY", expiry: "2025-01-17" });
    await settle();
    stream.quote(".SPY250117C500", 3, 3.2);
    stream.greeks(".SPY250117P500", 0.2, -0.4);
    await vi.advanceTimersByTimeAsync(4_000);
    const chain = await pending;
    expect(chain.expiration).toBe("2025-01-17");
    expect(chain.calls).toEqual([{ strike: 500, bid: 3, ask: 3.2 }]);
    expect(chain.puts).toEqual([{ strike: 500, delta: -0.4, gamma: 0.01, theta: -0.2, vega: 0.3, impliedVolatility: 0.2 }]);
  });

  it("fails when nothing has streamed by the deadline, so the built-in sources answer", async () => {
    const { source } = setup({ waitMs: 4_000 });
    const pending = source.optionChains({ symbol: "SPY" });
    const settled = expect(pending).rejects.toThrow(/no quotes or greeks/);
    await vi.advanceTimersByTimeAsync(4_000);
    await settled;
  });

  it("answers null for an expiration tastytrade doesn't list, a symbol with no chain, or one it doesn't serve", async () => {
    const { source, api } = setup({
      get: async (path) => {
        if (path === "/option-chains/SPY/nested") return spyChain();
        throw new TastytradeError("failed", "tastytrade answered HTTP 404.", { status: 404 });
      },
    });
    await expect(source.optionChains({ symbol: "SPY", expiry: "2030-01-18" })).resolves.toBeNull();
    await expect(source.optionChains({ symbol: "NOPE" })).resolves.toBeNull();
    await expect(source.optionChains({ symbol: "^SPX" })).resolves.toBeNull();
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("fails at once with the stream's reason while it can't connect", async () => {
    const { stream, source } = setup();
    stream.state = "failed";
    stream.error = new Error("tastytrade rejected the client secret or refresh token.");
    await expect(source.optionChains({ symbol: "SPY" })).rejects.toThrow(/rejected/);
  });

  it("reuses the chain's structure, and answers at once from contracts already streaming", async () => {
    const { stream, api, source } = setup();
    const first = source.optionChains({ symbol: "SPY", expiry: "2025-01-17" });
    await settle();
    stream.quote(".SPY250117C500", 3, 3.2);
    stream.greeks(".SPY250117C500", 0.2, 0.5);
    stream.quote(".SPY250117P500", 2, 2.2);
    stream.greeks(".SPY250117P500", 0.2, -0.5);
    await first;
    stream.quote(".SPY250117C500", 3.3, 3.4);
    const second = await source.optionChains({ symbol: "SPY", expiry: "2025-01-17" });
    expect(second.calls[0]).toMatchObject({ bid: 3.3, ask: 3.4 });
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("drops contracts nobody has asked for in idleMs", async () => {
    const { stream, source } = setup({ idleMs: 60_000 });
    const pending = source.optionChains({ symbol: "SPY", expiry: "2025-01-17" });
    await settle();
    stream.quote(".SPY250117C500", 3, 3.2);
    stream.greeks(".SPY250117C500", 0.2, 0.5);
    stream.quote(".SPY250117P500", 2, 2.2);
    stream.greeks(".SPY250117P500", 0.2, -0.5);
    await pending;
    expect(stream.subscriptions).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(stream.subscriptions).toEqual([]);
  });

  it("streams at most maxContracts contracts at once", async () => {
    const { stream, source } = setup({ maxContracts: 2, waitMs: 1_000 });
    const pending = source.optionChains({ symbol: "SPY" });
    await settle();
    expect(stream.subscriptions.map((s) => s.symbol)).toEqual([".SPY250110C500", ".SPY250110C500", ".SPY250110P500", ".SPY250110P500"]);
    stream.quote(".SPY250110C500", 5, 5.1);
    await vi.advanceTimersByTimeAsync(1_000);
    const chain = await pending;
    expect(chain.calls).toEqual([{ strike: 500, bid: 5, ask: 5.1 }]);
    expect(chain.puts).toEqual([{ strike: 500 }]);
  });
});
