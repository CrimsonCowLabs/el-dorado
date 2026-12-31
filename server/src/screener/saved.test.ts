import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { newlyMatching, openSavedScreenStore, SAVED_SCREEN_RUNS_KEPT, SAVED_SCREENS_PER_USER, type SavedScreen, type SavedScreenInput, type SavedScreenResult, type SavedScreenStore } from "./saved.js";
import type { ScreenRow } from "./screen.js";

// #203: saved screens and their runs after the close, on a throwaway DB.

const ANN = 1;
const BEA = 2;
const price = { condition: "greater-than" as const, price: 1 };
const input = (over: Partial<SavedScreenInput> = {}): SavedScreenInput => ({ name: "Up", screen: { universe: { kind: "sp500" }, conditions: [price] }, runAfterClose: true, ...over });
const result = (date: string, matching: string[] = []) => ({ date, matching, newMatches: matching }) as unknown as SavedScreenResult;

let store: SavedScreenStore;
beforeEach(() => {
  store = openSavedScreenStore(new Database(":memory:"), () => Date.parse("2026-12-30T22:00:00Z"));
});
const created = (userId: number, over: Partial<SavedScreenInput> = {}) => store.create(userId, input(over)) as SavedScreen;

describe("newlyMatching", () => {
  const match = (symbol: string): ScreenRow => ({ symbol, outcome: "match", barTime: 0, values: [] });
  const noMatch = (symbol: string): ScreenRow => ({ symbol, outcome: "no-match", barTime: 0, values: [] });
  const missing = (symbol: string): ScreenRow => ({ symbol, outcome: "missing", reason: "no Price Bars" });

  it("counts every match new at a first run", () => {
    expect(newlyMatching([match("A"), noMatch("B"), match("C"), missing("D")], null)).toEqual({ newMatches: ["A", "C"], matching: ["A", "C"] });
  });

  it("counts new only what wasn't matching at the last run, a symbol new to the universe included", () => {
    expect(newlyMatching([match("A"), match("B"), noMatch("C"), match("NEW")], ["A", "C"])).toEqual({ newMatches: ["B", "NEW"], matching: ["A", "B", "NEW"] });
  });

  it("never counts a missing symbol new, and carries whether it was matching", () => {
    const missed = newlyMatching([missing("A"), missing("B")], ["A"]);
    expect(missed).toEqual({ newMatches: [], matching: ["A"] });
    // A matched, went missing, matches again: not new. B didn't, went missing, matches now: new.
    expect(newlyMatching([match("A"), match("B")], missed.matching).newMatches).toEqual(["B"]);
  });
});

