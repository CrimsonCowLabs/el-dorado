import { describe, expect, it } from "vitest";
import { accountBalances, parseCash, type PortfolioValue } from "./accountBalances";

// The balance and Account Type subtotals on the Accounts page (ADR-0019, #55).
const value = (id: number, positionsValue: number, cash: number): PortfolioValue => ({
  id,
  positionsValue,
  cash,
  cashAsOf: null,
  value: positionsValue + cash,
});

const portfolios = [
  { id: 1, name: "Main", accountType: "taxable" },
  { id: 2, name: "Broker IRA", accountType: "traditional_ira" },
  { id: 3, name: "Roth", accountType: "roth_ira" },
  { id: 4, name: "Empty HSA", accountType: "hsa" },
];

describe("parseCash", () => {
  it("reads dollars with or without a sign, commas and spaces, and refuses anything else", () => {
    expect(parseCash("-1,250.50")).toBe(-1250.5);
    expect(parseCash(" $12,000 ")).toBe(12000);
    expect(parseCash("0")).toBe(0);
    expect(parseCash("")).toBeNull();
    expect(parseCash("lots")).toBeNull();
  });
});

describe("accountBalances", () => {
  it("totals every Portfolio's Positions and cash, a Linked one's and an empty one's included", () => {
    // 2 is a Linked Portfolio, valued from its Broker's Positions and cash; 4 has nothing in it.
    const values = [value(1, 2000, 500), value(2, 710, 1000), value(3, 0, -250), value(4, 0, 0)];
    const { total, groups } = accountBalances(portfolios, values);
    expect(total).toBe(2500 + 1710 - 250 + 0);
    expect(groups.map((g) => [g.id, g.subtotal])).toEqual([
      ["taxable", 2500],
      ["retirement", 1460],
      ["other", 0],
    ]);
    expect(groups[1].portfolios.map((p) => [p.name, p.value?.value])).toEqual([
      ["Broker IRA", 1710],
      ["Roth", -250],
    ]);
  });

  it("has every group, with a zero subtotal, when there are no Portfolios", () => {
    const { total, groups } = accountBalances([], []);
    expect(total).toBe(0);
    expect(groups.map((g) => [g.id, g.subtotal, g.portfolios.length])).toEqual([
      ["taxable", 0, 0],
      ["retirement", 0, 0],
      ["other", 0, 0],
    ]);
  });

  it("counts a Portfolio whose value hasn't come yet as nothing, and ignores a value for no listed Portfolio", () => {
    const { total, groups } = accountBalances(portfolios.slice(0, 2), [value(1, 100, 0), value(99, 1e6, 0)]);
    expect(total).toBe(100);
    expect(groups[1].portfolios[0].value).toBeNull();
  });
});
