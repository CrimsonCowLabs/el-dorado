import { describe, expect, it } from "vitest";
import { compareNullableNumeric } from "./sortComparators";

// Shared by watchlistSort.ts (price/changePercent/volume) and congressTrades.ts
// (amountRangeLow) -- a code-review catch on an earlier draft of issue eodgooch/OpenTerminal#113's
// congress-trades sort found the same "missing values pin to the end
// regardless of direction" numeric comparator duplicated in both files, so
// this extracts the one copy both now call.
describe("compareNullableNumeric", () => {
  it("compares two present values numerically, ascending and descending", () => {
    expect(compareNullableNumeric(1, 2, "asc")).toBeLessThan(0);
    expect(compareNullableNumeric(1, 2, "desc")).toBeGreaterThan(0);
  });

  it("pins a null or undefined value to the end regardless of direction", () => {
    expect(compareNullableNumeric(null, 5, "asc")).toBeGreaterThan(0);
    expect(compareNullableNumeric(5, null, "asc")).toBeLessThan(0);
    expect(compareNullableNumeric(null, 5, "desc")).toBeGreaterThan(0);
    expect(compareNullableNumeric(5, null, "desc")).toBeLessThan(0);
    expect(compareNullableNumeric(undefined, 5, "asc")).toBeGreaterThan(0);
  });

  it("treats two missing values as equal", () => {
    expect(compareNullableNumeric(null, undefined, "asc")).toBe(0);
    expect(compareNullableNumeric(null, null, "desc")).toBe(0);
  });
});
