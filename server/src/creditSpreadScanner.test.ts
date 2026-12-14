import { describe, expect, it } from "vitest";
import {
  isWithinDteWindow,
  findCreditSpreadCandidates,
  excludeHeldPositions,
  heldPairKey,
  type ScannableRow,
} from "./creditSpreadScanner.js";

describe("isWithinDteWindow", () => {
  const asOf = new Date("2026-01-01T00:00:00Z");

  it("accepts an expiration exactly at the 30-day lower bound", () => {
    expect(isWithinDteWindow("2026-01-31", asOf)).toBe(true);
  });

  it("accepts an expiration exactly at the 45-day upper bound", () => {
    expect(isWithinDteWindow("2026-02-15", asOf)).toBe(true);
  });

  it("rejects an expiration one day inside the 30-day lower bound (29 DTE)", () => {
    expect(isWithinDteWindow("2026-01-30", asOf)).toBe(false);
  });

  it("rejects an expiration one day past the 45-day upper bound (46 DTE)", () => {
    expect(isWithinDteWindow("2026-02-16", asOf)).toBe(false);
  });

  it("rejects an unparseable expiration string rather than throwing", () => {
    expect(isWithinDteWindow("not-a-date", asOf)).toBe(false);
  });
});

describe("findCreditSpreadCandidates", () => {
  function row(strike: number, delta: number, bid: number, ask: number, openInterest = 300): ScannableRow {
    return { strike, delta, bid, ask, lastPrice: null, openInterest };
  }

  it("returns a clean passing candidate for each long-target delta when every filter is satisfied (calls)", () => {
    const rows: ScannableRow[] = [
      row(110, 0.5, 5.0, 5.2), // unrelated ITM-ish row, shouldn't be picked as short
      row(115, 0.18, 2.05, 2.15), // short (~18delta)
      row(118, 0.13, 0.95, 1.05), // long, 13delta variant
      row(121, 0.08, 0.085, 0.095), // long, 8delta variant
    ];

    const candidates = findCreditSpreadCandidates(rows, "call", "2026-02-15");

    expect(candidates).toHaveLength(2);
    const byTarget = new Map(candidates.map((c) => [c.longTargetDelta, c]));

    const wide = byTarget.get(0.13)!;
    expect(wide).toMatchObject({
      side: "call",
      expiration: "2026-02-15",
      shortStrike: 115,
      longStrike: 118,
      shortDelta: 0.18,
      longDelta: 0.13,
    });
    expect(wide.width).toBe(3);
    expect(wide.credit).toBeCloseTo(1.1, 5);
    expect(wide.creditToWidthRatio).toBeCloseTo(1.1 / 3, 5);

    const narrow = byTarget.get(0.08)!;
    expect(narrow).toMatchObject({
      side: "call",
      shortStrike: 115,
      longStrike: 121,
      shortDelta: 0.18,
      longDelta: 0.08,
    });
    expect(narrow.width).toBe(6);
    expect(narrow.credit).toBeCloseTo(2.01, 5);
  });

  it("returns a clean passing candidate for puts, with the long strike below (further OTM than) the short strike", () => {
    const rows: ScannableRow[] = [
      row(90, -0.5, 5.0, 5.2),
      row(85, -0.18, 2.05, 2.15), // short
      row(82, -0.13, 0.95, 1.05), // long, 13delta variant
      row(79, -0.08, 0.085, 0.095), // long, 8delta variant
    ];

    const candidates = findCreditSpreadCandidates(rows, "put", "2026-02-15");

    expect(candidates).toHaveLength(2);
    const byTarget = new Map(candidates.map((c) => [c.longTargetDelta, c]));
    expect(byTarget.get(0.13)).toMatchObject({ side: "put", shortStrike: 85, longStrike: 82, shortDelta: -0.18, longDelta: -0.13 });
    expect(byTarget.get(0.08)).toMatchObject({ side: "put", shortStrike: 85, longStrike: 79, shortDelta: -0.18, longDelta: -0.08 });
  });

  it("excludes a candidate that fails the minimum open-interest filter on the long leg, leaving the other variant unaffected", () => {
    const rows: ScannableRow[] = [
      row(115, 0.18, 2.05, 2.15, 300), // short, liquid
      row(118, 0.13, 0.95, 1.05, 50), // long for 13delta -- open interest below MIN_OPEN_INTEREST (100)
      row(121, 0.08, 0.085, 0.095, 300), // long for 8delta -- liquid
    ];

    const candidates = findCreditSpreadCandidates(rows, "call", "2026-02-15");

    expect(candidates).toHaveLength(1);
    expect(candidates[0].longTargetDelta).toBe(0.08);
  });

  it("excludes a candidate that fails the maximum bid-ask-spread filter on the short leg", () => {
    const rows: ScannableRow[] = [
      // short's spread is 40% of mid (1.0 wide on a 2.5 mid) -- over MAX_BID_ASK_SPREAD_PCT (0.15)
      row(115, 0.18, 2.0, 3.0),
      row(118, 0.13, 0.95, 1.05),
      row(121, 0.08, 0.085, 0.095),
    ];

    const candidates = findCreditSpreadCandidates(rows, "call", "2026-02-15");

    expect(candidates).toHaveLength(0);
  });

  it("excludes a candidate whose net credit is below the minimum credit/width ratio", () => {
    const rows: ScannableRow[] = [
      row(115, 0.18, 2.05, 2.15), // short, mid 2.10
      // long mid 2.00 -> credit 0.10 over width 3 => ratio ~0.033, well under MIN_CREDIT_WIDTH_RATIO
      row(118, 0.13, 1.95, 2.05),
      row(121, 0.08, 0.085, 0.095), // long for 8delta still clears the ratio (credit 2.01 / width 6 = ~0.335)
    ];

    const candidates = findCreditSpreadCandidates(rows, "call", "2026-02-15");

    expect(candidates).toHaveLength(1);
    expect(candidates[0].longTargetDelta).toBe(0.08);
  });

  it("rejects a long-strike candidate on the wrong side (closer to the money than the short strike) rather than silently accepting it", () => {
    // For calls, the 13delta-closest row (113) sits BELOW the short strike (115) --
    // closer to the money, which would invert the spread's economics. It must be
    // rejected even though it's numerically the closest match for the 13delta target;
    // the only further-OTM row (118, delta 0.10) should be picked instead, despite
    // being a worse numerical match for the target.
    const rows: ScannableRow[] = [
      row(113, 0.14, 2.5, 2.6), // closer to the money than the short strike -- wrong side for a long leg
      row(115, 0.18, 2.05, 2.15), // short
      row(118, 0.1, 0.95, 1.05), // only further-OTM candidate; farther from the 0.13 target than 113 is
    ];

    const candidates = findCreditSpreadCandidates(rows, "call", "2026-02-15");

    const wide = candidates.find((c) => c.longTargetDelta === 0.13);
    expect(wide?.longStrike).toBe(118);
  });

  it("omits a long-target variant entirely when no row exists on the correct further-OTM side", () => {
    const rows: ScannableRow[] = [
      row(110, 0.3, 3.0, 3.1),
      row(115, 0.18, 2.05, 2.15), // short -- the highest strike in the set, so nothing is further OTM
    ];

    const candidates = findCreditSpreadCandidates(rows, "call", "2026-02-15");

    expect(candidates).toHaveLength(0);
  });

  it("returns no candidates for a side where no row has a usable (non-null) delta", () => {
    const rows: ScannableRow[] = [
      { strike: 115, delta: null, bid: 2.0, ask: 2.1, lastPrice: null, openInterest: 300 },
      { strike: 118, delta: null, bid: 1.0, ask: 1.1, lastPrice: null, openInterest: 300 },
    ];

    const candidates = findCreditSpreadCandidates(rows, "call", "2026-02-15");

    expect(candidates).toHaveLength(0);
  });
});

