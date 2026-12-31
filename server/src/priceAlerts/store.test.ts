import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PriceAlertInput } from "./alerts.js";
import { ALERTS_PER_USER, NOTICES_KEPT, openPriceAlertStore } from "./store.js";

// Where Price Alerts are kept (#165): each User's own, in terminal.db, through a restart.
const ANN = 1;
const BEA = 2;
const input: PriceAlertInput = {
  symbol: "AAPL",
  condition: "crossing",
  price: 200,
  firing: "once",
  interval: "1D",
  sessions: ["core"],
  note: "",
  status: "active",
};
const fire = { price: 201, source: "nasdaq", delayed: false, at: Date.parse("2026-12-29T15:00:00Z") };

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eldorado-alerts-store-"));
  path = join(dir, "terminal.db");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the Price Alert store", () => {
  it("keeps alerts and notices through a restart", () => {
    let db = new Database(path);
    let store = openPriceAlertStore(db);
    const made = store.create(ANN, input)!;
    const [checked] = store.active();
    store.recordFire(checked, { lastPrice: 201, lastFiredBar: null }, fire, "AAPL crossed 200.00");
    db.close();

    db = new Database(path);
    store = openPriceAlertStore(db);
    expect(store.list(ANN)).toEqual([expect.objectContaining({ id: made.id, symbol: "AAPL", status: "triggered" })]);
    expect(store.notices(ANN)).toEqual({ unseen: 1, notices: [expect.objectContaining({ alertId: made.id, message: "AAPL crossed 200.00" })] });
    db.close();
  });

  it("shows no User another's alerts or notices, nor lets them change one", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const anns = store.create(ANN, input)!;
    store.recordFire(store.active()[0], { lastPrice: 201, lastFiredBar: null }, fire, "fired");
    expect(store.list(BEA)).toEqual([]);
    expect(store.get(BEA, anns.id)).toBeNull();
    expect(store.update(BEA, anns.id, { ...input, price: 1 })).toBeNull();
    expect(store.remove(BEA, anns.id)).toBe(false);
    expect(store.notices(BEA)).toEqual({ notices: [], unseen: 0 });
    store.markSeen(BEA);
    expect(store.notices(ANN).unseen).toBe(1);
    db.close();
  });

  it("makes a once alert triggered when it fires, and keeps a once-per-bar one active", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    store.create(ANN, input);
    store.create(ANN, { ...input, firing: "once-per-bar" });
    for (const checked of store.active()) store.recordFire(checked, { lastPrice: 201, lastFiredBar: "x" }, fire, "fired");
    expect(store.list(ANN).map((a) => a.status)).toEqual(["triggered", "active"]);
    expect(store.list(ANN)[0].triggeredAt).toBe(new Date(fire.at).toISOString());
    expect(store.active().map((c) => c.state)).toEqual([{ lastPrice: 201, lastFiredBar: "x" }]);
    db.close();
  });

  it("never records a check of an alert the User has since edited, paused or deleted", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const a = store.create(ANN, input)!;
    const b = store.create(ANN, input)!;
    const [checkedA, checkedB] = store.active();
    store.update(ANN, a.id, { ...input, status: "paused" });
    store.remove(ANN, b.id);
    expect(store.recordFire(checkedA, { lastPrice: 1, lastFiredBar: null }, fire, "late")).toBeNull();
    expect(store.recordFire(checkedB, { lastPrice: 1, lastFiredBar: null }, fire, "late")).toBeNull();
    expect(store.notices(ANN).notices).toEqual([]);
    expect(store.get(ANN, a.id)!.status).toBe("paused");
    db.close();
  });

  it("forgets what the checks saw when the User edits an alert", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const a = store.create(ANN, input)!;
    store.recordWatch(store.active()[0], { lastPrice: 199, lastFiredBar: null });
    expect(store.active()[0].state.lastPrice).toBe(199);
    store.update(ANN, a.id, { ...input, price: 210 });
    expect(store.active()[0].state).toEqual({ lastPrice: null, lastFiredBar: null });
    db.close();
  });

  it("caps a User's alerts and keeps their latest notices", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    for (let i = 0; i < ALERTS_PER_USER; i++) store.create(ANN, { ...input, firing: "once-per-bar" });
    expect(store.create(ANN, input)).toBeNull();
    expect(store.create(BEA, input)).not.toBeNull();
    const [checked] = store.active();
    for (let i = 0; i < NOTICES_KEPT + 5; i++) store.recordFire(checked, { lastPrice: 1, lastFiredBar: String(i) }, fire, `fire ${i}`);
    const { notices } = store.notices(ANN, 1000);
    expect(notices).toHaveLength(NOTICES_KEPT);
    expect(notices[0].message).toBe(`fire ${NOTICES_KEPT + 4}`);
    db.close();
  });

  it("marks notices seen up to one, or all", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    store.create(ANN, { ...input, firing: "once-per-bar" });
    const [checked] = store.active();
    const first = store.recordFire(checked, { lastPrice: 1, lastFiredBar: "a" }, fire, "one")!;
    store.recordFire(checked, { lastPrice: 1, lastFiredBar: "b" }, fire, "two");
    store.markSeen(ANN, first.id);
    expect(store.notices(ANN).unseen).toBe(1);
    store.markSeen(ANN);
    expect(store.notices(ANN).unseen).toBe(0);
    db.close();
  });
});

