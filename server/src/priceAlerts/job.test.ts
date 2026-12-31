import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDrawingStore, type Drawing, type DrawingStore } from "../drawings.js";
import { createIndicatorRegistry } from "../indicators/registry.js";
import { alertInputOfBody, type PriceAlertBody } from "./alerts.js";
import type { ChannelConfigs, DeliveryResult } from "./delivery.js";
import type { AlertWebhook, WebhookPayload } from "./webhook.js";
import { checkPriceAlerts, type JobQuote, type PriceAlertJobDeps } from "./job.js";
import { openPriceAlertStore, type PriceAlertStore } from "./store.js";

// The Price Alert checks (#165), with a fake quote feed and fake channels: nothing here calls a
// provider, ntfy or Telegram, and no browser is open.
const ANN = 1;
const BEA = 2;
const CORE = Date.parse("2026-12-29T15:00:00Z"); // 10:00 ET
const LATE = Date.parse("2026-12-29T22:00:00Z"); // 17:00 ET
// Written as the API takes an alert, its one condition on the alert itself; kept as a condition
// list of that one (#199).
const listed = alertInputOfBody;
const input: PriceAlertBody = {
  symbol: "AAPL",
  condition: "crossing",
  price: 200,
  firing: "once",
  interval: "1D",
  sessions: ["core"],
  note: "",
  status: "active",
};

let db: Database.Database;
let store: PriceAlertStore;
let drawings: DrawingStore;
let prices: Record<string, JobQuote>;
let now: number;
let deliveries: Array<{ configs: ChannelConfigs; message: string }>;
let channels: Record<number, ChannelConfigs>;
let asked: string[][];
let hooks: Array<{ webhook: AlertWebhook; payload: WebhookPayload }>;
let hookAnswer: () => Promise<DeliveryResult>;
let settling: Array<Promise<void>>;

const deps = (): PriceAlertJobDeps => ({
  store,
  drawing: (userId, id) => drawings.get(userId, id),
  quotes: async (symbols) => {
    asked.push(symbols);
    return new Map(symbols.filter((s) => prices[s]).map((s) => [s, prices[s]]));
  },
  allHours: (symbol) => symbol === "BTC",
  channels: (userId) => channels[userId] ?? {},
  deliver: async (configs, delivery) => {
    deliveries.push({ configs, message: delivery.message });
    return { ...(configs.ntfy ? { ntfy: { ok: true as const } } : {}), ...(configs.telegram ? { telegram: { ok: false as const, error: "chat not found" } } : {}) };
  },
  sendWebhook: (webhook, payload) => {
    hooks.push({ webhook, payload });
    return hookAnswer();
  },
  settle: (delivery) => settling.push(delivery),
  indicators: { registry: createIndicatorRegistry(), readHistory: () => Promise.reject(new Error("no bars in these tests")) },
  now: () => now,
  log: () => {},
});
const tick = async (price: number, at = now + 15_000, symbol = "AAPL", source = "nasdaq") => {
  now = at;
  prices[symbol] = { price, source, time: null };
  return checkPriceAlerts(deps());
};

beforeEach(() => {
  db = new Database(":memory:");
  store = openPriceAlertStore(db);
  drawings = openDrawingStore(db);
  prices = {};
  now = CORE;
  deliveries = [];
  channels = {};
  asked = [];
  hooks = [];
  hookAnswer = async () => ({ ok: true });
  settling = [];
});
afterEach(() => db.close());

