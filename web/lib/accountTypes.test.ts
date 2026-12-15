import { describe, expect, it } from "vitest";
import { ACCOUNT_TYPE_LABELS, ACCOUNT_TYPES, accountTypeGroupOf, accountTypeLabel, groupByAccountType } from "./accountTypes";

describe("Account Type groups (ADR-0019, #54)", () => {
  it("puts taxable under Taxable, the IRAs and 401(k)s under Retirement, and HSA, 529 and other under Other", () => {
    expect(accountTypeGroupOf("taxable")).toBe("taxable");
    for (const t of ["traditional_ira", "roth_ira", "401k", "roth_401k"]) expect(accountTypeGroupOf(t)).toBe("retirement");
    for (const t of ["hsa", "529", "other"]) expect(accountTypeGroupOf(t)).toBe("other");
  });

  it("counts a type it doesn't know as Other, and shows it as it comes", () => {
    expect(accountTypeGroupOf("sep_ira")).toBe("other");
    expect(accountTypeLabel("sep_ira")).toBe("sep_ira");
    expect(accountTypeLabel("401k")).toBe("401(k)");
  });

  it("names every Account Type", () => {
    for (const t of ACCOUNT_TYPES) expect(ACCOUNT_TYPE_LABELS[t]).toBeTruthy();
  });
});

describe("groupByAccountType", () => {
  const p = (id: number, accountType: string) => ({ id, accountType });

  it("lists Portfolios under Taxable, Retirement and Other, in that order, keeping empty groups", () => {
    const groups = groupByAccountType([p(1, "roth_ira"), p(2, "taxable"), p(3, "taxable")]);
    expect(groups.map((g) => [g.label, g.portfolios.map((x) => x.id)])).toEqual([
      ["Taxable", [2, 3]],
      ["Retirement", [1]],
      ["Other", []],
    ]);
  });

  it("orders a group's Portfolios by Account Type, then as given", () => {
    const groups = groupByAccountType([p(1, "401k"), p(2, "roth_ira"), p(3, "traditional_ira"), p(4, "roth_ira"), p(5, "other"), p(6, "hsa")]);
    expect(groups[1].portfolios.map((x) => x.id)).toEqual([3, 2, 4, 1]);
    expect(groups[2].portfolios.map((x) => x.id)).toEqual([6, 5]);
  });
});