describe("an alert's expiry (#198)", () => {
  it("answers an alert past its expiry as expired and leaves it out of the active ones, keeping what the User set", () => {
    let now = Date.parse("2027-01-15T20:00:00Z");
    const store = openPriceAlertStore(new Database(":memory:"), () => now);
    const made = store.create(ANN, { ...input, expiresOn: "2027-01-15" })!;
    const paused = store.create(ANN, { ...input, status: "paused", expiresOn: "2027-01-15" })!;
    expect(made.status).toBe("active");
    expect(store.active().map((c) => c.alert.id)).toEqual([made.id]);
    now = Date.parse("2027-01-16T05:00:00Z"); // midnight New York time
    expect(store.list(ANN).map((a) => a.status)).toEqual(["expired", "expired"]);
    expect(store.get(ANN, made.id)!.status).toBe("expired");
    expect(store.active()).toEqual([]);
    // Resumed with a new date, it is active and checked again.
    store.update(ANN, made.id, { ...input, expiresOn: "2027-01-22" });
    expect(store.active().map((c) => c.alert.id)).toEqual([made.id]);
    expect(store.get(ANN, paused.id)!.status).toBe("expired");
  });
});

describe("alerts on a line Drawing (#166)", () => {
  const T0 = Date.parse("2026-12-29T14:00:00Z") / 1000;
  const trend = { id: "d-line", tool: "trend", points: [{ time: T0, price: 100 }, { time: T0 + 3600, price: 110 }] };
  const onLine: PriceAlertInput = { ...input, price: 105, target: { kind: "drawing", drawingId: "d-line" } };

  it("names the Drawing, and lists a User's alerts on it", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const a = store.create(ANN, onLine)!;
    store.create(ANN, input);
    store.create(BEA, onLine);
    expect(a.target).toEqual({ kind: "drawing", drawingId: "d-line" });
    expect(store.onDrawing(ANN, "d-line").map((x) => x.id)).toEqual([a.id]);
    expect(store.get(ANN, store.list(ANN)[1].id)!.target).toBeUndefined();
    db.close();
  });

  it("deletes a deleted Drawing's alerts, or keeps them on the price where the line is then", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    store.create(ANN, onLine);
    store.create(BEA, onLine);
    expect(store.drawingDeleted(ANN, trend, false, T0 * 1000)).toEqual({ deleted: 1, kept: 0 });
    expect(store.list(ANN)).toEqual([]);
    expect(store.list(BEA)).toHaveLength(1);

    const kept = store.create(ANN, onLine)!;
    store.recordWatch(store.active().find((c) => c.alert.id === kept.id)!, { lastPrice: 104, lastFiredBar: null });
    // Two hours on, the line is at 120.
    expect(store.drawingDeleted(ANN, trend, true, (T0 + 7200) * 1000)).toEqual({ deleted: 0, kept: 1 });
    const after = store.get(ANN, kept.id)!;
    expect(after).toMatchObject({ price: 120, condition: "crossing", status: "active" });
    expect(after.target).toBeUndefined();
    expect(store.active().find((c) => c.alert.id === kept.id)!.state).toEqual({ lastPrice: null, lastFiredBar: null });
    db.close();
  });
});
