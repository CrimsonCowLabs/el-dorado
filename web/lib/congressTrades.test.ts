import { describe, expect, it } from "vitest";
import { sortCongressTrades, type CongressTradeSortRow } from "./congressTrades";

function row(id: string, disclosureDate: string, amountRangeLow: number | null): CongressTradeSortRow & { id: string } {
  return { id, disclosureDate, amountRangeLow };
}

describe("sortCongressTrades", () => {
  it("sorts by disclosureDate ascending and descending", () => {
    const rows = [row("A", "2026-02-10", 0), row("B", "2026-01-05", 0), row("C", "2026-03-01", 0)];
    expect(sortCongressTrades(rows, "disclosureDate", "asc").map((r) => r.id)).toEqual(["B", "A", "C"]);
    expect(sortCongressTrades(rows, "disclosureDate", "desc").map((r) => r.id)).toEqual(["C", "A", "B"]);
  });

  // Issue eodgooch/OpenTerminal#113's acceptance criteria: "sorting by amount uses the disclosed
  // range's lower bound" -- amountRangeLow, not the label string or the high end.
  it("sorts by the amount range's lower bound (amountRangeLow), ascending and descending", () => {
    const rows = [row("A", "x", 50_001), row("B", "x", 1_001), row("C", "x", 15_001)];
    expect(sortCongressTrades(rows, "amountLow", "asc").map((r) => r.id)).toEqual(["B", "C", "A"]);
    expect(sortCongressTrades(rows, "amountLow", "desc").map((r) => r.id)).toEqual(["A", "C", "B"]);
  });

  it("pins rows with a null amountRangeLow (unparseable filings) to the end regardless of direction", () => {
    const rows = [row("A", "x", null), row("B", "x", 10), row("C", "x", 5)];
    expect(sortCongressTrades(rows, "amountLow", "asc").map((r) => r.id)).toEqual(["C", "B", "A"]);
    expect(sortCongressTrades(rows, "amountLow", "desc").map((r) => r.id)).toEqual(["B", "C", "A"]);
  });

  it("does not mutate the input array", () => {
    const rows = [row("A", "2026-02-10", 1), row("B", "2026-01-05", 2)];
    const original = [...rows];
    sortCongressTrades(rows, "disclosureDate", "asc");
    expect(rows).toEqual(original);
  });
});
