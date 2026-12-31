import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadHistory } from "../indicators/forSymbol.js";
import { createIndicatorRegistry } from "../indicators/registry.js";
import type { SnapshotCalendar } from "../optionsLevels/snapshotJob.js";
import { openPriceAlertStore, type PriceAlertStore } from "../priceAlerts/store.js";
import { NoPriceDataError } from "../priceHistory.js";
import { resolveScreen, screenAnswer } from "./resolve.js";
import { openSavedScreenStore, type SavedScreen, type SavedScreenStore } from "./saved.js";
import {
  NOTICE_SYMBOLS_NAMED,
  SAVED_SCREEN_MAX_ATTEMPTS,
  savedScreensDay,
  screenNoticeMessage,
  screenRunDue,
  tickSavedScreens,
  type SavedScreenJobDeps,
} from "./savedScreenJob.js";
import { runScreen } from "./screen.js";

// #203: saved screens run after each close, with a fake clock and calendar, real stores on a
// throwaway DB, the real screen run on fake bars, and fake delivery.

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

const ANN = 1;
const BEA = 2;
const DAY = 86_400;
/** Each symbol's last close, settable per test; a symbol with none has no bars. */
let lastClose: Record<string, number>;
const readHistory: ReadHistory = async (symbol) => {
  const close = lastClose[symbol];
  if (close === undefined) throw new NoPriceDataError(symbol);
  const candles = [close - 1, close].map((c, i) => ({ time: 1_700_000_000 + i * DAY, open: c, high: c, low: c, close: c, volume: 1 }));
  return { candles, asOf: 0, stale: false, windowStart: candles[0].time };
};

const registry = createIndicatorRegistry();
let db: Database.Database;
let saved: SavedScreenStore;
let notices: PriceAlertStore;
let lists: Record<number, { name: string; symbols: string[] }>;
let delivered: Array<{ userId: number; noticeId: number; name: string; message: string }>;
let deps: SavedScreenJobDeps;
let log: ReturnType<typeof vi.fn>;

beforeEach(() => {
  db = new Database(":memory:");
  saved = openSavedScreenStore(db);
  notices = openPriceAlertStore(db);
  lists = { 7: { name: "Tech", symbols: ["AAPL", "MSFT", "NVDA"] } };
  lastClose = { AAPL: 200, MSFT: 50, NVDA: 300 };
  delivered = [];
  log = vi.fn();
  deps = {
    // A clock that stands still, so a tick's tries are kept at the tick's own time however long
    // the run takes under load (a try 1 ms late made the 30-minute retry look early).
    now: () => 0,
    store: saved,
    resolve: (userId, screen) => resolveScreen({ watchlist: (u, id) => (u === ANN ? lists[id] ?? null : null), indicators: registry, sp500: ["SPY"] }, userId, screen),
    run: (conditions, symbols) => runScreen({ registry, readHistory, timeBoundMs: 1_000 }, conditions, symbols),
    answer: (screen, resolved, run) => screenAnswer(registry, screen, resolved, { ...run, timeBoundMs: 1_000 }),
    record: (userId, screen, date, result, message) =>
      db.transaction(() => {
        if (!saved.finishRun(userId, screen.id, date, "t", result)) return { recorded: false, noticeId: null };
        return { recorded: true, noticeId: message === null ? null : notices.recordNotice(userId, `screen:${screen.id}`, message, Date.parse("2026-11-25T17:00:00Z")).id };
      })(),
    deliver: async (userId, noticeId, name, message) => void delivered.push({ userId, noticeId, name, message }),
    log,
  };
});

const above100 = (over: Partial<SavedScreen["screen"]> = {}) => ({ universe: { kind: "watchlist" as const, watchlistId: 7 }, conditions: [{ condition: "greater-than" as const, price: 100 }], ...over });
const saveScreen = (userId = ANN, screen = above100(), runAfterClose = true) => saved.create(userId, { name: "Above 100", screen, runAfterClose }) as SavedScreen;
const tick = (when: string) => tickSavedScreens(deps, { now: at(when), calendar });

