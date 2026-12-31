import { describe, expect, it } from "vitest";
import { buildPortfoliosContext } from "./portfoliosContext";

// The AI's every-turn view of all of a User's Portfolios (#58).
describe("buildPortfoliosContext", () => {
  const link = {
    brokerId: "paper-broker",
    accountId: "PAPER-IRA",
    accountName: "Paper IRA",
    environment: "sandbox" as const,
    linkedAt: "x",
    fillsFrom: null,
    fillsThrough: null,
    brokerAvailable: true,
  };

  it("lists every Portfolio with its Account Type, value and cash", () => {
    expect(
      buildPortfoliosContext(
        [
          { id: 1, name: "Main", accountType: "taxable", link: null },
          { id: 2, name: "Paper IRA", accountType: "roth_ira", link },
        ],
        [
          { id: 2, positionsValue: 700, cash: 300, cashAsOf: "2026-12-14T15:00:00.000Z", value: 1000 },
          { id: 1, positionsValue: 2000, cash: -250, cashAsOf: null, value: 1750 },
        ],
        [{ id: "paper-broker", name: "Paper broker" }]
      )
    ).toEqual([
      { id: 1, name: "Main", accountType: "taxable", accountTypeName: "Taxable", linked: false, broker: null, value: 1750, positionsValue: 2000, cash: -250, cashAsOf: null },
      {
        id: 2,
        name: "Paper IRA",
        accountType: "roth_ira",
        accountTypeName: "Roth IRA",
        linked: true,
        broker: { id: "paper-broker", name: "Paper broker" },
        value: 1000,
        positionsValue: 700,
        cash: 300,
        cashAsOf: "2026-12-14T15:00:00.000Z",
      },
    ]);
  });

  it("names a Linked Portfolio's Broker by its id when the Brokers aren't known (#226)", () => {
    expect(buildPortfoliosContext([{ id: 2, name: "Paper IRA", accountType: "roth_ira", link }], [])[0].broker).toEqual({ id: "paper-broker", name: "paper-broker" });
  });

  it("keeps a Portfolio whose value isn't known, with nulls", () => {
    expect(buildPortfoliosContext([{ id: 3, name: "Kids", accountType: "529", link: null }], [])).toEqual([
      { id: 3, name: "Kids", accountType: "529", accountTypeName: "529 plan", linked: false, broker: null, value: null, positionsValue: null, cash: null, cashAsOf: null },
    ]);
  });
});
