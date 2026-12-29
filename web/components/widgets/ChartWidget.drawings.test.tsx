// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import { useDrawingsStore } from "../../lib/drawingsStore";
import { LINE_TOOLS, TOOLS, type Drawing, type DrawingTool } from "../../lib/drawings";
import ChartWidget from "./ChartWidget";

// #160: Drawings on the chart widget, driven with pointer events and keys in happy-dom. The chart
// is a fake with fixed scales: bar i's centre is at x = 10 + 20i and price p at y = 400 - 2p, in a
// price pane 1000 by 400. happy-dom puts the chart's box at 0,0, so a pointer's clientX and
// clientY are its place on the pane. The server is a fake that keeps the Drawings it is sent.

const fake = vi.hoisted(() => {
  const primitives: unknown[] = [];
  const series = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    attachPrimitive: (p: unknown) => primitives.push(p),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (p: number) => 400 - 2 * p,
    coordinateToPrice: (y: number) => (400 - y) / 2,
  });
  const chart = {
    addSeries: vi.fn(() => series()),
    removeSeries: vi.fn(),
    timeScale: () => ({
      getVisibleLogicalRange: () => ({ from: 0, to: 49 }),
      setVisibleLogicalRange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(),
      logicalToCoordinate: (l: number) => 10 + 20 * l,
      width: () => 1000,
    }),
    subscribeCrosshairMove: vi.fn(),
    applyOptions: vi.fn(),
    panes: () => [{ getHeight: () => 400, setStretchFactor: vi.fn(), getStretchFactor: () => 1 }],
    remove: vi.fn(),
  };
  return { chart, primitives };
});

vi.mock("lightweight-charts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lightweight-charts")>()),
  createChart: () => fake.chart,
}));

vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }),
}));

const HOUR = 3_600;
const START = 1_765_375_200;
/** Bar i: open 100, high 110, low 90, close 105, an hour apart. */
const bars = Array.from({ length: 50 }, (_, i) => ({ time: START + i * HOUR, open: 100, high: 110, low: 90, close: 105, volume: 1 }));
const timeOf = (i: number) => START + i * HOUR;
const xOf = (i: number) => 10 + 20 * i;
const yOf = (price: number) => 400 - 2 * price;

let server: Map<string, Drawing>;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) {
    const u = new URL(url, "http://x");
    if (method === "GET") {
      const symbol = u.searchParams.get("symbol");
      return new Response(JSON.stringify({ drawings: [...server.values()].filter((d) => d.symbol === symbol) }));
    }
    const id = decodeURIComponent(u.pathname.split("/").at(-1)!);
    if (method === "PUT") {
      server.set(id, JSON.parse(String(init?.body)).drawing);
      return new Response(String(init?.body));
    }
    server.delete(id);
    return new Response(null, { status: 204 });
  }
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});

function Harness({ count }: { count: number }) {
  const widgets = useTerminal((s) => s.widgets);
  return (
    <>
      {widgets.slice(0, count).map((w) => (
        <div key={w.id} data-testid={w.id}>
          <ChartWidget widget={w} />
        </div>
      ))}
    </>
  );
}