describe("the saved screen store", () => {
  it("keeps each User's screens apart, only a screen's own fields", () => {
    const ann = store.create(ANN, { ...input({ name: "  Up  " }), screen: { universe: { kind: "sp500", extra: 1 } as never, conditions: [{ ...price, symbol: "X" } as never] } });
    expect(ann).toMatchObject({ name: "Up", runAfterClose: true, screen: { universe: { kind: "sp500" }, conditions: [price] }, createdAt: "2026-12-30T22:00:00.000Z" });
    created(BEA, { runAfterClose: false });
    expect(store.list(ANN)).toEqual([ann]);
    expect(store.get(BEA, (ann as SavedScreen).id)).toBeNull();
    expect(store.scheduled().map((s) => s.userId)).toEqual([ANN]);
  });

  it(`keeps up to ${SAVED_SCREENS_PER_USER} a User`, () => {
    for (let i = 0; i < SAVED_SCREENS_PER_USER; i++) created(ANN);
    expect(store.create(ANN, input())).toBe("full");
    expect(store.create(BEA, input())).not.toBe("full");
  });

  it("records a day's tries and its result, answering the latest and the one before a day", () => {
    const { id } = created(ANN);
    expect(store.run(ANN, id, "2026-12-29")).toBeNull();
    expect(store.recordAttempt(ANN, id, "2026-12-29", "t1")).toMatchObject({ attempts: 1, lastAttemptAt: "t1", finishedAt: null, result: null });
    expect(store.recordAttempt(ANN, id, "2026-12-29", "t2")).toMatchObject({ attempts: 2, lastAttemptAt: "t2" });
    expect(store.finishRun(ANN, id, "2026-12-29", "t3", result("2026-12-29", ["A"]))).toBe(true);
    store.recordAttempt(ANN, id, "2026-12-30", "t4");
    store.finishRun(ANN, id, "2026-12-30", "t5", null);
    expect(store.lastResult(ANN, id)).toMatchObject({ date: "2026-12-29" });
    expect(store.resultBefore(ANN, id, "2026-12-29")).toBeNull();
    expect(store.resultBefore(ANN, id, "2026-12-30")).toMatchObject({ date: "2026-12-29", matching: ["A"] });
    expect(store.lastResult(BEA, id)).toBeNull();
  });

  it(`keeps a screen's latest ${SAVED_SCREEN_RUNS_KEPT} days`, () => {
    const { id } = created(ANN);
    for (let d = 1; d <= SAVED_SCREEN_RUNS_KEPT + 2; d++) {
      const date = `2026-01-${String(d).padStart(2, "0")}`;
      store.recordAttempt(ANN, id, date, "t");
      store.finishRun(ANN, id, date, "t", result(date));
    }
    expect(store.run(ANN, id, "2026-01-02")).toBeNull();
    expect(store.run(ANN, id, "2026-01-03")).not.toBeNull();
  });

  it("forgets a screen's runs when what it runs changes, not when it is renamed or switched off", () => {
    const { id } = created(ANN);
    store.recordAttempt(ANN, id, "2026-12-29", "t");
    store.finishRun(ANN, id, "2026-12-29", "t", result("2026-12-29"));
    expect(store.update(ANN, id, input({ name: "Renamed", runAfterClose: false }))).toMatchObject({ name: "Renamed", runAfterClose: false });
    expect(store.lastResult(ANN, id)).not.toBeNull();
    store.update(ANN, id, input({ screen: { universe: { kind: "sp500" }, conditions: [{ condition: "less-than", price: 5 }] } }));
    expect(store.lastResult(ANN, id)).toBeNull();
    expect(store.update(BEA, id, input())).toBeNull();
  });

  it("won't finish a run its screen's edit or deletion forgot while it ran, nor start one for a screen that's gone", () => {
    const { id } = created(ANN);
    store.recordAttempt(ANN, id, "2026-12-30", "t");
    store.update(ANN, id, input({ screen: { universe: { kind: "sp500" }, conditions: [{ condition: "less-than", price: 5 }] } }));
    expect(store.finishRun(ANN, id, "2026-12-30", "t", result("2026-12-30"))).toBe(false);
    expect(store.lastResult(ANN, id)).toBeNull();
    store.remove(ANN, id);
    expect(store.recordAttempt(ANN, id, "2026-12-30", "t")).toBeNull();
  });

  it("deletes the User's screens on a Watchlist when it is deleted, with their runs", () => {
    const onList = created(ANN, { screen: { universe: { kind: "watchlist", watchlistId: 7 }, conditions: [price] } });
    const other = created(ANN, { screen: { universe: { kind: "watchlist", watchlistId: 8 }, conditions: [price] } });
    const beas = created(BEA, { screen: { universe: { kind: "watchlist", watchlistId: 7 }, conditions: [price] } });
    store.recordAttempt(ANN, onList.id, "2026-12-30", "t");
    expect(store.watchlistDeleted(ANN, 7)).toBe(1);
    expect(store.list(ANN).map((s) => s.id)).toEqual([other.id]);
    expect(store.run(ANN, onList.id, "2026-12-30")).toBeNull();
    expect(store.get(BEA, beas.id)).not.toBeNull();
  });
});
