import { describe, expect, it } from "vitest";
import type { ValuationPoint } from "./dailyValuationStore.js";
import { combinedSeries, rangeStart, seriesChange, valuationHistory, type HistoryPoint } from "./valuationHistory.js";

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
      totalChange: null,
      groups: [
        { id: "taxable", points: [{ date: "2026-12-10", value: 100, backfilled: false }], change: null },
        { id: "retirement", points: [{ date: "2026-12-10", value: 500, backfilled: false }], change: null },
        { id: "other", points: [], change: null },
      ],
      portfolios: [
        { id: 1, points: [{ date: "2026-12-10", value: 100, backfilled: false }], change: null },
        { id: 2, points: [{ date: "2026-12-10", value: 200, backfilled: false }], change: null },
        { id: 3, points: [{ date: "2026-12-10", value: 300, backfilled: false }], change: null },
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

  // Today's live value (#110), from the same Positions and prices as the Accounts page's values.
  const p = (date: string, value: number): HistoryPoint => ({ date, value, backfilled: false });
  const today = (value: number): HistoryPoint => ({ date: "2026-12-17", value, backfilled: false, live: true });
  const portfolios = [
    { id: 1, accountType: "taxable" },
    { id: 2, accountType: "roth_ira" },
  ];

  it("ends every series at today's live value, and its change over the range with it", () => {
    const points = [point(1, "2026-12-15", 400), point(2, "2026-12-15", 500), point(1, "2026-12-16", 450), point(2, "2026-12-16", 550)];
    const live = [
      { id: 1, value: 700 },
      { id: 2, value: 500 },
    ];
    const history = valuationHistory(points, portfolios, "1M", "2026-12-17", live);
    expect(history.total).toEqual([p("2026-12-15", 900), p("2026-12-16", 1000), today(1200)]);
    expect(history.totalChange?.change).toBe(300);
    expect(history.totalChange?.percent).toBeCloseTo(33.33, 2);
    expect(history.groups).toEqual([
      { id: "taxable", points: [p("2026-12-15", 400), p("2026-12-16", 450), today(700)], change: { change: 300, percent: 75 } },
      { id: "retirement", points: [p("2026-12-15", 500), p("2026-12-16", 550), today(500)], change: { change: 0, percent: 0 } },
      { id: "other", points: [], change: null },
    ]);
    expect(history.portfolios[0]).toEqual({ id: 1, points: [p("2026-12-15", 400), p("2026-12-16", 450), today(700)], change: { change: 300, percent: 75 } });
  });

  it("stands the live value in for a Daily Valuation already stored today, and starts a series that has none", () => {
    const points = [point(1, "2026-12-16", 1000), point(1, "2026-12-17", 1100)];
    const history = valuationHistory(points, portfolios, "1M", "2026-12-17", [
      { id: 1, value: 1200 },
      { id: 2, value: 50 },
    ]);
    expect(history.portfolios).toEqual([
      { id: 1, points: [p("2026-12-16", 1000), today(1200)], change: { change: 200, percent: 20 } },
      { id: 2, points: [today(50)], change: null },
    ]);
    expect(history.total).toEqual([p("2026-12-16", 1000), today(1250)]);
  });

  it("adds no live point to a series one of whose Portfolios has no live value", () => {
    const points = [point(1, "2026-12-16", 1000), point(2, "2026-12-16", 10)];
    const history = valuationHistory(points, portfolios, "1M", "2026-12-17", [{ id: 1, value: 1200 }]);
    expect(history.total).toEqual([p("2026-12-16", 1010)]);
    expect(history.portfolios.map((s) => s.points.at(-1))).toEqual([today(1200), p("2026-12-16", 10)]);
    expect(valuationHistory(points, portfolios, "1M", "2026-12-17").total).toEqual([p("2026-12-16", 1010)]);
  });
});

describe("seriesChange", () => {
  const p = (date: string, value: number): HistoryPoint => ({ date, value, backfilled: false });
  it("is the change from the first day to the last, in dollars and percent of the first", () => {
    expect(seriesChange([p("2026-12-01", 1000), p("2026-12-02", 900), p("2026-12-03", 1100)])).toEqual({ change: 100, percent: 10 });
    expect(seriesChange([p("2026-12-01", -200), p("2026-12-02", -100)])).toEqual({ change: 100, percent: 50 });
  });
  it("has no percent from zero, and no change with fewer than two days", () => {
    expect(seriesChange([p("2026-12-01", 0), p("2026-12-02", 50)])).toEqual({ change: 50, percent: null });
    expect(seriesChange([p("2026-12-01", 5)])).toBeNull();
    expect(seriesChange([])).toBeNull();
  });
});
