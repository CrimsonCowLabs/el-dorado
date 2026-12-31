import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import {
  carriedRange,
  chartBars,
  needsOlderFor,
  NO_OLDER_BARS,
  oldestLoaded,
  pickedViewOf,
  presetRange,
  rangeOf,
  servedIntervalLabel,
  shownIntervalLabel,
  viewOf,
  withoutRoomAhead,
  withRoomAhead,
} from "./chartSeries";

const bars = (from: number, n: number): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ time: from + i, open: 1, high: 2, low: 0, close: 1, volume: 1 }));
const times = (c: Candle[]) => c.map((b) => b.time);

// #158: older Price Bars load as the chart is scrolled left.
describe("chartBars", () => {
  const window = bars(1000, 50);
  const warmup = bars(800, 200);

  it("draws the window and hides its warmup bars until older bars load, as before", () => {
    expect(chartBars({ candles: window, warmup }, NO_OLDER_BARS)).toEqual({ drawn: window, hidden: warmup });
    expect(chartBars({ candles: window }, NO_OLDER_BARS)).toEqual({ drawn: window, hidden: [] });
  });

  it("draws the old warmup and the older page once loaded, keeping the oldest 200 hidden", () => {
    const older = bars(300, 500);

    const { drawn, hidden } = chartBars({ candles: window, warmup }, { bars: older, exhausted: false });

    expect(hidden).toEqual(older.slice(0, 200));
    expect(drawn).toEqual([...older.slice(200), ...warmup, ...window]);
  });

  it("draws every loaded bar once history has run out", () => {
    const older = bars(700, 100);

    expect(chartBars({ candles: window, warmup }, { bars: older, exhausted: true })).toEqual({
      drawn: [...older, ...warmup, ...window],
      hidden: [],
    });
    // Even when the first older page was empty: the warmup bars are all the history there is.
    expect(chartBars({ candles: window, warmup }, { bars: [], exhausted: true }).drawn).toEqual([...warmup, ...window]);
  });

  it("lets the window's own bar win where a page overlaps it", () => {
    const overlap = [{ ...window[0], close: 99 }];
    const { drawn } = chartBars({ candles: window }, { bars: overlap, exhausted: true });
    expect(drawn).toEqual(window);
  });

  it("asks for the next page before the oldest loaded bar", () => {
    expect(oldestLoaded(chartBars({ candles: window, warmup }, NO_OLDER_BARS))).toBe(800);
    expect(oldestLoaded(chartBars({ candles: window }, NO_OLDER_BARS))).toBe(1000);
    expect(oldestLoaded({ drawn: [], hidden: [] })).toBeNull();
  });
});

describe("carriedRange", () => {
  const before = times(bars(1000, 100));

  it("keeps the same bars in view when older bars are put in front: no jump", () => {
    const after = times(bars(500, 600));

    expect(carriedRange({ from: 2, to: 40 }, before, after)).toEqual({ from: 502, to: 540 });
  });

  it("keeps following the newest bar as bars are added", () => {
    const after = times(bars(1000, 103));

    expect(carriedRange({ from: 60, to: 99.5 }, before, after)).toEqual({ from: 63, to: 102.5 });
  });

  it("carries nothing without bars", () => {
    expect(carriedRange({ from: 0, to: 1 }, [], before)).toBeNull();
  });
});