async function show(count = 1) {
  const widgets: WidgetInstance[] = [
    { id: "w-1", type: "chart", linked: true, state: { window: "5D", interval: "1h" } },
    { id: "w-2", type: "chart", linked: true, state: { window: "1M", interval: "1D" } },
  ];
  useTerminal.setState({ widgets, activeSymbol: "AAPL", maximizedWidget: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <Harness count={count} />
    </QueryClientProvider>
  );
  await waitFor(() => expect(fake.primitives.length).toBeGreaterThanOrEqual(count));
  await waitFor(() => expect(useDrawingsStore.getState().bySymbol.AAPL?.loaded).toBe(true));
  return view;
}

const chartOf = (id = "w-1") => within(screen.getByTestId(id));
const canvasOf = (id = "w-1") => screen.getByTestId(id).querySelector(".chart-canvas") as HTMLElement;
const widgetOf = (id = "w-1") => screen.getByTestId(id).querySelector(".chart-widget") as HTMLElement;
const drawings = () => useDrawingsStore.getState().bySymbol.AAPL?.drawings ?? [];
const saved = () => waitFor(() => expect(Object.keys(useDrawingsStore.getState().pending)).toEqual([]));

type At = { x: number; y: number };
const at = (bar: number, price: number): At => ({ x: xOf(bar), y: yOf(price) });
function press(target: HTMLElement, p: At, pointerType = "mouse") {
  fireEvent.pointerDown(target, { clientX: p.x, clientY: p.y, button: 0, buttons: 1, pointerType });
}
function release(p: At, pointerType = "mouse") {
  fireEvent.pointerUp(window, { clientX: p.x, clientY: p.y, button: 0, pointerType });
}
function click(p: At, id = "w-1", pointerType = "mouse") {
  press(canvasOf(id), p, pointerType);
  release(p, pointerType);
}
function drag(from: At, to: At, id = "w-1", pointerType = "mouse") {
  press(canvasOf(id), from, pointerType);
  fireEvent.pointerMove(window, { clientX: (from.x + to.x) / 2, clientY: (from.y + to.y) / 2, buttons: 1, pointerType });
  fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y, buttons: 1, pointerType });
  release(to, pointerType);
}
const key = (k: string, code: string, mods: Partial<KeyboardEventInit> = {}, id = "w-1") =>
  fireEvent.keyDown(widgetOf(id), { key: k, code, ...mods });

/** Places one of each tool's points: two clicks for a two-point tool, one for the rest. */
function place(tool: DrawingTool, points: At[], id = "w-1") {
  fireEvent.click(chartOf(id).getByRole("button", { name: TOOLS[tool].label }));
  for (const p of points.slice(0, TOOLS[tool].points)) click(p, id);
}

