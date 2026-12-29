// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AlertNotice, PriceAlert } from "../../lib/priceAlerts";
import PriceAlertsWidget from "./PriceAlertsWidget";

// The Price Alerts widget (#165): every alert of the User's, to manage, and what fired.
const alert = (id: string, over: Partial<PriceAlert> = {}): PriceAlert => ({
  id,
  symbol: "AAPL",
  condition: "crossing",
  price: 200,
  firing: "once",
  interval: "1D",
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

let alerts: PriceAlert[];
let notices: AlertNotice[];
let puts: Array<{ url: string; body: unknown }>;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (url === "/api/alerts" && method === "GET") return new Response(JSON.stringify({ alerts }));
  if (url === "/api/alerts/notices") return new Response(JSON.stringify({ notices, unseen: notices.filter((n) => !n.seen).length }));
  if (method === "PUT") {
    const body = JSON.parse(String(init?.body));
    puts.push({ url, body });
    const id = url.split("/").at(-1);
    alerts = alerts.map((a) => (a.id === id ? { ...a, ...body.alert } : a));
    return new Response(JSON.stringify({ alert: alerts.find((a) => a.id === id) }));
  }
  return new Response("{}", { status: 404 });
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PriceAlertsWidget />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  alerts = [];
  notices = [];
  puts = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PriceAlertsWidget", () => {
  it("lists the active alerts on every symbol apart from paused and triggered ones", async () => {
    alerts = [alert("a-1"), alert("a-2", { symbol: "BTC", status: "triggered", allHours: true }), alert("a-3", { symbol: "MSFT", status: "paused" })];
    show();
    const active = await screen.findByRole("list");
    expect(within(active).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("AAPLCrossing 200.00 · once · regular hours")]);
    fireEvent.click(screen.getByRole("tab", { name: "Paused & triggered" }));
    const others = await screen.findByRole("list");
    expect(within(others).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^TriggeredBTCCrossing 200.00 · once · all hours/),
      expect.stringMatching(/^PausedMSFT/),
    ]);
  });

  it("edits an alert's price and resumes a triggered one", async () => {
    alerts = [alert("a-1"), alert("a-2", { status: "triggered", triggeredAt: "2026-12-29T15:00:00.000Z" })];
    show();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit AAPL/ }));
    fireEvent.change(screen.getByLabelText("Price"), { target: { value: "210.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save alert" }));
    await waitFor(() => expect(puts[0]).toEqual({ url: "/api/alerts/a-1", body: { alert: expect.objectContaining({ price: 210.5, status: "active" }) } }));
    fireEvent.click(screen.getByRole("tab", { name: "Paused & triggered" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Resume AAPL/ }));
    await waitFor(() => expect(puts[1]).toEqual({ url: "/api/alerts/a-2", body: { alert: expect.objectContaining({ status: "active" }) } }));
  });

  it("shows what fired, newest first, with each message naming its source", async () => {
    notices = [
      {
        id: 1,
        alertId: "a-1",
        symbol: "AAPL",
        message: "AAPL crossed 200.00: 201.00 from tastytrade, delayed.",
        price: 201,
        source: "plugin:tastytrade",
        delayed: true,
        firedAt: "2026-12-29T15:00:00.000Z",
        seen: false,
        deliveries: { ntfy: { ok: true } },
      },
    ];
    show();
    fireEvent.click(await screen.findByRole("tab", { name: /^Fired · 1 new/ }));
    expect(await screen.findByText("AAPL crossed 200.00: 201.00 from tastytrade, delayed.")).toBeTruthy();
    expect(screen.getByText("Sent by ntfy")).toBeTruthy();
  });
});
