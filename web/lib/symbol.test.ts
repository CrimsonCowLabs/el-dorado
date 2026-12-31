import { describe, expect, it } from "vitest";
import { isSpreadSymbol, normalizeChartSymbol, normalizeSymbol } from "./symbol";
import { mayBeSpread, onlySpread } from "./spread";

describe("Spread symbols (#210)", () => {
  it("tells a Spread's normalized expression from a ticker by its spaces", () => {
    for (const s of ["AAPL / SPY", "2 * AAPL - GOOG", "-1 * AAPL", "(AAPL - MSFT) / 2", "BRK-B - SPY"]) expect(isSpreadSymbol(s), s).toBe(true);
    for (const s of ["AAPL", "BRK-B", "^VIX", "AAPL/SPY", "", "A B; C"]) expect(isSpreadSymbol(s), s).toBe(false);
  });

  it("keeps a Spread where a chart's symbol is read, and a ticker as normalizeSymbol does", () => {
    expect(normalizeChartSymbol("AAPL / SPY")).toBe("AAPL / SPY");
    expect(normalizeChartSymbol(" nvda ")).toBe("NVDA");
    expect(normalizeChartSymbol("AAPL/SPY")).toBeNull();
    expect(normalizeSymbol("AAPL / SPY")).toBeNull();
  });

  it("says what typed text may be, or can only be, an expression", () => {
    expect(mayBeSpread("BRK-B")).toBe(true);
    expect(onlySpread("BRK-B")).toBe(false);
    expect(onlySpread("AAPL/SPY")).toBe(true);
    expect(onlySpread("AAPL SPY")).toBe(true);
    expect(mayBeSpread("AAPL")).toBe(false);
    expect(mayBeSpread(" AAPL ")).toBe(false);
  });
});
