import { afterEach, describe, expect, it, vi } from "vitest";

describe("etrade client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ETRADE_CONSUMER_KEY;
    delete process.env.ETRADE_CONSUMER_SECRET;
  });

  it("fails fast when a request to E*TRADE hangs past PROVIDER_FETCH_TIMEOUT_MS instead of hanging forever", async () => {
    process.env.ETRADE_CONSUMER_KEY = "ck";
    process.env.ETRADE_CONSUMER_SECRET = "cs";
    const ORIGINAL_TIMEOUT = process.env.PROVIDER_FETCH_TIMEOUT_MS;
    process.env.PROVIDER_FETCH_TIMEOUT_MS = "50";
    vi.resetModules();
    try {
      const fetchMock = vi.fn((_url: string, opts?: { signal?: AbortSignal }) => {
        // Never resolves on its own — only rejects once the timeout's AbortSignal fires.
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { getRequestToken } = await import("./client.js");
      await expect(getRequestToken()).rejects.toThrow();
    } finally {
      if (ORIGINAL_TIMEOUT === undefined) delete process.env.PROVIDER_FETCH_TIMEOUT_MS;
      else process.env.PROVIDER_FETCH_TIMEOUT_MS = ORIGINAL_TIMEOUT;
      vi.resetModules();
    }
  });
});
