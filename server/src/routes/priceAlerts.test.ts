import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { memorySettingsStore, setSettingsStore, setStoredSetting } from "../config.js";
import type { Fetch } from "../priceAlerts/delivery.js";
import { openPriceAlertStore, type PriceAlertStore } from "../priceAlerts/store.js";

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
let app: express.Express;
let sent: Array<{ url: string; init: RequestInit }>;
let answer: () => Response;

const as = (session: string) => ({ "x-api-key": API_KEY, "x-session-id": session });
const ann = as("ann-session");
const bea = as("bea-session");

const alert = {
  symbol: "AAPL",
  condition: "crossing-up",
  price: 200,
  firing: "once",
  interval: "1D",
  sessions: ["core"],
  note: "Breakout",
  status: "active",
};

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
  setSettingsStore(memorySettingsStore());
  sent = [];
  answer = () => new Response("{}", { status: 200 });
  const fakeFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    return answer();
  });
  app = express();
  app.use(express.json());
  mountPriceAlertRoutes(app, { store, allHours: (s) => s === "BTC", fetch: fakeFetch as unknown as Fetch });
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
    const res = await call("POST", "/api/alerts", ann, { alert: { ...alert, condition: "touching" } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/condition/);
    expect(store.list(ANN)).toEqual([]);
  });

  it("pauses, edits and deletes an alert", async () => {
    const { id } = (await call("POST", "/api/alerts", ann, { alert })).body.alert;
    const paused = await call("PUT", `/api/alerts/${id}`, ann, { alert: { ...alert, status: "paused" } });
    expect(paused.body.alert.status).toBe("paused");
    const edited = await call("PUT", `/api/alerts/${id}`, ann, { alert: { ...alert, price: 210, condition: "less-than" } });
    expect(edited.body.alert).toMatchObject({ id, price: 210, condition: "less-than", status: "active" });
    expect((await call("DELETE", `/api/alerts/${id}`, ann)).status).toBe(204);
    expect((await call("DELETE", `/api/alerts/${id}`, ann)).status).toBe(404);
  });

  it("never shows or changes another User's alerts or notices", async () => {
    const { id } = (await call("POST", "/api/alerts", ann, { alert })).body.alert;
    store.recordFire(store.active()[0], { lastPrice: 201, lastFiredBar: null }, { price: 201, source: "nasdaq", delayed: false, at: Date.now() }, "fired");
    expect((await call("GET", "/api/alerts", bea)).body).toEqual({ alerts: [] });
    expect((await call("PUT", `/api/alerts/${id}`, bea, { alert })).status).toBe(404);
    expect((await call("DELETE", `/api/alerts/${id}`, bea)).status).toBe(404);
    expect((await call("GET", "/api/alerts/notices", bea)).body).toEqual({ notices: [], unseen: 0 });
    expect((await call("POST", "/api/alerts/notices/seen", bea, {})).status).toBe(204);
    expect((await call("GET", "/api/alerts/notices", ann)).body.unseen).toBe(1);
  });

  it("lists the notices of the alerts that fired and marks them seen", async () => {
    await call("POST", "/api/alerts", ann, { alert });
    store.recordFire(store.active()[0], { lastPrice: 201, lastFiredBar: null }, { price: 201, source: "nasdaq", delayed: true, at: Date.now() }, "AAPL crossed up through 200.00: 201.00 from Nasdaq, delayed.");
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
