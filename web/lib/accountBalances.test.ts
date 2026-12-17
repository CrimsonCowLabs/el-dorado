import { describe, expect, it } from "vitest";
import { parseCash, tableGroups, type AccountsBalance, type PortfolioValue } from "./accountBalances";

// The Accounts page's Portfolio table from the server's balance (ADR-0019, #55, #112).
const value = (id: number, positionsValue: number, cash: number): PortfolioValue => ({
  id,
  positionsValue,
  cash,
  cashAsOf: null,
  value: positionsValue + cash,
});
const none = { total: 0, rows: [] };

const portfolios = [
  { id: 1, name: "Main", accountType: "taxable" },
  { id: 2, name: "Broker IRA", accountType: "traditional_ira" },
  { id: 3, name: "Roth", accountType: "roth_ira" },
  { id: 4, name: "Empty HSA", accountType: "hsa" },
];

// As the server gives it: its groups, its totals and its order.
const balance: AccountsBalance = {
  total: 3960,
  holdings: none,
  groups: [
    { id: "taxable", label: "Taxable", total: 2500, portfolioIds: [1], holdings: none },
    { id: "retirement", label: "Retirement", total: 1460, portfolioIds: [3, 2], holdings: none },
    { id: "other", label: "Other", total: 0, portfolioIds: [4], holdings: none },
  ],
  portfolios: [value(1, 2000, 500), value(2, 710, 1000), value(3, 0, -250), value(4, 0, 0)],
};

describe("parseCash", () => {
  it("reads dollars with or without a sign, commas and spaces, and refuses anything else", () => {
    expect(parseCash("-1,250.50")).toBe(-1250.5);
    expect(parseCash(" $12,000 ")).toBe(12000);
    expect(parseCash("0")).toBe(0);
    expect(parseCash("")).toBeNull();
    expect(parseCash("lots")).toBeNull();
  });
});

describe("tableGroups", () => {
  it("lists the server's groups with their totals, each with its Portfolios in the server's order and their values", () => {
    const groups = tableGroups(portfolios, balance);
    expect(groups.map((g) => [g.id, g.label, g.total])).toEqual([
      ["taxable", "Taxable", 2500],
      ["retirement", "Retirement", 1460],
      ["other", "Other", 0],
    ]);
    expect(groups[1].portfolios.map((p) => [p.name, p.value?.value])).toEqual([
      ["Roth", -250],
      ["Broker IRA", 1710],
    ]);
  });

  it("before the balance comes, lists every Portfolio as given under no group, valued at nothing", () => {
    expect(tableGroups(portfolios, undefined)).toEqual([{ id: "portfolios", label: null, total: null, portfolios: portfolios.map((p) => ({ ...p, value: null })) }]);
  });

  it("leaves out a Portfolio the balance lists that is no longer listed, and one it doesn't know yet", () => {
    const groups = tableGroups([...portfolios.slice(1), { id: 5, name: "New", accountType: "taxable" }], balance);
    expect(groups.map((g) => g.portfolios.map((p) => p.id))).toEqual([[], [3, 2], [4]]);
  });
});
