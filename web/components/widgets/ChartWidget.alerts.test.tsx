// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import type { PriceAlert } from "../../lib/priceAlerts";
import ChartWidget from "./ChartWidget";

// #165: Price Alerts on the chart widget, in happy-dom. The chart is a fake whose price series
// maps price p to y = 400 - 2p, and whose price lines are recorded. happy-dom puts the chart's
// box at 0,0, so a pointer's clientY is its height on the pane. The server is a fake that keeps
// the alerts it is sent.

const fake = vi.hoisted(() => {
  const lines: Array<{ price: number; removed: boolean }> = [];
  const series = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (p: number) => 400 - 2 * p,
    coordinateToPrice: (y: number) => (400 - y) / 2,
    createPriceLine: (options: { price: number }) => {
      const line = { price: options.price, removed: false };
      lines.push(line);
      return line;
    },
    removePriceLine: (line: { removed: boolean }) => {
      line.removed = true;
    },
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
  return { chart, lines };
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
/** 50 hourly bars, each closing at 105. */
const bars = Array.from({ length: 50 }, (_, i) => ({ time: START + i * HOUR, open: 100, high: 110, low: 90, close: 105, volume: 1 }));

let alerts: PriceAlert[];
let sent: Array<{ method: string; url: string; body: unknown }>;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [] }));
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url.startsWith("/api/alerts")) {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, url, body });
    if (method === "GET") return new Response(JSON.stringify({ alerts: alerts.filter((a) => a.symbol === "AAPL"), allHours: false }));
    const now = "2026-12-29T15:00:00.000Z";
    if (method === "POST") {
      const made = { ...body.alert, id: `a-${alerts.length + 1}`, createdAt: now, updatedAt: now, triggeredAt: null, lastFiredAt: null, allHours: false };
      alerts.push(made);
      return new Response(JSON.stringify({ alert: made }), { status: 201 });
    }
    const id = decodeURIComponent(url.split("/").at(-1)!);
    if (method === "PUT") {
      alerts = alerts.map((a) => (a.id === id ? { ...a, ...body.alert } : a));
      return new Response(JSON.stringify({ alert: alerts.find((a) => a.id === id) }));
    }
    alerts = alerts.filter((a) => a.id !== id);
    return new Response(null, { status: 204 });
  }
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});

const alertAt = (price: number, over: Partial<PriceAlert> = {}): PriceAlert => ({
  id: `a-${price}`,
  symbol: "AAPL",
  condition: "crossing",
  price,
  firing: "once",
  interval: "1h",
  sessions: ["core"],
  note: "",
  status: "active",
  createdAt: "2026-12-29T15:00:00.000Z",
  updatedAt: "2026-12-29T15:00:00.000Z",
  triggeredAt: null,
  lastFiredAt: null,
  allHours: false,
  ...over,
});

function Harness() {
  const widget = useTerminal((s) => s.widgets[0]);
  return <ChartWidget widget={widget} />;
}