describe("savedScreensDay", () => {
  it("is the trading day an hour after its close, and after an early close, until midnight", () => {
    expect(savedScreensDay(at("2026-11-25T16:59"), calendar)).toBeNull();
    expect(savedScreensDay(at("2026-11-25T17:00"), calendar)).toBe("2026-11-25");
    expect(savedScreensDay(at("2026-11-25T23:59"), calendar)).toBe("2026-11-25");
    expect(savedScreensDay(at("2026-11-27T13:59"), calendar)).toBeNull();
    expect(savedScreensDay(at("2026-11-27T14:00"), calendar)).toBe("2026-11-27");
  });

  it("is never a holiday or a weekend, nor a day already past", () => {
    expect(savedScreensDay(at("2026-11-26T18:00"), calendar)).toBeNull();
    expect(savedScreensDay(at("2026-11-28T18:00"), calendar)).toBeNull();
    expect(savedScreensDay(at("2026-11-30T10:00"), calendar)).toBeNull();
  });
});

describe("screenRunDue", () => {
  const run = (over = {}) => ({ date: "2026-11-25", attempts: 1, lastAttemptAt: "2026-11-25T17:00:00.000Z", finishedAt: null, result: null, ...over });
  it("is due untried, or failed with tries left 30 minutes on, never once finished", () => {
    expect(screenRunDue(null, at("2026-11-25T17:00"))).toBe(true);
    expect(screenRunDue(run(), at("2026-11-25T17:29"))).toBe(false);
    expect(screenRunDue(run(), at("2026-11-25T17:30"))).toBe(true);
    expect(screenRunDue(run({ attempts: SAVED_SCREEN_MAX_ATTEMPTS }), at("2026-11-25T20:00"))).toBe(false);
    expect(screenRunDue(run({ finishedAt: "x" }), at("2026-11-25T20:00"))).toBe(false);
  });
});

describe("screenNoticeMessage", () => {
  it("names the screen, its universe and the new matches, counting those past the first 20", () => {
    expect(screenNoticeMessage("Up", "Tech", ["AAPL"])).toBe('Screen "Up" on Tech: 1 new match: AAPL');
    const many = Array.from({ length: NOTICE_SYMBOLS_NAMED + 3 }, (_, i) => `S${i}`);
    expect(screenNoticeMessage("Up", "S&P 500", many)).toMatch(/^Screen "Up" on S&P 500: 23 new matches: S0, S1, .*S19 and 3 more$/);
  });
});

