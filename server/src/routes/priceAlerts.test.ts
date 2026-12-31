import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { memorySettingsStore, setSettingsStore, setStoredSetting } from "../config.js";
import type { Fetch } from "../priceAlerts/delivery.js";
import { openDrawingStore, type Drawing, type DrawingStore } from "../drawings.js";
import type { PriceAlertInput } from "../priceAlerts/alerts.js";
import { openPriceAlertStore, type PriceAlertStore } from "../priceAlerts/store.js";
import { openWatchlistStore, type WatchlistStore } from "../watchlists.js";
import { registerCoreIndicators } from "../indicators/builtins.js";
import { createIndicatorRegistry, defineIndicator } from "../indicators/registry.js";

// The Price Alerts HTTP API (#165), over real HTTP behind the real requireApiKey. Ann and Bea are
// two Users of one server: each sees and changes only their own alerts and notices. ntfy and
// Telegram are a fake fetch: no test message leaves the test.

const API_KEY = "alerts-test-key";
const ORIGINAL_ENV = { ...process.env };
const ANN = 1;
const BEA = 2;
const BOT = "123456:ABCdefGHIjklMNOpqrSTUvwxYZ_0123456";
let tmpDir: string;
let mountPriceAlertRoutes: (typeof import("./priceAlerts.js"))["mountPriceAlertRoutes"];
let sqlite: Database.Database;
let store: PriceAlertStore;
let drawings: DrawingStore;
let watchlists: WatchlistStore;
let app: express.Express;
let sent: Array<{ url: string; init: RequestInit }>;
let answer: () => Response;

const as = (session: string) => ({ "x-api-key": API_KEY, "x-session-id": session });
const ann = as("ann-session");
const bea = as("bea-session");

const NOW = Date.parse("2026-12-29T16:00:00Z");
// The core's Indicators and one of a Plugin's, switched on and off by `exampleOn`.
let exampleOn = true;
const indicators = createIndicatorRegistry();
registerCoreIndicators(indicators);
indicators.register({
  key: "example:momentum",
  pluginId: "example",
  enabled: () => exampleOn,
  definition: defineIndicator({
    id: "momentum",
    name: "Momentum",
    placement: "pane",
    parameters: [{ key: "length", label: "Length", type: "integer", default: 10, min: 1 }],
    outputs: [{ key: "value", label: "Momentum", color: "#ffffff" }],
    lookback: (p) => p.length,
    calculate: ({ bars }) => ({ value: bars.map(() => 0) }),
  }),
});
const crossUp = { condition: "crossing-up", price: 200 };
const alert = {
  symbol: "AAPL",
  conditions: [crossUp],
  firing: "once",
  interval: "1D",
  sessions: ["core"],
  note: "Breakout",
  status: "active",
};
/** The alert with its one condition changed (`change`), and its other fields (`rest`). */
const on = (change: Record<string, unknown>, rest: Record<string, unknown> = {}) => ({ ...alert, ...rest, conditions: [{ ...crossUp, ...change }] });

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-alerts-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  for (const name of ["NTFY_TOPIC_URL", "NTFY_ACCESS_TOKEN", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]) delete process.env[name];
  (await import("../auth.js")).setSessionUserLookup((id) =>
    id === "ann-session" ? { id: ANN, role: "admin" } : id === "bea-session" ? { id: BEA, role: "user" } : null
  );
  ({ mountPriceAlertRoutes } = await import("./priceAlerts.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  store = openPriceAlertStore(sqlite);
  drawings = openDrawingStore(sqlite);
  watchlists = openWatchlistStore(sqlite);
  setSettingsStore(memorySettingsStore());
  sent = [];
  exampleOn = true;
  answer = () => new Response("{}", { status: 200 });
  const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    return answer();
  });
  app = express();
  app.use(express.json());
  mountPriceAlertRoutes(app, {
    store,
    allHours: (s) => s === "BTC",
    drawing: drawings.get,
    watchlist: watchlists.get,
    indicators,
    fetch: fakeFetch as unknown as Fetch,
    webhook: { fetch: fakeFetch as unknown as Fetch, lookup: async (host) => (host === "metadata.example" ? ["169.254.169.254"] : ["192.168.1.20"]) },
    now: () => NOW,
  });
});

