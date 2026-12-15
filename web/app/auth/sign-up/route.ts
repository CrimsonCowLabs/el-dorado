import type { NextRequest } from "next/server";
import { refuseCrossSite, refuseNonJson, relayAuthCall, respondWithSession, signUp } from "@/lib/webSession";

// Signing up (ADR-0021), outside the gate like the sign-in page. GET says what Sign-up mode is and,
// given `?invite=`, whether that invite can still be used (#70), for the sign-up page to show the
// form or say why not. POST makes the User with the username and password they chose and signs
// them in; the API server checks the invite, or with Open (#71) its limits, and has the last word.
// It relays the browser's X-Forwarded-For as the /api proxy does, for Open sign-up's per-address
// limit, which trusts it only under TRUST_PROXY.
export async function GET(request: NextRequest) {
  const invite = request.nextUrl.searchParams.get("invite");
  return relayAuthCall("GET", invite === null ? "/sign-up" : `/sign-up?invite=${encodeURIComponent(invite)}`);
}

export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { username?: unknown; password?: unknown; invite?: unknown } | null;
  const result = await signUp({
    username: body?.username ?? null,
    password: body?.password ?? null,
    invite: body?.invite ?? null,
    forwardedFor: request.headers.get("x-forwarded-for"),
  });
  return respondWithSession(result, request, 201);
}