describe("excludeHeldPositions (issue eodgooch/OpenTerminal#90: skip ticker/expiration pairs with an open Credit Spread Position)", () => {
  function candidate(symbol: string, expiration: string) {
    return { symbol, expiration } as { symbol: string; expiration: string };
  }

  it("drops a candidate whose (symbol, expiration) pair is held", () => {
    const candidates = [candidate("AAPL", "2026-02-15"), candidate("MSFT", "2026-02-15")];
    const held = new Set([heldPairKey("AAPL", "2026-02-15")]);

    const result = excludeHeldPositions(candidates, held);

    expect(result).toEqual([candidate("MSFT", "2026-02-15")]);
  });

  it("keeps a different expiration on the same symbol a position is held on (pair-level, not whole-ticker)", () => {
    const candidates = [candidate("AAPL", "2026-02-15"), candidate("AAPL", "2026-03-20")];
    const held = new Set([heldPairKey("AAPL", "2026-02-15")]);

    const result = excludeHeldPositions(candidates, held);

    expect(result).toEqual([candidate("AAPL", "2026-03-20")]);
  });

  it("returns every candidate unchanged when the held-pairs set is empty", () => {
    const candidates = [candidate("AAPL", "2026-02-15"), candidate("MSFT", "2026-03-20")];

    const result = excludeHeldPositions(candidates, new Set());

    expect(result).toEqual(candidates);
  });
});
