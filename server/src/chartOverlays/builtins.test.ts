import { describe, expect, it, vi } from "vitest";
import { BUY_COLOR, registerCoreChartOverlays, SELL_COLOR, newYorkDay, type CoreOverlaySources } from "./builtins.js";
import { createChartOverlayRegistry, overlayEvents } from "./registry.js";

// #164: the core's Chart Overlays, from data the Free Core already fetches, given here as fakes.

const sources = (over: Partial<CoreOverlaySources> = {}): CoreOverlaySources => ({
  earningsReports: async () => [],
  nextEarnings: async () => null,
  insiderTrades: async () => [],
  congressTrades: async () => [],
  ...over,
});

function core(given: CoreOverlaySources) {
  const registry = createChartOverlayRegistry();
  registerCoreChartOverlays(registry, given);
  const events = (key: string, symbol = "AAPL") => overlayEvents(registry.get(key)!.definition, { symbol });
  return { registry, events };
}

const UTC = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

describe("the core's Chart Overlays", () => {
  it("are earnings, insider trades and Congress trades, in that order", () => {
    const { registry } = core(sources());
    expect(registry.list().map((o) => [o.key, o.definition.label, o.pluginId])).toEqual([
      ["earnings", "E", undefined],
      ["insider", "I", undefined],
      ["congress", "C", undefined],
    ]);
  });

  it("answer nothing, and no error, for a symbol with no events", async () => {
    const { events } = core(sources());
    for (const key of ["earnings", "insider", "congress"]) expect(await events(key, "QQQ")).toEqual([]);
  });
});

describe("earnings", () => {
  it("marks each reported quarter at its day, and the next earnings date", async () => {
    const earningsReports = vi.fn(async () => [
      { fiscalQtrEnd: "Sep 2026", dateReported: UTC("2026-10-29"), eps: 1.52, consensusForecast: 1.5, surprisePercent: 1.33 },
      { fiscalQtrEnd: "Jun 2026", dateReported: UTC("2026-07-30"), eps: 1.2, consensusForecast: null, surprisePercent: null },
    ]);
    // TradingView gives the moment: 21:30 UTC on 28 January is still the 28th in New York.
    const nextEarnings = vi.fn(async () => ({ nextEarningsDate: Date.parse("2027-01-28T21:30:00Z") / 1000, epsForecast: 1.6 }));
    const { events } = core(sources({ earningsReports, nextEarnings }));

    expect(await events("earnings")).toEqual([
      { date: "2026-10-29", title: "Earnings for the quarter ending Sep 2026", details: ["EPS 1.52 vs 1.5 forecast", "Surprise +1.3%"] },
      { date: "2026-07-30", title: "Earnings for the quarter ending Jun 2026", details: ["EPS 1.2"] },
      { date: "2027-01-28", title: "Next earnings", details: ["EPS forecast 1.6"] },
    ]);
    expect(earningsReports).toHaveBeenCalledWith("AAPL");
    expect(nextEarnings).toHaveBeenCalledWith("AAPL");
  });

  it("doesn't mark the next date twice when it is a reported quarter's", async () => {
    const { events } = core(
      sources({
        earningsReports: async () => [{ fiscalQtrEnd: "Sep 2026", dateReported: UTC("2026-10-29"), eps: 1, consensusForecast: 1, surprisePercent: 0 }],
        nextEarnings: async () => ({ nextEarningsDate: Date.parse("2026-10-29T20:00:00Z") / 1000, epsForecast: null }),
      })
    );
    expect((await events("earnings")).map((e) => e.date)).toEqual(["2026-10-29"]);
  });

  it("keeps what one source answers when the other fails, and fails only when both do", async () => {
    const down = async () => {
      throw new Error("nasdaq 503");
    };
    const one = core(sources({ earningsReports: down, nextEarnings: async () => ({ nextEarningsDate: UTC("2027-01-28"), epsForecast: null }) }));
    expect((await one.events("earnings")).map((e) => e.title)).toEqual(["Next earnings"]);
    const both = core(sources({ earningsReports: down, nextEarnings: down }));
    await expect(both.events("earnings")).rejects.toThrow("nasdaq 503");
  });
});

