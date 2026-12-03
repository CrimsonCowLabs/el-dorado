import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Once every UA in the pool has drawn a 403, Nasdaq is blocking this IP, not
// one UA string. Re-probing it on every quote/history poll only extends the
// block (observed: ~90% of Nasdaq calls failing 403 with no backoff at all).
describe("nasdaq 403 cooldown", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stops calling Nasdaq after every UA has been refused with 403", async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 403 }) as any);
    vi.stubGlobal("fetch", fetchMock);
    const nasdaq = await import("./nasdaq.js");
    await expect(nasdaq.earningsSurprise("AAPL")).rejects.toThrow(/403/);
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    await expect(nasdaq.earningsSurprise("MSFT")).rejects.toThrow(/cooling down/);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("a success clears the 403 cooldown escalation", async () => {
    vi.useFakeTimers();
    try {
      let blocked = true;
      const fetchMock = vi.fn(async () =>
        blocked ? ({ ok: false, status: 403 } as any) : ({ ok: true, status: 200, json: async () => ({ data: { rows: [] } }) } as any)
      );
      vi.stubGlobal("fetch", fetchMock);
      const nasdaq = await import("./nasdaq.js");
      await expect(nasdaq.earningsSurprise("AAPL")).rejects.toThrow(/403/);
      vi.advanceTimersByTime(5 * 60_000 + 1);
      blocked = false;
      await expect(nasdaq.earningsSurprise("AAPL")).resolves.toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
