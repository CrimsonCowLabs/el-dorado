import { describe, expect, it } from "vitest";
import {
  activePreset,
  CHART_WINDOWS,
  DEFAULT_CHART_STATE,
  pickInterval,
  pickPreset,
  readChartState,
  requestedInterval,
  toggleIndicator,
  WINDOW_INTERVAL,
  type ChartState,
} from "./chartState";

// #158: a chart widget's state is saved in its Workspace entry and read back here.
describe("readChartState", () => {
  it("defaults a widget saved before #158 to 6M daily candles with SMA20, as the chart opened before", () => {
    expect(readChartState(undefined)).toEqual(DEFAULT_CHART_STATE);
    expect(DEFAULT_CHART_STATE).toMatchObject({ window: "6M", interval: "1D", chartType: "candles", indicators: ["SMA20"], ext: false, view: null });
  });

  it("reads back everything it saves", () => {
    const state: ChartState = {
      interval: "5m",
      window: "1D",
      view: { range: { from: 100, to: 200 } },
      chartType: "line",
      indicators: ["RSI", "MACD"],
      ext: true,
      paneSizes: { price: 3, RSI: 1 },
    };

    expect(readChartState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(readChartState({ ...state, view: { latest: { bars: 80 } } }).view).toEqual({ latest: { bars: 80 } });
  });

  it("drops what it doesn't know, field by field", () => {
    const state = readChartState({
      interval: "3m",
      window: "2W",
      view: { range: { from: 5, to: 1 } },
      chartType: "renko",
      indicators: ["SMA20", "PINE", "SMA20"],
      ext: "yes",
      paneSizes: { price: 2, RSI: -1, MACD: "big" },
    });

    expect(state).toEqual({ ...DEFAULT_CHART_STATE, indicators: ["SMA20"], paneSizes: { price: 2 } });
  });

  it("keeps a window at its own Bar Interval", () => {
    expect(readChartState({ window: "1D", interval: "1W" }).interval).toBe("5m");
  });

  it.each([
    ["1D", "1m"],
    ["5D", "30m"],
    ["1M", "4h"],
  ] as const)("reads back %s at %s, the Bar Interval that loads it (#159)", (window, interval) => {
    expect(readChartState({ window, interval })).toMatchObject({ window, interval });
  });

  it("puts right a Bar Interval saved with a window it doesn't load (#159)", () => {
    expect(readChartState({ window: "6M", interval: "4h" }).interval).toBe("1D");
    expect(readChartState({ window: "1M", interval: "1m" }).interval).toBe("1h");
  });
});

describe("zoom presets and the Bar Interval picker", () => {
  it.each(CHART_WINDOWS)("picking the %s preset loads that window at its own Bar Interval and its span", (window) => {
    const moved: ChartState = { ...DEFAULT_CHART_STATE, view: { range: { from: 1, to: 2 } } };

    const state = pickPreset(moved, window);

    expect(state).toMatchObject({ window, interval: WINDOW_INTERVAL[window], view: null });
    expect(activePreset(state)).toBe(window);
  });

  it("picking a Bar Interval keeps the view and loads that interval's bars", () => {
    const view = { range: { from: 1_700_000_000, to: 1_700_500_000 } };

    const state = pickInterval(DEFAULT_CHART_STATE, "1h", view);

    expect(state).toMatchObject({ interval: "1h", window: "1M", view });
    expect(activePreset(state)).toBeNull();
  });

  it.each([
    ["1m", "1D"],
    ["30m", "5D"],
    ["4h", "1M"],
  ] as const)("picking %s (#159) loads %s's span at that interval, and asks the server for it", (interval, window) => {
    const state = pickInterval(DEFAULT_CHART_STATE, interval, null);

    expect(state).toMatchObject({ interval, window });
    expect(requestedInterval(state)).toBe(interval);
  });

  it("asks for no interval when a window is shown at its own", () => {
    for (const window of CHART_WINDOWS) expect(requestedInterval(pickPreset(DEFAULT_CHART_STATE, window))).toBeUndefined();
  });

  it("picking the Bar Interval already shown changes nothing", () => {
    expect(pickInterval(DEFAULT_CHART_STATE, "1D", { latest: { bars: 5 } })).toBe(DEFAULT_CHART_STATE);
  });

  it("toggles an Indicator on and off", () => {
    const on = toggleIndicator(DEFAULT_CHART_STATE, "RSI");
    expect(on.indicators).toEqual(["SMA20", "RSI"]);
    expect(toggleIndicator(on, "SMA20").indicators).toEqual(["RSI"]);
  });
});
