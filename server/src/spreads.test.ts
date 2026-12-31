import { describe, expect, it } from "vitest";
import { evaluateSpread, isSpreadExpression, MAX_SPREAD_SYMBOLS, parseChartSymbol, SpreadError, spreadAllHours, spreadBars, spreadOf, type Spread } from "./spreads.js";

const spread = (raw: string): Spread => {
  const s = parseChartSymbol(raw).spread;
  if (!s) throw new Error(`${raw} isn't a spread`);
  return s;
};
const normalized = (raw: string) => parseChartSymbol(raw).symbol;

describe("parseChartSymbol", () => {
  it("leaves a plain symbol a symbol, upper-cased", () => {
    for (const s of ["AAPL", "brk.b", "^VIX", "0700.HK", "EURUSD=X", "M&M.NS", "BTC"]) {
      expect(parseChartSymbol(s)).toEqual({ symbol: s.toUpperCase(), spread: null });
    }
  });

  it("reads a share class or a dollar pair after a hyphen as part of the symbol", () => {
    expect(parseChartSymbol("BRK-B")).toEqual({ symbol: "BRK-B", spread: null });
    expect(parseChartSymbol("BTC-USD")).toEqual({ symbol: "BTC-USD", spread: null });
    expect(normalized("BRK-B-SPY")).toBe("BRK-B - SPY");
    expect(normalized("BRK-B / BRK-A")).toBe("BRK-B / BRK-A");
    // Any other letter is a symbol subtracted, and a spaced minus always subtracts.
    expect(normalized("GM-F")).toBe("GM - F");
    expect(normalized("AAPL-T")).toBe("AAPL - T");
    expect(normalized("A+(B-C)")).toBe("A + (B - C)");
    expect(normalized("BRK - B")).toBe("BRK - B");
  });

  it("reads a bracketed symbol as the symbol", () => {
    expect(parseChartSymbol(" ( aapl ) ")).toEqual({ symbol: "AAPL", spread: null });
  });

  it("normalizes spacing, case, numbers and brackets", () => {
    expect(normalized("aapl/spy")).toBe("AAPL / SPY");
    expect(normalized("AAPL-MSFT")).toBe("AAPL - MSFT");
    expect(normalized("2*AAPL-GOOG")).toBe("2 * AAPL - GOOG");
    expect(normalized("  2.50 *  ( AAPL )  -  goog ")).toBe("2.5 * AAPL - GOOG");
    expect(normalized("((AAPL - MSFT)) / 2")).toBe("(AAPL - MSFT) / 2");
    expect(normalized("AAPL - (MSFT - GOOG)")).toBe("AAPL - (MSFT - GOOG)");
    expect(normalized("AAPL + (MSFT + GOOG)")).toBe("AAPL + MSFT + GOOG");
    expect(normalized("AAPL / (MSFT * 2)")).toBe("AAPL / (MSFT * 2)");
    expect(normalized("(AAPL * MSFT) / GOOG")).toBe("AAPL * MSFT / GOOG");
    expect(normalized(".5*AAPL")).toBe("0.5 * AAPL");
    expect(normalized("007 * AAPL")).toBe("7 * AAPL");
  });

  it("writes a negated symbol or bracket as times -1, and folds a negated number", () => {
    expect(normalized("-AAPL")).toBe("-1 * AAPL");
    expect(normalized("-(AAPL - MSFT)")).toBe("-1 * (AAPL - MSFT)");
    expect(normalized("AAPL / -MSFT")).toBe("AAPL / (-1 * MSFT)");
    expect(normalized("AAPL - -2")).toBe("AAPL - -2");
    expect(normalized("--AAPL")).toBe("-1 * -1 * AAPL");
  });

  it("is stable: a normalized expression normalizes to itself", () => {
    for (const raw of ["aapl/spy", "2*AAPL-GOOG", "-(A-B)/(C*-2)", "A-(B+C)*D", "A/-B", "A*-B", "A - -2*B", "(A+B)*(C-D)/E"]) {
      const once = normalized(raw);
      expect(normalized(once)).toBe(once);
      // And it works out the same as what was typed.
      const values: Record<string, number> = { A: 3, B: 5, C: 7, D: 11, E: 13, AAPL: 2, SPY: 4, GOOG: 6 };
      const v = (s: string) => values[s];
      expect(evaluateSpread(spread(once), v)).toBeCloseTo(evaluateSpread(spread(raw), v)!, 12);
    }
  });

  it("names each symbol once, in order", () => {
    expect(spread("AAPL/SPY - AAPL").symbols).toEqual(["AAPL", "SPY"]);
  });

  it("refuses what isn't an expression", () => {
    const bad = ["AAPL +", "AAPL + * SPY", "(AAPL - SPY", "AAPL - SPY)", "AAPL $ SPY", "AAPL - ", "1 + 2", "()", "AAPL SPY", "1.2.3 * A", `A * 1${"0".repeat(25)}`];
    for (const raw of bad) expect(() => parseChartSymbol(raw), raw).toThrow(SpreadError);
    expect(spreadOf("AAPL +")).toBeNull();
  });

  it("caps the symbols and the length", () => {
    const six = ["A", "B", "C", "D", "E", "F"].slice(0, MAX_SPREAD_SYMBOLS + 1).join(" + ");
    expect(() => parseChartSymbol(six)).toThrow(/at most 5 symbols/);
    expect(() => parseChartSymbol(`${"A + ".repeat(30)}A`)).toThrow(/at most 100 characters/);
    // The cap is on the expression as normalized, so its key always reads again.
    const tight = `${"A+".repeat(39)}A`;
    expect(tight.length).toBeLessThan(100);
    expect(() => parseChartSymbol(tight)).toThrow(/at most 100 characters/);
    const fits = `${"A+".repeat(20)}A`;
    expect(parseChartSymbol(parseChartSymbol(fits).symbol).symbol).toBe(parseChartSymbol(fits).symbol);
    expect(() => parseChartSymbol("A + ABCDEFGHIJKLMNOPQRSTU")).toThrow(SpreadError);
  });
});

