import { describe, expect, it } from "vitest";
import { marketStatusLabel } from "./marketStatusLabel";

describe("marketStatusLabel", () => {
  it("shows the equity session and the options state", () => {
    expect(marketStatusLabel({ equity: "overnight", optionsOpen: false })).toEqual({
      text: "NYSE ARCA OVERNIGHT · OPTIONS CLOSED",
      className: "amber",
    });
  });

  it("is green in core with options open", () => {
    expect(marketStatusLabel({ equity: "core", optionsOpen: true })).toEqual({
      text: "NYSE ARCA CORE · OPTIONS OPEN",
      className: "up",
    });
  });

  it("is amber in the early and late sessions", () => {
    expect(marketStatusLabel({ equity: "early", optionsOpen: false }).className).toBe("amber");
    expect(marketStatusLabel({ equity: "late", optionsOpen: false })).toEqual({
      text: "NYSE ARCA LATE · OPTIONS CLOSED",
      className: "amber",
    });
  });

  it("is red when closed", () => {
    expect(marketStatusLabel({ equity: "closed", optionsOpen: false })).toEqual({
      text: "NYSE ARCA CLOSED · OPTIONS CLOSED",
      className: "down",
    });
  });
});
