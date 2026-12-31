import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDrawingStore, type Drawing, type DrawingStore } from "../drawings.js";
import { registerCoreIndicators } from "../indicators/builtins.js";
import { createIndicatorRegistry } from "../indicators/registry.js";
import type { PriceAlertInput } from "./alerts.js";
import { listed, type OneConditionAlert } from "./alerts.testSupport.js";
import type { ChannelConfigs, DeliveryResult } from "./delivery.js";
import type { AlertWebhook, WebhookPayload } from "./webhook.js";
import { checkPriceAlerts, type JobQuote, type PriceAlertJobDeps } from "./job.js";
import { openPriceAlertStore, type PriceAlertStore } from "./store.js";
import { openWatchlistStore, type WatchlistStore } from "../watchlists.js";
import { WATCHLIST_SYMBOLS_PER_ROUND } from "./watchlistAlerts.js";

// The Price Alert checks (#165), with a fake quote feed and fake channels: nothing here calls a
// provider, ntfy or Telegram, and no browser is open.
const ANN = 1;
const BEA = 2;
const CORE = Date.parse("2026-12-29T15:00:00Z"); // 10:00 ET
const LATE = Date.parse("2026-12-29T22:00:00Z"); // 17:00 ET
// An alert of one condition, written with its fields on the alert itself; kept as a condition
// list of that one (alerts.testSupport.ts).
const input: OneConditionAlert = {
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
let watchlists: WatchlistStore;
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
  watchlist: (userId, id) => watchlists.get(userId, id),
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
  watchlists = openWatchlistStore(db);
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
  const onLine: OneConditionAlert = { ...input, condition: "crossing-up", target: { kind: "drawing", drawingId: "d-line" } };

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

describe("a Watchlist alert (#201)", () => {
  // Its conditions with no symbol, on a Watchlist of Ann's.
  const onList = (watchlistId: number, change: Partial<PriceAlertInput> = {}): PriceAlertInput => {
    const { symbol: _symbol, ...rest } = listed({ ...input, condition: "crossing-up", price: 100 });
    return { ...rest, watchlistId, ...change };
  };
  const tech = (symbols: string[]) => {
    const made = watchlists.create(ANN, "Tech", symbols);
    if (typeof made === "string") throw new Error(made);
    return made;
  };
  const round = async (quotes: Record<string, number>, at = now + 15_000) => {
    now = at;
    prices = Object.fromEntries(Object.entries(quotes).map(([s, price]) => [s, { price, source: "nasdaq", time: null }]));
    return checkPriceAlerts(deps());
  };

  it("fires for each symbol where its conditions come to hold, naming the symbol and its Watchlist", async () => {
    const list = tech(["AAPL", "MSFT", "NVDA"]);
    const alert = store.create(ANN, onList(list.id, { note: "Look" }))!;
    expect(await round({ AAPL: 99, MSFT: 99, NVDA: 101 })).toEqual([]);
    const fired = await round({ AAPL: 101, MSFT: 99, NVDA: 102 });
    expect(fired.map((n) => [n.symbol, n.alertId, n.message])).toEqual([
      ["AAPL", alert.id, "AAPL crossed up through 100.00: 101.00 from Nasdaq, real-time. On Watchlist Tech. Look"],
    ]);
    expect((await round({ AAPL: 102, MSFT: 101, NVDA: 102 })).map((n) => n.symbol)).toEqual(["MSFT"]);
    // A once alert is done for each symbol it fired for, and stays active for the rest.
    expect(await round({ AAPL: 99, MSFT: 99, NVDA: 99 })).toEqual([]);
    expect(await round({ AAPL: 101, MSFT: 101, NVDA: 99 })).toEqual([]);
    expect(store.get(ANN, alert.id)).toMatchObject({ status: "active", watchlistId: list.id });
    expect((await round({ AAPL: 101, MSFT: 101, NVDA: 101 })).map((n) => n.symbol)).toEqual(["NVDA"]);
    expect(store.notices(ANN).notices.map((n) => n.symbol)).toEqual(["NVDA", "MSFT", "AAPL"]);
  });

  it("fires once per bar for each symbol on its own", async () => {
    const list = tech(["AAPL", "MSFT"]);
    store.create(ANN, onList(list.id, { conditions: [{ condition: "greater-than", price: 100 }], firing: "once-per-bar", interval: "1m" }));
    const fired: string[][] = [];
    for (const s of [0, 20, 40, 60]) fired.push((await round({ AAPL: 101, MSFT: s === 20 ? 101 : 99 }, CORE + s * 1000)).map((n) => n.symbol));
    expect(fired).toEqual([["AAPL"], ["MSFT"], [], ["AAPL"]]);
  });

  it("watches the list as it is at each check: a symbol added from the next, one removed no more", async () => {
    const list = tech(["AAPL"]);
    store.create(ANN, onList(list.id));
    await round({ AAPL: 99, TSLA: 99 });
    expect(asked.at(-1)).toEqual(["AAPL"]);
    watchlists.update(ANN, list.id, { symbols: ["AAPL", "TSLA"] });
    await round({ AAPL: 99, TSLA: 99 });
    // Never checked, TSLA goes first.
    expect(asked.at(-1)).toEqual(["TSLA", "AAPL"]);
    expect((await round({ AAPL: 99, TSLA: 99 })).map((n) => n.symbol)).toEqual([]);
    watchlists.update(ANN, list.id, { symbols: ["TSLA"] });
    expect(await round({ AAPL: 101, TSLA: 98 })).toEqual([]);
    expect(asked.at(-1)).toEqual(["TSLA"]);
    // Put back, AAPL watches afresh: the 99 it saw before it went is forgotten, so 101 isn't a cross.
    watchlists.update(ANN, list.id, { symbols: ["TSLA", "AAPL"] });
    expect(await round({ AAPL: 101, TSLA: 98 })).toEqual([]);
    expect(asked.at(-1)).toEqual(["AAPL", "TSLA"]);
    expect((await round({ AAPL: 101, TSLA: 101 })).map((n) => n.symbol)).toEqual(["TSLA"]);
  });

  it("checks a bounded share of a long list each round, going round all of it", async () => {
    const symbols = Array.from({ length: 1000 }, (_, i) => `S${i}`);
    const list = tech(symbols);
    store.create(ANN, onList(list.id));
    const quotes = Object.fromEntries(symbols.map((s) => [s, 99]));
    for (let i = 0; i < 40; i++) await round(quotes);
    expect(Math.max(...asked.map((a) => a.length))).toBe(WATCHLIST_SYMBOLS_PER_ROUND);
    expect(new Set(asked.flat()).size).toBe(1000);
    // Each now remembers 99: a round that sees 101 everywhere fires for that round's share only.
    const fired = await round(Object.fromEntries(symbols.map((s) => [s, 101])));
    expect(fired).toHaveLength(WATCHLIST_SYMBOLS_PER_ROUND);
    expect(fired.map((n) => n.symbol)).toEqual(symbols.slice(0, WATCHLIST_SYMBOLS_PER_ROUND));
  });

  it("asks for each stock only in a session it watches, and crypto at all hours", async () => {
    const list = tech(["AAPL", "BTC"]);
    store.create(ANN, onList(list.id));
    await round({ AAPL: 99, BTC: 99 }, LATE);
    expect(asked.at(-1)).toEqual(["BTC"]);
  });

  it("isn't checked once its Watchlist is gone, nor after it is paused or edited during the round", async () => {
    const list = tech(["AAPL"]);
    const alert = store.create(ANN, onList(list.id))!;
    await round({ AAPL: 99 });
    // Deleting the Watchlist deletes its alerts (routes/watchlists.ts); until then it is skipped.
    watchlists.create(ANN, "Other");
    watchlists.remove(ANN, list.id);
    expect(await round({ AAPL: 101 })).toEqual([]);
    expect(store.watchlistDeleted(ANN, list.id)).toBe(1);
    expect(store.get(ANN, alert.id)).toBeNull();
  });

  it("POSTs each symbol's fire to the alert's webhook, with that symbol", async () => {
    const list = tech(["AAPL", "MSFT"]);
    store.create(ANN, onList(list.id, { webhook: { url: "https://hooks.example/x", body: "{{ticker}} {{close}}" } }));
    await round({ AAPL: 99, MSFT: 99 });
    const fired = await round({ AAPL: 101, MSFT: 102 });
    await Promise.all(settling);
    expect(hooks.map((h) => [h.payload.symbol, h.payload.price])).toEqual([
      ["AAPL", 101],
      ["MSFT", 102],
    ]);
    expect(store.notices(ANN).notices.find((n) => n.id === fired[0].id)?.deliveries).toEqual({ webhook: { ok: true } });
  });

  it("reads an Indicator condition on each symbol's own bars", async () => {
    const list = tech(["UP", "DOWN"]);
    // 1D bars to the trading day now (2026-12-29), rising on UP and falling on DOWN.
    const days = Array.from({ length: 30 }, (_, i) => Date.parse("2026-12-29T00:00:00Z") / 1000 - (29 - i) * 86_400);
    const bars = (rising: boolean) =>
      days.map((time, i) => {
        const close = rising ? 100 + i : 200 - i;
        return { time, open: close, high: close, low: close, close, volume: 0 };
      });
    const registry = createIndicatorRegistry();
    registerCoreIndicators(registry);
    const read: string[] = [];
    const indicators = {
      registry,
      readHistory: async (symbol: string) => {
        read.push(symbol);
        return { candles: bars(symbol === "UP"), asOf: now, stale: false, windowStart: days[10] };
      },
    };
    store.create(
      ANN,
      onList(list.id, {
        conditions: [{ condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: { indicator: "sma", params: { length: 5 }, output: "sma" } } }],
        firing: "once-per-bar",
      })
    );
    prices = { UP: { price: 129, source: "nasdaq", time: null }, DOWN: { price: 171, source: "nasdaq", time: null } };
    const fired = await checkPriceAlerts({ ...deps(), indicators });
    expect(read).toEqual(["UP", "DOWN"]);
    expect(fired.map((n) => n.symbol)).toEqual(["UP"]);
    expect(fired[0].message).toMatch(/^UP is above its SMA 5 at .* On Watchlist Tech\.$/);
  });
});

