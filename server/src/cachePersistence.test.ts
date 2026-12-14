import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openSqliteCachePersistence } from "./cachePersistence.js";

describe("sqlite cache persistence", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ot-cache-"));
    file = join(dir, "cache.db");
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips entries across close/reopen, including Map values", () => {
    const a = openSqliteCachePersistence(file);
    a.save("history:AAPL:6M", { value: [{ time: 1, close: 2 }], expires: 123 });
    a.save("finra-shortvol-day", { value: new Map([["AAPL", { v: 1 }]]), expires: 456 });
    a.close();

    const b = openSqliteCachePersistence(file);
    expect(b.load("history:AAPL:6M")).toEqual({ value: [{ time: 1, close: 2 }], expires: 123 });
    const m = b.load("finra-shortvol-day")!.value as Map<string, unknown>;
    expect(m).toBeInstanceOf(Map);
    expect(m.get("AAPL")).toEqual({ v: 1 });
    b.close();
  });

  it("serves a buffered (not yet flushed) write from load()", () => {
    const p = openSqliteCachePersistence(file, { flushIntervalMs: 60_000 });
    p.save("k", { value: "buffered", expires: 1 });
    expect(p.load("k")).toEqual({ value: "buffered", expires: 1 });
    p.close();
  });

  it("writes a hot key to disk at most once per minPersistIntervalMs, but always on close", () => {
    const p = openSqliteCachePersistence(file, { flushIntervalMs: 60_000, minPersistIntervalMs: 60_000 });
    const writes = () =>
      (new Database(file, { readonly: true }).prepare("SELECT value FROM cache_entries WHERE key='q'").get() as any)?.value;

    p.save("q", { value: 1, expires: 0 });
    p.flush();
    expect(writes()).toBe("1");
    p.save("q", { value: 2, expires: 0 });
    p.flush(); // within the min interval: held back
    expect(writes()).toBe("1");
    expect(p.load("q")!.value).toBe(2); // but still the newest value to readers
    p.close(); // shutdown forces it out
    expect(writes()).toBe("2");
  });

  it("prunes entries older than maxAgeMs on open", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const a = openSqliteCachePersistence(file);
    a.save("old", { value: 1, expires: 0 });
    a.close();
    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    const b = openSqliteCachePersistence(file, { maxAgeMs: 7 * 86_400_000 });
    expect(b.load("old")).toBeUndefined();
    b.close();
  });

  it("deletePrefix removes flushed and still-buffered rows under the prefix, and nothing else (#39)", () => {
    const p = openSqliteCachePersistence(file, { flushIntervalMs: 60_000 });
    p.save("license-proxy:a:fp:/one", { value: 1, expires: 0 });
    p.save("license-proxy:ab:fp:/x", { value: 9, expires: 0 }); // shares "license-proxy:a" but not the prefix
    p.save("other", { value: 3, expires: 0 });
    p.flush();
    p.save("license-proxy:a:fp:/two", { value: 2, expires: 0 }); // buffered, not yet on disk

    p.deletePrefix("license-proxy:a:");

    expect(p.load("license-proxy:a:fp:/one")).toBeUndefined();
    expect(p.load("license-proxy:a:fp:/two")).toBeUndefined();
    p.close(); // the buffered row must not be flushed out on close either
    const q = openSqliteCachePersistence(file);
    expect(q.load("license-proxy:a:fp:/one")).toBeUndefined();
    expect(q.load("license-proxy:a:fp:/two")).toBeUndefined();
    expect(q.load("license-proxy:ab:fp:/x")!.value).toBe(9);
    expect(q.load("other")!.value).toBe(3);
    q.close();
  });

  it("deletePrefix treats LIKE wildcards in the prefix literally", () => {
    const p = openSqliteCachePersistence(file);
    p.save("a%b:1", { value: 1, expires: 0 });
    p.save("aXb:1", { value: 2, expires: 0 });
    p.save("a_c:1", { value: 3, expires: 0 });
    p.save("aYc:1", { value: 4, expires: 0 });
    p.flush();
    p.deletePrefix("a%b:");
    p.deletePrefix("a_c:");
    expect(p.load("a%b:1")).toBeUndefined();
    expect(p.load("a_c:1")).toBeUndefined();
    expect(p.load("aXb:1")!.value).toBe(2);
    expect(p.load("aYc:1")!.value).toBe(4);
    p.close();
  });

  it("skips values that can't be serialized instead of throwing", () => {
    const p = openSqliteCachePersistence(file);
    const circular: any = {};
    circular.self = circular;
    p.save("bad", { value: circular, expires: 0 });
    p.save("good", { value: 1, expires: 0 });
    expect(() => p.close()).not.toThrow();
    const q = openSqliteCachePersistence(file);
    expect(q.load("bad")).toBeUndefined();
    expect(q.load("good")!.value).toBe(1);
    q.close();
  });
});
