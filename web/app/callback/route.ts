import { NextRequest, NextResponse } from "next/server";
import { GET as apiGet } from "../api/[...path]/route";

// Where a Plugin's OAuth sign-in comes back to (Plugin API 2.8.0, ADR-0026, #124). Some services
// take only a short redirect address: Robinhood is known to take http://localhost:<port>/callback.
// The Plugin whose sign-in it is runs it through its own routes, so this only hands the request,
// query and all, to that Plugin's GET /callback: the one its `state` starts with
// ("<plugin id>.<random>"). It goes through the /api proxy, so it needs a live Web Session and the
// Plugin sees the User signed in in this browser. The Plugin decides whether the `state` is one of
// its own, and theirs.

/** A Plugin id (packages/plugin-api/loader.js), then "." and the Plugin's own random value. */
const STATE = /^([a-z0-9][a-z0-9-]*)\../;

function page(status: number, text: string): NextResponse {
  return new NextResponse(text, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const pluginId = STATE.exec(req.nextUrl.searchParams.get("state") ?? "")?.[1];
  const res = pluginId
    ? await apiGet(req, { params: Promise.resolve({ path: ["plugins", pluginId, "callback"] }) })
    : page(400, "This address finishes a plugin's sign-in, and none was under way. Start it again from Settings.");
  // The proxy's own refusals, and a Plugin that isn't there, answer JSON: say it in words.
  const answered = (res.headers.get("content-type") ?? "").startsWith("application/json")
    ? page(res.status, "El Dorado couldn't finish this sign-in. Check that you're signed in to El Dorado here, then start it again from Settings.")
    : res;
  // The address holds the sign-in's code: keep it out of caches and of the next page's Referer.
  answered.headers.set("cache-control", "no-store");
  answered.headers.set("referrer-policy", "no-referrer");
  return answered;
}
