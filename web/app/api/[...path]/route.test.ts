import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AS_OF_HEADER, STALE_HEADER, WINDOW_START_HEADER } from "@/lib/history";
import { SESSION_COOKIE, SESSION_HEADER } from "@/lib/webSession";
import { GET, POST } from "./route";

// The proxy is how the browser reaches the API server, so any history
// response header it fails to relay is lost to the chart. Losing
// X-Window-Start would make every chart treat its warmup bars as window bars.

const LIVE_SESSION = "live-session-id";

/** A stand-in API server: the auth API knows one live Web Session, and every other
 * path answers with `headers`. */
function upstreamReturning(headers: Record<string, string>) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input).includes("/api/auth/sessions/current")) {
      const live = new Headers(init?.headers).get("x-session-id") === LIVE_SESSION;
      return new Response(live ? "{}" : '{"error":"Not signed in."}', { status: live ? 200 : 401 });
    }
    return new Response("[]", { status: 200, headers: { "content-type": "application/json", ...headers } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The calls that reached the API server, other than checking the session. */
function forwardedCalls(fetchMock: ReturnType<typeof upstreamReturning>) {
  return fetchMock.mock.calls.filter(([input]) => !String(input).includes("/api/auth/"));
}

function withSession(session: string | null): Headers {
  const headers = new Headers();
  if (session !== null) headers.set("cookie", `${SESSION_COOKIE}=${session}`);
  return headers;
}

function call(handler: typeof GET, path: string[], { session = LIVE_SESSION, method = "GET" } = {}) {
  const req = new NextRequest(`http://localhost:3000/api/${path.join("/")}`, { method, headers: withSession(session) });
  return handler(req, { params: Promise.resolve({ path }) });
}

function getHistory(session: string | null = LIVE_SESSION) {
  const req = new NextRequest("http://localhost:3000/api/market/history/AAPL?range=1D&warmup=200", {
    headers: withSession(session),
  });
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

    expect(forwardedCalls(fetchMock)[0][0]).toMatch(/\/api\/market\/history\/AAPL\?range=1D&warmup=200$/);
  });
});

describe("API proxy gate", () => {
  it("answers 401 without a session cookie, and never calls the API with the key", async () => {
    const fetchMock = upstreamReturning({});

    const res = await getHistory(null);

    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 401 for an ended or unknown session, and forwards nothing", async () => {
    const fetchMock = upstreamReturning({});

    const res = await call(POST, ["portfolios"], { session: "ended-session", method: "POST" });

    expect(res.status).toBe(401);
    expect(forwardedCalls(fetchMock)).toHaveLength(0);
  });

  it("forwards a signed-in call", async () => {
    const fetchMock = upstreamReturning({});

    const res = await call(GET, ["memory"]);

    expect(res.status).toBe(200);
    expect(forwardedCalls(fetchMock)[0][0]).toMatch(/\/api\/memory$/);
  });

  it("forwards the Web Session with the call, so the API acts for its User (ADR-0021)", async () => {
    const fetchMock = upstreamReturning({});

    await call(GET, ["memory"]);

    const headers = new Headers(forwardedCalls(fetchMock)[0][1]?.headers);
    expect(headers.get(SESSION_HEADER)).toBe(LIVE_SESSION);
  });

  it("never forwards a browser's call to the auth API, even signed in", async () => {
    const fetchMock = upstreamReturning({});

    for (const path of [["auth", "sessions"], ["Auth", "sessions"], ["auth/sessions"], ["AUTH"]]) {
      const res = await call(POST, path, { method: "POST" });
      expect(res.status).toBe(404);
    }
    expect(forwardedCalls(fetchMock)).toHaveLength(0);
  });

  it("answers 503 when the session can't be checked, and forwards nothing", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await call(GET, ["memory"]);

    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("API proxy paths (#210)", () => {
  it("keeps a segment's own slash, a Spread's, encoded upstream, however it was handed over", async () => {
    const fetchMock = upstreamReturning({});
    await call(GET, ["history", "AAPL / SPY"]);
    await call(GET, ["history", "AAPL%20%2F%20SPY"]);
    await call(GET, ["history", "BRK-B"]);
    const urls = forwardedCalls(fetchMock).map(([input]) => new URL(String(input)).pathname);
    expect(urls).toEqual(["/api/history/AAPL%20%2F%20SPY", "/api/history/AAPL%20%2F%20SPY", "/api/history/BRK-B"]);
  });
});
