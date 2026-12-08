import { describe, expect, it } from "vitest";
import { optionsSessionLabel } from "./optionsSessionLabel";

describe("optionsSessionLabel", () => {
  it("names the regular session and its close", () => {
    expect(optionsSessionLabel("SPY", { phase: "rth", closesAt: 16 * 60 + 15 })).toEqual({ text: "SPY OPTIONS OPEN · RTH UNTIL 16:15", className: "up" });
  });

  it("shows the extended sessions in amber", () => {
    expect(optionsSessionLabel("AAPL", { phase: "gth", closesAt: 9 * 60 + 25 })).toEqual({ text: "AAPL OPTIONS GTH · UNTIL 09:25", className: "amber" });
    expect(optionsSessionLabel("AAPL", { phase: "curb", closesAt: 16 * 60 + 15 })).toEqual({ text: "AAPL OPTIONS CURB · UNTIL 16:15", className: "amber" });
  });

  it("says closed", () => {
    expect(optionsSessionLabel("OTDEMO", { phase: "closed", closesAt: null })).toEqual({ text: "OTDEMO OPTIONS CLOSED", className: "down" });
  });
});
