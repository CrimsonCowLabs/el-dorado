// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { OpenOrder } from "../../lib/openOrders";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import { BrokerLinesLayer } from "./chartBrokerLinesLayer";
import ChartWidget from "./ChartWidget";

// #216: dragging an order line to a new price. The drag only moves the line; letting go opens the
// Open Orders widget's own replace view over the chart, previewed at once, and the replacement is
// sent only from its SEND REPLACEMENT, through the Open Orders widget's replace route. The chart
// is a fake whose price series maps price p to y = 400 - 2p (happy-dom puts its box at 0,0, so a
// pointer's clientY is its height on the pane) and keeps its primitives; the server is a fake
// answering as the paper broker's Linked Portfolio would, so no Broker is called; every request
// is recorded.

const fake = vi.hoisted(() => {
  const state = { series: [] as Array<{ primitives: unknown[] }> };
  const series = () => {
    const s = { primitives: [] as unknown[] };
    state.series.push(s);
    return {
      _fake: s,
      setData: vi.fn(),
      update: vi.fn(),
      applyOptions: vi.fn(),
      priceScale: () => ({ applyOptions: vi.fn() }),
      attachPrimitive: (p: { attached?: (param: unknown) => void }) => {
        s.primitives.push(p);
        p.attached?.({ requestUpdate: () => {}, series: null, chart: null });
      },
      detachPrimitive: (p: { detached?: () => void }) => {
        s.primitives = s.primitives.filter((q) => q !== p);
        p.detached?.();
      },
      priceToCoordinate: (p: number) => 400 - 2 * p,
      coordinateToPrice: (y: number) => (400 - y) / 2,
      priceFormatter: () => ({ format: (p: number) => p.toFixed(2) }),
      createPriceLine: () => ({ applyOptions: vi.fn() }),
      removePriceLine: vi.fn(),
    };
  };
  const chart = {
    addSeries: vi.fn(() => series()),
    addCustomSeries: vi.fn(() => series()),
    removeSeries: vi.fn(),
    timeScale: () => ({
      getVisibleLogicalRange: () => ({ from: 0, to: 49 }),
      setVisibleLogicalRange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
      logicalToCoordinate: (l: number) => 10 + 20 * l,
      coordinateToLogical: (x: number) => (x - 10) / 20,
      width: () => 1000,
    }),
    subscribeCrosshairMove: vi.fn(),
    subscribeClick: vi.fn(),
    applyOptions: vi.fn(),
    panes: () => [{ getHeight: () => 400, setStretchFactor: vi.fn(), getStretchFactor: () => 1 }],
    remove: vi.fn(),
  };
  return { chart, state };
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

const WARNING = "this order needs $9500.00 of buying power, more than the account's $5000.00";
const link = (environment = "sandbox") => ({
  brokerId: "paper-broker",
  accountId: "PAPER-MARGIN",
  accountName: "Paper margin",
  environment,
  linkedAt: "x",
  fillsFrom: null,
  fillsThrough: null,
  brokerAvailable: true,
});
const PAPER = { id: "paper-broker", name: "Paper broker", enabled: true, limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit", "stop", "stop_limit"], timeInForce: ["day", "gtc"] } };

const order = (id: string, over: Partial<OpenOrder> = {}): OpenOrder => ({
  id,
  clientOrderId: `c-${id}`,
  status: "open",
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }],
  type: "limit",
  timeInForce: "gtc",
  limitPrice: 100,
  stopPrice: null,
  submittedAt: "",
  placedBy: null,
  ...over,
});

const server = {
  portfolios: [] as unknown[],
  brokers: [PAPER] as unknown[],
  tradingEnabled: "true",
  orders: [] as OpenOrder[],
  positions: [] as unknown[],
  warnings: [] as string[],
};
let sent: Array<{ method: string; url: string; body: unknown }>;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  sent.push({ method, url, body });
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [] }));
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [] }));
  if (url === "/api/indicators/lookback") return new Response(JSON.stringify({ bars: 0 }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: [], allHours: false }));
  if (url === "/api/portfolios") return new Response(JSON.stringify(server.portfolios));
  if (url === "/api/brokers") return new Response(JSON.stringify(server.brokers));
  if (url === "/api/settings")
    return new Response(JSON.stringify({ settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value: server.tradingEnabled }] }));
  if (url === "/api/portfolios/2/orders" && method === "GET") return new Response(JSON.stringify({ environment: "sandbox", orders: server.orders }));
  if (url === "/api/portfolios/2/positions") return new Response(JSON.stringify(server.positions));
  if (/^\/api\/portfolios\/2\/orders\/[^/]+\/replace\/preview$/.test(url))
    return new Response(
      JSON.stringify({ clientOrderId: "c-r", environment: "sandbox", preview: { buyingPowerEffect: -950, fees: 0, warnings: server.warnings }, expiresAt: "2999-01-01T00:00:00.000Z" })
    );
  if (/^\/api\/portfolios\/2\/orders\/[^/]+\/replace$/.test(url))
    return new Response(JSON.stringify({ environment: "sandbox", order: { id: "PAPER-2", clientOrderId: "c-r", status: "open" } }));
  if (url.startsWith("/api/portfolios/")) return new Response(JSON.stringify({ error: "not this one" }), { status: 404 });
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});

