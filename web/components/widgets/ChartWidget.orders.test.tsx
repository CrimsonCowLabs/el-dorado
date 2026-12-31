// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import ChartWidget from "./ChartWidget";

// #215: placing an order from the chart. A right-click on a price offers a buy and a sell there;
// picking one opens the order ticket filled in with it, and the order is previewed and placed only
// from that ticket's PREVIEW and PLACE, through the order ticket's own routes. The chart is a fake
// whose price series maps price p to y = 400 - 2p (happy-dom puts its box at 0,0, so a pointer's
// clientY is its height on the pane); its bars close at 105. The server is a fake answering as the
// paper broker's Linked Portfolio would, so no Broker is called; every request is recorded.

const fake = vi.hoisted(() => {
  const series = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    applyOptions: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (p: number) => 400 - 2 * p,
    coordinateToPrice: (y: number) => (400 - y) / 2,
    createPriceLine: () => ({ applyOptions: vi.fn() }),
    removePriceLine: vi.fn(),
  });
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
  return { chart };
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

const WARNING = "this order needs $10500.00 of buying power, more than the account's $5000.00";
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

const server = {
  portfolios: [] as unknown[],
  brokers: [PAPER] as unknown[],
  tradingEnabled: "true",
  allHours: false,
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
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: [], allHours: server.allHours }));
  if (url === "/api/portfolios") return new Response(JSON.stringify(server.portfolios));
  if (url === "/api/brokers") return new Response(JSON.stringify(server.brokers));
  if (url === "/api/settings")
    return new Response(JSON.stringify({ settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value: server.tradingEnabled }] }));
  const orders = /^\/api\/portfolios\/(\d+)\/orders(\/preview)?$/.exec(url);
  if (orders && method === "GET") return new Response(JSON.stringify({ environment: "sandbox", orders: [] }));
  if (orders && orders[2])
    return new Response(
      JSON.stringify({ clientOrderId: "c-1", environment: "sandbox", preview: { buyingPowerEffect: -10_500, fees: 0, warnings: server.warnings }, expiresAt: "2999-01-01T00:00:00.000Z" })
    );
  if (orders) return new Response(JSON.stringify({ environment: "sandbox", order: { id: "PAPER-1", clientOrderId: "c-1", status: "open" } }), { status: 201 });
  if (/^\/api\/portfolios\/\d+\/positions$/.test(url)) return new Response("[]");
  if (url.startsWith("/api/portfolios/")) return new Response(JSON.stringify({ error: "not this one" }), { status: 404 });
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});

function Harness() {
  const widget = useTerminal((s) => s.widgets[0]);
  return <ChartWidget widget={widget} />;
}