afterEach(() => {
  sqlite.close();
  setSettingsStore(null);
});

async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

describe("the Price Alerts API", () => {
  it("answers 401 without the API key, and stores nothing", async () => {
    expect((await call("GET", "/api/alerts", {})).status).toBe(401);
    expect((await call("POST", "/api/alerts", {}, { alert })).status).toBe(401);
    expect(store.list(ANN)).toEqual([]);
  });

  it("makes an alert and lists it on its symbol, saying whether the symbol is watched at all hours", async () => {
    const made = await call("POST", "/api/alerts", ann, { alert });
    expect(made.status).toBe(201);
    expect(made.body.alert).toMatchObject({ ...alert, id: expect.any(String), allHours: false, triggeredAt: null });
    expect((await call("GET", "/api/alerts?symbol=AAPL", ann)).body).toEqual({ alerts: [made.body.alert], allHours: false });
    expect((await call("GET", "/api/alerts?symbol=BTC", ann)).body).toEqual({ alerts: [], allHours: true });
    expect((await call("GET", "/api/alerts", ann)).body).toEqual({ alerts: [made.body.alert] });
  });

  it("refuses an alert that isn't one, and stores nothing", async () => {
    const res = await call("POST", "/api/alerts", ann, { alert: on({ condition: "touching" }) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/condition/);
    expect(store.list(ANN)).toEqual([]);
  });

  it("pauses, edits and deletes an alert", async () => {
    const { id } = (await call("POST", "/api/alerts", ann, { alert })).body.alert;
    const paused = await call("PUT", `/api/alerts/${id}`, ann, { alert: { ...alert, status: "paused" } });
    expect(paused.body.alert.status).toBe("paused");
    const edited = await call("PUT", `/api/alerts/${id}`, ann, { alert: on({ price: 210, condition: "less-than" }) });
    expect(edited.body.alert).toMatchObject({ id, conditions: [{ price: 210, condition: "less-than" }], status: "active" });
    expect((await call("DELETE", `/api/alerts/${id}`, ann)).status).toBe(204);
    expect((await call("DELETE", `/api/alerts/${id}`, ann)).status).toBe(404);
  });

  it("never shows or changes another User's alerts or notices", async () => {
    const { id } = (await call("POST", "/api/alerts", ann, { alert })).body.alert;
    store.recordFire(store.active()[0], { lastFiredBar: null, conditions: [{ lastPrice: 201 }] }, { price: 201, source: "nasdaq", delayed: false, at: Date.now() }, "fired");
    expect((await call("GET", "/api/alerts", bea)).body).toEqual({ alerts: [] });
    expect((await call("PUT", `/api/alerts/${id}`, bea, { alert })).status).toBe(404);
    expect((await call("DELETE", `/api/alerts/${id}`, bea)).status).toBe(404);
    expect((await call("GET", "/api/alerts/notices", bea)).body).toEqual({ notices: [], unseen: 0 });
    expect((await call("POST", "/api/alerts/notices/seen", bea, {})).status).toBe(204);
    expect((await call("GET", "/api/alerts/notices", ann)).body.unseen).toBe(1);
  });

  it("lists the notices of the alerts that fired and marks them seen", async () => {
    await call("POST", "/api/alerts", ann, { alert });
    store.recordFire(store.active()[0], { lastFiredBar: null, conditions: [{ lastPrice: 201 }] }, { price: 201, source: "nasdaq", delayed: true, at: Date.now() }, "AAPL crossed up through 200.00: 201.00 from Nasdaq, delayed.");
    const listed = await call("GET", "/api/alerts/notices", ann);
    expect(listed.body).toEqual({
      unseen: 1,
      notices: [expect.objectContaining({ symbol: "AAPL", delayed: true, source: "nasdaq", seen: false })],
    });
    expect((await call("POST", "/api/alerts/notices/seen", ann, { upTo: listed.body.notices[0].id })).status).toBe(204);
    expect((await call("GET", "/api/alerts/notices", ann)).body.unseen).toBe(0);
  });
});

describe("a delivery channel's test", () => {
  it("sends ntfy a test message with the saved topic", async () => {
    setStoredSetting("NTFY_TOPIC_URL", "https://ntfy.example/ann", ANN);
    const res = await call("POST", "/api/alerts/channels/ntfy/test", ann, {});
    expect(res.body).toEqual({ ok: true, message: "Sent a test message to your ntfy topic." });
    expect(sent.map((s) => s.url)).toEqual(["https://ntfy.example/ann"]);
  });

  it("tests unsaved values, and says what is missing", async () => {
    expect((await call("POST", "/api/alerts/channels/telegram/test", ann, {})).body).toEqual({
      ok: false,
      message: "Set both the Telegram bot token and the chat ID first.",
    });
    const res = await call("POST", "/api/alerts/channels/telegram/test", ann, { TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: "42" });
    expect(res.body.ok).toBe(true);
    expect(sent.map((s) => s.url)).toEqual([`https://api.telegram.org/bot${BOT}/sendMessage`]);
  });

  it("tests a User's own channel, never another's", async () => {
    setStoredSetting("NTFY_TOPIC_URL", "https://ntfy.example/ann", ANN);
    expect((await call("POST", "/api/alerts/channels/ntfy/test", bea, {})).body).toEqual({ ok: false, message: "Set the ntfy topic URL first." });
    expect(sent).toEqual([]);
  });

  it("says why a send failed", async () => {
    answer = () => new Response(JSON.stringify({ ok: false, description: "Unauthorized" }), { status: 401 });
    const res = await call("POST", "/api/alerts/channels/telegram/test", ann, { TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: "42" });
    expect(res.body).toEqual({ ok: false, message: "Couldn't send it: Telegram answered: Unauthorized." });
  });

  it("refuses a channel there isn't and a Setting that isn't the channel's", async () => {
    expect((await call("POST", "/api/alerts/channels/sms/test", ann, {})).status).toBe(404);
    expect((await call("POST", "/api/alerts/channels/ntfy/test", ann, { TELEGRAM_CHAT_ID: "42" })).status).toBe(400);
  });
});

describe("an alert's expiry (#198)", () => {
  it("keeps an alert's expiry, answers it expired past it, and resumes it with a new one", async () => {
    const made = await call("POST", "/api/alerts", ann, { alert: { ...alert, expiresOn: "2099-01-15" } });
    expect(made.status).toBe(201);
    expect(made.body.alert).toMatchObject({ expiresOn: "2099-01-15", status: "active" });
    const { id } = made.body.alert;
    const past = await call("PUT", `/api/alerts/${id}`, ann, { alert: { ...alert, expiresOn: "2020-01-15" } });
    expect(past.body.alert.status).toBe("expired");
    expect((await call("GET", "/api/alerts", ann)).body.alerts[0].status).toBe("expired");
    const resumed = await call("PUT", `/api/alerts/${id}`, ann, { alert: { ...alert, expiresOn: "2099-02-01" } });
    expect(resumed.body.alert).toMatchObject({ expiresOn: "2099-02-01", status: "active" });
    const none = await call("PUT", `/api/alerts/${id}`, ann, { alert });
    expect(none.body.alert.expiresOn).toBeUndefined();
  });

  it("refuses an expiry that isn't a date, and an expired status, which is never set", async () => {
    expect((await call("POST", "/api/alerts", ann, { alert: { ...alert, expiresOn: "next friday" } })).status).toBe(400);
    expect((await call("POST", "/api/alerts", ann, { alert: { ...alert, status: "expired" } })).status).toBe(400);
    expect(store.list(ANN)).toEqual([]);
  });
});

describe("an alert's webhook (#197)", () => {
  const webhook = { url: "http://homeassistant.lan:8123/api/webhook/abc", body: '{"t":"{{ticker}}","p":{{close}}}' };

  it("keeps an alert's webhook and answers it back", async () => {
    const made = await call("POST", "/api/alerts", ann, { alert: { ...alert, webhook: { ...webhook, url: ` ${webhook.url} ` } } });
    expect(made.status).toBe(201);
    expect(made.body.alert.webhook).toEqual(webhook);
    const { id } = made.body.alert;
    const cleared = await call("PUT", `/api/alerts/${id}`, ann, { alert });
    expect(cleared.body.alert.webhook).toBeUndefined();
  });

  it("refuses a webhook that isn't http(s), or goes to a link-local address", async () => {
    for (const url of ["ftp://example.com/x", "file:///etc/passwd", "http://169.254.169.254/latest", "http://user:pw@example.com/"]) {
      const res = await call("POST", "/api/alerts", ann, { alert: { ...alert, webhook: { url, body: "" } } });
      expect(res.status).toBe(400);
    }
    expect(store.list(ANN)).toEqual([]);
  });

  it("sends a sample to the webhook with the placeholders filled, tried once", async () => {
    const res = await call("POST", "/api/alerts/webhook/test", ann, { ...webhook, symbol: "MSFT", price: 412.5 });
    expect(res.body).toEqual({ ok: true, message: "Sent a sample to your webhook." });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(webhook.url);
    expect(sent[0].init.body).toBe('{"t":"MSFT","p":412.5}');
    expect((sent[0].init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("says why a sample failed, trying it only once", async () => {
    answer = () => new Response("down", { status: 503 });
    const res = await call("POST", "/api/alerts/webhook/test", ann, webhook);
    expect(res.body).toEqual({ ok: false, message: "Couldn't send it: the webhook answered 503." });
    expect(sent).toHaveLength(1);
  });

  it("never tests a host that resolves to a link-local address, and refuses a bad URL", async () => {
    const res = await call("POST", "/api/alerts/webhook/test", ann, { url: "http://metadata.example/x", body: "" });
    expect(res.body.ok).toBe(false);
    expect(sent).toEqual([]);
    expect((await call("POST", "/api/alerts/webhook/test", ann, { url: "gopher://x", body: "" })).status).toBe(400);
  });
});

describe("alerts on a line Drawing (#166)", () => {
  const T = NOW / 1000;
  const trend: Drawing = {
    id: "d-trend",
    symbol: "AAPL",
    tool: "trend",
    // 100 an hour ago, 110 now.
    points: [
      { time: T - 3600, price: 100 },
      { time: T - 1800, price: 105 },
    ],
    style: { color: "#4fc3f7", width: 2, dash: "solid" },
    locked: false,
    hidden: false,
  };
  const onTrend = { ...alert, conditions: [{ condition: "crossing-up", target: { kind: "drawing", drawingId: "d-trend" } }] };

  it("makes one on the User's line, priced where the line is now, and answers the line's level", async () => {
    drawings.put(ANN, trend);
    const made = await call("POST", "/api/alerts", ann, { alert: onTrend });
    expect(made.status).toBe(201);
    expect(made.body.alert.conditions).toEqual([{ condition: "crossing-up", target: { kind: "drawing", drawingId: "d-trend" }, price: 110, line: { tool: "trend", level: 110 } }]);
    // Moved: the list answers where it is now.
    drawings.put(ANN, { ...trend, points: [{ time: T - 3600, price: 120 }, trend.points[1]] });
    expect((await call("GET", "/api/alerts?symbol=AAPL", ann)).body.alerts[0].conditions[0].line).toEqual({ tool: "trend", level: 90 });
  });

  it("refuses one on a Drawing that isn't the User's line on the symbol", async () => {
    drawings.put(BEA, trend);
    expect((await call("POST", "/api/alerts", ann, { alert: onTrend })).status).toBe(400);
    drawings.put(ANN, { ...trend, symbol: "MSFT" });
    expect((await call("POST", "/api/alerts", ann, { alert: onTrend })).status).toBe(400);
    drawings.put(ANN, { ...trend, tool: "rect" });
    const res = await call("POST", "/api/alerts", ann, { alert: onTrend });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/line Drawing/);
    expect(store.list(ANN)).toEqual([]);
  });

  it("answers a null line for an alert whose Drawing is gone, or on another symbol now", async () => {
    drawings.put(ANN, trend);
    await call("POST", "/api/alerts", ann, { alert: onTrend });
    drawings.put(ANN, { ...trend, symbol: "MSFT" });
    expect((await call("GET", "/api/alerts", ann)).body.alerts[0].conditions[0].line).toBeNull();
    drawings.remove(ANN, "d-trend");
    expect((await call("GET", "/api/alerts", ann)).body.alerts[0].conditions[0].line).toBeNull();
  });
});

describe("alerts on an Indicator (#171)", () => {
  const sma = (length: number) => ({ indicator: "sma", params: { length }, output: "sma" });
  const cross = on({ condition: "crossing", target: { kind: "indicator", of: sma(20), against: sma(50) } });

  it("makes one on two Indicators' lines, keeping their parameters resolved, and names the lines", async () => {
    const made = await call("POST", "/api/alerts", ann, {
      alert: on({ condition: "crossing", target: { kind: "indicator", of: { indicator: "sma", params: {}, output: "sma" }, against: sma(50) } }),
    });
    expect(made.status).toBe(201);
    expect(made.body.alert.conditions[0]).toMatchObject({
      price: 0,
      target: { kind: "indicator", of: sma(20), against: sma(50) },
      indicator: { of: "SMA 20", against: "SMA 50", paused: null },
    });
    expect(store.list(ANN)[0].conditions[0].target).toEqual({ kind: "indicator", of: sma(20), against: sma(50) });
  });

  it("makes one on the price crossing a line, and one on a line crossing a level", async () => {
    const onPrice = await call("POST", "/api/alerts", ann, { alert: on({ target: { kind: "indicator", of: "price", against: sma(20) } }) });
    expect(onPrice.body.alert.conditions[0]).toMatchObject({ price: 0, indicator: { of: null, against: "SMA 20", paused: null } });
    const rsi = { indicator: "rsi", params: { length: 14 }, output: "rsi" };
    const onLevel = await call("POST", "/api/alerts", ann, { alert: on({ price: 70, target: { kind: "indicator", of: rsi, against: "level" } }) });
    expect(onLevel.body.alert.conditions[0]).toMatchObject({ price: 70, indicator: { of: "RSI 14", against: null, paused: null } });
  });

  it("refuses one on an Indicator there isn't, an output it hasn't, parameters it can't take, or the price against a level", async () => {
    const refused = async (target: unknown) => {
      const res = await call("POST", "/api/alerts", ann, { alert: on({ target }) });
      expect(res.status).toBe(400);
      return res.body.error as string;
    };
    expect(await refused({ kind: "indicator", of: { indicator: "nope", params: {}, output: "x" }, against: "level" })).toMatch(/no Indicator "nope"/);
    expect(await refused({ kind: "indicator", of: "price", against: { indicator: "sma", params: {}, output: "ema" } })).toMatch(/no output "ema"/);
    expect(await refused({ kind: "indicator", of: "price", against: sma(0) })).toMatch(/Length must be/);
    // #174: MACD's fast length must be shorter than its slow one.
    const macd = (fast: number, slow: number) => ({ indicator: "macd", params: { fast, slow }, output: "macd" });
    expect(await refused({ kind: "indicator", of: macd(26, 26), against: "level" })).toBe("MACD: Fast length must be less than Slow length.");
    expect(await refused({ kind: "indicator", of: macd(30, 26), against: "level" })).toBe("MACD: Fast length must be less than Slow length.");
    expect(await refused({ kind: "indicator", of: "price", against: "level" })).toMatch(/at least one of its lines/);
    expect(await refused({ kind: "indicator", of: "price" })).toMatch(/other line/);
    expect(store.list(ANN)).toEqual([]);
  });

  it("edits the lines an alert watches, and their parameters, checked as a new alert's are (#180)", async () => {
    const made = await call("POST", "/api/alerts", ann, { alert: cross });
    const id = made.body.alert.id as string;
    const put = (target: unknown, change: Record<string, unknown> = {}) => call("PUT", `/api/alerts/${id}`, ann, { alert: on({ ...change, target }) });
    // A line against a level now: an RSI with its length changed, through 70.
    const rsi = { indicator: "rsi", params: { length: 9 }, output: "rsi" };
    const onLevel = await put({ kind: "indicator", of: rsi, against: "level" }, { price: 70 });
    expect(onLevel.status).toBe(200);
    expect(onLevel.body.alert.conditions[0]).toMatchObject({ price: 70, target: { kind: "indicator", of: rsi, against: "level" }, indicator: { of: "RSI 9", against: null } });
    // The price against a line, its parameters kept resolved; the level goes.
    const onPrice = await put({ kind: "indicator", of: "price", against: { indicator: "ema", params: {}, output: "ema" } }, { price: 70 });
    expect(onPrice.body.alert.conditions[0]).toMatchObject({ price: 0, target: { against: { indicator: "ema", params: { length: 20 }, output: "ema" } }, indicator: { of: null, against: "EMA 20" } });
    // Refused as a new alert is, keeping the alert as it was.
    const refused = async (target: unknown) => {
      const res = await put(target);
      expect(res.status).toBe(400);
      return res.body.error as string;
    };
    expect(await refused({ kind: "indicator", of: { indicator: "nope", params: {}, output: "x" }, against: "level" })).toMatch(/no Indicator "nope"/);
    expect(await refused({ kind: "indicator", of: "price", against: { indicator: "sma", params: {}, output: "ema" } })).toMatch(/no output "ema"/);
    expect(await refused({ kind: "indicator", of: "price", against: sma(0) })).toMatch(/Length must be/);
    const macd = (fast: number, slow: number) => ({ indicator: "macd", params: { fast, slow }, output: "macd" });
    expect(await refused({ kind: "indicator", of: macd(26, 26), against: "level" })).toBe("MACD: Fast length must be less than Slow length.");
    expect(await refused({ kind: "indicator", of: "price", against: "level" })).toMatch(/at least one of its lines/);
    expect(store.get(ANN, id)!.conditions[0].target).toEqual({ kind: "indicator", of: "price", against: { indicator: "ema", params: { length: 20 }, output: "ema" } });
  });

  it("starts an alert's watch afresh when its lines are edited (#180)", async () => {
    const made = await call("POST", "/api/alerts", ann, { alert: { ...cross, firing: "once-per-bar" } });
    const [checked] = store.active();
    store.recordWatch(checked, { lastFiredBar: "2026-12-29", conditions: [{ lastPrice: 199 }] });
    await call("PUT", `/api/alerts/${made.body.alert.id}`, ann, { alert: on({ condition: "crossing", target: { kind: "indicator", of: sma(5), against: sma(20) } }, { firing: "once-per-bar" }) });
    const [after] = store.active();
    expect(after.state).toEqual({ lastFiredBar: null, conditions: [] });
    expect(after.revision).toBe(checked.revision + 1);
  });

  it("says an alert on a Plugin's Indicator is paused while the Plugin is switched off, keeps it, and lets it be edited", async () => {
    const momentum = { indicator: "example:momentum", params: { length: 5 }, output: "value" };
    const made = await call("POST", "/api/alerts", ann, { alert: on({ price: 0, target: { kind: "indicator", of: momentum, against: "level" } }) });
    expect(made.body.alert.conditions[0].indicator).toEqual({ of: "Momentum 5", against: null, paused: null });
    exampleOn = false;
    const listed = await call("GET", "/api/alerts?symbol=AAPL", ann);
    expect(listed.body.alerts).toEqual([
      expect.objectContaining({ status: "active", conditions: [expect.objectContaining({ indicator: { of: "Momentum 5", against: null, paused: "paused: the example Plugin is switched off" } })] }),
    ]);
    const edited = await call("PUT", `/api/alerts/${made.body.alert.id}`, ann, { alert: on({ price: 0, target: { kind: "indicator", of: momentum, against: "level" } }, { status: "paused" }) });
    expect(edited.status).toBe(200);
    exampleOn = true;
    expect((await call("GET", "/api/alerts", ann)).body.alerts[0].conditions[0].indicator.paused).toBeNull();
  });
});

describe("alerts of several conditions (#200)", () => {
  const T = NOW / 1000;
  const hline: Drawing = {
    id: "d-hline",
    symbol: "AAPL",
    tool: "hline",
    points: [{ time: T - 3600, price: 190 }],
    style: { color: "#4fc3f7", width: 2, dash: "solid" },
    locked: false,
    hidden: false,
  };
  const sma200 = { indicator: "sma", params: {}, output: "sma" };
  const rsi = { indicator: "rsi", params: { length: 14 }, output: "rsi" };
  const several = {
    ...alert,
    conditions: [
      { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma200 } },
      { condition: "less-than", price: 30, target: { kind: "indicator", of: rsi, against: "level" } },
      { condition: "crossing-up", target: { kind: "drawing", drawingId: "d-hline" } },
      { condition: "greater-than", price: 150, symbol: "AAPL" },
    ],
  };

  it("makes one, resolving each condition, and answers each with its line or its Indicator's names", async () => {
    drawings.put(ANN, hline);
    const made = await call("POST", "/api/alerts", ann, { alert: several });
    expect(made.status).toBe(201);
    expect(made.body.alert.conditions).toEqual([
      { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: { ...sma200, params: { length: 20 } } }, indicator: { of: null, against: "SMA 20", paused: null } },
      { condition: "less-than", price: 30, target: { kind: "indicator", of: rsi, against: "level" }, indicator: { of: "RSI 14", against: null, paused: null } },
      { condition: "crossing-up", price: 190, target: { kind: "drawing", drawingId: "d-hline" }, line: { tool: "hline", level: 190 } },
      // A condition's symbol is the alert's: it isn't kept.
      { condition: "greater-than", price: 150 },
    ]);
    expect(store.list(ANN)[0].conditions).toHaveLength(4);
  });

  it("refuses more than five conditions, or one on another symbol, and stores nothing", async () => {
    const six = { ...alert, conditions: Array.from({ length: 6 }, (_, i) => ({ condition: "greater-than", price: 100 + i })) };
    const tooMany = await call("POST", "/api/alerts", ann, { alert: six });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toBe("A Price Alert joins at most 5 conditions.");
    expect((await call("POST", "/api/alerts", ann, { alert: { ...six, conditions: six.conditions.slice(0, 5) } })).status).toBe(201);
    store.remove(ANN, store.list(ANN)[0].id);

    const otherSymbol = await call("POST", "/api/alerts", ann, { alert: { ...alert, conditions: [crossUp, { condition: "less-than", price: 400, symbol: "MSFT" }] } });
    expect(otherSymbol.status).toBe(400);
    expect(otherSymbol.body.error).toBe("Condition 2: A Price Alert's conditions are all on its symbol, AAPL.");
    // A line on another symbol is refused as an alert's one line is.
    drawings.put(ANN, { ...hline, symbol: "MSFT" });
    const otherLine = await call("POST", "/api/alerts", ann, { alert: several });
    expect(otherLine.status).toBe(400);
    expect(otherLine.body.error).toMatch(/^Condition 3: There's no such line Drawing on AAPL/);
    expect((await call("POST", "/api/alerts", ann, { alert: { ...alert, conditions: [] } })).status).toBe(400);
    expect(store.list(ANN)).toEqual([]);
  });

  it("starts the alert watching afresh when it is edited", async () => {
    const both = { ...alert, firing: "once-per-bar", conditions: [crossUp, { condition: "greater-than", price: 150 }] };
    const made = await call("POST", "/api/alerts", ann, { alert: both });
    const [checked] = store.active();
    store.recordWatch(checked, { lastFiredBar: "1D:2026-12-29", conditions: [{ lastPrice: 201, crossedInBar: "1D:2026-12-29" }, { lastPrice: 201 }] });
    expect(store.active()[0].state.conditions).toHaveLength(2);
    // Removing a condition, as the form does.
    const edited = await call("PUT", `/api/alerts/${made.body.alert.id}`, ann, { alert: { ...both, conditions: [crossUp] } });
    expect(edited.body.alert.conditions).toEqual([crossUp]);
    const [after] = store.active();
    expect(after.state).toEqual({ lastFiredBar: null, conditions: [] });
    expect(after.revision).toBe(checked.revision + 1);
  });
});

describe("Watchlist alerts (#201)", () => {
  const { symbol: _symbol, ...unnamed } = alert;
  const tech = (userId = ANN) => {
    const made = watchlists.create(userId, "Tech", ["AAPL", "MSFT", "NVDA"]);
    if (typeof made === "string") throw new Error(made);
    return made;
  };
  const rsiBelow30 = {
    condition: "crossing-down",
    price: 30,
    target: { kind: "indicator", of: { indicator: "rsi", params: {}, output: "rsi" }, against: "level" },
  };

  it("makes one on a Watchlist of the User's, answered with the list as it is now and on no symbol's list", async () => {
    const list = tech();
    const made = await call("POST", "/api/alerts", ann, { alert: { ...unnamed, watchlistId: list.id, conditions: [crossUp, rsiBelow30] } });
    expect(made.status).toBe(201);
    expect(made.body.alert).toMatchObject({ watchlistId: list.id, watchlist: { id: list.id, name: "Tech", symbols: 3 }, allHours: false });
    expect(made.body.alert.symbol).toBeUndefined();
    expect(made.body.alert.conditions[1]).toMatchObject({ target: { of: { params: { length: 14 } } }, indicator: { of: "RSI 14", against: null, paused: null } });
    expect((await call("GET", "/api/alerts?symbol=AAPL", ann)).body.alerts).toEqual([]);
    watchlists.update(ANN, list.id, { symbols: ["AAPL"] });
    expect((await call("GET", "/api/alerts", ann)).body.alerts[0].watchlist).toEqual({ id: list.id, name: "Tech", symbols: 1 });
  });

  it("refuses a symbol and a Watchlist both, a Watchlist that isn't the User's, and a condition on a Drawing or naming a symbol", async () => {
    const list = tech();
    const bea = tech(BEA);
    const refused = [
      { ...alert, watchlistId: list.id },
      { ...unnamed, watchlistId: bea.id },
      { ...unnamed, watchlistId: 0 },
      { ...unnamed, watchlistId: list.id, conditions: [{ ...crossUp, target: { kind: "drawing", drawingId: "d1" } }] },
      { ...unnamed, watchlistId: list.id, conditions: [{ ...crossUp, symbol: "AAPL" }] },
    ];
    const errors = [];
    for (const body of refused) {
      const res = await call("POST", "/api/alerts", ann, { alert: body });
      expect(res.status).toBe(400);
      errors.push(res.body.error);
    }
    expect(errors).toEqual([
      "A Price Alert names a symbol or a Watchlist, not both.",
      "There's no such Watchlist of yours.",
      "A Watchlist alert names one of your Watchlists by its id.",
      "A Watchlist alert's conditions are on the price or an Indicator: a line Drawing is on one symbol.",
      "A Watchlist alert's conditions are on each symbol on its Watchlist: they name no symbol.",
    ]);
    expect(store.list(ANN)).toEqual([]);
  });

  it("answers one whose Watchlist is gone with none", async () => {
    store.create(ANN, { ...(unnamed as Omit<PriceAlertInput, "conditions">), conditions: [{ condition: "crossing-up", price: 200 }], watchlistId: 999 });
    expect((await call("GET", "/api/alerts", ann)).body.alerts[0]).toMatchObject({ watchlistId: 999, watchlist: null });
  });
});

// #211: an alert's symbol may be a Spread's normalized expression, whose value (and so its level)
// may be 0 or less.
describe("alerts on a Spread (#211)", () => {
  it("makes one on a Spread's normalized expression, at a level of 0 or less, and lists it there", async () => {
    const made = await call("POST", "/api/alerts", ann, { alert: on({ price: -12.5 }, { symbol: "AAPL - MSFT" }) });
    expect(made.status).toBe(201);
    expect(made.body.alert).toMatchObject({ symbol: "AAPL - MSFT", conditions: [{ condition: "crossing-up", price: -12.5 }] });
    expect((await call("GET", `/api/alerts?symbol=${encodeURIComponent("AAPL - MSFT")}`, ann)).body.alerts).toHaveLength(1);
  });

  it("refuses an expression not as the server normalizes it, and a ticker's level of 0 or less", async () => {
    for (const symbol of ["AAPL/SPY", "aapl / spy", "AAPL  /  SPY", "(AAPL - MSFT)"]) {
      expect((await call("POST", "/api/alerts", ann, { alert: on({}, { symbol }) })).status, symbol).toBe(400);
    }
    expect((await call("POST", "/api/alerts", ann, { alert: on({ price: -1 }) })).status).toBe(400);
    expect(store.list(ANN)).toEqual([]);
  });

  it("makes one on the Spread's line where its level is below 0", async () => {
    const T = NOW / 1000;
    drawings.put(ANN, {
      id: "d-spread",
      symbol: "AAPL - MSFT",
      tool: "hline",
      points: [{ time: T - 3600, price: -160.256 }],
      style: { color: "#4fc3f7", width: 2, dash: "solid" },
      locked: false,
      hidden: false,
    });
    const made = await call("POST", "/api/alerts", ann, {
      alert: { ...alert, symbol: "AAPL - MSFT", conditions: [{ condition: "crossing-up", target: { kind: "drawing", drawingId: "d-spread" } }] },
    });
    expect(made.status).toBe(201);
    expect(made.body.alert.conditions[0]).toMatchObject({ price: -160.26, line: { tool: "hline", level: -160.256 } });
  });
});
