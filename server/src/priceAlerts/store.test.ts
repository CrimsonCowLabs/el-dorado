import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listed, type OneConditionAlert } from "./alerts.testSupport.js";
import { ALERTS_PER_USER, NOTICES_KEPT, openPriceAlertStore } from "./store.js";

// Where Price Alerts are kept (#165): each User's own, in terminal.db, through a restart.
const ANN = 1;
const BEA = 2;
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
    const made = store.create(ANN, listed(input))!;
    const [checked] = store.active();
    store.recordFire(checked, { lastFiredBar: null, conditions: [{ lastPrice: 201 }] }, fire, "AAPL crossed 200.00");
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
    const anns = store.create(ANN, listed(input))!;
    store.recordFire(store.active()[0], { lastFiredBar: null, conditions: [{ lastPrice: 201 }] }, fire, "fired");
    expect(store.list(BEA)).toEqual([]);
    expect(store.get(BEA, anns.id)).toBeNull();
    expect(store.update(BEA, anns.id, listed({ ...input, price: 1 }))).toBeNull();
    expect(store.remove(BEA, anns.id)).toBe(false);
    expect(store.notices(BEA)).toEqual({ notices: [], unseen: 0 });
    store.markSeen(BEA);
    expect(store.notices(ANN).unseen).toBe(1);
    db.close();
  });

  it("makes a once alert triggered when it fires, and keeps a once-per-bar one active", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    store.create(ANN, listed(input));
    store.create(ANN, listed({ ...input, firing: "once-per-bar" }));
    for (const checked of store.active()) store.recordFire(checked, { lastFiredBar: "x", conditions: [{ lastPrice: 201 }] }, fire, "fired");
    expect(store.list(ANN).map((a) => a.status)).toEqual(["triggered", "active"]);
    expect(store.list(ANN)[0].triggeredAt).toBe(new Date(fire.at).toISOString());
    expect(store.active().map((c) => c.state)).toEqual([{ lastFiredBar: "x", conditions: [{ lastPrice: 201 }] }]);
    db.close();
  });

  it("never records a check of an alert the User has since edited, paused or deleted", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const a = store.create(ANN, listed(input))!;
    const b = store.create(ANN, listed(input))!;
    const [checkedA, checkedB] = store.active();
    store.update(ANN, a.id, listed({ ...input, status: "paused" }));
    store.remove(ANN, b.id);
    expect(store.recordFire(checkedA, { lastFiredBar: null, conditions: [{ lastPrice: 1 }] }, fire, "late")).toBeNull();
    expect(store.recordFire(checkedB, { lastFiredBar: null, conditions: [{ lastPrice: 1 }] }, fire, "late")).toBeNull();
    expect(store.notices(ANN).notices).toEqual([]);
    expect(store.get(ANN, a.id)!.status).toBe("paused");
    db.close();
  });

  it("forgets what the checks saw when the User edits an alert", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const a = store.create(ANN, listed(input))!;
    store.recordWatch(store.active()[0], { lastFiredBar: null, conditions: [{ lastPrice: 199 }] });
    expect(store.active()[0].state.conditions[0].lastPrice).toBe(199);
    store.update(ANN, a.id, listed({ ...input, price: 210 }));
    expect(store.active()[0].state).toEqual({ lastFiredBar: null, conditions: [] });
    db.close();
  });

  it("caps a User's alerts and keeps their latest notices", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    for (let i = 0; i < ALERTS_PER_USER; i++) store.create(ANN, listed({ ...input, firing: "once-per-bar" }));
    expect(store.create(ANN, listed(input))).toBeNull();
    expect(store.create(BEA, listed(input))).not.toBeNull();
    const [checked] = store.active();
    for (let i = 0; i < NOTICES_KEPT + 5; i++) store.recordFire(checked, { lastFiredBar: String(i), conditions: [{ lastPrice: 1 }] }, fire, `fire ${i}`);
    const { notices } = store.notices(ANN, 1000);
    expect(notices).toHaveLength(NOTICES_KEPT);
    expect(notices[0].message).toBe(`fire ${NOTICES_KEPT + 4}`);
    db.close();
  });

  it("keeps a notice no alert made, such as a saved screen's (#203), in the User's list with the rest", () => {
    const store = openPriceAlertStore(new Database(":memory:"));
    const notice = store.recordNotice(ANN, "screen:s-1", 'Screen "Up" on Tech: 1 new match: AAPL', Date.parse("2026-12-29T22:00:00Z"));
    expect(notice).toMatchObject({ alertId: "screen:s-1", symbol: "", message: 'Screen "Up" on Tech: 1 new match: AAPL', firedAt: "2026-12-29T22:00:00.000Z", seen: false, deliveries: {} });
    expect(store.notices(ANN)).toEqual({ notices: [notice], unseen: 1 });
    expect(store.notices(BEA).notices).toEqual([]);
  });

  it("marks notices seen up to one, or all", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    store.create(ANN, listed({ ...input, firing: "once-per-bar" }));
    const [checked] = store.active();
    const first = store.recordFire(checked, { lastFiredBar: "a", conditions: [{ lastPrice: 1 }] }, fire, "one")!;
    store.recordFire(checked, { lastFiredBar: "b", conditions: [{ lastPrice: 1 }] }, fire, "two");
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
    const made = store.create(ANN, listed({ ...input, expiresOn: "2027-01-15" }))!;
    const paused = store.create(ANN, listed({ ...input, status: "paused", expiresOn: "2027-01-15" }))!;
    expect(made.status).toBe("active");
    expect(store.active().map((c) => c.alert.id)).toEqual([made.id]);
    now = Date.parse("2027-01-16T05:00:00Z"); // midnight New York time
    expect(store.list(ANN).map((a) => a.status)).toEqual(["expired", "expired"]);
    expect(store.get(ANN, made.id)!.status).toBe("expired");
    expect(store.active()).toEqual([]);
    // Resumed with a new date, it is active and checked again.
    store.update(ANN, made.id, listed({ ...input, expiresOn: "2027-01-22" }));
    expect(store.active().map((c) => c.alert.id)).toEqual([made.id]);
    expect(store.get(ANN, paused.id)!.status).toBe("expired");
  });
});

