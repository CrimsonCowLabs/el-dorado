import type { NextRequest } from "next/server";
import { refuseCrossSite, refuseNonJson, relayOwnerAccountCall, SESSION_COOKIE } from "@/lib/webSession";

// The challenge and options for registering a passkey (#18), for the signed-in owner only: the
// API server answers 401 without a live Web Session.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the request");
  if (refused) return refused;
  return relayOwnerAccountCall("POST", "/passkeys/options", {
    body: {},
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}
