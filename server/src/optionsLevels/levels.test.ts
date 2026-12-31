import { describe, expect, it } from "vitest";
import { impliedMove, maxPain, mid, openInterestByStrike, type LevelsChain } from "./levels.js";

// The Options Levels' math (#192, ADR-0029): max pain and the implied move for one expiry's chain.

type Row = LevelsChain["calls"][number];
const row = (strike: number | null, fields: Partial<Row> = {}): Row => ({ strike, bid: null, ask: null, openInterest: null, ...fields });
const chain = (calls: Row[], puts: Row[], underlyingPrice: number | null = null): LevelsChain => ({ underlyingPrice, calls, puts });

describe("maxPain", () => {
  it("is the strike where option holders' total payout at expiry is least", () => {
    // At 90: the 100 and 110 puts pay 10×50 + 20×30 = 1100. At 100: the 90 calls pay 10×100 = 1000,
    // the 110 puts 10×30 = 300, 1300. At 110: the 90 and 100 calls pay 20×100 + 10×20 = 2200.
    const c = chain(
      [row(90, { openInterest: 100 }), row(100, { openInterest: 20 }), row(110, { openInterest: 0 })],
      [row(90, { openInterest: 0 }), row(100, { openInterest: 50 }), row(110, { openInterest: 30 })]
    );
    expect(maxPain(c)).toEqual({ strike: 90, payout: 1100 });
  });

  it("weighs a strike only one side lists, and tries every strike either side has", () => {
    // Only calls at 100 and only puts at 120: at 100 nothing pays but the puts, 20×5 = 100; at
    // 120 the calls pay 20×1 = 20.
    const c = chain([row(100, { openInterest: 1 })], [row(120, { openInterest: 5 })]);
    expect(maxPain(c)).toEqual({ strike: 120, payout: 20 });
  });

  it("counts a contract whose open interest isn't known as none open, never a guess", () => {
    const c = chain(
      [row(90, { openInterest: null }), row(100, { openInterest: 10 })],
      [row(90, { openInterest: 10 }), row(100, { openInterest: null })]
    );
    // At 90: the 100 calls are out of the money, the 90 puts at it: 0. At 100: the 90 puts are
    // out, and the 90 calls' open interest is unknown: 0 too. A tie goes to the lower strike.
    expect(maxPain(c)).toEqual({ strike: 90, payout: 0 });
  });

  it("is unavailable when no contract has open interest", () => {
    expect(maxPain(chain([row(100, { openInterest: null }), row(110, { openInterest: 0 })], [row(100)]))).toBeNull();
    expect(maxPain(chain([], []))).toBeNull();
  });

  it("leaves out rows with no strike, and bad numbers", () => {
    const c = chain([row(null, { openInterest: 1000 }), row(100, { openInterest: Number.NaN })], [row(110, { openInterest: 2 }), row(100, { openInterest: -5 })]);
    expect(maxPain(c)).toEqual({ strike: 110, payout: 0 });
  });
});

describe("mid", () => {
  it("is halfway between the bid and the ask", () => {
    expect(mid(row(100, { bid: 1.2, ask: 1.4 }))).toBeCloseTo(1.3);
    expect(mid(row(100, { bid: 0, ask: 0.1 }))).toBeCloseTo(0.05);
  });
  it("is unknown without both, or with an ask under the bid or no ask at all", () => {
    expect(mid(row(100, { bid: 1 }))).toBeNull();
    expect(mid(row(100, { ask: 1 }))).toBeNull();
    expect(mid(row(100, { bid: 2, ask: 1 }))).toBeNull();
    expect(mid(row(100, { bid: 0, ask: 0 }))).toBeNull();
    expect(mid(row(100, { bid: -1, ask: 1 }))).toBeNull();
    expect(mid(undefined)).toBeNull();
  });
});

describe("impliedMove", () => {
  it("is the mid of the straddle at the strike nearest the underlying price", () => {
    const c = chain(
      [row(95, { bid: 6, ask: 6.4 }), row(100, { bid: 2.9, ask: 3.1 }), row(105, { bid: 1, ask: 1.2 })],
      [row(95, { bid: 1, ask: 1.2 }), row(100, { bid: 2.4, ask: 2.6 }), row(105, { bid: 5.8, ask: 6 })],
      101
    );
    const move = impliedMove(c);
    expect(move?.strike).toBe(100);
    expect(move?.callMid).toBeCloseTo(3);
    expect(move?.putMid).toBeCloseTo(2.5);
    expect(move?.move).toBeCloseTo(5.5);
  });

  it("skips a strike whose call or put has no mid for the nearest that has both", () => {
    const c = chain(
      [row(100, { bid: 3, ask: 3.2 }), row(105, { bid: 1, ask: 1.2 })],
      [row(100, { bid: null, ask: 2.6 }), row(105, { bid: 5.8, ask: 6 })],
      100
    );
    expect(impliedMove(c)?.strike).toBe(105);
  });

  it("takes the strike where the call and put are nearest in price when the underlying price isn't known", () => {
    const c = chain(
      [row(95, { bid: 6, ask: 6.4 }), row(100, { bid: 2.9, ask: 3.1 }), row(105, { bid: 1, ask: 1.2 })],
      [row(95, { bid: 1, ask: 1.2 }), row(100, { bid: 2.4, ask: 2.6 }), row(105, { bid: 5.8, ask: 6 })]
    );
    expect(impliedMove(c)?.strike).toBe(100);
  });

  it("goes to the lower strike when the underlying is halfway between two", () => {
    const c = chain([row(100, { bid: 1, ask: 1 }), row(110, { bid: 1, ask: 1 })], [row(100, { bid: 1, ask: 1 }), row(110, { bid: 1, ask: 1 })], 105);
    expect(impliedMove(c)?.strike).toBe(100);
  });

  it("is unavailable when no strike has both a call and a put mid", () => {
    expect(impliedMove(chain([row(100, { bid: 1, ask: 1.2 })], [row(105, { bid: 1, ask: 1.2 })], 100))).toBeNull();
    expect(impliedMove(chain([], [], 100))).toBeNull();
  });
});

describe("openInterestByStrike (#194)", () => {
  it("is each strike's call and put open interest, lowest strike first", () => {
    const c = chain(
      [row(105, { openInterest: 300 }), row(100, { openInterest: 0 })],
      [row(100, { openInterest: 400 }), row(105, { openInterest: 50 })]
    );
    expect(openInterestByStrike(c)).toEqual({
      strikes: [
        { strike: 100, calls: 0, puts: 400 },
        { strike: 105, calls: 300, puts: 50 },
      ],
      unknown: 0,
    });
  });

  it("leaves a side null where the source gives no open interest, never a guess, and counts the contracts", () => {
    const c = chain(
      [row(90, { openInterest: null }), row(100, { openInterest: 10 }), row(110, { openInterest: Number.NaN })],
      [row(90, { openInterest: 5 }), row(100), row(120, { openInterest: 7 })]
    );
    expect(openInterestByStrike(c)).toEqual({
      strikes: [
        { strike: 90, calls: null, puts: 5 },
        { strike: 100, calls: 10, puts: null },
        { strike: 120, calls: null, puts: 7 },
      ],
      unknown: 3,
    });
  });

  it("adds up two contracts at one strike, and skips a row with no strike", () => {
    const c = chain([row(100, { openInterest: 10 }), row(100, { openInterest: 4 }), row(null, { openInterest: 99 })], []);
    expect(openInterestByStrike(c)).toEqual({ strikes: [{ strike: 100, calls: 14, puts: null }], unknown: 0 });
  });
});