describe("checkPriceAlerts", () => {
  it("fires a crossing alert once when the price crosses, kept for the app's next visit", async () => {
    const alert = store.create(ANN, listed(input))!;
    expect(await tick(199)).toEqual([]);
    const fired = await tick(201);
    expect(fired).toHaveLength(1);
    expect(await tick(199)).toEqual([]);
    expect(await tick(201)).toEqual([]);
    expect(store.get(ANN, alert.id)!.status).toBe("triggered");
    expect(store.notices(ANN)).toEqual({
      unseen: 1,
      notices: [expect.objectContaining({ symbol: "AAPL", message: "AAPL crossed 200.00: 201.00 from Nasdaq, real-time.", seen: false })],
    });
  });

  it("names the source and says a delayed price is delayed", async () => {
    store.create(ANN, listed({ ...input, condition: "greater-than" }));
    now = CORE;
    prices.AAPL = { price: 201, source: "plugin:tastytrade", time: (CORE - 15 * 60_000) / 1000 };
    const [notice] = await checkPriceAlerts(deps());
    expect(notice.message).toBe("AAPL is above 200.00: 201.00 from tastytrade, delayed.");
    expect(notice).toMatchObject({ source: "plugin:tastytrade", delayed: true, price: 201 });
  });

  it("fires a once-per-bar alert at most once per bar", async () => {
    store.create(ANN, listed({ ...input, condition: "greater-than", firing: "once-per-bar", interval: "1m" }));
    const times = [0, 20, 40, 60, 80, 100, 120].map((s) => CORE + s * 1000);
    const fired = [];
    for (const at of times) fired.push((await tick(201, at)).length);
    // Bars start at 15:00:00, 15:01:00 and 15:02:00 UTC.
    expect(fired).toEqual([1, 0, 0, 1, 0, 0, 1]);
  });

  it("doesn't ask for or fire a core stock alert out of core hours, and watches crypto then", async () => {
    store.create(ANN, listed({ ...input, condition: "greater-than" }));
    store.create(ANN, listed({ ...input, symbol: "BTC", condition: "greater-than" }));
    const fired = await tick(250, LATE);
    expect(asked).toEqual([["BTC"]]);
    expect(fired).toEqual([]);
    prices.BTC = { price: 250, source: "binance", time: null };
    expect((await checkPriceAlerts(deps())).map((n) => n.symbol)).toEqual(["BTC"]);
  });

  it("checks every alert on a symbol against one quote", async () => {
    store.create(ANN, listed(input));
    store.create(BEA, listed(input));
    await tick(199);
    await tick(201);
    expect(asked).toEqual([["AAPL"], ["AAPL"]]);
    expect(store.notices(ANN).notices).toHaveLength(1);
    expect(store.notices(BEA).notices).toHaveLength(1);
  });

  it("sends a fire to its own User's channels and keeps how each took it", async () => {
    channels[ANN] = { ntfy: { url: "https://ntfy.example/ann" }, telegram: { botToken: "1:x", chatId: "42" } };
    store.create(ANN, listed({ ...input, condition: "greater-than" }));
    store.create(BEA, listed({ ...input, condition: "greater-than" }));
    await tick(201);
    expect(deliveries).toEqual([{ configs: channels[ANN], message: "AAPL is above 200.00: 201.00 from Nasdaq, real-time." }]);
    expect(store.notices(ANN).notices[0].deliveries).toEqual({ ntfy: { ok: true }, telegram: { ok: false, error: "chat not found" } });
    expect(store.notices(BEA).notices[0].deliveries).toEqual({});
  });

  it("POSTs a fire to its alert's webhook (#197) and keeps how it went beside the channels'", async () => {
    channels[ANN] = { ntfy: { url: "https://ntfy.example/ann" } };
    const webhook = { url: "http://n8n.lan/hook", body: "" };
    const alert = store.create(ANN, listed({ ...input, condition: "greater-than", firing: "once-per-bar", interval: "5m", webhook }))!;
    store.create(BEA, listed({ ...input, condition: "greater-than" }));
    await tick(201);
    await Promise.all(settling);
    expect(hooks).toEqual([
      {
        webhook,
        payload: {
          alertId: alert.id,
          symbol: "AAPL",
          message: "AAPL is above 200.00: 201.00 from Nasdaq, real-time.",
          price: 201,
          source: "Nasdaq",
          delayed: false,
          interval: "5m",
          barTime: Date.parse("2026-12-29T15:00:00Z"),
          firedAt: CORE + 15_000,
        },
      },
    ]);
    expect(store.notices(ANN).notices[0].deliveries).toEqual({ ntfy: { ok: true }, webhook: { ok: true } });
    expect(store.notices(BEA).notices[0].deliveries).toEqual({});
  });

  it("records a failed webhook on the notice, and never holds up the round or the other channels", async () => {
    channels[ANN] = { telegram: { botToken: "1:x", chatId: "42" } };
    let fail!: (result: DeliveryResult) => void;
    hookAnswer = () => new Promise((resolve) => (fail = resolve));
    store.create(ANN, listed({ ...input, condition: "greater-than", webhook: { url: "http://n8n.lan/hook", body: "" } }));
    expect(await tick(201)).toHaveLength(1);
    expect(store.notices(ANN).notices[0].deliveries).toEqual({ telegram: { ok: false, error: "chat not found" } });
    fail({ ok: false, error: "the webhook answered 500 (tried 3 times)" });
    await Promise.all(settling);
    expect(store.notices(ANN).notices[0].deliveries).toEqual({
      telegram: { ok: false, error: "chat not found" },
      webhook: { ok: false, error: "the webhook answered 500 (tried 3 times)" },
    });
  });

  it("leaves an alert alone when the quote doesn't come", async () => {
    const alert = store.create(ANN, listed({ ...input, condition: "greater-than" }))!;
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(store.get(ANN, alert.id)!.status).toBe("active");
  });

  it("never checks a paused alert", async () => {
    const alert = store.create(ANN, listed({ ...input, condition: "greater-than" }))!;
    store.update(ANN, alert.id, listed({ ...input, condition: "greater-than", status: "paused" }));
    const quotes = vi.fn(deps().quotes);
    await checkPriceAlerts({ ...deps(), quotes });
    expect(quotes).not.toHaveBeenCalled();
  });
});