// #211: an alert on a Spread is checked against its value worked out from each symbol's live
// quote, asked with the other alerts' quotes, and its message says which of them was delayed.
describe("checkPriceAlerts on a Spread (#211)", () => {
  const spread: OneConditionAlert = { ...input, symbol: "AAPL / SPY", condition: "greater-than", price: 0.44 };
  const quote = (price: number, source = "nasdaq", time: number | null = null): JobQuote => ({ price, source, time });

  it("asks for each symbol's quote, with the other alerts', and fires on the Spread's value", async () => {
    store.create(ANN, listed(spread));
    store.create(ANN, listed({ ...input, symbol: "SPY", condition: "greater-than", price: 1000 }));
    prices = { AAPL: quote(250), SPY: quote(600) };
    expect(await checkPriceAlerts(deps())).toEqual([]);
    expect(asked).toEqual([["AAPL", "SPY"]]);
    prices.AAPL = quote(270);
    const [notice] = await checkPriceAlerts(deps());
    expect(notice).toMatchObject({ symbol: "AAPL / SPY", price: 0.45, source: "spread", delayed: false });
    expect(notice.message).toBe("AAPL / SPY is above 0.44: 0.45 from AAPL 270.00 on Nasdaq, real-time; SPY 600.00 on Nasdaq, real-time.");
  });

  it("says which symbols' quotes were delayed, and that the Spread's was", async () => {
    store.create(ANN, listed(spread));
    prices = { AAPL: quote(270, "nasdaq", CORE / 1000), SPY: quote(600, "stooq") };
    const [notice] = await checkPriceAlerts(deps());
    expect(notice.delayed).toBe(true);
    expect(notice.message).toBe("AAPL / SPY is above 0.44: 0.45 from AAPL 270.00 on Nasdaq, real-time; SPY 600.00 on Stooq, delayed.");
  });

  it("isn't checked until every symbol has a quote, nor on a division by zero", async () => {
    store.create(ANN, listed(spread));
    prices = { AAPL: quote(270) };
    expect(await checkPriceAlerts(deps())).toEqual([]);
    prices.SPY = quote(0);
    expect(await checkPriceAlerts(deps())).toEqual([]);
  });

  it("takes a level of 0 or less, as a Spread's value may be", async () => {
    store.create(ANN, listed({ ...spread, symbol: "AAPL - MSFT", condition: "less-than", price: -150 }));
    prices = { AAPL: quote(250), MSFT: quote(420) };
    const [notice] = await checkPriceAlerts(deps());
    expect(notice.message).toBe("AAPL - MSFT is below -150.00: -170.00 from AAPL 250.00 on Nasdaq, real-time; MSFT 420.00 on Nasdaq, real-time.");
  });

  it("keeps a stock's Market Sessions when it has a stock in it, and all hours when it is all crypto", async () => {
    store.create(ANN, listed({ ...spread, symbol: "BTC / AAPL", price: 1 }));
    store.create(ANN, listed({ ...spread, symbol: "BTC / ETH", price: 1 }));
    const allHours = (s: string) => s === "BTC" || s === "ETH";
    now = LATE;
    prices = { BTC: quote(90000, "binance"), ETH: quote(3000, "binance"), AAPL: quote(250) };
    const fired = await checkPriceAlerts({ ...deps(), allHours });
    expect(asked).toEqual([["BTC", "ETH"]]);
    expect(fired.map((n) => n.symbol)).toEqual(["BTC / ETH"]);
  });

  it("checks a line Drawing on the Spread where it is now, and POSTs its expression as the ticker", async () => {
    const webhook = { url: "http://n8n.lan/hook", body: "" };
    drawings.put(ANN, {
      id: "d-spread",
      symbol: "AAPL - MSFT",
      tool: "hline",
      points: [{ time: CORE / 1000, price: -160 }],
      style: { color: "#4fc3f7", width: 2, dash: "solid" },
      locked: false,
      hidden: false,
    });
    store.create(ANN, listed({ ...spread, symbol: "AAPL - MSFT", condition: "crossing-up", price: -160, target: { kind: "drawing", drawingId: "d-spread" }, webhook }));
    prices = { AAPL: quote(250), MSFT: quote(420) };
    expect(await checkPriceAlerts(deps())).toEqual([]);
    prices.AAPL = quote(265, "nasdaq", (CORE - 20 * 60_000) / 1000);
    const [notice] = await checkPriceAlerts(deps());
    expect(notice.message).toBe(
      "AAPL - MSFT crossed up through its horizontal line at -160.00: -155.00 from AAPL 265.00 on Nasdaq, delayed; MSFT 420.00 on Nasdaq, real-time."
    );
    await Promise.all(settling);
    expect(hooks[0].payload).toMatchObject({ symbol: "AAPL - MSFT", price: -155, source: "AAPL Nasdaq, MSFT Nasdaq", delayed: true });
  });

  it("reads an Indicator condition on the Spread's own bars", async () => {
    const days = Array.from({ length: 30 }, (_, i) => Date.parse("2026-12-29T00:00:00Z") / 1000 - (29 - i) * 86_400);
    const registry = createIndicatorRegistry();
    registerCoreIndicators(registry);
    const read: string[] = [];
    const indicators = {
      registry,
      readHistory: async (symbol: string) => {
        read.push(symbol);
        const candles = days.map((time, i) => ({ time, open: -10 + i, high: -10 + i, low: -10 + i, close: -10 + i, volume: 0 }));
        return { candles, asOf: now, stale: false, windowStart: days[10] };
      },
    };
    store.create(
      ANN,
      listed({
        ...spread,
        symbol: "AAPL - MSFT",
        price: 0,
        target: { kind: "indicator", of: "price", against: { indicator: "sma", params: { length: 5 }, output: "sma" } },
      })
    );
    prices = { AAPL: quote(250), MSFT: quote(230) };
    const [notice] = await checkPriceAlerts({ ...deps(), indicators });
    expect(read).toEqual(["AAPL - MSFT"]);
    expect(notice.message).toMatch(/^AAPL - MSFT is above its SMA 5 at .*: 20\.00 from AAPL 250\.00 on Nasdaq, real-time; MSFT 230\.00 on Nasdaq, real-time\.$/);
  });
});
