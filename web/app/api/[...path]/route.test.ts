import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AS_OF_HEADER, STALE_HEADER, WINDOW_START_HEADER } from "@/lib/history";
import { GET } from "./route";

// The proxy is how the browser reaches the API server, so any history
// response header it fails to relay is lost to the chart. Losing
// X-Window-Start would make every chart treat its warmup bars as window bars.

function upstreamReturning(headers: Record<string, string>) {
  const fetchMock = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response("[]", { status: 200, headers: { "content-type": "application/json", ...headers } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function getHistory() {
  const req = new NextRequest("http://localhost:3000/api/market/history/AAPL?range=1D&warmup=200");
  return GET(req, { params: Promise.resolve({ path: ["market", "history", "AAPL"] }) });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("API proxy", () => {
  it("relays X-Window-Start alongside the freshness headers", async () => {
    upstreamReturning({
      "X-Data-As-Of": "2025-12-04T21:00:00.000Z",
      "X-Data-Stale": "true",
      "X-Window-Start": "1764858600",
    });

    const res = await getHistory();

    expect(res.status).toBe(200);
    expect(res.headers.get(WINDOW_START_HEADER)).toBe("1764858600");
    expect(res.headers.get(AS_OF_HEADER)).toBe("2025-12-04T21:00:00.000Z");
    expect(res.headers.get(STALE_HEADER)).toBe("true");
  });

  it("adds no history header the server did not send", async () => {
    upstreamReturning({});

    const res = await getHistory();

    expect(res.headers.get(WINDOW_START_HEADER)).toBeNull();
    expect(res.headers.get(AS_OF_HEADER)).toBeNull();
    expect(res.headers.get(STALE_HEADER)).toBeNull();
  });

  it("forwards the path and query, warmup included, to the API server", async () => {
    const fetchMock = upstreamReturning({});

    await getHistory();

    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/market\/history\/AAPL\?range=1D&warmup=200$/);
  });
});
