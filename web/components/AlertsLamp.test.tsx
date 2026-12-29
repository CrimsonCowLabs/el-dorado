// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AlertNotice } from "../lib/priceAlerts";
import AlertsLamp from "./AlertsLamp";

// The TopBar's alerts lamp (#165): what fired while no browser was open shows on the next visit.
const notice = (id: number, seen: boolean, over: Partial<AlertNotice> = {}): AlertNotice => ({
  id,
  alertId: "a-1",
  symbol: "AAPL",
  message: `AAPL crossed 200.00: 201.00 from Nasdaq, real-time. (${id})`,
  price: 201,
  source: "nasdaq",
  delayed: false,
  firedAt: "2026-12-29T15:00:00.000Z",
  seen,
  deliveries: {},
  ...over,
});

let notices: AlertNotice[];
let seenCalls: unknown[];
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === "/api/alerts/notices") {
    return new Response(JSON.stringify({ notices, unseen: notices.filter((n) => !n.seen).length }));
  }
  if (url === "/api/alerts/notices/seen") {
    const { upTo } = JSON.parse(String(init?.body));
    seenCalls.push(upTo);
    notices = notices.map((n) => (n.id <= upTo ? { ...n, seen: true } : n));
    return new Response(null, { status: 204 });
  }
  return new Response("{}", { status: 404 });
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AlertsLamp />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  notices = [];
  seenCalls = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AlertsLamp", () => {
  it("lights with how many alerts fired since the User last looked, and lists them with how they were sent", async () => {
    notices = [
      notice(2, false, { deliveries: { ntfy: { ok: true }, telegram: { ok: false, error: "chat not found" } } }),
      notice(1, true),
    ];
    show();
    const lamp = await screen.findByRole("button", { name: "1 Price Alert fired" });
    expect(lamp.className).toContain("amber");
    fireEvent.click(lamp);
    const popover = screen.getByRole("dialog", { name: "Price Alerts that fired" });
    expect(within(popover).getByText(/\(2\)$/).textContent).toContain("from Nasdaq, real-time");
    expect(within(popover).getByText("Sent by ntfy · Telegram failed: chat not found")).toBeTruthy();
  });

  it("marks them seen once opened, and goes dark", async () => {
    notices = [notice(3, false), notice(2, false)];
    show();
    fireEvent.click(await screen.findByRole("button", { name: "2 Price Alerts fired" }));
    await waitFor(() => expect(seenCalls).toEqual([3]));
    await screen.findByRole("button", { name: "Price Alerts: nothing new" });
  });

  it("says when nothing has fired yet", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Price Alerts: nothing new" }));
    expect(screen.getByText(/No Price Alert has fired yet/)).toBeTruthy();
    expect(seenCalls).toEqual([]);
  });
});
