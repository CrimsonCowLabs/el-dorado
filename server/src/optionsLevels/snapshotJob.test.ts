import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OptionsLevelsValues } from "../chartOverlays/builtins.js";
import { MAX_HISTORY_DAYS, openOptionsLevelsHistoryStore, type OptionsLevelsHistoryStore } from "./history.js";
import { SNAPSHOT_MAX_ATTEMPTS, runSnapshots, snapshotDue, tickSnapshots, type SnapshotCalendar, type SnapshotDeps } from "./snapshotJob.js";

// #195: the Options Levels snapshot after each close, with a fake clock and calendar, a real store
// on a throwaway DB, and fake Watchlists and levels.

/** A fake calendar: `tradingDays` close at 16:00 ET, or 13:00 for `earlyCloses`; the clock is UTC read as ET. */
function fakeCalendar({ tradingDays, earlyCloses = [] }: { tradingDays: string[]; earlyCloses?: string[] }): SnapshotCalendar {
  const clock = (now: Date) => ({ date: now.toISOString().slice(0, 10), minutes: now.getUTCHours() * 60 + now.getUTCMinutes() });
  return {
    etClock: clock,
    coreHours: (now) => (tradingDays.includes(clock(now).date) ? { open: 570, close: earlyCloses.includes(clock(now).date) ? 780 : 960 } : null),
  };
}
const at = (iso: string) => new Date(`${iso}:00Z`);
const calendar = fakeCalendar({ tradingDays: ["2026-11-25", "2026-11-27", "2026-11-30"], earlyCloses: ["2026-11-27"] });

const values = (over: Partial<OptionsLevelsValues> = {}): OptionsLevelsValues => ({
  expiry: "2026-11-27",
  underlyingPrice: 101,
  maxPain: 100,
  impliedMove: 5,
  callWall: 105,
  putWall: 95,
  gammaFlip: 102.5,
  source: "nasdaq",
  delayed: true,
  ...over,
});

let store: OptionsLevelsHistoryStore;
beforeEach(() => {
  vi.restoreAllMocks();
  store = openOptionsLevelsHistoryStore(new Database(":memory:"));
});

describe("snapshotDue", () => {
  const never = () => null;

  it("is due 45 minutes after the close on a trading day, and after an early close", () => {
    expect(snapshotDue(at("2026-11-25T16:44"), never, calendar)).toBeNull();
    expect(snapshotDue(at("2026-11-25T16:45"), never, calendar)).toBe("2026-11-25");
    expect(snapshotDue(at("2026-11-25T23:59"), never, calendar)).toBe("2026-11-25");
    expect(snapshotDue(at("2026-11-27T13:44"), never, calendar)).toBeNull();
    expect(snapshotDue(at("2026-11-27T13:45"), never, calendar)).toBe("2026-11-27");
  });

  it("is never due on a holiday or a weekend, nor for a day already past", () => {
    expect(snapshotDue(at("2026-11-26T18:00"), never, calendar)).toBeNull(); // Thanksgiving
    expect(snapshotDue(at("2026-11-28T18:00"), never, calendar)).toBeNull(); // a Saturday
    // The morning after a missed evening is that day's, not the one missed; before its close nothing is due.
    expect(snapshotDue(at("2026-11-30T10:00"), never, calendar)).toBeNull();
  });

  it("retries an unfinished day every 30 minutes while it has tries left, and never a finished one", () => {
    const run = (over = {}) => () => ({ date: "2026-11-25", attempts: 1, lastAttemptAt: "2026-11-25T16:45:00.000Z", finishedAt: null, ...over });
    expect(snapshotDue(at("2026-11-25T17:14"), run(), calendar)).toBeNull();
    expect(snapshotDue(at("2026-11-25T17:15"), run(), calendar)).toBe("2026-11-25");
    expect(snapshotDue(at("2026-11-25T20:00"), run({ attempts: SNAPSHOT_MAX_ATTEMPTS }), calendar)).toBeNull();
    expect(snapshotDue(at("2026-11-25T20:00"), run({ finishedAt: "2026-11-25T16:46:00.000Z" }), calendar)).toBeNull();
  });
});

