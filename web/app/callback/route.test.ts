import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/webSession";
import { GET } from "./route";

// A Plugin's OAuth sign-in coming back (Plugin API 2.8.0, #124): handed to the Plugin its state
// names, as the User signed in in this browser, and to nothing else.

const SESSION = { expiresAt: new Date(Date.now() + 86_400_000).toISOString(), username: "ann", role: "admin" };

/** A stand-in API server where `live-session` is signed in and the acme plugin answers a page. */
function apiServer() {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname.startsWith("/api/auth/sessions")) {
      const live = `${pathname} ${JSON.stringify([...new Headers(init?.headers)])} ${init?.body ?? ""}`.includes("live-session");
      return live ? Response.json({ session: SESSION, ...SESSION }) : new Response(null, { status: 404 });
    }
    if (pathname === "/api/plugins/acme/callback") return new Response("<p>Signed in.</p>", { headers: { "content-type": "text/html; charset=utf-8" } });
    return Response.json({ error: "Not found." }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return () => fetchMock.mock.calls.filter(([url]) => !String(url).includes("/api/auth/"));
}

const come = (query: string, session: string | null = "live-session") =>
  GET(new NextRequest(`http://localhost:3000/callback${query}`, { headers: session ? { cookie: `${SESSION_COOKIE}=${session}` } : {} }));

afterEach(() => vi.unstubAllGlobals());

describe("GET /callback", () => {
  it("hands the sign-in, query and all, to the plugin its state names, with the browser's Web Session", async () => {
    const calls = apiServer();
    const res = await come("?code=c%2F1&state=acme.r4nd0m");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<p>Signed in.</p>");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const [[url, init]] = calls();
    expect(new URL(String(url)).pathname).toBe("/api/plugins/acme/callback");
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({ code: "c/1", state: "acme.r4nd0m" });
    expect(new Headers(init?.headers).get("x-session-id")).toBe("live-session");
  });

  it("goes nowhere without a state that names a plugin", async () => {
    const calls = apiServer();
    for (const query of ["", "?code=1", "?code=1&state=r4nd0m", "?state=..%2Fsettings.x", "?state=acme%2F..%2Fx.y", "?state=acme."]) {
      const res = await come(query);
      expect(res.status, query).toBe(400);
      expect(await res.text()).toMatch(/Start it again from Settings/);
    }
    expect(calls()).toEqual([]);
  });

  it("needs a live Web Session, and says so in words, not JSON", async () => {
    const calls = apiServer();
    const res = await come("?code=1&state=acme.r4nd0m", null);
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/signed in to El Dorado/);
    expect(calls()).toEqual([]);
  });

  it("answers a plugin that isn't there or is switched off in words too", async () => {
    apiServer();
    const res = await come("?code=1&state=gone.r4nd0m");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
  });
});