describe("alerts on a line Drawing (#166)", () => {
  const T0 = Date.parse("2026-12-29T14:00:00Z") / 1000;
  const trend = { id: "d-line", tool: "trend", points: [{ time: T0, price: 100 }, { time: T0 + 3600, price: 110 }] };
  const onLine: OneConditionAlert = { ...input, price: 105, target: { kind: "drawing", drawingId: "d-line" } };

  it("names the Drawing, and lists a User's alerts on it", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const a = store.create(ANN, listed(onLine))!;
    store.create(ANN, listed(input));
    store.create(BEA, listed(onLine));
    expect(a.conditions[0].target).toEqual({ kind: "drawing", drawingId: "d-line" });
    expect(store.onDrawing(ANN, "d-line").map((x) => x.id)).toEqual([a.id]);
    expect(store.get(ANN, store.list(ANN)[1].id)!.conditions[0].target).toBeUndefined();
    db.close();
  });

  it("deletes a deleted Drawing's alerts, or keeps them on the price where the line is then", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    store.create(ANN, listed(onLine));
    store.create(BEA, listed(onLine));
    expect(store.drawingDeleted(ANN, trend, false, T0 * 1000)).toEqual({ deleted: 1, kept: 0 });
    expect(store.list(ANN)).toEqual([]);
    expect(store.list(BEA)).toHaveLength(1);

    const kept = store.create(ANN, listed(onLine))!;
    store.recordWatch(store.active().find((c) => c.alert.id === kept.id)!, { lastFiredBar: null, conditions: [{ lastPrice: 104 }] });
    // Two hours on, the line is at 120.
    expect(store.drawingDeleted(ANN, trend, true, (T0 + 7200) * 1000)).toEqual({ deleted: 0, kept: 1 });
    const after = store.get(ANN, kept.id)!;
    expect(after).toMatchObject({ conditions: [{ price: 120, condition: "crossing" }], status: "active" });
    expect(after.conditions[0].target).toBeUndefined();
    expect(store.active().find((c) => c.alert.id === kept.id)!.state).toEqual({ lastFiredBar: null, conditions: [] });
    db.close();
  });

  it("goes with only its line's condition, of several (#200): the whole alert is deleted, or that one condition is kept on the price", () => {
    const db = new Database(":memory:");
    const store = openPriceAlertStore(db);
    const several = { ...listed(input), conditions: [{ condition: "greater-than" as const, price: 90 }, listed(onLine).conditions[0]] };
    store.create(ANN, several);
    expect(store.onDrawing(ANN, "d-line")).toHaveLength(1);
    expect(store.drawingDeleted(ANN, trend, false, T0 * 1000)).toEqual({ deleted: 1, kept: 0 });
    expect(store.list(ANN)).toEqual([]);
    const kept = store.create(ANN, several)!;
    expect(store.drawingDeleted(ANN, trend, true, (T0 + 7200) * 1000)).toEqual({ deleted: 0, kept: 1 });
    expect(store.get(ANN, kept.id)!.conditions).toEqual([{ condition: "greater-than", price: 90 }, { condition: "crossing", price: 120 }]);
    db.close();
  });
});