async function show() {
  const widget: WidgetInstance = { id: "w-1", type: "chart", linked: true, state: { window: "5D", interval: "1h" } };
  useTerminal.setState({ widgets: [widget], activeSymbol: "AAPL", maximizedWidget: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
  await waitFor(() => expect(fake.chart.addSeries).toHaveBeenCalled());
  await waitFor(() => expect(sent.some((s) => s.method === "GET")).toBe(true));
  return view;
}

const canvas = () => document.querySelector(".chart-canvas") as HTMLElement;
const chartWidget = () => document.querySelector(".chart-widget") as HTMLElement;
const shownLines = () => fake.lines.filter((l) => !l.removed).map((l) => l.price);
const posts = () => sent.filter((s) => s.method === "POST").map((s) => (s.body as { alert: unknown }).alert);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  alerts = [];
  sent = [];
  fake.lines.length = 0;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ChartWidget Price Alerts (#165)", () => {
  it("draws each active alert as a line at its price, and no paused or triggered one", async () => {
    alerts = [alertAt(120), alertAt(130, { status: "paused" }), alertAt(90, { status: "triggered" })];
    await show();
    await waitFor(() => expect(shownLines()).toEqual([120]));
    expect(screen.getByRole("button", { name: "Alert 1" })).toBeTruthy();
  });

  it("makes an alert from the Alert button at the last close, at the chart's Bar Interval", async () => {
    await show();
    const interval = within(screen.getByRole("group", { name: "Bar Interval" })).getByRole("button", { pressed: true }).textContent;
    fireEvent.click(screen.getByRole("button", { name: /^Alert/ }));
    fireEvent.click(await screen.findByRole("button", { name: "+ New alert" }));
    const form = screen.getByRole("form", { name: "Create alert for AAPL" });
    expect((within(form).getByLabelText("Price") as HTMLInputElement).value).toBe("105");
    fireEvent.change(within(form).getByLabelText("Condition"), { target: { value: "crossing-up" } });
    fireEvent.click(within(form).getByRole("button", { name: "Create alert" }));
    await waitFor(() =>
      expect(posts()).toEqual([
        { symbol: "AAPL", condition: "crossing-up", price: 105, firing: "once", interval, sessions: ["core"], note: "", status: "active" },
      ])
    );
    // Listed and drawn once it's made.
    await waitFor(() => expect(shownLines()).toEqual([105]));
  });

  it("makes one with Alt+A at the pointer's price", async () => {
    await show();
    fireEvent.pointerMove(canvas(), { clientX: 100, clientY: 160 });
    fireEvent.keyDown(chartWidget(), { key: "a", code: "KeyA", altKey: true });
    const form = await screen.findByRole("form", { name: "Create alert for AAPL" });
    expect((within(form).getByLabelText("Price") as HTMLInputElement).value).toBe("120");
  });

  it("makes one with a right-click on a price, its once-per-bar Bar Interval and Market Sessions as picked", async () => {
    await show();
    fireEvent.contextMenu(canvas(), { clientX: 300, clientY: 200 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add alert on AAPL at 100.00" }));
    const form = await screen.findByRole("form", { name: "Create alert for AAPL" });
    fireEvent.change(within(form).getByLabelText("Fires"), { target: { value: "once-per-bar" } });
    fireEvent.change(within(form).getByLabelText("Bar Interval"), { target: { value: "5m" } });
    fireEvent.click(within(form).getByLabelText("Early 04:00–09:30"));
    fireEvent.click(within(form).getByRole("button", { name: "Create alert" }));
    await waitFor(() => expect(posts()).toEqual([expect.objectContaining({ price: 100, firing: "once-per-bar", interval: "5m", sessions: ["early", "core"] })]));
  });

  it("offers no alert for a right-click off the price pane", async () => {
    await show();
    fireEvent.contextMenu(canvas(), { clientX: 300, clientY: 450 });
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("won't make a stock alert that watches no Market Session", async () => {
    await show();
    fireEvent.keyDown(chartWidget(), { key: "a", code: "KeyA", altKey: true });
    const form = await screen.findByRole("form", { name: "Create alert for AAPL" });
    fireEvent.click(within(form).getByLabelText("Core 09:30–16:00"));
    expect((within(form).getByRole("button", { name: "Create alert" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(form).getByRole("alert").textContent).toMatch(/Market Session/);
  });

  it("pauses and deletes an alert from its list, taking its line away", async () => {
    alerts = [alertAt(120)];
    await show();
    await waitFor(() => expect(shownLines()).toEqual([120]));
    fireEvent.click(screen.getByRole("button", { name: "Alert 1" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Pause AAPL Crossing 120.00/ }));
    await waitFor(() => expect(shownLines()).toEqual([]));
    expect(sent.find((s) => s.method === "PUT")?.body).toEqual({ alert: expect.objectContaining({ status: "paused", price: 120 }) });
    fireEvent.click(await screen.findByRole("button", { name: /^Delete AAPL/ }));
    await waitFor(() => expect(sent.some((s) => s.method === "DELETE" && s.url === "/api/alerts/a-120")).toBe(true));
  });
});