async function show(symbol = "AAPL") {
  const widget: WidgetInstance = { id: "w-1", type: "chart", linked: true, state: { window: "5D", interval: "1h" } };
  useTerminal.setState({ widgets: [widget], activeSymbol: symbol, maximizedWidget: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
  await waitFor(() => expect(fake.chart.addSeries).toHaveBeenCalled());
  await waitFor(() => expect(sent.some((s) => s.url.startsWith("/api/alerts"))).toBe(true));
}

const canvas = () => document.querySelector(".chart-canvas") as HTMLElement;
/** A right-click at the price `price` on the pane. */
const rightClickAt = (price: number) => fireEvent.contextMenu(canvas(), { clientX: 300, clientY: 400 - 2 * price });
/** Every request to an order route that isn't a read: a preview or a send. */
const orderPosts = () => sent.filter((s) => s.method !== "GET" && /\/orders/.test(s.url));
const ticket = () => screen.getByRole("dialog", { name: "Order ticket for AAPL" });
const field = (placeholder: string) => within(ticket()).getByPlaceholderText(placeholder) as HTMLInputElement;
const previewButton = () => within(ticket()).getByRole("button", { name: "PREVIEW" }) as HTMLButtonElement;
const placeButton = () => within(ticket()).getByTestId("place-order") as HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  sent = [];
  server.portfolios = [
    { id: 1, name: "Main", link: null },
    { id: 2, name: "Paper margin", link: link() },
  ];
  server.brokers = [PAPER];
  server.tradingEnabled = "true";
  server.allHours = false;
  server.warnings = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ChartWidget orders from a right-click (#215)", () => {
  it("offers a buy limit and a sell stop below the last price, beside the alert", async () => {
    await show();
    rightClickAt(100);
    expect(await screen.findByRole("menuitem", { name: "Buy AAPL limit at 100.00…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Sell AAPL stop at 100.00…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Add alert on AAPL at 100.00" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Buy AAPL stop|Sell AAPL limit/ })).toBeNull();
  });

  it("offers a buy stop and a sell limit above it", async () => {
    await show();
    rightClickAt(120);
    expect(await screen.findByRole("menuitem", { name: "Buy AAPL stop at 120.00…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Sell AAPL limit at 120.00…" })).toBeTruthy();
  });

  it("opens the order ticket filled in with the order picked, sending nothing, with the quantity left to enter", async () => {
    await show();
    rightClickAt(100);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Buy AAPL limit at 100.00…" }));
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(field("Symbol").value).toBe("AAPL"));
    expect(field("Limit price").value).toBe("100");
    expect(field("Shares").value).toBe("");
    expect(within(ticket()).getByTestId("order-environment").textContent).toBe("SANDBOX · paper trading");
    expect(previewButton().disabled).toBe(true);
    expect(placeButton().disabled).toBe(true);
    expect(orderPosts()).toEqual([]);
  });

  it("previews only on PREVIEW and places only on PLACE, after the warnings are acknowledged", async () => {
    server.warnings = [WARNING];
    await show();
    rightClickAt(120);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Buy AAPL stop at 120.00…" }));
    await waitFor(() => expect(field("Stop price").value).toBe("120"));
    fireEvent.change(field("Shares"), { target: { value: "100" } });
    expect(orderPosts()).toEqual([]);

    fireEvent.click(previewButton());
    await within(ticket()).findByTestId("order-preview");
    const order = { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 100 }], type: "stop", timeInForce: "day", limitPrice: null, stopPrice: 120 };
    expect(orderPosts()).toEqual([{ method: "POST", url: "/api/portfolios/2/orders/preview", body: { order } }]);

    // The warnings stop it until they're ticked as read.
    expect(within(ticket()).getByText(`⚠ ${WARNING}`)).toBeTruthy();
    expect(placeButton().disabled).toBe(true);
    fireEvent.click(placeButton());
    expect(orderPosts()).toHaveLength(1);

    fireEvent.click(within(ticket()).getByTestId("acknowledge-warnings"));
    fireEvent.click(placeButton());
    await within(ticket()).findByTestId("order-placed");
    expect(orderPosts()[1]).toEqual({ method: "POST", url: "/api/portfolios/2/orders", body: { clientOrderId: "c-1", order, acknowledgedWarnings: [WARNING] } });
  });

  it("has the User pick among several Linked Portfolios before previewing", async () => {
    server.portfolios = [
      { id: 2, name: "Paper margin", link: link() },
      { id: 3, name: "Live", link: link("production") },
    ];
    await show();
    rightClickAt(100);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Sell AAPL stop at 100.00…" }));
    await waitFor(() => expect(within(ticket()).getByTestId("order-pick-portfolio")).toBeTruthy());
    fireEvent.change(field("Shares"), { target: { value: "5" } });
    expect(previewButton().disabled).toBe(true);
    expect(within(ticket()).queryByTestId("order-environment")).toBeNull();

    fireEvent.change(within(ticket()).getByLabelText("Portfolio"), { target: { value: "3" } });
    expect(within(ticket()).getByTestId("order-environment").textContent).toBe("PRODUCTION · real money");
    expect(placeButton().textContent).toBe("PLACE (REAL MONEY)");
    expect(previewButton().disabled).toBe(false);
    expect(orderPosts()).toEqual([]);
  });

  it("blocks the preview while the Trading Switch is off", async () => {
    server.tradingEnabled = "false";
    await show();
    rightClickAt(100);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Buy AAPL limit at 100.00…" }));
    await within(ticket()).findByTestId("trading-switch-off");
    fireEvent.change(field("Shares"), { target: { value: "5" } });
    expect(previewButton().disabled).toBe(true);
  });

  it("won't preview an order type the Broker doesn't take", async () => {
    server.brokers = [{ ...PAPER, limits: { ...PAPER.limits, orderTypes: ["market", "limit"] } }];
    await show();
    rightClickAt(120);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Buy AAPL stop at 120.00…" }));
    fireEvent.change(await within(await screen.findByRole("dialog", { name: "Order ticket for AAPL" })).findByPlaceholderText("Shares"), { target: { value: "5" } });
    await waitFor(() => expect(within(ticket()).getByText("This Broker takes no stop orders: pick another order type.")).toBeTruthy());
    expect(previewButton().disabled).toBe(true);
  });

  it("says to link an account when there is no Linked Portfolio", async () => {
    server.portfolios = [{ id: 1, name: "Main", link: null }];
    await show();
    rightClickAt(100);
    const item = (await screen.findByRole("menuitem", { name: "Orders: link an account" })) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(screen.queryByRole("menuitem", { name: /^Buy|^Sell/ })).toBeNull();
  });

  it("closes the ticket with Escape, or its ✕", async () => {
    await show();
    rightClickAt(100);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Buy AAPL limit at 100.00…" }));
    await waitFor(() => expect(field("Symbol").value).toBe("AAPL"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Order ticket for AAPL" })).toBeNull();
    rightClickAt(100);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Buy AAPL limit at 100.00…" }));
    fireEvent.click(within(ticket()).getByRole("button", { name: "Close the order ticket" }));
    expect(screen.queryByRole("dialog", { name: "Order ticket for AAPL" })).toBeNull();
    expect(orderPosts()).toEqual([]);
  });

  it.each([
    ["a Spread", "AAPL - MSFT"],
    ["an index", "^VIX"],
  ])("offers no order on %s", async (_, symbol) => {
    await show(symbol);
    rightClickAt(100);
    await screen.findByRole("menuitem", { name: /^Add alert/ });
    expect(screen.queryByRole("menuitem", { name: /^Buy|^Sell|^Orders/ })).toBeNull();
  });

  it("offers no order on crypto", async () => {
    server.allHours = true;
    await show("BTC-USD");
    rightClickAt(100);
    await screen.findByRole("menuitem", { name: /^Add alert/ });
    expect(screen.queryByRole("menuitem", { name: /^Buy|^Sell|^Orders/ })).toBeNull();
  });

  it("closes an open ticket when a Bar Replay starts, and it doesn't come back after", async () => {
    await show();
    rightClickAt(100);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Buy AAPL limit at 100.00…" }));
    await waitFor(() => expect(field("Symbol").value).toBe("AAPL"));
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    expect(screen.queryByRole("dialog", { name: "Order ticket for AAPL" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    expect(screen.queryByRole("dialog", { name: "Order ticket for AAPL" })).toBeNull();
  });

  it("offers no order while a Bar Replay's bar is being picked", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    rightClickAt(100);
    await screen.findByRole("menuitem", { name: /^Add alert/ });
    expect(screen.queryByRole("menuitem", { name: /^Buy|^Sell|^Orders/ })).toBeNull();
  });
});