describe("a Watchlist alert in the store (#201)", () => {
  const onList = (watchlistId: number) => {
    const { symbol: _symbol, ...rest } = listed(input);
    return { ...rest, watchlistId };
  };

  it("is kept on its Watchlist, on no symbol's list, and goes when its Watchlist is deleted", () => {
    const db = new Database(path);
    const store = openPriceAlertStore(db);
    const alert = store.create(ANN, onList(7))!;
    store.create(ANN, onList(8));
    store.create(BEA, onList(7));
    expect(alert).toMatchObject({ watchlistId: 7, status: "active" });
    expect(alert.symbol).toBeUndefined();
    expect(store.list(ANN, "AAPL")).toEqual([]);
    expect(store.watchlistDeleted(ANN, 7)).toBe(1);
    expect(store.list(ANN).map((a) => a.watchlistId)).toEqual([8]);
    expect(store.list(BEA)).toHaveLength(1);
    db.close();
  });

  it("records a round's fires as a notice for each symbol, only for the revision checked", () => {
    const db = new Database(path);
    const store = openPriceAlertStore(db);
    const alert = store.create(ANN, onList(7))!;
    const [checked] = store.active();
    const state = { lastFiredBar: null, conditions: [], symbols: { AAPL: { lastFiredBar: null, conditions: [{ lastPrice: 201 }], checkedAt: fire.at, done: true } } };
    const notices = store.recordWatchlistRound(checked, state, [
      { symbol: "AAPL", fire, message: "AAPL crossed 200.00" },
      { symbol: "MSFT", fire: { ...fire, price: 202 }, message: "MSFT crossed 200.00" },
    ]);
    expect(notices.map((n) => [n.symbol, n.alertId, n.price])).toEqual([
      ["AAPL", alert.id, 201],
      ["MSFT", alert.id, 202],
    ]);
    expect(store.get(ANN, alert.id)).toMatchObject({ status: "active", lastFiredAt: new Date(fire.at).toISOString() });
    expect(store.active()[0].state).toEqual(state);
    // Edited since: nothing is recorded.
    store.update(ANN, alert.id, onList(7));
    expect(store.recordWatchlistRound(checked, state, [{ symbol: "AAPL", fire, message: "late" }])).toEqual([]);
    expect(store.notices(ANN).notices).toHaveLength(2);
    expect(store.active()[0].state).toEqual({ lastFiredBar: null, conditions: [] });
    db.close();
  });
});
