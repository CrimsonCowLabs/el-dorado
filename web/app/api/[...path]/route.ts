import { NextRequest, NextResponse } from "next/server";
import { getApiKey } from "@/lib/api-key";
import { apiUrl } from "@/lib/env";
import { isSignedIn, AUTH_API_PATH, SESSION_COOKIE, SESSION_HEADER } from "@/lib/webSession";

// A route handler (rather than next.config.ts rewrites) because rewrites
// can't attach a header to the proxied request — and the shared API key
// must never reach the browser, only travel server-to-server.
const API_URL = apiUrl();

/** Upstream response headers passed through to the browser, besides content-type. */
const RELAYED_RESPONSE_HEADERS = ["x-data-as-of", "x-data-stale", "x-window-start"];

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** A path segment as sent upstream: decoded, with what would end or split it encoded again. */
function upstreamSegment(segment: string): string {
  return decodeSegment(segment).replace(/[%/?#]/g, (c) => encodeURIComponent(c));
}

async function proxy(req: NextRequest, path: string[]): Promise<NextResponse> {
  // The auth API is the web app's own business (lib/webSession.ts, the /auth routes);
  // a browser never reaches it through here, signed in or not.
  // Express matches paths case-insensitively, and a segment may hold an encoded "/", so the
  // check is on the whole path, decoded and lower-cased.
  const target = path.map(decodeSegment).join("/").toLowerCase();
  if (target === AUTH_API_PATH || target.startsWith(`${AUTH_API_PATH}/`)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  // The gate (#17, ADR-0016): nothing is forwarded with the API key without a live Web Session.
  // When the session can't be checked, the call fails closed.
  const sessionId = req.cookies.get(SESSION_COOKIE)?.value;
  let signedIn: boolean;
  try {
    signedIn = await isSignedIn(sessionId);
  } catch {
    return NextResponse.json({ error: "The API server isn't reachable." }, { status: 503 });
  }
  if (!signedIn || !sessionId) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  // A segment's own "/" (a Spread's expression, AAPL / SPY, #210) stays encoded, so it is one
  // segment upstream too, however the segment was handed over.
  const url = `${API_URL}/api/${path.map(upstreamSegment).join("/")}${req.nextUrl.search}`;
  const apiKey = getApiKey();

  const headers = new Headers();
  const contentType = req.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  if (apiKey) headers.set("x-api-key", apiKey);
  // Whose call this is (ADR-0021, #60): the API resolves the Web Session to its User itself, so it
  // acts for whoever is signed in rather than taking the proxy's word for a user id.
  headers.set(SESSION_HEADER, sessionId);
  // Relayed, not fabricated: only meaningful (and only trusted by the API)
  // when TRUST_PROXY=1 is set there — see server/src/index.ts.
  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) headers.set("x-forwarded-for", forwardedFor);

  const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.method !== "DELETE";

  const upstream = await fetch(url, {
    method: req.method,
    headers,
    body: hasBody ? await req.text() : undefined,
    cache: "no-store",
  });

  const body = upstream.status === 204 ? null : await upstream.arrayBuffer();
  const responseHeaders = new Headers({ "content-type": upstream.headers.get("content-type") ?? "application/json" });
  // Freshness of served history (issue eodgooch/OpenTerminal#162) and where its Chart Window
  // starts among warmup bars (eodgooch/OpenTerminal#224); see web/lib/history.ts.
  for (const name of RELAYED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  return new NextResponse(body, { status: upstream.status, headers: responseHeaders });
}

type RouteContext = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: RouteContext) {
  return proxy(req, (await ctx.params).path);
}
export async function POST(req: NextRequest, ctx: RouteContext) {
  return proxy(req, (await ctx.params).path);
}
export async function DELETE(req: NextRequest, ctx: RouteContext) {
  return proxy(req, (await ctx.params).path);
}
export async function PATCH(req: NextRequest, ctx: RouteContext) {
  return proxy(req, (await ctx.params).path);
}
export async function PUT(req: NextRequest, ctx: RouteContext) {
  return proxy(req, (await ctx.params).path);
}
