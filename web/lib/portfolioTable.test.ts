import { describe, expect, it } from "vitest";
import { cashAsOfText, portfolioLamp } from "./portfolioTable";

const value = { id: 1, positionsValue: 100, cash: 5, cashAsOf: null, value: 105 };

describe("portfolioLamp", () => {
  it("is lit while AI proposals wait on the Portfolio, whatever its value", () => {
    expect(portfolioLamp({ proposals: 2, value, valuesFailed: false })).toBe("lit");
    expect(portfolioLamp({ proposals: 1, value: null, valuesFailed: true })).toBe("lit");
  });
  it("is glass (unknown) when its value couldn't load", () => {
    expect(portfolioLamp({ proposals: 0, value: null, valuesFailed: true })).toBe("unknown");
  });
  it("is unlit otherwise: a value, or values still loading", () => {
    expect(portfolioLamp({ proposals: 0, value, valuesFailed: false })).toBe("unlit");
    expect(portfolioLamp({ proposals: 0, value: null, valuesFailed: false })).toBe("unlit");
    // An earlier value kept after a refresh failed still shows, so it claims no ignorance.
    expect(portfolioLamp({ proposals: 0, value, valuesFailed: true })).toBe("unlit");
  });
});

describe("cashAsOfText", () => {
  const when = (iso: string) => `at ${iso}`;
  it("says when a Linked Portfolio's cash was synced, or that it never was", () => {
    expect(cashAsOfText({ linked: true, cashUpdatedAt: null }, { ...value, cashAsOf: "2026-12-14" }, when)).toBe("synced at 2026-12-14");
    expect(cashAsOfText({ linked: true, cashUpdatedAt: null }, value, when)).toBe("not synced yet");
    // Until its value loads, or when it couldn't, when it was synced isn't known.
    expect(cashAsOfText({ linked: true, cashUpdatedAt: null }, null, when)).toBe("—");
  });
  it("says when a manual Portfolio's Cash Balance was set, or that it never was", () => {
    expect(cashAsOfText({ linked: false, cashUpdatedAt: "2026-12-01" }, null, when)).toBe("set at 2026-12-01");
    expect(cashAsOfText({ linked: false, cashUpdatedAt: null }, value, when)).toBe("never set");
  });
});