describe("evaluateSpread", () => {
  it("works the expression out with precedence and brackets", () => {
    const values: Record<string, number> = { AAPL: 10, MSFT: 4, GOOG: 2 };
    const v = (s: string) => values[s];
    expect(evaluateSpread(spread("AAPL - MSFT * GOOG"), v)).toBe(2);
    expect(evaluateSpread(spread("(AAPL - MSFT) * GOOG"), v)).toBe(12);
    expect(evaluateSpread(spread("AAPL / MSFT / GOOG"), v)).toBe(1.25);
    expect(evaluateSpread(spread("-AAPL + 2"), v)).toBe(-8);
  });

  it("is null for a missing value or a division by zero", () => {
    expect(evaluateSpread(spread("AAPL / MSFT"), (s) => (s === "AAPL" ? 1 : undefined))).toBeNull();
    expect(evaluateSpread(spread("AAPL / MSFT"), (s) => (s === "AAPL" ? 1 : null))).toBeNull();
    expect(evaluateSpread(spread("AAPL / MSFT"), (s) => (s === "AAPL" ? 1 : NaN))).toBeNull();
    expect(evaluateSpread(spread("AAPL / (MSFT - 1)"), () => 1)).toBeNull();
  });
});

describe("spreadBars", () => {
  const bar = (time: number, o: number, h: number, l: number, c: number) => ({ time, open: o, high: h, low: l, close: c, volume: 100 });

  it("works a bar out only where every symbol has one", () => {
    const bars = new Map([
      ["AAPL", [bar(1, 10, 12, 9, 11), bar(2, 11, 13, 10, 12), bar(3, 12, 14, 11, 13)]],
      ["MSFT", [bar(1, 4, 5, 3, 4), bar(3, 5, 6, 4, 5), bar(4, 6, 7, 5, 6)]],
    ]);
    expect(spreadBars(spread("AAPL - MSFT"), bars)).toEqual([
      // open 6, high 7, low 6, close 7 from each field; high and low are their greatest and least.
      { time: 1, open: 6, high: 7, low: 6, close: 7, volume: 0 },
      { time: 3, open: 7, high: 8, low: 7, close: 8, volume: 0 },
    ]);
  });

  it("keeps the high above and the low below the open and close", () => {
    const bars = new Map([
      ["A", [bar(1, 10, 20, 5, 15)]],
      ["B", [bar(1, 1, 30, 1, 1)]],
    ]);
    // Field by field: open 9, high -10, low 4, close 14.
    expect(spreadBars(spread("A - B"), bars)).toEqual([{ time: 1, open: 9, high: 14, low: -10, close: 14, volume: 0 }]);
  });

  it("leaves out a bar where it divides by zero, and is empty for a symbol with no bars", () => {
    const bars = new Map([
      ["A", [bar(1, 1, 1, 1, 1), bar(2, 2, 2, 2, 2)]],
      ["B", [bar(1, 0, 1, 0, 0), bar(2, 1, 1, 1, 1)]],
    ]);
    expect(spreadBars(spread("A / B"), bars).map((b) => b.time)).toEqual([2]);
    expect(spreadBars(spread("A / C"), bars)).toEqual([]);
  });
});

describe("Spreads as a key (#211)", () => {
  it("tells a Spread's normalized expression from one written another way and from a ticker", () => {
    for (const s of ["AAPL / SPY", "2 * AAPL - GOOG", "-1 * AAPL", "BRK-B - SPY"]) expect(isSpreadExpression(s), s).toBe(true);
    for (const s of ["AAPL", "BRK-B", "AAPL/SPY", "aapl / spy", "AAPL  / SPY", "(AAPL)", "AAPL /", 42, null]) expect(isSpreadExpression(s), String(s)).toBe(false);
  });

  it("watches a Spread at all hours only when every symbol in it is", () => {
    const crypto = (s: string) => s === "BTC" || s === "ETH";
    expect(spreadAllHours("BTC / ETH", crypto)).toBe(true);
    expect(spreadAllHours("BTC / AAPL", crypto)).toBe(false);
    expect(spreadAllHours("BTC", crypto)).toBe(true);
    expect(spreadAllHours("AAPL", crypto)).toBe(false);
  });
});
