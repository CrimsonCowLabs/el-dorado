import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPriceBarStore, type PriceBar } from "./priceBarStore.js";

const bar = (time: number, close = time): PriceBar => ({ time, open: close, high: close, low: close, close, volume: 7 });

describe("price bar store", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ot-price-bars-"));
    file = join(dir, "price-bars.db");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns bars with from <= time < to, oldest first, per symbol and interval", () => {
    const store = openPriceBarStore(file);
    store.upsertBars("AAPL", "1d", [bar(300), bar(100), bar(200), bar(400)]);
    store.upsertBars("AAPL", "1wk", [bar(200)]);
    store.upsertBars("MSFT", "1d", [bar(200)]);

    expect(store.getBars("AAPL", "1d", 200, 400)).toEqual([bar(200), bar(300)]);
    expect(store.getBars("AAPL", "1d", 500, 600)).toEqual([]);
    expect(store.getBars("NVDA", "1d", 0, 1000)).toEqual([]);
    store.close();
  });

  it("replaces a bar with the same time (a still-forming bar is rewritten)", () => {
    const store = openPriceBarStore(file);
    store.upsertBars("AAPL", "1d", [bar(100, 1)]);
    store.upsertBars("AAPL", "1d", [bar(100, 2)]);
    expect(store.getBars("AAPL", "1d", 0, 1000)).toEqual([bar(100, 2)]);
    store.close();
  });

  it("stores symbols upper-cased", () => {
    const store = openPriceBarStore(file);
    store.upsertBars("aapl", "1d", [bar(100)]);
    store.recordFetch("aapl", "1d", 5);
    expect(store.getBars("AAPL", "1d", 0, 1000)).toEqual([bar(100)]);
    expect(store.fetchedAt("AAPL", "1d")).toBe(5);
    store.close();
  });

  it("reports the newest bar time, or null when there are none", () => {
    const store = openPriceBarStore(file);
    expect(store.latestBarTime("AAPL", "1d")).toBeNull();
    store.upsertBars("AAPL", "1d", [bar(100), bar(300), bar(200)]);
    expect(store.latestBarTime("AAPL", "1d")).toBe(300);
    expect(store.latestBarTime("AAPL", "1h")).toBeNull();
    store.close();
  });

  it("records when a series was fetched, per symbol and interval", () => {
    const store = openPriceBarStore(file);
    expect(store.fetchedAt("AAPL", "1d")).toBeNull();
    store.recordFetch("AAPL", "1d", 1_000);
    store.recordFetch("AAPL", "1d", 2_000);
    expect(store.fetchedAt("AAPL", "1d")).toBe(2_000);
    expect(store.fetchedAt("AAPL", "1wk")).toBeNull();
    store.close();
  });

  it("records how far back a series is complete, per symbol and interval", () => {
    const store = openPriceBarStore(file);
    expect(store.coveredFrom("AAPL", "1d")).toBeNull();
    store.recordCoveredFrom("aapl", "1d", 5_000);
    expect(store.coveredFrom("AAPL", "1d")).toBe(5_000);
    // A full-history backfill covers from 0; a later, shallower full fetch
    // (after a gap) moves it forward again, so the last record wins.
    store.recordCoveredFrom("AAPL", "1d", 0);
    expect(store.coveredFrom("AAPL", "1d")).toBe(0);
    store.recordCoveredFrom("AAPL", "1d", 9_000);
    expect(store.coveredFrom("AAPL", "1d")).toBe(9_000);
    expect(store.coveredFrom("AAPL", "1wk")).toBeNull();
    expect(store.coveredFrom("MSFT", "1d")).toBeNull();
    store.close();
  });

  it("keeps bars and fetch records across close and reopen", () => {
    const a = openPriceBarStore(file);
    a.upsertBars("AAPL", "1d", [bar(100), bar(200)]);
    a.recordFetch("AAPL", "1d", 1_234);
    a.recordCoveredFrom("AAPL", "1d", 0);
    a.close();

    const b = openPriceBarStore(file);
    expect(b.getBars("AAPL", "1d", 0, 1000)).toEqual([bar(100), bar(200)]);
    expect(b.fetchedAt("AAPL", "1d")).toBe(1_234);
    expect(b.coveredFrom("AAPL", "1d")).toBe(0);
    b.close();
  });

  it("opens a valid, empty store after its file is deleted", () => {
    const a = openPriceBarStore(file);
    a.upsertBars("AAPL", "1d", [bar(100)]);
    a.recordFetch("AAPL", "1d", 1);
    a.recordCoveredFrom("AAPL", "1d", 0);
    a.close();
    for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });

    const b = openPriceBarStore(file);
    expect(b.getBars("AAPL", "1d", 0, 1000)).toEqual([]);
    expect(b.fetchedAt("AAPL", "1d")).toBeNull();
    expect(b.coveredFrom("AAPL", "1d")).toBeNull();
    b.close();
  });

  it("replaces every bar in a range with the given ones, leaving bars outside it", () => {
    const store = openPriceBarStore(":memory:");
    store.upsertBars("AAPL", "5m", [bar(100), bar(200), bar(250), bar(300), bar(400)]);
    store.upsertBars("AAPL", "1h", [bar(200)]);

    // 250 is not in the new bars, so it is gone; 300 is rewritten.
    store.replaceBars("AAPL", "5m", 200, 400, [bar(200, 2), bar(300, 3)]);

    expect(store.getBars("AAPL", "5m", 0, 1000)).toEqual([bar(100), bar(200, 2), bar(300, 3), bar(400)]);
    expect(store.getBars("AAPL", "1h", 0, 1000)).toEqual([bar(200)]);
    store.close();
  });

  it("deletes the bars of one symbol and interval older than a time", () => {
    const store = openPriceBarStore(":memory:");
    store.upsertBars("aapl", "5m", [bar(100), bar(200), bar(300)]);
    store.upsertBars("AAPL", "1h", [bar(100)]);
    store.upsertBars("MSFT", "5m", [bar(100)]);

    expect(store.deleteBarsBefore("aapl", "5m", 300)).toBe(2);

    expect(store.getBars("AAPL", "5m", 0, 1000)).toEqual([bar(300)]);
    expect(store.getBars("AAPL", "1h", 0, 1000)).toEqual([bar(100)]);
    expect(store.getBars("MSFT", "5m", 0, 1000)).toEqual([bar(100)]);
    store.close();
  });

  it("works in memory", () => {
    const store = openPriceBarStore(":memory:");
    store.upsertBars("AAPL", "1d", [bar(100)]);
    expect(store.getBars("AAPL", "1d", 0, 1000)).toEqual([bar(100)]);
    store.close();
    store.close(); // idempotent
  });
});
