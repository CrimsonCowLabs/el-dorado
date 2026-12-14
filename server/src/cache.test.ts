import { describe, expect, it, vi } from "vitest";
import { cached, cacheDeletePrefix, cacheGet, cacheSet, staleGet, staleSet } from "./cache.js";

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

  it("cacheDeletePrefix evicts every key starting with the prefix, leaving others untouched", () => {
    cacheSet("plugin:a:one", 1, 60_000);
    cacheSet("plugin:a:two", 2, 60_000);
    cacheSet("plugin:b:one", 3, 60_000);
    cacheDeletePrefix("plugin:a:");
    expect(cacheGet("plugin:a:one")).toBeUndefined();
    expect(cacheGet("plugin:a:two")).toBeUndefined();
    expect(cacheGet("plugin:b:one")).toBe(3);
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

// A restart loses the in-memory cache; with a persistence backend attached,
// last-known values must survive it so charts/quotes still have data when
// providers are throttling right after a restart.
describe("cache persistence across restarts", () => {
  type Row = { value: unknown; expires: number };
  function memoryBackend() {
    const rows = new Map<string, Row>();
    return {
      rows,
      load: vi.fn((key: string) => rows.get(key)),
      save: vi.fn((key: string, row: Row) => void rows.set(key, row)),
      deletePrefix: vi.fn((prefix: string) => {
        for (const key of [...rows.keys()]) if (key.startsWith(prefix)) rows.delete(key);
      }),
    };
  }
  async function freshCache(backend: ReturnType<typeof memoryBackend>) {
    vi.resetModules();
    const mod = await import("./cache.js");
    mod.setCachePersistence(backend);
    return mod;
  }

  it("serves a still-fresh value after restart without calling the loader", async () => {
    const backend = memoryBackend();
    const before = await freshCache(backend);
    await before.cached("persist:fresh", 60_000, async () => "v1");

    const after = await freshCache(backend);
    const loader = vi.fn(async () => "v2");
    await expect(after.cached("persist:fresh", 60_000, loader)).resolves.toBe("v1");
    expect(loader).not.toHaveBeenCalled();
  });

  it("re-fetches an expired value after restart but falls back to it if providers fail", async () => {
    const backend = memoryBackend();
    const before = await freshCache(backend);
    await before.cached("persist:stale", 1, async () => "old");
    await new Promise((r) => setTimeout(r, 5));

    const after = await freshCache(backend);
    const loader = vi.fn(async () => {
      throw new Error("throttled");
    });
    await expect(after.cached("persist:stale", 1, loader)).resolves.toBe("old");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("cacheStore() values (e.g. quotes) are readable via staleGet after restart", async () => {
    const backend = memoryBackend();
    const before = await freshCache(backend);
    before.cacheStore("quote:AAPL", { price: 1 }, 1);
    await new Promise((r) => setTimeout(r, 5));

    const after = await freshCache(backend);
    expect(after.cacheGet("quote:AAPL")).toBeUndefined();
    expect(after.staleGet("quote:AAPL")).toEqual({ price: 1 });
  });

  it("keeps the fresh expiry when cacheStore() writes (staleSet must not clobber it)", async () => {
    const backend = memoryBackend();
    const before = await freshCache(backend);
    before.cacheStore("persist:expiry", "x", 60_000);
    expect(backend.rows.get("persist:expiry")!.expires).toBeGreaterThan(Date.now());
  });

  // #39: a purge must reach the persisted copy too. Otherwise the next cacheGet misses
  // memory, hydrates the purged value back from disk and serves it. The hosted-API client
  // relies on this to drop a lapsed key's premium data at once, and reads after a write.
  it("cacheDeletePrefix also deletes the persisted and stale copies, so a purged value never comes back", async () => {
    const backend = memoryBackend();
    const mod = await freshCache(backend);
    mod.cacheSet("plugin:a:1", "a1", 60_000);
    mod.cacheStore("plugin:a:2", "a2", 60_000);
    mod.cacheSet("plugin:b:1", "b1", 60_000);

    mod.cacheDeletePrefix("plugin:a:");

    expect(backend.deletePrefix).toHaveBeenCalledWith("plugin:a:");
    expect(mod.cacheGet("plugin:a:1")).toBeUndefined();
    expect(mod.cacheGet("plugin:a:2")).toBeUndefined();
    expect(mod.staleGet("plugin:a:2")).toBeUndefined();
    expect(mod.cacheGet("plugin:b:1")).toBe("b1");

    // And after a restart, nothing purged is loaded back from the backend.
    const after = await freshCache(backend);
    expect(after.cacheGet("plugin:a:1")).toBeUndefined();
    expect(after.cacheGet("plugin:b:1")).toBe("b1");
  });

  it("when the backend's delete throws, the purge still holds: purged keys are never hydrated again", async () => {
    const backend = memoryBackend();
    backend.deletePrefix.mockImplementation(() => {
      throw new Error("disk gone");
    });
    const mod = await freshCache(backend);
    mod.cacheSet("plugin:d:1", "d1", 60_000);
    mod.cacheSet("plugin:e:1", "e1", 60_000);

    expect(() => mod.cacheDeletePrefix("plugin:d:")).not.toThrow();

    expect(backend.rows.has("plugin:d:1")).toBe(true); // still on disk...
    expect(mod.cacheGet("plugin:d:1")).toBeUndefined(); // ...but never served from it
    expect(mod.staleGet("plugin:d:1")).toBeUndefined();
    // A value cached again under the purged prefix afterwards is served normally.
    mod.cacheSet("plugin:d:1", "d2", 60_000);
    expect(mod.cacheGet("plugin:d:1")).toBe("d2");
    expect(mod.cacheGet("plugin:e:1")).toBe("e1");
  });

  it("a backend that throws never breaks a request", async () => {
    vi.resetModules();
    const mod = await import("./cache.js");
    mod.setCachePersistence({
      load: () => {
        throw new Error("disk gone");
      },
      save: () => {
        throw new Error("disk gone");
      },
      deletePrefix: () => {
        throw new Error("disk gone");
      },
    });
    await expect(mod.cached("persist:broken", 1000, async () => "ok")).resolves.toBe("ok");
    expect(mod.cacheGet("persist:broken")).toBe("ok");
  });
});