beforeEach(() => {
  server = new Map();
  fake.primitives.length = 0;
  vi.stubGlobal("fetch", fetchMock);
  useDrawingsStore.setState({ bySymbol: {}, pending: {}, saveError: null });
});
afterEach(() => {
  cleanup();
  // Nothing left to save reaches past the fake server.
  useDrawingsStore.setState({ pending: {} });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("the Drawings toolbar", () => {
  it("has the six line tools, the magnet and the Drawings list down the chart's left", async () => {
    await show();
    const toolbar = chartOf().getByRole("toolbar", { name: "Drawings" });
    for (const label of ["Trend line", "Ray", "Extended line", "Horizontal line", "Horizontal ray", "Vertical line", "Magnet", "Drawings list"]) {
      expect(within(toolbar).getByRole("button", { name: label })).toBeTruthy();
    }
    expect(within(toolbar).getByRole("button", { name: "Trend line" }).title).toBe("Trend line (Alt+T)");
  });
});

describe("placing each line tool", () => {
  it.each(LINE_TOOLS)("places a %s at the clicked times and prices, and saves it", async (tool) => {
    await show();
    place(tool, [at(10, 100), at(20, 120)]);

    expect(drawings()).toHaveLength(1);
    const [d] = drawings();
    const expected = [{ time: timeOf(10), price: 100 }, { time: timeOf(20), price: 120 }].slice(0, TOOLS[tool].points);
    expect(d).toMatchObject({ symbol: "AAPL", tool, points: expected, locked: false, hidden: false });
    // The tool is put down once its Drawing is placed, and the new Drawing is selected.
    expect(chartOf().getByRole("button", { name: TOOLS[tool].label, pressed: false })).toBeTruthy();
    expect(chartOf().getByRole("toolbar", { name: `${TOOLS[tool].label} menu` })).toBeTruthy();
    await saved();
    expect(server.get(d.id)).toEqual(d);
  });

  it("places a two-point Drawing with one drag as well", async () => {
    await show();
    fireEvent.click(chartOf().getByRole("button", { name: "Trend line" }));
    drag(at(5, 95), at(15, 115));
    expect(drawings()[0].points).toEqual([
      { time: timeOf(5), price: 95 },
      { time: timeOf(15), price: 115 },
    ]);
  });

  it("places with taps on a tablet, as with clicks", async () => {
    await show();
    fireEvent.click(chartOf().getByRole("button", { name: "Trend line" }));
    click(at(3, 100), "w-1", "touch");
    click(at(8, 104), "w-1", "touch");
    expect(drawings()[0].points).toEqual([
      { time: timeOf(3), price: 100 },
      { time: timeOf(8), price: 104 },
    ]);
  });

  it("snaps to the nearest bar's open, high, low or close with the magnet on", async () => {
    await show();
    fireEvent.click(chartOf().getByRole("button", { name: "Magnet" }));
    place("hline", [{ x: xOf(12) + 6, y: yOf(108.5) }]);
    expect(drawings()[0].points).toEqual([{ time: timeOf(12), price: 110 }]);
  });
});

describe("a placed Drawing", () => {
  it("moves whole when dragged by its body, and saves where it ends", async () => {
    await show();
    place("hline", [at(10, 100)]);
    const id = drawings()[0].id;
    drag(at(30, 100), at(30, 120));
    expect(drawings()[0].points[0].price).toBeCloseTo(120);
    await saved();
    expect(server.get(id)!.points[0].price).toBeCloseTo(120);
  });

  it("moves one point when dragged by its handle, with a finger too", async () => {
    await show();
    place("trend", [at(10, 100), at(20, 120)]);
    drag(at(20, 120), at(25, 130), "w-1", "touch");
    expect(drawings()[0].points).toEqual([
      { time: timeOf(10), price: 100 },
      { time: timeOf(25), price: 130 },
    ]);
  });

  it("is restyled, locked and hidden from its menu, and stays put while locked", async () => {
    await show();
    place("trend", [at(10, 100), at(20, 120)]);
    const menu = within(chartOf().getByRole("toolbar", { name: "Trend line menu" }));
    fireEvent.click(menu.getByRole("button", { name: "Colour #f0706a" }));
    fireEvent.change(menu.getByLabelText("Line width"), { target: { value: "3" } });
    fireEvent.change(menu.getByLabelText("Line style"), { target: { value: "dashed" } });
    expect(drawings()[0].style).toEqual({ color: "#f0706a", width: 3, dash: "dashed" });

    fireEvent.click(menu.getByRole("button", { name: "Lock" }));
    expect(drawings()[0].locked).toBe(true);
    drag(at(15, 110), at(15, 140));
    expect(drawings()[0].points[0].price).toBe(100);

    fireEvent.click(menu.getByRole("button", { name: "Hide" }));
    expect(drawings()[0].hidden).toBe(true);
    await saved();
    expect([...server.values()][0]).toMatchObject({ style: { color: "#f0706a", width: 3, dash: "dashed" }, locked: true, hidden: true });
  });

  it("is shown again from the Drawings list, which lists every Drawing on the symbol", async () => {
    await show();
    place("hline", [at(10, 100)]);
    place("vline", [at(12, 100)]);
    fireEvent.click(chartOf().getByRole("button", { name: "Hide" }));
    fireEvent.click(chartOf().getByRole("button", { name: "Drawings list" }));
    const list = within(chartOf().getByRole("dialog", { name: "Drawings on this symbol" }));
    expect(list.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(list.getByRole("button", { name: "Show Vertical line" }));
    expect(drawings().every((d) => !d.hidden)).toBe(true);
    fireEvent.click(list.getByRole("button", { name: "Delete Horizontal line" }));
    expect(drawings().map((d) => d.tool)).toEqual(["vline"]);
  });

  it("is deleted with the Delete key or its menu", async () => {
    await show();
    place("hline", [at(10, 100)]);
    key("Delete", "Delete");
    expect(drawings()).toEqual([]);
    place("hray", [at(10, 100)]);
    fireEvent.click(chartOf().getByRole("button", { name: "Delete" }));
    expect(drawings()).toEqual([]);
    await saved();
    expect(server.size).toBe(0);
  });

  it("is selected by a click and let go by a click elsewhere or Escape", async () => {
    await show();
    place("hline", [at(10, 100)]);
    click(at(30, 150));
    expect(chartOf().queryByRole("toolbar", { name: "Horizontal line menu" })).toBeNull();
    click(at(30, 100));
    expect(chartOf().getByRole("toolbar", { name: "Horizontal line menu" })).toBeTruthy();
    key("Escape", "Escape");
    expect(chartOf().queryByRole("toolbar", { name: "Horizontal line menu" })).toBeNull();
  });
});

describe("the keyboard", () => {
  it("starts a trend line with Alt+T and places a horizontal line at the last close with Alt+H", async () => {
    await show();
    key("†", "KeyT", { altKey: true });
    expect(chartOf().getByRole("button", { name: "Trend line", pressed: true })).toBeTruthy();
    key("Escape", "Escape");
    expect(chartOf().getByRole("button", { name: "Trend line", pressed: false })).toBeTruthy();

    key("˙", "KeyH", { altKey: true });
    expect(drawings()).toMatchObject([{ tool: "hline", points: [{ time: timeOf(49), price: 105 }] }]);
  });

  it("places Alt+H's horizontal line at the pointer's price when it is over the chart", async () => {
    await show();
    fireEvent.pointerMove(canvasOf(), { clientX: xOf(4), clientY: yOf(97), pointerType: "mouse" });
    key("˙", "KeyH", { altKey: true });
    expect(drawings()[0].points[0].price).toBeCloseTo(97);
  });

  it("undoes and redoes placing, moving, restyling and deleting with Ctrl+Z and Ctrl+Shift+Z", async () => {
    await show();
    place("hline", [at(10, 100)]);
    drag(at(30, 100), at(30, 110));
    fireEvent.click(chartOf().getByRole("button", { name: "Colour #00c853" }));
    key("Delete", "Delete");
    expect(drawings()).toEqual([]);

    key("z", "KeyZ", { ctrlKey: true });
    expect(drawings()[0]).toMatchObject({ style: { color: "#00c853" } });
    key("z", "KeyZ", { ctrlKey: true });
    expect(drawings()[0].style.color).not.toBe("#00c853");
    expect(drawings()[0].points[0].price).toBeCloseTo(110);
    key("z", "KeyZ", { ctrlKey: true });
    expect(drawings()[0].points[0].price).toBeCloseTo(100);
    key("z", "KeyZ", { ctrlKey: true });
    expect(drawings()).toEqual([]);

    key("Z", "KeyZ", { ctrlKey: true, shiftKey: true });
    key("Z", "KeyZ", { ctrlKey: true, shiftKey: true });
    expect(drawings()[0].points[0].price).toBeCloseTo(110);
    await saved();
    expect([...server.values()]).toEqual(drawings());
  });
});

describe("Drawings per User and symbol", () => {
  it("come back from the server, as after a reload or on another device", async () => {
    const d: Drawing = {
      id: "d-from-elsewhere",
      symbol: "AAPL",
      tool: "trend",
      points: [{ time: timeOf(2), price: 100 }, { time: timeOf(9), price: 108 }],
      style: { color: "#ffb020", width: 2, dash: "solid" },
      locked: false,
      hidden: false,
    };
    server.set(d.id, d);
    server.set("d-msft", { ...d, id: "d-msft", symbol: "MSFT" });
    await show();
    expect(drawings()).toEqual([d]);
    fireEvent.click(chartOf().getByRole("button", { name: "Drawings list" }));
    expect(within(chartOf().getByRole("dialog")).getAllByRole("listitem")).toHaveLength(1);
  });

  it("show on two chart widgets of the symbol, and an edit in one shows in the other", async () => {
    await show(2);
    place("hline", [at(10, 100)], "w-1");
    fireEvent.click(chartOf("w-2").getByRole("button", { name: "Drawings list" }));
    const list = () => within(chartOf("w-2").getByRole("dialog"));
    expect(list().getByText(/Horizontal line 100\.00/)).toBeTruthy();

    drag(at(30, 100), at(30, 125), "w-1");
    expect(list().getByText(/Horizontal line 125\.00/)).toBeTruthy();
  });
});
