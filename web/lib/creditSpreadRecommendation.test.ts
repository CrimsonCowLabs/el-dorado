import { describe, expect, it } from "vitest";
import { recommendationClass, recommendationLabel } from "./creditSpreadRecommendation";

describe("recommendationLabel", () => {
  it("maps CLOSE to the label 'CLOSE'", () => {
    expect(recommendationLabel("CLOSE")).toBe("CLOSE");
  });

  it("maps ROLL to the label 'ROLL'", () => {
    expect(recommendationLabel("ROLL")).toBe("ROLL");
  });

  it("maps LET_EXPIRE to the label 'LET EXPIRE' (space, not underscore)", () => {
    expect(recommendationLabel("LET_EXPIRE")).toBe("LET EXPIRE");
  });

  it("maps HOLD to the label 'HOLD'", () => {
    expect(recommendationLabel("HOLD")).toBe("HOLD");
  });
});

describe("recommendationClass", () => {
  it("maps CLOSE to 'up' (a positive action -- profit target hit)", () => {
    expect(recommendationClass("CLOSE")).toBe("up");
  });

  it("maps ROLL to 'down' (urgent -- risk has risen)", () => {
    expect(recommendationClass("ROLL")).toBe("down");
  });

  it("maps LET_EXPIRE to 'dim'", () => {
    expect(recommendationClass("LET_EXPIRE")).toBe("dim");
  });

  it("maps HOLD to 'dim'", () => {
    expect(recommendationClass("HOLD")).toBe("dim");
  });
});