describe("checkPriceAlerts on line Drawings (#166)", () => {
  const HOUR = 3600;
  const line = (tool: string, points: Array<[number, number]>, symbol = "AAPL"): Drawing => ({
    id: "d-line",
    symbol,
    tool,
    points: points.map(([time, price]) => ({ time, price })),
    style: { color: "#4fc3f7", width: 2, dash: "solid" },
    locked: false,
    hidden: false,
  });
  const onLine: PriceAlertBody = { ...input, condition: "crossing-up", target: { kind: "drawing", drawingId: "d-line" } };

  it("fires when the price crosses a rising trend line where it is now, with no browser open", async () => {
    // From 100 an hour before CORE, rising 10 an hour: 110 at CORE, 110.5 three minutes on.
    const t = CORE / 1000;
    drawings.put(ANN, line("trend", [[t - HOUR, 100], [t, 110]]));
    store.create(ANN, listed(onLine));
    expect(await tick(105, CORE)).toEqual([]);
    // Up through 100, where the line started: not where it is now.
    expect(await tick(108, CORE + 60_000)).toEqual([]);
    const [notice] = await tick(111, CORE + 180_000);
    expect(notice.message).toBe("AAPL crossed up through its trend line at 110.50: 111.00 from Nasdaq, real-time.");
  });

  it("checks the Drawing where it is now: moving it changes what is checked", async () => {
    drawings.put(ANN, line("hline", [[CORE / 1000, 200]]));
    store.create(ANN, listed(onLine));
    await tick(190);
    // Moved up to 210: a rise through 200, where it was, doesn't fire; one through 210 does.
    drawings.put(ANN, line("hline", [[CORE / 1000, 210]]));
    expect(await tick(201)).toEqual([]);
    expect(await tick(205)).toEqual([]);
    expect(await tick(211)).toHaveLength(1);
  });

  it("follows the Drawing made into another line tool, and the change itself never fires it (#182)", async () => {
    const t = CORE / 1000;
    drawings.put(ANN, line("trend", [[t - HOUR, 190], [t, 200]]));
    store.create(ANN, listed(onLine));
    await tick(190);
    // Made a horizontal ray at 192: 190 to 195 would be a rise through it, but the change starts
    // the watch afresh, so only a rise seen after it fires.
    drawings.put(ANN, line("hray", [[t, 192]]));
    expect(await tick(195)).toEqual([]);
    expect(await tick(191)).toEqual([]);
    const [notice] = await tick(193);
    expect(notice.message).toMatch(/crossed up through its horizontal ray at 192\.00/);
  });

  it("watches afresh when only the tool changes, on the same points (#182)", async () => {
    const t = CORE / 1000;
    drawings.put(ANN, line("trend", [[t - HOUR, 190], [t, 200]]));
    store.create(ANN, listed(onLine));
    await tick(195);
    // A ray on the same points, at 200 now: 195 to 205 would be a rise through it, but the
    // change of tool starts the watch afresh.
    drawings.put(ANN, line("ray", [[t - HOUR, 190], [t, 200]]));
    expect(await tick(205)).toEqual([]);
    expect(await tick(199)).toEqual([]);
    const [notice] = await tick(201);
    expect(notice.message).toMatch(/crossed up through its ray at 200\.\d\d: 201\.00/);
  });

  it("never fires an alert whose Drawing is gone, is another User's or is on another symbol", async () => {
    store.create(ANN, listed(onLine));
    drawings.put(BEA, line("hline", [[CORE / 1000, 200]]));
    await tick(190);
    expect(await tick(210)).toEqual([]);
    drawings.put(ANN, line("hline", [[CORE / 1000, 200]], "MSFT"));
    await tick(190);
    expect(await tick(210)).toEqual([]);
  });
});

describe("an alert's expiry (#198)", () => {
  it("never checks an alert past its expiry, by the job's own clock", async () => {
    // The store answers by the same clock as the job here.
    store = openPriceAlertStore(db, () => now);
    store.create(ANN, listed({ ...input, expiresOn: "2026-12-29" }));
    await tick(190, CORE);
    // 2026-12-30 10:00 ET: past it, so neither asked for nor fired.
    asked = [];
    expect(await tick(210, CORE + 24 * 3600_000)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("never fires one that expires while the round waits for its quotes", async () => {
    store = openPriceAlertStore(db, () => now);
    store.create(ANN, listed({ ...input, sessions: ["overnight"], expiresOn: "2026-12-29" }));
    // 23:59:50 New York time on the 29th, in the overnight session: due, and watched.
    await tick(190, Date.parse("2026-12-30T04:59:50Z"));
    // The next round starts then too, but its quotes come after midnight New York time.
    let reads = 0;
    const midnight = Date.parse("2026-12-30T05:00:10Z");
    prices.AAPL = { price: 210, source: "nasdaq", time: null };
    expect(await checkPriceAlerts({ ...deps(), now: () => (reads++ === 0 ? now : midnight) })).toEqual([]);
    // Without the expiry, that round fires.
    store.update(ANN, store.list(ANN)[0].id, listed({ ...input, sessions: ["overnight"] }));
    await tick(190, now);
    reads = 0;
    prices.AAPL = { price: 210, source: "nasdaq", time: null };
    expect(await checkPriceAlerts({ ...deps(), now: () => (reads++ === 0 ? now : midnight) })).toHaveLength(1);
  });
});
