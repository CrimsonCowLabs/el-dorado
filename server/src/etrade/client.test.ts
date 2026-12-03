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

describe("getPortfolio", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ETRADE_CONSUMER_KEY;
    delete process.env.ETRADE_CONSUMER_SECRET;
  });

  function jsonResponse(body: unknown): Response {
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as unknown as Response;
  }

  it("normalizes a single-page response whose Position comes back as a bare object (not an array) into a one-element array", async () => {
    process.env.ETRADE_CONSUMER_KEY = "ck";
    process.env.ETRADE_CONSUMER_SECRET = "cs";
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        PortfolioResponse: {
          AccountPortfolio: {
            totalPages: 1,
            Position: {
              Product: { symbol: "AAPL" },
              quantity: 10,
              pricePaid: 150.5,
              marketValue: 1800,
              totalGain: 300,
              totalGainPct: 20,
            },
          },
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getPortfolio } = await import("./client.js");

    const { positions, truncated } = await getPortfolio("at", "ats", "key-1");

    expect(positions).toEqual([
      { symbol: "AAPL", quantity: 10, pricePaid: 150.5, marketValue: 1800, totalGain: 300, totalGainPct: 20 },
    ]);
    expect(truncated).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accumulates positions across every page a multi-page response claims", async () => {
    process.env.ETRADE_CONSUMER_KEY = "ck";
    process.env.ETRADE_CONSUMER_SECRET = "cs";
    const fetchMock = vi.fn((url: string) => {
      const pageNumber = new URL(url).searchParams.get("pageNumber") ?? "1";
      return Promise.resolve(
        jsonResponse({
          PortfolioResponse: {
            AccountPortfolio: {
              totalPages: 3,
              Position: [
                {
                  Product: { symbol: `SYM${pageNumber}A` },
                  quantity: 1,
                  pricePaid: 1,
                  marketValue: 1,
                },
                {
                  Product: { symbol: `SYM${pageNumber}B` },
                  quantity: 2,
                  pricePaid: 2,
                  marketValue: 2,
                },
              ],
            },
          },
        })
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const { getPortfolio } = await import("./client.js");

    const { positions, truncated } = await getPortfolio("at", "ats", "key-1");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(positions.map((p) => p.symbol)).toEqual(["SYM1A", "SYM1B", "SYM2A", "SYM2B", "SYM3A", "SYM3B"]);
    expect(truncated).toBe(false);
  });

  it("parses an option Position's securityType/callPut/strikePrice/expirationDate/positionType, zero-padding a single-digit month/day", async () => {
    process.env.ETRADE_CONSUMER_KEY = "ck";
    process.env.ETRADE_CONSUMER_SECRET = "cs";
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        PortfolioResponse: {
          AccountPortfolio: {
            totalPages: 1,
            Position: {
              Product: {
                symbol: "AAPL",
                securityType: "OPTN",
                callPut: "CALL",
                strikePrice: 150,
                expiryYear: 2026,
                expiryMonth: 1,
                expiryDay: 16,
              },
              positionType: "SHORT",
              quantity: 1,
              pricePaid: 2.5,
              marketValue: 250,
            },
          },
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getPortfolio } = await import("./client.js");

    const { positions } = await getPortfolio("at", "ats", "key-1");

    expect(positions).toEqual([
      {
        symbol: "AAPL",
        quantity: 1,
        pricePaid: 2.5,
        marketValue: 250,
        totalGain: undefined,
        totalGainPct: undefined,
        securityType: "OPTN",
        callPut: "CALL",
        strikePrice: 150,
        expirationDate: "2026-01-16",
        positionType: "SHORT",
      },
    ]);
  });

  it("parses a double-digit month/day expiration without extra padding", async () => {
    process.env.ETRADE_CONSUMER_KEY = "ck";
    process.env.ETRADE_CONSUMER_SECRET = "cs";
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        PortfolioResponse: {
          AccountPortfolio: {
            totalPages: 1,
            Position: {
              Product: {
                symbol: "AAPL",
                securityType: "OPTN",
                callPut: "PUT",
                strikePrice: 100,
                expiryYear: 2026,
                expiryMonth: 12,
                expiryDay: 25,
              },
              positionType: "LONG",
              quantity: 1,
              pricePaid: 2.5,
              marketValue: 250,
            },
          },
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getPortfolio } = await import("./client.js");

    const { positions } = await getPortfolio("at", "ats", "key-1");

    expect(positions[0].expirationDate).toBe("2026-12-25");
  });

  it("leaves every option-specific field undefined for an equity Position with no Product.callPut/strike/expiry fields, rather than throwing or producing garbage values", async () => {
    process.env.ETRADE_CONSUMER_KEY = "ck";
    process.env.ETRADE_CONSUMER_SECRET = "cs";
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        PortfolioResponse: {
          AccountPortfolio: {
            totalPages: 1,
            Position: {
              Product: { symbol: "AAPL", securityType: "EQ" },
              quantity: 10,
              pricePaid: 150.5,
              marketValue: 1800,
            },
          },
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getPortfolio } = await import("./client.js");

    const { positions } = await getPortfolio("at", "ats", "key-1");

    expect(positions[0]).toMatchObject({
      symbol: "AAPL",
      securityType: "EQ",
      callPut: undefined,
      strikePrice: undefined,
      expirationDate: undefined,
      positionType: undefined,
    });
  });

  it("stops after a hard cap of 10 pages and reports truncated: true when the response always claims more pages remain", async () => {
    process.env.ETRADE_CONSUMER_KEY = "ck";
    process.env.ETRADE_CONSUMER_SECRET = "cs";
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        PortfolioResponse: {
          AccountPortfolio: {
            totalPages: 999,
            Position: { Product: { symbol: "AAPL" }, quantity: 1, pricePaid: 1, marketValue: 1 },
          },
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const { getPortfolio } = await import("./client.js");

    const { positions, truncated } = await getPortfolio("at", "ats", "key-1");

    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(10);
    expect(positions.length).toBeLessThanOrEqual(10);
    expect(truncated).toBe(true);
  });
});
