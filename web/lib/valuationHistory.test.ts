import { describe, expect, it } from "vitest";
import { withLiveToday, changeParts, chartGeometry, chartMarks, selectedMarks, describeChange, describeRebuild, nearestPoint, rangeChange, sameSelection, selectedSeries, type HistoryPoint, type ValuationHistory } from "./valuationHistory";

const p = (date: string, value: number, backfilled = false): HistoryPoint => ({ date, value, backfilled });

describe("rangeChange", () => {
  it("is the change from the first day to the last, in dollars and percent", () => {
    expect(rangeChange([p("2026-12-01", 1000), p("2026-12-02", 900), p("2026-12-03", 1100)])).toEqual({ change: 100, percent: 10 });
    expect(rangeChange([p("2026-12-01", -200), p("2026-12-02", -100)])).toEqual({ change: 100, percent: 50 });
  });
  it("has no percent from zero, and nothing with fewer than two days", () => {
    expect(rangeChange([p("2026-12-01", 0), p("2026-12-02", 50)])).toEqual({ change: 50, percent: null });
    expect(rangeChange([p("2026-12-01", 5)])).toBeNull();
    expect(rangeChange([])).toBeNull();
  });
});

describe("describeChange", () => {
  it("gives a gain a plus sign and an up arrow, and a loss a minus sign and a down arrow", () => {
    expect(describeChange({ change: 1204, percent: 0.2934 })).toBe("+$1,204.00 ▲ (+0.29%)");
    expect(describeChange({ change: -310.5, percent: -1.5 })).toBe("−$310.50 ▼ (−1.50%)");
  });
  it("gives no change neither sign nor arrow, and leaves out a percent there is none of", () => {
    expect(describeChange({ change: 0, percent: 0 })).toBe("$0.00 (0.00%)");
    expect(describeChange({ change: 50, percent: null })).toBe("+$50.00 ▲");
  });
});

describe("changeParts", () => {
  it("splits a change into its signed amount with its arrow, and its percent, for the table's columns (#97)", () => {
    expect(changeParts({ change: 1204, percent: 0.2934 })).toEqual({ amount: "+$1,204.00 ▲", percent: "+0.29%" });
    expect(changeParts({ change: -310.5, percent: -1.5 })).toEqual({ amount: "−$310.50 ▼", percent: "−1.50%" });
    expect(changeParts({ change: 50, percent: null })).toEqual({ amount: "+$50.00 ▲", percent: null });
  });
});

describe("selectedSeries", () => {
  const history: ValuationHistory = {
    range: "1M",
    from: "2026-11-14",
    total: [p("2026-12-01", 3)],
    groups: [{ id: "retirement", points: [p("2026-12-01", 2)] }],
    portfolios: [{ id: 7, points: [p("2026-12-01", 1)] }],
  };
  it("picks the balance, a group or a Portfolio", () => {
    expect(selectedSeries(history, { kind: "total" })[0].value).toBe(3);
    expect(selectedSeries(history, { kind: "group", id: "retirement" })[0].value).toBe(2);
    expect(selectedSeries(history, { kind: "portfolio", id: 7 })[0].value).toBe(1);
    expect(selectedSeries(history, { kind: "portfolio", id: 8 })).toEqual([]);
    expect(selectedSeries(undefined, { kind: "total" })).toEqual([]);
  });
});

describe("sameSelection", () => {
  it("matches the same series only", () => {
    expect(sameSelection({ kind: "total" }, { kind: "total" })).toBe(true);
    expect(sameSelection({ kind: "group", id: "other" }, { kind: "group", id: "other" })).toBe(true);
    expect(sameSelection({ kind: "group", id: "other" }, { kind: "group", id: "taxable" })).toBe(false);
    expect(sameSelection({ kind: "portfolio", id: 1 }, { kind: "total" })).toBe(false);
  });
});

describe("chartGeometry", () => {
  it("lays points out by date, so a missing day is drawn straight across", () => {
    const g = chartGeometry([p("2026-12-01", 0), p("2026-12-02", 10), p("2026-12-05", 20)], 80, 20);
    expect(g.points.map((q) => [q.x, q.y])).toEqual([
      [0, 20],
      [20, 10],
      [80, 0],
    ]);
    expect(g.runs).toEqual([{ d: "M0.0,20.0 L20.0,10.0 L80.0,0.0", backfilled: false }]);
  });

  it("splits the line into live and backfilled runs", () => {
    const g = chartGeometry([p("2026-12-01", 0, true), p("2026-12-02", 1, true), p("2026-12-03", 2), p("2026-12-04", 3)], 30, 10);
    expect(g.runs.map((r) => r.backfilled)).toEqual([true, false]);
  });

  it("centres a single point or a flat series", () => {
    expect(chartGeometry([p("2026-12-01", 5)], 100, 40).points[0]).toMatchObject({ x: 50, y: 20 });
    expect(chartGeometry([], 100, 40)).toEqual({ points: [], runs: [], min: 0, max: 0 });
  });

  it("finds the point nearest a hover", () => {
    const g = chartGeometry([p("2026-12-01", 0), p("2026-12-02", 10), p("2026-12-05", 20)], 80, 20);
    expect(nearestPoint(g, 12)?.date).toBe("2026-12-02");
    expect(nearestPoint(g, 70)?.date).toBe("2026-12-05");
  });
});