describe("insider trades", () => {
  const trade = {
    filingDate: "2026-11-04",
    transactionDate: "2026-11-02",
    ownerName: "Jane Doe",
    ownerTitle: "CFO",
    isDirector: false,
    isOfficer: true,
    isTenPercentOwner: false,
    transactionCode: "S",
    acquiredDisposed: "D" as const,
    shares: 1200,
    pricePerShare: 101.5,
    value: 121_800,
  };

  it("marks each trade at its date, a sale red and a buy green, the rest in the Overlay's colour", async () => {
    const { events } = core(
      sources({
        insiderTrades: async () => [
          trade,
          { ...trade, transactionCode: "P", ownerTitle: null, isOfficer: false, isDirector: true, transactionDate: "2026-10-01" },
          { ...trade, transactionCode: "A", pricePerShare: null, value: null, transactionDate: "2026-09-01" },
        ],
      })
    );
    expect(await events("insider")).toEqual([
      {
        date: "2026-11-02",
        title: "Jane Doe (CFO)",
        details: ["Open market sale", "1,200 shares at $101.50", "Value $121,800.00", "Filed 2026-11-04"],
        color: SELL_COLOR,
      },
      {
        date: "2026-10-01",
        title: "Jane Doe (Director)",
        details: ["Open market buy", "1,200 shares at $101.50", "Value $121,800.00", "Filed 2026-11-04"],
        color: BUY_COLOR,
      },
      { date: "2026-09-01", title: "Jane Doe (CFO)", details: ["Grant or award", "1,200 shares", "Filed 2026-11-04"] },
    ]);
  });

  it("falls back to the filing's date, and skips a trade with neither", async () => {
    const { events } = core(
      sources({ insiderTrades: async () => [{ ...trade, transactionDate: "" }, { ...trade, transactionDate: "", filingDate: "" }] })
    );
    expect((await events("insider")).map((e) => e.date)).toEqual(["2026-11-04"]);
  });
});

describe("Congress trades", () => {
  const trade = {
    chamber: "senate" as const,
    memberName: "Sen. A. Member",
    ownerType: "self" as const,
    transactionType: "buy" as const,
    transactionDate: "2026-08-12",
    disclosureDate: "2026-09-20",
    amountRangeLabel: "$1,001 - $15,000",
    assetDescription: "Apple Inc.",
  };

  it("marks each trade at its date, with its member, amount and disclosure", async () => {
    const congressTrades = vi.fn(async () => [
      trade,
      { ...trade, chamber: "house" as const, ownerType: "spouse" as const, transactionType: "sell" as const, transactionDate: null },
    ]);
    const { events } = core(sources({ congressTrades }));
    expect(await events("congress", "AAPL")).toEqual([
      { date: "2026-08-12", title: "Sen. A. Member (Senate)", details: ["Bought $1,001 - $15,000", "Disclosed 2026-09-20"], color: BUY_COLOR },
      {
        date: "2026-09-20",
        title: "Sen. A. Member (House)",
        details: ["Sold $1,001 - $15,000", "Owner: Spouse", "Disclosed 2026-09-20; the filing gives no trade date"],
        color: SELL_COLOR,
      },
    ]);
    expect(congressTrades).toHaveBeenCalledWith("AAPL");
  });
});

describe("newYorkDay", () => {
  it("is the day in New York, which can be the day before UTC's", () => {
    expect(newYorkDay(Date.parse("2026-03-10T03:00:00Z") / 1000)).toBe("2026-03-09");
    expect(newYorkDay(Date.parse("2026-03-10T15:00:00Z") / 1000)).toBe("2026-03-10");
  });
});
