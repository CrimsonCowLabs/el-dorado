import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteHub } from "./quoteHub";
import type { Quote } from "./api";

const q = (symbol: string, price = 1) => ({ symbol, price }) as Quote;

function fakeFetcher(fail = new Set<string>()) {
  return vi.fn(async (symbols: string[]) => {
    const out: Record<string, Quote> = {};
    for (const s of symbols) if (!fail.has(s)) out[s] = q(s);
    return out;
  });
}

describe("QuoteHub", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("batches every subscriber's symbols into one request", async () => {
    const fetcher = fakeFetcher();
    const hub = new QuoteHub(fetcher, { isPaused: () => false });
    hub.subscribe(["AAPL", "MSFT"], 1_000, () => {}); // watchlist
    hub.subscribe(["AAPL"], 1_000, () => {}); // quote widget
    hub.subscribe(["NVDA"], 30_000, () => {}); // portfolio
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0].sort()).toEqual(["AAPL", "MSFT", "NVDA"]);
    expect(hub.get("AAPL")?.quote?.symbol).toBe("AAPL");
  });

  it("polls each symbol at its fastest subscriber's interval, still in one request per tick", async () => {
    const fetcher = fakeFetcher();
    const hub = new QuoteHub(fetcher, { isPaused: () => false, tickMs: 250 });
    hub.subscribe(["AAPL"], 1_000, () => {});
    hub.subscribe(["NVDA"], 30_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    fetcher.mockClear();
    await vi.advanceTimersByTimeAsync(5_000);
    const requested = fetcher.mock.calls.flatMap((c) => c[0]);
    expect(requested.filter((s) => s === "AAPL").length).toBeGreaterThanOrEqual(4);
    expect(requested).not.toContain("NVDA");
    for (const call of fetcher.mock.calls) expect(call[0]).toEqual(["AAPL"]);
  });

  it("stops polling a symbol once its last subscriber unsubscribes, and stops the timer when idle", async () => {
    const fetcher = fakeFetcher();
    const hub = new QuoteHub(fetcher, { isPaused: () => false });
    const unsubA = hub.subscribe(["AAPL"], 1_000, () => {});
    const unsubB = hub.subscribe(["AAPL", "MSFT"], 1_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    unsubB();
    fetcher.mockClear();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(fetcher.mock.calls.flatMap((c) => c[0])).toEqual(["AAPL"]);
    unsubA();
    fetcher.mockClear();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetcher).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("notifies subscribers when quotes arrive", async () => {
    const hub = new QuoteHub(fakeFetcher(), { isPaused: () => false });
    const listener = vi.fn();
    hub.subscribe(["AAPL"], 1_000, listener);
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).toHaveBeenCalled();
    expect(hub.get("AAPL")?.updatedAt).toBeGreaterThan(0);
  });

  it("records a request failure per symbol but keeps the last good quote", async () => {
    const fetcher = fakeFetcher();
    const hub = new QuoteHub(fetcher, { isPaused: () => false });
    hub.subscribe(["AAPL"], 1_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    fetcher.mockRejectedValueOnce(new Error("HTTP 502"));
    await vi.advanceTimersByTimeAsync(1_000);
    const s = hub.get("AAPL")!;
    expect(s.error?.message).toBe("HTTP 502");
    expect(s.quote?.symbol).toBe("AAPL");
  });

  it("marks a symbol the server couldn't resolve as errored without affecting the rest of the batch", async () => {
    const hub = new QuoteHub(fakeFetcher(new Set(["BAD"])), { isPaused: () => false });
    hub.subscribe(["AAPL", "BAD"], 1_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.get("AAPL")?.error).toBeNull();
    expect(hub.get("BAD")?.error).toBeInstanceOf(Error);
  });

  it("does not poll while paused (hidden tab)", async () => {
    let paused = true;
    const fetcher = fakeFetcher();
    const hub = new QuoteHub(fetcher, { isPaused: () => paused });
    hub.subscribe(["AAPL"], 1_000, () => {});
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetcher).not.toHaveBeenCalled();
    paused = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetcher).toHaveBeenCalled();
  });

  it("does not start a second request for a symbol whose request is still in flight", async () => {
    let release!: () => void;
    const fetcher = vi.fn(
      (symbols: string[]) =>
        new Promise<Record<string, Quote>>((resolve) => {
          release = () => resolve(Object.fromEntries(symbols.map((s) => [s, q(s)])));
        })
    );
    const hub = new QuoteHub(fetcher, { isPaused: () => false });
    hub.subscribe(["AAPL"], 1_000, () => {});
    await vi.advanceTimersByTimeAsync(5_000); // slow server
    expect(fetcher).toHaveBeenCalledTimes(1);
    release();
  });

  it("splits a batch into requests of at most maxBatch symbols (server caps /quotes at 150)", async () => {
    const fetcher = fakeFetcher();
    const hub = new QuoteHub(fetcher, { isPaused: () => false, maxBatch: 150 });
    const many = Array.from({ length: 200 }, (_, i) => `S${i}`);
    hub.subscribe(many, 1_000, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher.mock.calls.map((c) => c[0].length)).toEqual([150, 50]);
  });
});
