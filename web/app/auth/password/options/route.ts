import type { NextRequest } from "next/server";
import { refuseCrossSite, refuseNonJson, relayOwnerAccountCall, SESSION_COOKIE } from "@/lib/webSession";

// The challenge for confirming with a passkey before changing the password (#19), for the
// signed-in owner only. Its answer is good for one password change, not for signing in.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the request");
  if (refused) return refused;
  return relayOwnerAccountCall("POST", "/password/options", {
    body: {},
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}