let client: QueryClient;
function Harness() {
  const widget = useTerminal((s) => s.widgets[0]);
  return <ChartWidget widget={widget} />;
}

async function show(symbol = "AAPL") {
  const widget: WidgetInstance = { id: "w-1", type: "chart", linked: true, state: { window: "5D", interval: "1h" } };
  useTerminal.setState({ widgets: [widget], activeSymbol: symbol, maximizedWidget: null });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
  await waitFor(() => expect(fake.chart.addSeries).toHaveBeenCalled());
  // The lines are drawn, and what says whether they may be dragged is read.
  await waitFor(() => expect(linesLayer()?.lines().length ?? 0).toBeGreaterThan(0));
  await waitFor(() => expect(sent.some((s) => s.url === "/api/settings") && sent.some((s) => s.url === "/api/brokers")).toBe(true));
}

const canvas = () => document.querySelector(".chart-canvas") as HTMLElement;
const linesLayer = () =>
  fake.state.series.flatMap((s) => s.primitives).find((p): p is BrokerLinesLayer => p instanceof BrokerLinesLayer);
const lineAt = (key: string) => linesLayer()?.lines().find((l) => l.key === key);
const y = (price: number) => 400 - 2 * price;
/** A press on the pane at `price`, by mouse unless said. */
const press = (price: number, pointerType = "mouse") => fireEvent.pointerDown(canvas(), { clientX: 300, clientY: y(price), button: 0, pointerType });
const moveTo = (price: number, pointerType = "mouse") => act(() => void fireEvent.pointerMove(window, { clientX: 300, clientY: y(price), pointerType }));
const letGo = (price: number, pointerType = "mouse") => act(() => void fireEvent.pointerUp(window, { clientX: 300, clientY: y(price), pointerType }));
/** Every request to an order route that isn't a read: a preview or a send. */
const orderPosts = () => sent.filter((s) => s.method !== "GET" && /\/orders/.test(s.url));
/** Every request that would change an order: a replacement, a cancel or a new order. */
const sends = () => orderPosts().filter((s) => !s.url.endsWith("/preview"));
const dialog = () => screen.getByRole("dialog", { name: "Replace order o1" });
const sendButton = () => within(dialog()).getByTestId("send-replacement") as HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  sent = [];
  fake.state.series.length = 0;
  server.portfolios = [{ id: 2, name: "Paper margin", link: link() }];
  server.brokers = [PAPER];
  server.tradingEnabled = "true";
  server.orders = [order("o1")];
  server.positions = [{ symbol: "AAPL", instrumentType: "EQUITY", quantity: 50, avgCost: 110, multiplier: 1 }];
  server.warnings = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ChartWidget dragging an order line (#216)", () => {
  it("moves the line live while dragged and sends nothing, then previews the replacement at the new price on letting go", async () => {
    await show();
    expect(lineAt("order:2:o1")?.price).toBe(100);
    press(100);
    moveTo(97);
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(97));
    expect(lineAt("order:2:o1")?.title).toBe("BUY 10 LMT · Paper margin · from 100.00");
    moveTo(95);
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(95));
    expect(orderPosts()).toEqual([]);

    letGo(95);
    await within(await screen.findByRole("dialog", { name: "Replace order o1" })).findByTestId("replace-preview");
    // Only the preview of the replacement: the order as it is, at the new limit.
    const replacement = { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }], type: "limit", timeInForce: "gtc", limitPrice: 95, stopPrice: null, priceEffect: null };
    expect(orderPosts()).toEqual([{ method: "POST", url: "/api/portfolios/2/orders/o1/replace/preview", body: { order: replacement } }]);
    expect(sends()).toEqual([]);
    expect((within(dialog()).getByPlaceholderText("Limit price") as HTMLInputElement).value).toBe("95");
    expect(within(dialog()).getByTestId("order-environment").textContent).toBe("SANDBOX · paper trading");
    // The line stays where it was let go while the replacement waits.
    expect(lineAt("order:2:o1")?.price).toBe(95);

    // Only SEND REPLACEMENT sends it, through the Open Orders widget's replace route.
    fireEvent.click(sendButton());
    await screen.findByTestId("order-answer");
    expect(sends()).toEqual([
      { method: "POST", url: "/api/portfolios/2/orders/o1/replace", body: { clientOrderId: "c-r", order: replacement } },
    ]);
  });

  it("sends a replacement whose preview has warnings only once they're ticked as read", async () => {
    server.warnings = [WARNING];
    await show();
    press(100);
    moveTo(95);
    letGo(95);
    await within(await screen.findByRole("dialog", { name: "Replace order o1" })).findByTestId("replace-preview");
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(sendButton());
    expect(sends()).toEqual([]);
    fireEvent.click(within(dialog()).getByTestId("acknowledge-warnings"));
    fireEvent.click(sendButton());
    await screen.findByTestId("order-answer");
    expect(sends()).toHaveLength(1);
    expect(sends()[0].body).toMatchObject({ clientOrderId: "c-r", acknowledgedWarnings: [WARNING] });
  });

  it("puts the line back, sending nothing, when the replace view is closed", async () => {
    await show();
    press(100);
    moveTo(95);
    letGo(95);
    await within(await screen.findByRole("dialog", { name: "Replace order o1" })).findByTestId("replace-preview");
    fireEvent.click(within(dialog()).getByRole("button", { name: "CLOSE" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(100));

    // Escape closes it too.
    press(100);
    moveTo(90);
    letGo(90);
    await screen.findByRole("dialog", { name: "Replace order o1" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(100));
    expect(sends()).toEqual([]);
  });

  it("gives the drag up on Escape: the line goes back and nothing opens or is sent", async () => {
    await show();
    press(100);
    moveTo(95);
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(95));
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(100));
    letGo(95);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(orderPosts()).toEqual([]);
  });

  it("doesn't move a line for a click on it", async () => {
    await show();
    press(100);
    moveTo(99.5); // 1 px
    letGo(99.5);
    expect(lineAt("order:2:o1")?.price).toBe(100);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(orderPosts()).toEqual([]);
  });

  it("keeps the chart from panning under the drag: its mouse and touch events don't reach the chart", async () => {
    await show();
    const inner = document.createElement("div");
    canvas().appendChild(inner);
    const heard = vi.fn();
    for (const type of ["mousedown", "mousemove", "touchstart"]) inner.addEventListener(type, heard);
    fireEvent.pointerDown(inner, { clientX: 300, clientY: y(100), button: 0, pointerType: "mouse" });
    fireEvent.mouseDown(inner);
    fireEvent.mouseMove(inner);
    fireEvent.touchStart(inner);
    expect(heard).not.toHaveBeenCalled();
    letGo(100);
    // Off a line, the chart hears the press as before.
    fireEvent.pointerDown(inner, { clientX: 300, clientY: y(80), button: 0, pointerType: "mouse" });
    fireEvent.mouseDown(inner);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("never drags a position line", async () => {
    await show();
    expect(lineAt("position:2:AAPL")?.price).toBe(110);
    press(110);
    moveTo(105);
    letGo(105);
    expect(lineAt("position:2:AAPL")?.price).toBe(110);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(orderPosts()).toEqual([]);
  });

  it("drags by touch, grabbed from a little further off", async () => {
    await show();
    press(96, "touch"); // 8 px from the line
    moveTo(92, "touch");
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(92));
    letGo(92, "touch");
    await screen.findByRole("dialog", { name: "Replace order o1" });
  });

  it("moves a stop-limit's stop, and its limit by as much", async () => {
    server.orders = [order("o1", { type: "stop_limit", stopPrice: 120, limitPrice: 120.5, legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }] })];
    await show();
    press(120);
    moveTo(117.25);
    letGo(117.25);
    await within(await screen.findByRole("dialog", { name: "Replace order o1" })).findByTestId("replace-preview");
    expect(orderPosts()[0].body).toMatchObject({ order: { type: "stop_limit", stopPrice: 117.25, limitPrice: 117.75 } });
  });

  it("cancels the drag and says so when the order fills during it", async () => {
    await show();
    press(100);
    moveTo(95);
    await waitFor(() => expect(lineAt("order:2:o1")?.price).toBe(95));
    // It filled: the next read of the orders (every 5 s) no longer lists it.
    server.orders = [];
    await act(() => client.refetchQueries({ queryKey: ["open-orders", 2] }));
    expect((await screen.findByRole("status")).textContent).toContain("BUY 10 LMT is no longer working: it filled or was cancelled, so the drag was given up and nothing was sent.");
    await waitFor(() => expect(lineAt("order:2:o1")).toBeUndefined());
    letGo(95);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(orderPosts()).toEqual([]);
  });

  it("can't send a replacement for an order that filled or was cancelled while its replace view is open", async () => {
    await show();
    press(100);
    moveTo(95);
    letGo(95);
    await within(await screen.findByRole("dialog", { name: "Replace order o1" })).findByTestId("replace-preview");
    server.orders = [];
    await act(() => client.refetchQueries({ queryKey: ["open-orders", 2] }));
    expect((await within(dialog()).findByTestId("replace-gone")).textContent).toBe("This order is no longer working: it filled or was cancelled, so it can't be replaced.");
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(sendButton());
    expect(sends()).toEqual([]);
  });

  it("refuses the drag, saying why, at a Broker that can't replace an order", async () => {
    server.brokers = [{ ...PAPER, limits: { ...PAPER.limits, replace: false } }];
    await show();
    press(100);
    moveTo(95);
    expect((await screen.findByRole("status")).textContent).toContain("This Broker can't replace an order: cancel it, then place a new one.");
    letGo(95);
    expect(lineAt("order:2:o1")?.price).toBe(100);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(orderPosts()).toEqual([]);
  });

  it("refuses the drag while the Trading Switch is off", async () => {
    server.tradingEnabled = "false";
    await show();
    press(100);
    moveTo(95);
    expect((await screen.findByRole("status")).textContent).toContain("The Trading Switch is off");
    letGo(95);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(orderPosts()).toEqual([]);
  });

  it("says (REAL MONEY) on the send of a production order", async () => {
    server.portfolios = [{ id: 2, name: "Paper margin", link: link("production") }];
    await show();
    press(100);
    moveTo(95);
    letGo(95);
    await within(await screen.findByRole("dialog", { name: "Replace order o1" })).findByTestId("replace-preview");
    expect(sendButton().textContent).toBe("SEND REPLACEMENT (REAL MONEY)");
    expect(within(dialog()).getByTestId("order-environment").textContent).toBe("PRODUCTION · real money");
  });
});
