import { describe, expect, it } from "vitest";
import { DEFAULT_SCREEN_CONDITIONS, formatBarDate, formatScreenValue, screenDraftProblem, universeKey, universeOfKey } from "./screener";

// The Screener's draft (#202): what it runs over, and whether its conditions can run.

describe("the Screener's draft", () => {
  it("names a universe in its picker and back", () => {
    expect(universeKey({ kind: "sp500" })).toBe("sp500");
    expect(universeKey({ kind: "watchlist", watchlistId: 7 })).toBe("watchlist:7");
    expect(universeOfKey("watchlist:7")).toEqual({ kind: "watchlist", watchlistId: 7 });
    expect(universeOfKey("sp500")).toEqual({ kind: "sp500" });
    expect(universeOfKey("watchlist:x")).toEqual({ kind: "sp500" });
  });

  it("runs one to five conditions on the price or an Indicator, as an alert's are checked", () => {
    expect(screenDraftProblem(DEFAULT_SCREEN_CONDITIONS)).toBeNull();
    expect(screenDraftProblem([])).toBe("Add a condition.");
    expect(screenDraftProblem(Array(6).fill({ condition: "greater-than", price: 1 }))).toBe("A screen joins at most 5 conditions.");
    expect(screenDraftProblem([{ condition: "greater-than", price: 1 }, { condition: "greater-than", price: Number.NaN }])).toBe("Condition 2: Enter a price above 0.");
    expect(screenDraftProblem([{ condition: "crossing", price: 1, target: { kind: "drawing", drawingId: "d" } }])).toBe(
      "A screen's conditions are on the price or an Indicator."
    );
  });

  it("shows a condition's values and the bar's date", () => {
    expect(formatScreenValue({ value: 349, level: 249.5, met: true })).toBe("349.00 vs 249.50");
    expect(formatBarDate(Date.parse("2026-12-30T00:00:00Z") / 1000)).toBe("30 Dec 2026");
  });
});
