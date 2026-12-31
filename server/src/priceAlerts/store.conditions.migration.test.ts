import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIndicatorRegistry } from "../indicators/registry.js";
import { checkPriceAlerts } from "./job.js";
import { conditionListOfRow, openPriceAlertStore } from "./store.js";

// Proves the Price Alert store brings alerts kept before #199, with one condition's fields on the
// alert itself, to a condition list of that one, their checker state to that condition's memory,
// once, however often the store is opened. Seeded with sqlite directly, as #198's store wrote them.
const ANN = 1;
const CORE = Date.parse("2026-12-29T15:00:00Z"); // 10:00 ET

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eldorado-alerts-conditions-migration-"));
  path = join(dir, "terminal.db");
  const seed = new Database(path);
  seed.exec(`
    CREATE TABLE price_alerts (
      user_id INTEGER NOT NULL,
      id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      status TEXT NOT NULL,
      data TEXT NOT NULL,
      state TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      triggered_at TEXT,
      last_fired_at TEXT,
      PRIMARY KEY (user_id, id)
    );
  `);
  const insert = seed.prepare(
    "INSERT INTO price_alerts (user_id, id, symbol, status, data, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'then', 'then')"
  );
  const common = { symbol: "AAPL", firing: "once", interval: "1D", sessions: ["core"], note: "" };
  insert.run(ANN, "on-price", "AAPL", "active", JSON.stringify({ ...common, condition: "crossing", price: 200, webhook: { url: "http://n8n.lan/hook", body: "" } }), JSON.stringify({ lastPrice: 199, lastFiredBar: null }));
  insert.run(
    ANN,
    "on-line",
    "AAPL",
    "paused",
    JSON.stringify({ ...common, condition: "crossing-up", price: 105, target: { kind: "drawing", drawingId: "d-line" }, expiresOn: "2099-01-15" }),
    JSON.stringify({ lastPrice: 104, lastFiredBar: "1D:2026-12-28", lastLevel: 105, lineKey: "trend:a" })
  );
  const sma = (length: number) => ({ indicator: "sma", params: { length }, output: "sma" });
  insert.run(
    ANN,
    "on-indicator",
    "AAPL",
    "triggered",
    JSON.stringify({ ...common, condition: "crossing-up", price: 0, target: { kind: "indicator", of: sma(20), against: sma(50) } }),
    JSON.stringify({ lastPrice: 180, lastFiredBar: "1D:2026-12-28" })
  );
  insert.run(ANN, "fresh", "AAPL", "active", JSON.stringify({ ...common, condition: "greater-than", price: 300 }), JSON.stringify({ lastPrice: null, lastFiredBar: null }));
  seed.close();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rows = (db: Database.Database) => db.prepare("SELECT id, data, state FROM price_alerts ORDER BY rowid").all();

describe("alerts kept before condition lists (#199)", () => {
  it("are moved to a list of their one condition, with their state as its memory", () => {
    const db = new Database(path);
    const store = openPriceAlertStore(db, () => CORE);
    const [onPrice, onLine, onIndicator, fresh] = store.list(ANN);
    expect(onPrice).toMatchObject({ conditions: [{ condition: "crossing", price: 200 }], webhook: { url: "http://n8n.lan/hook", body: "" }, status: "active" });
    expect(onPrice).not.toHaveProperty("condition");
    expect(onPrice).not.toHaveProperty("price");
    expect(onLine).toMatchObject({
      conditions: [{ condition: "crossing-up", price: 105, target: { kind: "drawing", drawingId: "d-line" } }],
      status: "paused",
      expiresOn: "2099-01-15",
    });
    expect(onLine).not.toHaveProperty("target");
    expect(onIndicator).toMatchObject({
      conditions: [{ condition: "crossing-up", price: 0, target: { kind: "indicator", of: { indicator: "sma", params: { length: 20 } }, against: { params: { length: 50 } } } }],
      status: "triggered",
    });
    expect(fresh.conditions).toEqual([{ condition: "greater-than", price: 300 }]);
    expect(store.onDrawing(ANN, "d-line").map((a) => a.id)).toEqual(["on-line"]);
    const states = Object.fromEntries(store.active().map((c) => [c.alert.id, c.state]));
    expect(states).toEqual({ "on-price": { lastFiredBar: null, conditions: [{ lastPrice: 199 }] }, fresh: { lastFiredBar: null, conditions: [] } });
    const lineState = JSON.parse((db.prepare("SELECT state FROM price_alerts WHERE id = 'on-line'").get() as { state: string }).state);
    expect(lineState).toEqual({ lastFiredBar: "1D:2026-12-28", conditions: [{ lastPrice: 104, lastLevel: 105, lineKey: "trend:a" }] });
    const indicatorState = JSON.parse((db.prepare("SELECT state FROM price_alerts WHERE id = 'on-indicator'").get() as { state: string }).state);
    expect(indicatorState).toEqual({ lastFiredBar: "1D:2026-12-28", conditions: [{ lastPrice: 180 }] });
    db.close();
  });

  it("are moved once: opening the store again changes nothing", () => {
    const first = new Database(path);
    openPriceAlertStore(first);
    const moved = rows(first);
    first.close();
    const again = new Database(path);
    openPriceAlertStore(again);
    expect(rows(again)).toEqual(moved);
    again.close();
  });

  it("keep their crossing memory: one that last saw 199 fires on 201", async () => {
    const db = new Database(path);
    const store = openPriceAlertStore(db);
    const fired = await checkPriceAlerts({
      store,
      drawing: () => null,
      watchlist: () => null,
      quotes: async () => new Map([["AAPL", { price: 201, source: "nasdaq", time: null }]]),
      allHours: () => false,
      channels: () => ({}),
      deliver: async () => ({}),
      sendWebhook: async () => ({ ok: true }),
      indicators: { registry: createIndicatorRegistry(), readHistory: () => Promise.reject(new Error("no bars")) },
      now: () => CORE,
      log: () => {},
    });
    expect(fired.map((n) => [n.alertId, n.message])).toEqual([["on-price", "AAPL crossed 200.00: 201.00 from Nasdaq, real-time."]]);
    db.close();
  });
});

describe("conditionListOfRow", () => {
  it("leaves a row already moved as it is", () => {
    const data = { symbol: "AAPL", conditions: [{ condition: "crossing", price: 200 }] };
    const state = { lastFiredBar: null, conditions: [{ lastPrice: 199 }] };
    expect(conditionListOfRow(data, state)).toEqual({ data, state });
  });
});