describe("saved views", () => {
  const t = times(bars(1000, 100));

  it("saves a view at the newest bar as following it, and restores it at the newest bar", () => {
    const view = viewOf({ from: 60, to: 99.5 }, t);

    expect(view).toEqual({ latest: { bars: 39.5 } });
    expect(rangeOf(view!, times(bars(1000, 150)))).toEqual({ from: 110, to: 149.5 });
  });

  it("saves any other view as a span of bar times, and restores the same bars", () => {
    const view = viewOf({ from: 10, to: 30 }, t);

    expect(view).toEqual({ range: { from: 1010, to: 1030 } });
    expect(rangeOf(view!, t)).toEqual({ from: 9.5, to: 30.5 });
    expect(rangeOf(view!, times(bars(500, 600)))).toEqual({ from: 509.5, to: 530.5 });
  });

  it("shows at least ten bars, as when a day's span is kept on daily bars", () => {
    expect(rangeOf({ range: { from: 1050, to: 1050 } }, t)).toEqual({ from: 40.5, to: 50.5 });
    expect(rangeOf({ latest: { bars: 2 } }, t)).toEqual({ from: 89.5, to: 99.5 });
  });

  it("knows when a saved span reaches back before the loaded bars", () => {
    expect(needsOlderFor({ range: { from: 900, to: 1030 } }, t)).toBe(true);
    expect(needsOlderFor({ range: { from: 1000, to: 1030 } }, t)).toBe(false);
    expect(needsOlderFor({ latest: { bars: 20 } }, t)).toBe(false);
  });

  it("keeps a Bar Interval pick reaching the newest bar as following it from its first bar's time (#184)", () => {
    const view = pickedViewOf({ from: 60, to: 99.5 }, t);

    expect(view).toEqual({ latest: { from: 1060 } });
    // Over the new interval's bars: from that time to their newest bar, however many there are.
    expect(rangeOf(view!, times(bars(1000, 150)))).toEqual({ from: 59.5, to: 149.5 });
    expect(rangeOf({ latest: { from: 1095 } }, t)).toEqual({ from: 89.5, to: 99.5 });
    expect(needsOlderFor({ latest: { from: 900 } }, t)).toBe(true);
    expect(needsOlderFor(view!, t)).toBe(false);
  });

  it("keeps a Bar Interval pick stopping short of the newest bar as its span of bar times", () => {
    expect(pickedViewOf({ from: 10, to: 30 }, t)).toEqual({ range: { from: 1010, to: 1030 } });
    expect(pickedViewOf({ from: 10, to: 30 }, [])).toBeNull();
  });

  it("zooms a preset to its window's bars", () => {
    const all = bars(800, 250);
    expect(presetRange(all.slice(200), times(all))).toEqual({ from: 199.5, to: 249.5 });
    expect(presetRange([], times(all))).toBeNull();
  });
});

// #177: a view ending at the last bar leaves room for the values an Indicator draws ahead of it.
describe("withRoomAhead", () => {
  it("widens a view ending at the last bar to the last value ahead, keeping its left edge", () => {
    expect(withRoomAhead({ from: 199.5, to: 249.5 }, 250, 25)).toEqual({ from: 199.5, to: 274.5 });
    // Already past it (a live bar carried the view on): to the same place.
    expect(withRoomAhead({ from: 200.5, to: 275.5 }, 251, 25)).toEqual({ from: 200.5, to: 275.5 });
  });

  it("leaves a view as it is with nothing drawn ahead, or one that ends before the last bar", () => {
    expect(withRoomAhead({ from: 199.5, to: 249.5 }, 250, 0)).toEqual({ from: 199.5, to: 249.5 });
    expect(withRoomAhead({ from: 100, to: 200 }, 250, 25)).toEqual({ from: 100, to: 200 });
  });

  it("takes the room off again, leaving a view ending before the last bar as it is", () => {
    expect(withoutRoomAhead({ from: 199.5, to: 274.5 }, 250)).toEqual({ from: 199.5, to: 249.5 });
    expect(withoutRoomAhead({ from: 100, to: 200 }, 250)).toEqual({ from: 100, to: 200 });
  });
});

describe("servedIntervalLabel", () => {
  const spaced = (step: number, n = 10) => Array.from({ length: n }, (_, i) => 1_700_000_000 + i * step);

  it("names the bars' own spacing, whatever the chart asked for", () => {
    expect(servedIntervalLabel(spaced(60))).toBe("1m");
    expect(servedIntervalLabel(spaced(300))).toBe("5m");
    expect(servedIntervalLabel(spaced(1_800))).toBe("30m");
    expect(servedIntervalLabel(spaced(14_400))).toBe("4h");
    expect(servedIntervalLabel(spaced(86_400))).toBe("1D");
    expect(servedIntervalLabel(spaced(30 * 86_400))).toBe("1M");
  });

  it("knows nothing from one bar or an unknown spacing", () => {
    expect(servedIntervalLabel([1])).toBeNull();
    expect(servedIntervalLabel(spaced(1234))).toBeNull();
  });
});

describe("shownIntervalLabel (#207)", () => {
  const spacedBy = (step: number) => [0, 1, 2, 3].map((i) => 1_700_006_400 + i * step);
  it("names a typed interval's bars by the chart's own, even when their spacing passes for a built-in's", () => {
    expect(shownIntervalLabel(spacedBy(7 * 86_400), "5D")).toBe("5D");
    expect(shownIntervalLabel(spacedBy(7_200), "2h")).toBe("2h");
  });

  it("names VIX's daily closes by their spacing on a typed intraday interval, and a built-in's as before", () => {
    expect(shownIntervalLabel(spacedBy(86_400), "2h")).toBe("1D");
    expect(shownIntervalLabel(spacedBy(86_400), "1h")).toBe("1D");
    expect(shownIntervalLabel([1], "1h")).toBe("1h");
  });
});
