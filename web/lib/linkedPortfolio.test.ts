import { describe, expect, it } from "vitest";
import { showsBrokerUnavailable, describeLink, groupTransactions, linkableBrokers, unlinkConfirmation, type PortfolioLink } from "./linkedPortfolio";

const link: PortfolioLink = {
  brokerId: "paper-broker",
  accountId: "PAPER-MARGIN",
  accountName: "Paper margin",
  environment: "sandbox",
  linkedAt: "2026-06-01 15:00:00",
  fillsFrom: "2025-06-01T15:00:00.000Z",
  fillsThrough: "2026-06-01T15:00:00.000Z",
  brokerAvailable: true,
};

describe("describeLink", () => {
  it("names the Broker, the account and its Order Environment", () => {
    expect(describeLink(link, [{ id: "paper-broker", name: "Paper broker", enabled: true }])).toBe(
      "Paper broker · Paper margin (sandbox)"
    );
  });

  it("falls back to the Broker's id when its Plugin is no longer registered", () => {
    expect(describeLink({ ...link, environment: "production" }, [])).toBe("paper-broker · Paper margin (production)");
  });
});

describe("linkableBrokers", () => {
  it("offers only Brokers whose Plugin is switched on", () => {
    expect(
      linkableBrokers([
        { id: "a", name: "A", enabled: false },
        { id: "b", name: "B", enabled: true },
      ]).map((b) => b.id)
    ).toEqual(["b"]);
  });
});

describe("groupTransactions", () => {
  const tx = (id: number, spread_id: string | null = null) => ({ id, spread_id });

  it("keeps a lone Transaction as a group of its own", () => {
    expect(groupTransactions([tx(1), tx(2)])).toEqual([
      { spreadId: null, legs: [tx(1)] },
      { spreadId: null, legs: [tx(2)] },
    ]);
  });

  it("groups the Legs sharing a spread_id where the first of them is, in their order", () => {
    expect(groupTransactions([tx(1), tx(2, "s"), tx(3), tx(4, "s"), tx(5, "t"), tx(6, "s"), tx(7, "t")])).toEqual([
      { spreadId: null, legs: [tx(1)] },
      { spreadId: "s", legs: [tx(2, "s"), tx(4, "s"), tx(6, "s")] },
      { spreadId: null, legs: [tx(3)] },
      { spreadId: "t", legs: [tx(5, "t"), tx(7, "t")] },
    ]);
  });
});

describe("showsBrokerUnavailable (eodgooch/OpenTerminal#198)", () => {
  it("is true while the Broker's Plugin is off, or its last read didn't reach it", () => {
    expect(showsBrokerUnavailable(link, { reachable: true })).toBe(false);
    expect(showsBrokerUnavailable(link, undefined)).toBe(false);
    expect(showsBrokerUnavailable({ ...link, brokerAvailable: false }, undefined)).toBe(true);
    expect(showsBrokerUnavailable(link, { reachable: false })).toBe(true);
  });
});

describe("unlinkConfirmation (eodgooch/OpenTerminal#198)", () => {
  it("says the Portfolio keeps its Transactions and stops following its Broker", () => {
    const text = unlinkConfirmation("Paper broker Paper margin");
    expect(text).toContain("Paper broker Paper margin");
    expect(text).toMatch(/keeps every Transaction/);
    expect(text).toMatch(/manual Portfolio/);
  });
});
