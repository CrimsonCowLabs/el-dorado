import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateIndicators, fetchIndicators, fetchLookback } from "./indicatorsApi";

// #162: the chart asks the server for everything about its Indicators.

afterEach(() => vi.unstubAllGlobals());

function stub(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("calculateIndicators", () => {
  it("posts the bars it is given, stored or fresh, as rows, with the anchor and the Indicators asked for", async () => {
    const fetchMock = stub(200, { results: [{ values: { sma: [null, 2] } }] });
    const bars = [
      { time: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
      { time: 2, open: 1.5, high: 2.5, low: 1, close: 2, volume: 0 },
    ];
    const results = await calculateIndicators(bars, 2, [{ indicator: "sma", params: { length: 2 } }]);
    expect(results).toEqual([{ values: { sma: [null, 2] } }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/indicators/calculate");
    expect(JSON.parse(String(init.body))).toEqual({
      bars: [
        [1, 1, 2, 0.5, 1.5, 10],
        [2, 1.5, 2.5, 1, 2, 0],
      ],
      anchor: 2,
      indicators: [{ indicator: "sma", params: { length: 2 } }],
    });
  });

  it("throws the server's error, and on an answer that isn't one result per Indicator", async () => {
    stub(400, { error: "Send bars." });
    await expect(calculateIndicators([], undefined, [])).rejects.toThrow("Send bars.");
    stub(200, { results: [] });
    await expect(calculateIndicators([], undefined, [{ indicator: "sma", params: {} }])).rejects.toThrow();
  });
});

describe("fetchIndicators and fetchLookback", () => {
  it("read the list and the lookback, and throw on anything else", async () => {
    stub(200, { indicators: [{ key: "sma" }] });
    expect(await fetchIndicators()).toEqual([{ key: "sma" }]);
    stub(200, []);
    await expect(fetchIndicators()).rejects.toThrow();
    const fetchMock = stub(200, { bars: 50 });
    expect(await fetchLookback([{ indicator: "sma", params: { length: 50 } }])).toBe(50);
    expect(fetchMock).toHaveBeenCalledWith("/api/indicators/lookback", expect.objectContaining({ method: "POST" }));
    stub(500, {});
    await expect(fetchLookback([])).rejects.toThrow("HTTP 500");
  });
});
