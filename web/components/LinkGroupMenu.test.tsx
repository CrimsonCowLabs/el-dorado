// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useTerminal, type LayoutItem, type WidgetInstance } from "../store/terminal";
import Sidebar from "./Sidebar";
import Workspace from "./Workspace";

// #167: a widget's link group from its title bar, and the tiling presets from the sidebar.

vi.mock("./WidgetBody", () => ({
  default: ({ widget }: { widget: WidgetInstance }) => <div data-testid={`body-${widget.id}`}>{widget.id}</div>,
  widgetTitle: (type: string) => type,
}));

const widgets: WidgetInstance[] = [
  { id: "w-chart", type: "chart", linked: true, state: { window: "1M", interval: "4h" } },
  { id: "w-news", type: "news", link: null, symbol: "MSFT" },
];
const layout: LayoutItem[] = [
  { i: "w-chart", x: 0, y: 0, w: 7, h: 12 },
  { i: "w-news", x: 7, y: 0, w: 5, h: 7 },
];

beforeEach(() => {
  useTerminal.setState({ widgets, layout, linkGroups: {}, activeSymbol: "AAPL", maximizedWidget: null, commandOpen: false });
});
afterEach(() => cleanup());

const panelOf = (id: string) => screen.getByTestId(`body-${id}`).closest(".terminal-panel") as HTMLElement;
const widget = (id: string) => useTerminal.getState().widgets.find((w) => w.id === id)!;

describe("the link group menu", () => {
  it("shows a widget's group and moves it to another, its symbol kept", () => {
    render(<Workspace />);
    const chart = within(panelOf("w-chart"));
    fireEvent.click(chart.getByRole("button", { name: "Link group: Amber (active symbol)" }));
    const menu = chart.getByRole("menu", { name: "Link group" });
    expect(within(menu).getByRole("menuitemradio", { name: "Amber (active symbol)" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Blue" }));
    expect(widget("w-chart").link).toBe("blue");
    expect(useTerminal.getState().linkGroups.blue?.symbol).toBe("AAPL");
    expect(chart.getByRole("button", { name: "Link group: Blue" })).toBeTruthy();

    const news = within(panelOf("w-news"));
    fireEvent.click(news.getByRole("button", { name: "Link group: none" }));
    fireEvent.click(news.getByRole("menuitemradio", { name: "Blue" }));
    // The news widget joins the chart's group, and shows its symbol.
    expect(widget("w-news").link).toBe("blue");
    expect(news.getByText("AAPL")).toBeTruthy();
  });

  it("turns on and off what a chart's group shares, the Bar Interval as this chart's; a non-chart has none", () => {
    render(<Workspace />);
    const chart = within(panelOf("w-chart"));
    fireEvent.click(chart.getByRole("button", { name: /Link group/ }));
    const item = (name: string) => chart.getByRole("menuitemcheckbox", { name: new RegExp(name) });
    expect(item("Crosshair").getAttribute("aria-checked")).toBe("true");
    expect(item("Bar Interval").getAttribute("aria-checked")).toBe("false");

    fireEvent.click(item("Bar Interval"));
    fireEvent.click(item("Time scroll"));
    fireEvent.click(item("Crosshair"));
    expect(useTerminal.getState().linkGroups.amber).toEqual({ interval: "4h", sync: { interval: true, crosshair: false, time: true } });

    const news = within(panelOf("w-news"));
    fireEvent.click(news.getByRole("button", { name: /Link group/ }));
    fireEvent.click(news.getByRole("menuitemradio", { name: "Green" }));
    expect(news.queryByRole("menuitemcheckbox")).toBeNull();
  });

  it("closes on Escape without restoring a maximized widget", () => {
    useTerminal.setState({ maximizedWidget: "w-chart" });
    render(<Workspace />);
    fireEvent.click(screen.getByRole("button", { name: /Link group/ }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(useTerminal.getState().maximizedWidget).toBe("w-chart");
  });
});

describe("the tiling presets", () => {
  it("tile 2, 4 or 6 charts over the Workspace, making the charts it lacks", () => {
    render(<Sidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Tile 4 charts" }));
    const charts = useTerminal.getState().widgets.filter((w) => w.type === "chart");
    expect(charts).toHaveLength(4);
    const tiles = useTerminal.getState().layout.filter((l) => charts.some((c) => c.id === l.i));
    expect(tiles.map(({ x, w }) => [x, w])).toEqual([
      [0, 6],
      [6, 6],
      [0, 6],
      [6, 6],
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Tile 6 charts" }));
    expect(useTerminal.getState().widgets.filter((w) => w.type === "chart")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Tile 2 charts" }));
    // The charts beyond two stay, under the two tiles.
    expect(useTerminal.getState().widgets.filter((w) => w.type === "chart")).toHaveLength(6);
  });
});
