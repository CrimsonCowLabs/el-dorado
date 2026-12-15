import { describe, expect, it } from "vitest";
import { accountTypeGroupOf, accountTypeOf, guessAccountType, isAccountType } from "./accountTypes.js";

describe("accountTypeGroupOf (ADR-0019, #56)", () => {
  it("totals each Account Type under Taxable, Retirement or Other", () => {
    expect(accountTypeGroupOf("taxable")).toBe("taxable");
    for (const t of ["traditional_ira", "roth_ira", "401k", "roth_401k"]) expect(accountTypeGroupOf(t)).toBe("retirement");
    for (const t of ["hsa", "529", "other", "unknown"]) expect(accountTypeGroupOf(t)).toBe("other");
  });
});

describe("guessAccountType (ADR-0019, #54)", () => {
  it.each([
    ["Roth IRA", "roth_ira"],
    ["Roth IRA (5WT0001)", "roth_ira"],
    ["my roth ira", "roth_ira"],
    ["IRA", "traditional_ira"],
    ["Traditional IRA (5WT0002)", "traditional_ira"],
    ["Paper IRA", "traditional_ira"],
    ["Rollover IRA", "traditional_ira"],
    ["401k", "401k"],
    ["Company 401(k)", "401k"],
    ["401 k plan", "401k"],
    ["Roth 401k", "roth_401k"],
    ["Roth 401(k)", "roth_401k"],
    ["HSA", "hsa"],
    ["Health Savings HSA (9X1)", "hsa"],
    ["Kids 529", "529"],
    ["Individual (5WT0001)", "taxable"],
    ["Paper margin", "taxable"],
    ["", "taxable"],
  ])("guesses %j as %s", (label, type) => {
    expect(guessAccountType(label)).toBe(type);
  });

  it("doesn't take IRA out of a longer word, or 529 out of an account number", () => {
    expect(guessAccountType("Irate trader")).toBe("taxable");
    expect(guessAccountType("Joint (5WT0529)")).toBe("taxable");
    expect(guessAccountType("Thrash account")).toBe("taxable");
  });
});

describe("accountTypeOf", () => {
  it("takes the Broker's own accountType when it is one", () => {
    expect(accountTypeOf({ name: "Margin", accountType: "roth_ira" })).toEqual({ accountType: "roth_ira", accountTypeSource: "broker" });
  });

  it("guesses from the label when the Broker leaves it out or sends something else", () => {
    expect(accountTypeOf({ name: "Roth IRA" })).toEqual({ accountType: "roth_ira", accountTypeSource: "guess" });
    expect(accountTypeOf({ name: "Roth IRA", accountType: "ROTH" })).toEqual({ accountType: "roth_ira", accountTypeSource: "guess" });
    expect(accountTypeOf({ name: "Margin", accountType: null })).toEqual({ accountType: "taxable", accountTypeSource: "guess" });
  });
});

describe("isAccountType", () => {
  it("knows every Account Type and nothing else", () => {
    for (const t of ["taxable", "traditional_ira", "roth_ira", "401k", "roth_401k", "hsa", "529", "other"]) {
      expect(isAccountType(t)).toBe(true);
    }
    expect(isAccountType("ira")).toBe(false);
    expect(isAccountType(401)).toBe(false);
    expect(isAccountType(undefined)).toBe(false);
  });
});