describe("tickSavedScreens", () => {
  it("runs nothing before the day is due", async () => {
    saveScreen();
    expect(await tick("2026-11-25T16:30")).toBeNull();
    expect(saved.run(ANN, saveScreen().id, "2026-11-25")).toBeNull();
  });

  it("delivers a first run's matches, then only the symbols that newly match, and nothing when none do", async () => {
    const screen = saveScreen();
    const first = await tick("2026-11-25T17:00");
    expect(first?.outcomes).toEqual([{ screenId: screen.id, userId: ANN, outcome: "ran", newMatches: ["AAPL", "NVDA"], noticeId: expect.any(Number) }]);
    expect(delivered).toEqual([{ userId: ANN, noticeId: first!.outcomes[0].outcome === "ran" ? first!.outcomes[0].noticeId : -1, name: "Above 100", message: 'Screen "Above 100" on Tech: 2 new matches: AAPL, NVDA' }]);
    expect(notices.notices(ANN).notices[0]).toMatchObject({ alertId: `screen:${screen.id}`, message: 'Screen "Above 100" on Tech: 2 new matches: AAPL, NVDA', seen: false });
    expect(saved.lastResult(ANN, screen.id)).toMatchObject({ date: "2026-11-25", newMatches: ["AAPL", "NVDA"], matching: ["AAPL", "NVDA"], counts: { symbols: 3, matched: 2 } });

    // The same evening, and after a restart: the day is done.
    expect((await tick("2026-11-25T18:00"))?.outcomes).toEqual([]);

    lastClose.MSFT = 150;
    await tick("2026-11-27T14:00");
    expect(delivered.map((d) => d.message)).toEqual(['Screen "Above 100" on Tech: 2 new matches: AAPL, NVDA', 'Screen "Above 100" on Tech: 1 new match: MSFT']);

    const quiet = await tick("2026-11-30T17:00");
    expect(quiet?.outcomes).toEqual([{ screenId: screen.id, userId: ANN, outcome: "ran", newMatches: [], noticeId: null }]);
    expect(delivered).toHaveLength(2);
    expect(saved.lastResult(ANN, screen.id)).toMatchObject({ date: "2026-11-30", newMatches: [] });
  });

  it("doesn't deliver again a symbol that went missing for a day and matches again", async () => {
    saveScreen();
    await tick("2026-11-25T17:00");
    delete lastClose.AAPL;
    await tick("2026-11-27T14:00");
    lastClose.AAPL = 200;
    await tick("2026-11-30T17:00");
    expect(delivered).toHaveLength(1);
  });

  it("runs only screens set to run after the close, every User's", async () => {
    saveScreen(ANN, above100(), false);
    const beas = saveScreen(BEA, above100({ universe: { kind: "sp500" } }));
    lastClose.SPY = 600;
    const { outcomes } = (await tick("2026-11-25T17:00"))!;
    expect(outcomes.map((o) => [o.userId, o.screenId])).toEqual([[BEA, beas.id]]);
    expect(delivered.map((d) => d.message)).toEqual(['Screen "Above 100" on S&P 500: 1 new match: SPY']);
  });

  it("tries a screen that can't run again 30 minutes on, up to its last try, logging why", async () => {
    const screen = saveScreen();
    const resolve = deps.resolve;
    deps.resolve = () => ({ status: 409, error: "It can't run now: the example Plugin is switched off." });
    expect((await tick("2026-11-25T17:00"))?.outcomes[0]).toMatchObject({ outcome: "failed" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('screen "Above 100" didn\'t run (try 1): It can\'t run now'));
    expect((await tick("2026-11-25T17:10"))?.outcomes).toEqual([]);
    await tick("2026-11-25T17:30");
    await tick("2026-11-25T18:00");
    expect(saved.run(ANN, screen.id, "2026-11-25")).toMatchObject({ attempts: SAVED_SCREEN_MAX_ATTEMPTS, finishedAt: expect.any(String), result: null });
    expect((await tick("2026-11-25T19:00"))?.outcomes).toEqual([]);
    // The next trading day, with its Plugin back on, it runs.
    deps.resolve = resolve;
    await tick("2026-11-27T14:00");
    expect(delivered).toHaveLength(1);
  });

  it("keeps and delivers nothing for a screen edited while it ran", async () => {
    const screen = saveScreen();
    const run = deps.run;
    deps.run = async (conditions, symbols) => {
      saved.update(ANN, screen.id, { name: "Above 100", screen: above100({ conditions: [{ condition: "less-than", price: 1 }] }), runAfterClose: true });
      return run(conditions, symbols);
    };
    expect((await tick("2026-11-25T17:00"))?.outcomes).toEqual([{ screenId: screen.id, userId: ANN, outcome: "gone" }]);
    expect(delivered).toEqual([]);
    expect(notices.notices(ANN).notices).toEqual([]);
  });

  it("runs a screen's reads to the end before the next screen starts", async () => {
    saveScreen();
    saveScreen();
    const order: string[] = [];
    const run = deps.run;
    deps.run = async (conditions, symbols) => {
      const result = await run(conditions, symbols);
      order.push("ran");
      return { ...result, settled: new Promise<void>((r) => setTimeout(() => (order.push("settled"), r()), 10)) };
    };
    await tick("2026-11-25T17:00");
    expect(order).toEqual(["ran", "settled", "ran", "settled"]);
  });

  it("records a screen's try at the time it starts, so a long tick's later screens wait their full retry time", async () => {
    saveScreen();
    const late = saveScreen(BEA, above100({ universe: { kind: "sp500" } }));
    let skew = 0;
    deps.now = () => skew;
    const run = deps.run;
    deps.run = async (conditions, symbols) => {
      // The first screen takes 40 minutes.
      skew = 40 * 60_000;
      return run(conditions, symbols);
    };
    const resolve = deps.resolve;
    deps.resolve = (userId, screen) => (userId === BEA ? { status: 409, error: "not now" } : resolve(userId, screen));
    await tick("2026-11-25T17:00");
    const tried = saved.run(BEA, late.id, "2026-11-25")!;
    expect(Date.parse(tried.lastAttemptAt) - Date.parse("2026-11-25T17:00:00Z")).toBeGreaterThanOrEqual(40 * 60_000);
  });
});