describe("describeRebuild", () => {
  it("says how many days were rebuilt, and how many were left out and why", () => {
    expect(describeRebuild({ stored: ["2026-12-01"], skipped: [] })).toBe("Rebuilt 1 trading day.");
    expect(describeRebuild({ stored: ["2026-12-01", "2026-12-02"], skipped: [{ date: "2026-12-03", problem: "no close for MSFT" }] })).toBe(
      "Rebuilt 2 trading days. 1 trading day left out (no close for MSFT)."
    );
    expect(describeRebuild({ stored: [], skipped: [] })).toMatch(/^Nothing to rebuild/);
  });
});

// The day a Portfolio's first Positions Import landed (ADR-0024, #103): its series starts there.
describe("selectedMarks", () => {
  const history = {
    range: "1Y",
    from: null,
    total: [],
    groups: [],
    portfolios: [],
    marks: [
      { portfolioId: 7, date: "2026-12-15", label: "Fidelity Rollover IRA added" },
      { portfolioId: 8, date: "2026-12-16", label: "Fidelity Individual added" },
    ],
  } as ValuationHistory;
  const groupOf = (id: number) => (id === 7 ? "retirement" : "taxable");

  it("marks every Portfolio's on the balance, a group's own on its group, and a Portfolio's own on it", () => {
    expect(selectedMarks(history, { kind: "total" }, groupOf).map((m) => m.portfolioId)).toEqual([7, 8]);
    expect(selectedMarks(history, { kind: "group", id: "retirement" }, groupOf).map((m) => m.portfolioId)).toEqual([7]);
    expect(selectedMarks(history, { kind: "portfolio", id: 8 }, groupOf).map((m) => m.portfolioId)).toEqual([8]);
  });

  it("has none from a server without marks", () => {
    expect(selectedMarks({ ...history, marks: undefined }, { kind: "total" }, groupOf)).toEqual([]);
    expect(selectedMarks(undefined, { kind: "total" }, groupOf)).toEqual([]);
  });
});

describe("chartMarks", () => {
  const points: HistoryPoint[] = [
    { date: "2026-12-01", value: 1, backfilled: false },
    { date: "2026-12-11", value: 2, backfilled: false },
  ];
  it("places a mark on the date axis, and leaves out one outside the series' days", () => {
    const marks = [
      { portfolioId: 1, date: "2026-12-06", label: "A added" },
      { portfolioId: 2, date: "2026-11-30", label: "B added" },
    ];
    expect(chartMarks(points, marks, 100, 0)).toEqual([{ portfolioId: 1, date: "2026-12-06", label: "A added", x: 50 }]);
  });
});

describe("withLiveToday", () => {
  const history: ValuationHistory = {
    range: "1Y",
    from: "2025-12-17",
    total: [p("2026-12-15", 900), p("2026-12-16", 1000)],
    groups: [
      { id: "taxable", points: [p("2026-12-15", 900), p("2026-12-16", 1000)] },
      { id: "retirement", points: [] },
    ],
    portfolios: [{ id: 1, points: [p("2026-12-15", 900), p("2026-12-16", 1000)] }],
  };
  const live = {
    total: 1200,
    groups: [
      { id: "taxable", value: 1200, valued: true },
      { id: "retirement", value: 0, valued: false },
    ],
    portfolios: [{ id: 1, value: 1200 }],
  };

  it("ends every valued series at today's live value, so the chart's last point is the tile's", () => {
    const today = { date: "2026-12-17", value: 1200, backfilled: false, live: true };
    const out = withLiveToday(history, live, "2026-12-17");
    expect(out?.total).toEqual([p("2026-12-15", 900), p("2026-12-16", 1000), today]);
    expect(out?.groups).toEqual([
      { id: "taxable", points: [p("2026-12-15", 900), p("2026-12-16", 1000), today] },
      { id: "retirement", points: [] },
    ]);
    expect(out?.portfolios).toEqual([{ id: 1, points: [p("2026-12-15", 900), p("2026-12-16", 1000), today] }]);
    expect(rangeChange(out!.total)?.change).toBe(300);
  });

  it("stands in for a Daily Valuation already stored today, and starts a series that has none", () => {
    const stored = { ...history, total: [p("2026-12-16", 1000), p("2026-12-17", 1100)], portfolios: [{ id: 1, points: [] }] };
    const out = withLiveToday(stored, live, "2026-12-17");
    expect(out?.total).toEqual([p("2026-12-16", 1000), { date: "2026-12-17", value: 1200, backfilled: false, live: true }]);
    expect(out?.portfolios[0].points).toEqual([{ date: "2026-12-17", value: 1200, backfilled: false, live: true }]);
    const unlisted = withLiveToday({ ...history, portfolios: [] }, live, "2026-12-17");
    expect(unlisted?.portfolios).toEqual([{ id: 1, points: [{ date: "2026-12-17", value: 1200, backfilled: false, live: true }] }]);
  });

  it("adds nothing until the live values have loaded", () => {
    expect(withLiveToday(history, null, "2026-12-17")).toBe(history);
    expect(withLiveToday(undefined, live, "2026-12-17")).toBeUndefined();
  });
});
