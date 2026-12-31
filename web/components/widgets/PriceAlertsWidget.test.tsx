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

// #180: the Indicators an edited alert's lines are picked from.
const SMA_INFO = {
  key: "sma",
  name: "Simple Moving Average",
  shortName: "SMA",
  placement: "price",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1, max: 1000 }],
  outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
};
const MACD_INFO = {
  key: "macd",
  name: "MACD",
  shortName: "MACD",
  placement: "pane",
  parameters: [
    { key: "fast", label: "Fast length", type: "integer", default: 12, min: 1, lessThan: "slow" },
    { key: "slow", label: "Slow length", type: "integer", default: 26, min: 1 },
    { key: "signal", label: "Signal length", type: "integer", default: 9, min: 1 },
  ],
  outputs: [
    { key: "macd", label: "MACD", kind: "line", color: "#ff9900" },
    { key: "signal", label: "Signal", kind: "line", color: "#4fc3f7" },
  ],
};

let alerts: PriceAlert[];
let notices: AlertNotice[];
let puts: Array<{ url: string; body: unknown }>;
let webhookTests: unknown[];
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (url === "/api/alerts" && method === "GET") return new Response(JSON.stringify({ alerts }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [SMA_INFO, MACD_INFO] }));
  if (url === "/api/alerts/notices") return new Response(JSON.stringify({ notices, unseen: notices.filter((n) => !n.seen).length }));
  if (url === "/api/alerts/webhook/test") {
    webhookTests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true, message: "Sent a sample to your webhook." }));
  }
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
  webhookTests = [];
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
    expect(within(active).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("AAPLCrossing 200.00 · once · core")]);
    fireEvent.click(screen.getByRole("tab", { name: "Paused, triggered & expired" }));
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
    fireEvent.click(screen.getByRole("tab", { name: "Paused, triggered & expired" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Resume AAPL/ }));
    await waitFor(() => expect(puts[1]).toEqual({ url: "/api/alerts/a-2", body: { alert: expect.objectContaining({ status: "active" }) } }));
  });

  it("shows an expired alert as Expired, and resumes it only with a new date from today on (#198)", async () => {
    alerts = [alert("a-1", { status: "expired", expiresOn: "2020-01-15" })];
    show();
    await screen.findByText(/No active Price Alerts/);
    fireEvent.click(screen.getByRole("tab", { name: "Paused, triggered & expired" }));
    const item = (await screen.findAllByRole("listitem"))[0];
    expect(item.textContent).toMatch(/^ExpiredAAPLCrossing 200.00 · once · core · until 15 Jan 2020/);
    fireEvent.click(within(item).getByRole("button", { name: /^Resume AAPL/ }));
    expect(puts).toEqual([]);
    const date = within(item).getByLabelText(/^New expiry for AAPL/);
    const resume = within(item).getByRole("button", { name: "Resume" });
    expect(resume).toHaveProperty("disabled", true);
    fireEvent.change(date, { target: { value: "2020-02-01" } });
    expect(resume).toHaveProperty("disabled", true);
    fireEvent.change(date, { target: { value: "2099-02-01" } });
    fireEvent.click(resume);
    await waitFor(() =>
      expect(puts[0]).toEqual({ url: "/api/alerts/a-1", body: { alert: expect.objectContaining({ status: "active", expiresOn: "2099-02-01" }) } })
    );
  });

  it("gives an alert an expiry in its form, from today on, or none (#198)", async () => {
    alerts = [alert("a-1"), alert("a-2", { symbol: "MSFT", status: "expired", expiresOn: "2020-01-15" })];
    show();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit AAPL/ }));
    expect((screen.getByLabelText("Expiry") as HTMLInputElement).value).toBe("");
    expect(screen.getByLabelText("Expiry").getAttribute("min")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    fireEvent.change(screen.getByLabelText("Expiry"), { target: { value: "2020-01-01" } });
    expect(screen.getByRole("button", { name: "Save alert" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("alert").textContent).toMatch(/from today on/);
    fireEvent.change(screen.getByLabelText("Expiry"), { target: { value: "2099-01-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Save alert" }));
    await waitFor(() => expect(puts[0]).toEqual({ url: "/api/alerts/a-1", body: { alert: expect.objectContaining({ expiresOn: "2099-01-15" }) } }));
    // An expired one can be edited and keep its date, staying expired.
    fireEvent.click(screen.getByRole("tab", { name: "Paused, triggered & expired" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Edit MSFT/ }));
    // The browser's own check mustn't refuse the date it was saved with.
    expect(screen.getByLabelText("Expiry").hasAttribute("min")).toBe(false);
    fireEvent.change(screen.getByPlaceholderText(/Added to the message/), { target: { value: "later" } });
    fireEvent.click(screen.getByRole("button", { name: "Save alert" }));
    await waitFor(() => expect(puts[1]).toEqual({ url: "/api/alerts/a-2", body: { alert: expect.objectContaining({ note: "later", expiresOn: "2020-01-15" }) } }));
  });

  it("gives an alert a webhook, tests it with a sample and saves it (#197)", async () => {
    alerts = [alert("a-1")];
    show();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit AAPL/ }));
    expect(screen.queryByLabelText("Webhook message")).toBeNull();
    fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "ftp://nope" } });
    expect(screen.getByRole("button", { name: "Save alert" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: " http://n8n.lan/hook " } });
    expect((screen.getByLabelText("Webhook message") as HTMLTextAreaElement).placeholder).toMatch(/El Dorado's JSON/);
    fireEvent.change(screen.getByLabelText("Webhook message"), { target: { value: '{"t":"{{ticker}}"}' } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("Sent a sample to your webhook.")).toBeTruthy();
    expect(webhookTests).toEqual([{ url: "http://n8n.lan/hook", body: '{"t":"{{ticker}}"}', symbol: "AAPL", price: 200, interval: "1D" }]);
    fireEvent.click(screen.getByRole("button", { name: "Save alert" }));
    await waitFor(() =>
      expect(puts[0]).toEqual({
        url: "/api/alerts/a-1",
        body: { alert: expect.objectContaining({ webhook: { url: "http://n8n.lan/hook", body: '{"t":"{{ticker}}"}' } }) },
      })
    );
  });

  describe("an alert on an Indicator (#180)", () => {
    const sma = (length: number) => ({ indicator: "sma", params: { length }, output: "sma" });
    const onSmas = () =>
      alert("a-1", { condition: "crossing-up", price: 0, target: { kind: "indicator", of: sma(20), against: sma(50) }, indicator: { of: "SMA 20", against: "SMA 50", paused: null } });
    const edit = async () => {
      show();
      fireEvent.click(await screen.findByRole("button", { name: /^Edit AAPL/ }));
      const form = await screen.findByRole("form", { name: "Save alert for AAPL" });
      await waitFor(() => expect(within(form).getByLabelText("Line Length")).toBeTruthy());
      return form;
    };
    const selected = (form: HTMLElement, label: string) => (within(form).getByLabelText(label) as HTMLSelectElement).value;

    it("edits the lines it watches and their parameters", async () => {
      alerts = [onSmas()];
      const form = await edit();
      expect(selected(form, "Line")).toBe("sma|sma");
      expect(selected(form, "Against")).toBe("sma|sma");
      expect((within(form).getByLabelText("Against Length") as HTMLInputElement).value).toBe("50");
      fireEvent.change(within(form).getByLabelText("Line Length"), { target: { value: "10" } });
      // Another Indicator starts at its defaults.
      fireEvent.change(within(form).getByLabelText("Against"), { target: { value: "macd|signal" } });
      expect((within(form).getByLabelText("Against Fast length") as HTMLInputElement).value).toBe("12");
      fireEvent.change(within(form).getByLabelText("Against Slow length"), { target: { value: "30" } });
      fireEvent.click(within(form).getByRole("button", { name: "Save alert" }));
      await waitFor(() =>
        expect(puts[0]).toEqual({
          url: "/api/alerts/a-1",
          body: {
            alert: expect.objectContaining({
              price: 0,
              target: { kind: "indicator", of: sma(10), against: { indicator: "macd", params: { fast: 12, slow: 30, signal: 9 }, output: "signal" } },
            }),
          },
        })
      );
    });

    it("edits it to the price against a line, or a line against a level", async () => {
      alerts = [onSmas()];
      const form = await edit();
      fireEvent.change(within(form).getByLabelText("Against"), { target: { value: "level" } });
      fireEvent.change(within(form).getByLabelText("Against"), { target: { value: "sma|sma" } });
      // Back on the Indicator it was saved on, at its saved parameters.
      expect((within(form).getByLabelText("Against Length") as HTMLInputElement).value).toBe("50");
      fireEvent.change(within(form).getByLabelText("Line"), { target: { value: "price" } });
      expect(within(form).queryByLabelText("Line Length")).toBeNull();
      fireEvent.change(within(form).getByLabelText("Line"), { target: { value: "macd|macd" } });
      fireEvent.change(within(form).getByLabelText("Against"), { target: { value: "level" } });
      fireEvent.change(within(form).getByLabelText("Level"), { target: { value: "0.5" } });
      fireEvent.click(within(form).getByRole("button", { name: "Save alert" }));
      await waitFor(() =>
        expect((puts[0].body as { alert: unknown }).alert).toMatchObject({
          price: 0.5,
          target: { kind: "indicator", of: { indicator: "macd", params: { fast: 12, slow: 26, signal: 9 }, output: "macd" }, against: "level" },
        })
      );
    });

    it("won't save parameters the Indicator refuses, saying why as the server does", async () => {
      alerts = [onSmas()];
      const form = await edit();
      const save = within(form).getByRole("button", { name: "Save alert" }) as HTMLButtonElement;
      fireEvent.change(within(form).getByLabelText("Line Length"), { target: { value: "0" } });
      expect(within(form).getByRole("alert").textContent).toBe("Simple Moving Average: Length must be from 1 to 1000.");
      expect(save.disabled).toBe(true);
      fireEvent.change(within(form).getByLabelText("Line Length"), { target: { value: "2.5" } });
      expect(within(form).getByRole("alert").textContent).toBe("Simple Moving Average: Length must be a whole number.");
      fireEvent.change(within(form).getByLabelText("Line Length"), { target: { value: "20" } });
      fireEvent.change(within(form).getByLabelText("Against"), { target: { value: "macd|macd" } });
      fireEvent.change(within(form).getByLabelText("Against Fast length"), { target: { value: "26" } });
      expect(within(form).getByRole("alert").textContent).toBe("MACD: Fast length must be less than Slow length.");
      expect(save.disabled).toBe(true);
      // The same checks as making one: not a line against itself.
      fireEvent.change(within(form).getByLabelText("Against"), { target: { value: "sma|sma" } });
      fireEvent.change(within(form).getByLabelText("Against Length"), { target: { value: "20" } });
      expect(within(form).getByRole("alert").textContent).toBe("Pick two different lines.");
      expect(save.disabled).toBe(true);
      expect(puts).toEqual([]);
    });

    it("keeps offering a line on a switched-off Plugin's Indicator as it was saved", async () => {
      const momentum = { indicator: "example:momentum", params: { length: 5 }, output: "value" };
      alerts = [
        alert("a-1", {
          price: 20,
          target: { kind: "indicator", of: momentum, against: "level" },
          indicator: { of: "Momentum 5", against: null, paused: "paused: the example Plugin is switched off" },
        }),
      ];
      show();
      fireEvent.click(await screen.findByRole("button", { name: /^Edit AAPL/ }));
      const form = await screen.findByRole("form", { name: "Save alert for AAPL" });
      await waitFor(() => expect(selected(form, "Line")).toBe("example:momentum|value"));
      expect(within(form).getByRole("option", { name: "Momentum 5" })).toBeTruthy();
      expect(within(form).getByText("paused: the example Plugin is switched off")).toBeTruthy();
      fireEvent.change(within(form).getByLabelText("Level"), { target: { value: "25" } });
      fireEvent.click(within(form).getByRole("button", { name: "Save alert" }));
      await waitFor(() => expect((puts[0].body as { alert: unknown }).alert).toMatchObject({ price: 25, target: { kind: "indicator", of: momentum, against: "level" } }));
    });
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
