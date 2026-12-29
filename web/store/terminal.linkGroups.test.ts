// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { shownSymbol } from "../lib/linkGroups";
import { useTerminal, type WidgetInstance } from "./terminal";

// #167: link groups and tiling presets in the Workspace's store.

const widgets: WidgetInstance[] = [
  { id: "w-a", type: "chart", link: "blue" },
  { id: "w-b", type: "chart", link: "blue" },
  { id: "w-c", type: "chart", symbol: "MSFT", link: null },
  // Saved before #167.
  { id: "w-old", type: "quote", linked: true },
];

beforeEach(() => {
  useTerminal.setState({
    activeSymbol: "AAPL",
    widgets,
    layout: widgets.map((w, k) => ({ i: w.id, x: 0, y: k * 10, w: 6, h: 10 })),
    linkGroups: { blue: { symbol: "NVDA", sync: { interval: false, crosshair: true, time: false } } },
  });
});

const shown = (id: string) => {
  const st = useTerminal.getState();
  return shownSymbol(st.widgets.find((w) => w.id === id)!, st.activeSymbol, st.linkGroups);
};

describe("link groups", () => {
  it("a symbol picked in one widget of a group shows in every one of it, and nowhere else", () => {
    useTerminal.getState().pickWidgetSymbol("w-a", "tsla");
    expect([shown("w-a"), shown("w-b"), shown("w-c"), shown("w-old")]).toEqual(["TSLA", "TSLA", "MSFT", "AAPL"]);
  });

  it("a symbol picked in the amber group is the active symbol, as a linked widget's was", () => {
    useTerminal.getState().pickWidgetSymbol("w-old", "SPY");
    expect(useTerminal.getState().activeSymbol).toBe("SPY");
    useTerminal.getState().pickWidgetSymbol("w-c", "AMD");
    expect([shown("w-c"), useTerminal.getState().activeSymbol]).toEqual(["AMD", "SPY"]);
  });

  it("joining or leaving a group never makes a widget's symbol jump", () => {
    const { setWidgetLink } = useTerminal.getState();
    // A group with no symbol yet takes the joining widget's.
    setWidgetLink("w-c", "green");
    expect(useTerminal.getState().linkGroups.green?.symbol).toBe("MSFT");
    expect(shown("w-c")).toBe("MSFT");
    // Leaving keeps the symbol it showed as its own.
    setWidgetLink("w-a", null);
    expect(useTerminal.getState().widgets.find((w) => w.id === "w-a")).toMatchObject({ link: null, symbol: "NVDA" });
    // One saved before #167 is moved off `linked`.
    setWidgetLink("w-old", "blue");
    expect(useTerminal.getState().widgets.find((w) => w.id === "w-old")).toEqual({ id: "w-old", type: "quote", link: "blue" });
    expect(shown("w-old")).toBe("NVDA");
  });

  it("the title bar's ticker takes a widget out of its group", () => {
    useTerminal.getState().setWidgetSymbol("w-b", "IBM");
    expect(useTerminal.getState().widgets.find((w) => w.id === "w-b")).toMatchObject({ link: null, symbol: "IBM" });
    expect(shown("w-a")).toBe("NVDA");
  });

  it("turns a group's sync on with the chart's Bar Interval, and keeps it per group", () => {
    const { setLinkSync, setLinkInterval } = useTerminal.getState();
    setLinkSync("blue", { interval: true }, "1h");
    setLinkSync("amber", { time: true });
    expect(useTerminal.getState().linkGroups).toEqual({
      blue: { symbol: "NVDA", interval: "1h", sync: { interval: true, crosshair: true, time: false } },
      amber: { sync: { interval: false, crosshair: true, time: true } },
    });
    setLinkInterval("blue", "5m");
    expect(useTerminal.getState().linkGroups.blue?.interval).toBe("5m");
  });
});

describe("tiling presets", () => {
  it("tiles the charts, making new ones in the first chart's group, saved in the Workspace's layout", () => {
    useTerminal.getState().tileCharts(4, 24);
    const { widgets: after, layout } = useTerminal.getState();
    const charts = after.filter((w) => w.type === "chart");
    expect(charts).toHaveLength(4);
    expect(charts.slice(3)).toEqual([expect.objectContaining({ link: "blue" })]);
    expect(layout.slice(0, 4).map(({ x, y, w, h }) => [x, y, w, h])).toEqual([
      [0, 0, 6, 12],
      [6, 0, 6, 12],
      [0, 12, 6, 12],
      [6, 12, 6, 12],
    ]);
    expect(layout.find((l) => l.i === "w-old")).toMatchObject({ y: 54 });
  });
});
