import { describe, expect, it } from "vitest";
import { describeLink, linkableBrokers, type PortfolioLink } from "./linkedPortfolio";

const link: PortfolioLink = {
  brokerId: "paper-broker",
  accountId: "PAPER-MARGIN",
  accountName: "Paper margin",
  environment: "sandbox",
  linkedAt: "2026-06-01 15:00:00",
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
