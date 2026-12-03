import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Yahoo throttles its crumb-gated v7 endpoints (quote, options) far more
// aggressively than the keyless v8 chart endpoint. Observed in production: a
// burst of /options and /quotes polls drew 429s, the provider's single global
// cooldown kicked in, and every /history chart request then failed with
// "yahoo rate-limited (cooling down)" for minutes — even though the chart
// endpoint itself was answering 200 for the same IP the whole time.

function chartBody() {
  return {
    chart: {
      result: [
        {
          timestamp: [1_700_000_000],
          indicators: { quote: [{ open: [1], high: [2], low: [0.5], close: [1.5], volume: [10] }] },
        },
      ],
    },
  };
}

function stubFetch() {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("https://fc.yahoo.com")) {
      return { ok: true, status: 200, headers: { get: () => "A3=abc; Path=/" } } as any;
    }
    if (url.includes("/v1/test/getcrumb")) {
      return { ok: true, status: 200, text: async () => "crumb123" } as any;
    }
    if (url.includes("/v7/finance/")) return { ok: false, status: 429 } as any;
    if (url.includes("/v8/finance/chart")) {
      return { ok: true, status: 200, json: async () => chartBody() } as any;
    }
    throw new Error("unexpected url " + url);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("yahoo 429 cooldown scope", () => {
  beforeEach(() => {
    vi.resetModules(); // fresh limiter/cooldown state per test
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a 429 on the crumb-gated options endpoint does not block chart history", async () => {
    stubFetch();
    const yahoo = await import("./yahoo.js");
    await expect(yahoo.options("GLD")).rejects.toThrow(/429/);
    // The v7 bucket is now cooling down...
    await expect(yahoo.options("GLD")).rejects.toThrow(/cooling down/);
    // ...but the v8 chart endpoint is a separate bucket and still answers.
    const candles = await yahoo.history("SLS", "6mo", "1d");
    expect(candles).toHaveLength(1);
  });

  it("a 429 on the chart endpoint still cools the chart endpoint down", async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 429 }) as any);
    vi.stubGlobal("fetch", fetchMock);
    const yahoo = await import("./yahoo.js");
    await expect(yahoo.history("SLS", "6mo", "1d")).rejects.toThrow(/429/);
    const callsAfterFirst = fetchMock.mock.calls.length;
    await expect(yahoo.history("SLS", "6mo", "1d")).rejects.toThrow(/cooling down/);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst); // no upstream call while cooling
  });
});