describe("runSnapshots", () => {
  it("stores each watched symbol's levels for every User who watches it, working each symbol out once", async () => {
    const levels = vi.fn(async (symbol: string) => (symbol === "BRK.A" ? null : values({ maxPain: symbol === "AAPL" ? 100 : 400 })));
    const deps: SnapshotDeps = {
      store,
      users: () => [
        { userId: 1, symbols: ["AAPL", "msft", "BRK.A"] },
        { userId: 2, symbols: ["AAPL"] },
      ],
      levels,
    };
    expect(await runSnapshots("2026-11-25", deps, () => "t")).toEqual({ stored: expect.arrayContaining(["AAPL", "MSFT"]), none: ["BRK.A"], failed: [] });
    expect(levels.mock.calls.map((c) => c[0]).sort()).toEqual(["AAPL", "BRK.A", "MSFT"]);
    expect(store.savedOn("2026-11-25")).toEqual(new Set(["1|AAPL", "2|AAPL", "1|MSFT"]));
    expect(store.history(2, "AAPL", "2026-11-26")).toEqual([{ userId: 2, symbol: "AAPL", date: "2026-11-25", ...values() }]);
    expect(store.history(2, "MSFT", "2026-11-26")).toEqual([]);
  });

  it("asks again only for what a try missed, and never rewrites a stored day", async () => {
    const users = () => [{ userId: 1, symbols: ["AAPL", "MSFT"] }];
    const failing = { store, users, levels: async (s: string) => (s === "MSFT" ? Promise.reject(new Error("chain down")) : values()) };
    expect((await runSnapshots("2026-11-25", failing)).failed).toEqual([{ symbol: "MSFT", problem: "chain down" }]);
    const levels = vi.fn(async () => values({ maxPain: 999 }));
    await runSnapshots("2026-11-25", { store, users, levels });
    expect(levels.mock.calls).toEqual([["MSFT"]]);
    expect(store.history(1, "AAPL", "2026-11-26")[0].maxPain).toBe(100);
    store.save({ userId: 1, symbol: "AAPL", date: "2026-11-25", ...values({ maxPain: 1 }) }, "later");
    expect(store.history(1, "AAPL", "2026-11-26")[0].maxPain).toBe(100);
  });
});

describe("tickSnapshots", () => {
  it("snapshots a due day once, records its tries and finishes it", async () => {
    const levels = vi.fn(async () => values());
    const deps: SnapshotDeps = { store, users: () => [{ userId: 1, symbols: ["AAPL"] }], levels };
    expect(await tickSnapshots(deps, { now: at("2026-11-25T16:00"), calendar })).toBeNull();
    expect((await tickSnapshots(deps, { now: at("2026-11-25T16:45"), calendar }))?.date).toBe("2026-11-25");
    expect(store.run("2026-11-25")).toMatchObject({ attempts: 1, finishedAt: expect.any(String) });
    expect(await tickSnapshots(deps, { now: at("2026-11-25T18:00"), calendar })).toBeNull();
    expect(levels).toHaveBeenCalledTimes(1);
  });

  it("retries a failed symbol that evening, up to its last try, then leaves the day a gap", async () => {
    const levels = vi.fn(async () => Promise.reject(new Error("chain down")));
    const deps: SnapshotDeps = { store, users: () => [{ userId: 1, symbols: ["AAPL"] }], levels };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await tickSnapshots(deps, { now: at("2026-11-25T16:45"), calendar });
    expect(store.run("2026-11-25")).toMatchObject({ attempts: 1, finishedAt: null });
    expect(await tickSnapshots(deps, { now: at("2026-11-25T17:00"), calendar })).toBeNull();
    await tickSnapshots(deps, { now: at("2026-11-25T17:15"), calendar });
    await tickSnapshots(deps, { now: at("2026-11-25T17:45"), calendar });
    expect(store.run("2026-11-25")).toMatchObject({ attempts: SNAPSHOT_MAX_ATTEMPTS, finishedAt: expect.any(String) });
    expect(await tickSnapshots(deps, { now: at("2026-11-25T18:15"), calendar })).toBeNull();
    expect(levels).toHaveBeenCalledTimes(SNAPSHOT_MAX_ATTEMPTS);
    expect(store.savedOn("2026-11-25").size).toBe(0);
  });

  it("never makes up a missed day from a later chain", async () => {
    // The server was down on the evening of the 25th; on the 27th only the 27th is snapshotted.
    const deps: SnapshotDeps = { store, users: () => [{ userId: 1, symbols: ["AAPL"] }], levels: async () => values() };
    await tickSnapshots(deps, { now: at("2026-11-27T13:45"), calendar });
    expect(store.run("2026-11-25")).toBeNull();
    expect(store.history(1, "AAPL", "2026-11-28").map((s) => s.date)).toEqual(["2026-11-27"]);
  });
});

describe("the history store", () => {
  it("answers a User's days before the one given, the latest 1,000, oldest first", () => {
    const day = (i: number) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
    for (let i = 0; i < MAX_HISTORY_DAYS + 5; i++) store.save({ userId: 1, symbol: "AAPL", date: day(i), ...values() }, "t");
    const all = store.history(1, "AAPL", "2099-01-01");
    expect(all).toHaveLength(MAX_HISTORY_DAYS);
    expect([all[0].date, all.at(-1)!.date]).toEqual([day(5), day(MAX_HISTORY_DAYS + 4)]);
    expect(store.history(1, "AAPL", day(3)).map((s) => s.date)).toEqual([day(0), day(1), day(2)]);
    expect(store.history(2, "AAPL", "2099-01-01")).toEqual([]);
  });
});
