import { describe, expect, it } from "vitest";
import type { AlertState, SymbolAlertState } from "./alerts.js";
import { symbolAlertState, WATCHLIST_SYMBOLS_PER_ROUND, watchlistStateAfter, watchlistSymbolsToCheck } from "./watchlistAlerts.js";

// Which of a Watchlist alert's symbols a round checks (#201), and its state as it follows the list.
const memory = (checkedAt: number, extra: Partial<SymbolAlertState> = {}): SymbolAlertState => ({ lastFiredBar: null, conditions: [], checkedAt, ...extra });
const stateOf = (symbols: Record<string, SymbolAlertState>): AlertState => ({ lastFiredBar: null, conditions: [], symbols });
const always = () => true;

describe("watchlistSymbolsToCheck", () => {
  it("checks a short list whole, in its order", () => {
    expect(watchlistSymbolsToCheck(["AAPL", "MSFT", "NVDA"], stateOf({}), always)).toEqual(["AAPL", "MSFT", "NVDA"]);
  });

  it("checks at most the round's share of a long list, and goes round it over the rounds", () => {
    const listed = Array.from({ length: 1000 }, (_, i) => `S${i}`);
    let state = stateOf({});
    const seen = new Set<string>();
    for (let round = 0; round < 1000 / WATCHLIST_SYMBOLS_PER_ROUND; round++) {
      const picked = watchlistSymbolsToCheck(listed, state, always);
      expect(picked).toHaveLength(WATCHLIST_SYMBOLS_PER_ROUND);
      for (const s of picked) seen.add(s);
      state = watchlistStateAfter(listed, state, new Map(picked.map((s) => [s, memory(round)])));
    }
    // Every symbol once in 40 rounds, then round again from those checked longest ago.
    expect(seen.size).toBe(1000);
    expect(watchlistSymbolsToCheck(listed, state, always)[0]).toBe("S0");
  });

  it("checks a symbol just added first, then those checked longest ago", () => {
    const state = stateOf({ AAPL: memory(30), MSFT: memory(10), NVDA: memory(20) });
    expect(watchlistSymbolsToCheck(["AAPL", "MSFT", "NVDA", "TSLA"], state, always, 2)).toEqual(["TSLA", "MSFT"]);
  });

  it("leaves out a symbol that can't fire now and one a once alert has fired for", () => {
    const state = stateOf({ AAPL: memory(1, { done: true }) });
    expect(watchlistSymbolsToCheck(["AAPL", "MSFT", "BTC"], state, (s) => s !== "MSFT")).toEqual(["BTC"]);
  });
});

describe("watchlistStateAfter", () => {
  it("keeps what each check saw, the rest of the list as it was, and drops what is off the list", () => {
    const before = stateOf({ AAPL: memory(1), MSFT: memory(1, { lastFiredBar: "1D:2026-12-29" }), GONE: memory(1) });
    const after = watchlistStateAfter(["AAPL", "MSFT", "TSLA"], before, new Map([["AAPL", memory(2, { conditions: [{ lastPrice: 201 }] })]]));
    expect(after).toEqual(stateOf({ AAPL: memory(2, { conditions: [{ lastPrice: 201 }] }), MSFT: memory(1, { lastFiredBar: "1D:2026-12-29" }) }));
  });

  it("reads a symbol's memory as an alert of its own, or none for one never checked", () => {
    const state = stateOf({ AAPL: memory(5, { lastFiredBar: "x", conditions: [{ lastPrice: 1 }], done: true }) });
    expect(symbolAlertState(state, "AAPL")).toEqual({ lastFiredBar: "x", conditions: [{ lastPrice: 1 }] });
    expect(symbolAlertState(state, "MSFT")).toEqual({ lastFiredBar: null, conditions: [] });
  });
});
