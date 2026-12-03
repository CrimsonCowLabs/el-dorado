import { describe, expect, it, vi } from "vitest";
import { cached, cacheGet, cacheSet, staleGet, staleSet } from "./cache.js";

describe("cache", () => {
  it("stores and retrieves values within TTL", () => {
    cacheSet("k1", 42, 1000);
    expect(cacheGet("k1")).toBe(42);
  });

  it("expires values after TTL", async () => {
    cacheSet("k2", "x", 1);
    await new Promise((r) => setTimeout(r, 10));
    expect(cacheGet("k2")).toBeUndefined();
  });

  it("serves stale data when the loader fails after a prior success", async () => {
    let calls = 0;
    const loader = async () => {
      calls++;
      if (calls === 1) return "fresh";
      throw new Error("provider down");
    };
    expect(await cached("k3", 1, loader)).toBe("fresh");
    await new Promise((r) => setTimeout(r, 10));
    expect(await cached("k3", 1, loader)).toBe("fresh"); // stale fallback
    expect(calls).toBe(2);
  });

  it("propagates errors when no stale data exists", async () => {
    await expect(cached("k4", 1000, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });

  it("evicts the oldest entries once the cache exceeds its max size", () => {
    for (let i = 0; i < 1001; i++) {
      cacheSet(`flood-${i}`, i, 60_000);
    }
    expect(cacheGet("flood-0")).toBeUndefined();
    expect(cacheGet("flood-1000")).toBe(1000);
  });

  it("evicts the oldest stale entries once staleStore exceeds its max size", () => {
    for (let i = 0; i < 1001; i++) {
      staleSet(`stale-flood-${i}`, i);
    }
    expect(staleGet("stale-flood-0")).toBeUndefined();
    expect(staleGet("stale-flood-1000")).toBe(1000);
  });
});

// Chart polling (every 8s per open chart, plus overlapping widgets for the
// same symbol) must not multiply upstream provider traffic: that traffic is
// what drives the providers' 429/403 throttling in the first place.
describe("cached() request coalescing and failure backoff", () => {
  it("coalesces concurrent misses for the same key into one loader call", async () => {
    let calls = 0;
    const loader = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return calls;
    };
    const results = await Promise.all(Array.from({ length: 5 }, () => cached("coalesce:k", 1000, loader)));
    expect(calls).toBe(1);
    expect(results).toEqual([1, 1, 1, 1, 1]);
  });

  it("does not re-run a failing loader on every call: the failure is remembered briefly", async () => {
    let calls = 0;
    const loader = async () => {
      calls++;
      throw new Error("all providers down");
    };
    await expect(cached("negative:k", 1000, loader)).rejects.toThrow("all providers down");
    await expect(cached("negative:k", 1000, loader)).rejects.toThrow("all providers down");
    await expect(cached("negative:k", 1000, loader)).rejects.toThrow("all providers down");
    expect(calls).toBe(1);
  });

  it("serves stale data through the backoff window without re-running a failing loader", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const loader = async () => {
        calls++;
        if (calls === 1) return "v1";
        throw new Error("down");
      };
      await expect(cached("stale:backoff", 1000, loader)).resolves.toBe("v1");
      vi.advanceTimersByTime(1_001); // fresh TTL expired
      await expect(cached("stale:backoff", 1000, loader)).resolves.toBe("v1"); // loader fails -> stale
      await expect(cached("stale:backoff", 1000, loader)).resolves.toBe("v1");
      await expect(cached("stale:backoff", 1000, loader)).resolves.toBe("v1");
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries the loader once the failure backoff has elapsed", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const loader = async () => {
        calls++;
        if (calls === 1) throw new Error("down");
        return "ok";
      };
      await expect(cached("negative:retry", 1000, loader)).rejects.toThrow("down");
      vi.advanceTimersByTime(60_000);
      await expect(cached("negative:retry", 1000, loader)).resolves.toBe("ok");
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
