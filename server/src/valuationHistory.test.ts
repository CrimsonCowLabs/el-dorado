import { describe, expect, it } from "vitest";
import type { ValuationPoint } from "./dailyValuationStore.js";
import { combinedSeries, rangeStart, valuationHistory } from "./valuationHistory.js";

// Valuation history (ADR-0020, #56): per Portfolio, per Account Type group and for the balance.
const point = (portfolioId: number, date: string, value: number, kind: ValuationPoint["kind"] = "live"): ValuationPoint => ({
  portfolioId,
  date,
  value,
  cash: 0,
  kind,
  cashApproximate: false,
  incomplete: false,
});

describe("rangeStart", () => {
  it("goes back whole months, clamped to the month's last day", () => {
    expect(rangeStart("1M", "2026-12-14")).toBe("2026-11-14");
    expect(rangeStart("3M", "2026-05-31")).toBe("2026-02-28");
    expect(rangeStart("1Y", "2026-12-14")).toBe("2025-12-14");
    expect(rangeStart("1M", "2026-01-10")).toBe("2025-12-10");
  });
  it("starts YTD on January 1, and ALL nowhere", () => {
    expect(rangeStart("YTD", "2026-12-14")).toBe("2026-01-01");
    expect(rangeStart("ALL", "2026-12-14")).toBeNull();
  });
});

describe("combinedSeries", () => {
  it("sums its Portfolios day by day", () => {
    const points = [point(1, "2026-12-10", 100), point(2, "2026-12-10", 50), point(1, "2026-12-11", 110), point(2, "2026-12-11", 40), point(3, "2026-12-11", 999)];
    expect(combinedSeries(points, new Set([1, 2]))).toEqual([
      { date: "2026-12-10", value: 150, backfilled: false },
      { date: "2026-12-11", value: 150, backfilled: false },
    ]);
  });

  it("counts a Portfolio from its first Daily Valuation on", () => {
    const points = [point(1, "2026-12-10", 100), point(1, "2026-12-11", 100), point(2, "2026-12-11", 50)];
    expect(combinedSeries(points, new Set([1, 2])).map((p) => p.value)).toEqual([100, 150]);
  });

  it("leaves out a day a counted Portfolio has none, rather than summing it short", () => {
    const points = [point(1, "2026-12-10", 100), point(2, "2026-12-10", 50), point(1, "2026-12-11", 100), point(1, "2026-12-14", 100), point(2, "2026-12-14", 60)];
    expect(combinedSeries(points, new Set([1, 2])).map((p) => p.date)).toEqual(["2026-12-10", "2026-12-14"]);
  });

  it("stops counting a Portfolio after its last Daily Valuation", () => {
    const points = [point(1, "2026-12-10", 100), point(2, "2026-12-10", 50), point(1, "2026-12-11", 100), point(1, "2026-12-14", 110)];
    expect(combinedSeries(points, new Set([1, 2])).map((p) => [p.date, p.value])).toEqual([
      ["2026-12-10", 150],
      ["2026-12-11", 100],
      ["2026-12-14", 110],
    ]);
  });

  it("marks a day backfilled when any of its Daily Valuations is", () => {
    const points = [point(1, "2026-12-10", 100, "backfilled"), point(2, "2026-12-10", 50)];
    expect(combinedSeries(points, new Set([1, 2]))[0].backfilled).toBe(true);
  });
});

describe("valuationHistory", () => {
  it("serves the balance, each Account Type group and each Portfolio over the range", () => {
    const points = [point(1, "2026-10-01", 10), point(2, "2026-10-01", 20), point(1, "2026-12-10", 100), point(2, "2026-12-10", 200), point(3, "2026-12-10", 300)];
    const portfolios = [
      { id: 1, accountType: "taxable" },
      { id: 2, accountType: "roth_ira" },
      { id: 3, accountType: "401k" },
    ];
    expect(valuationHistory(points, portfolios, "1M", "2026-12-14")).toEqual({
      range: "1M",
      from: "2026-11-14",
      total: [{ date: "2026-12-10", value: 600, backfilled: false }],
      groups: [
        { id: "taxable", points: [{ date: "2026-12-10", value: 100, backfilled: false }] },
        { id: "retirement", points: [{ date: "2026-12-10", value: 500, backfilled: false }] },
        { id: "other", points: [] },
      ],
      portfolios: [
        { id: 1, points: [{ date: "2026-12-10", value: 100, backfilled: false }] },
        { id: 2, points: [{ date: "2026-12-10", value: 200, backfilled: false }] },
        { id: 3, points: [{ date: "2026-12-10", value: 300, backfilled: false }] },
      ],
    });
    expect(valuationHistory(points, portfolios, "ALL", "2026-12-14").total.map((p) => p.value)).toEqual([30, 600]);
  });

  it("keeps a gap before the range from summing the balance short", () => {
    // Portfolio 2 counts from October, so a December day without it is a gap, not a lower balance.
    const points = [point(1, "2026-10-01", 10), point(2, "2026-10-01", 20), point(1, "2026-12-10", 100), point(1, "2026-12-11", 100), point(2, "2026-12-11", 200)];
    const portfolios = [
      { id: 1, accountType: "taxable" },
      { id: 2, accountType: "taxable" },
    ];
    expect(valuationHistory(points, portfolios, "1M", "2026-12-14").total.map((p) => p.date)).toEqual(["2026-12-11"]);
  });
});
