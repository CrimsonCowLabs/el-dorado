import type { NextRequest } from "next/server";
import {
  passkeyResponseFrom,
  refuseCrossSite,
  refuseNonJson,
  relayOwnerAccountCall,
  SESSION_COOKIE,
} from "@/lib/webSession";

// Passkeys (#18). GET says whether passkeys can work at the configured web origin and whether
// one is registered, which the sign-in page needs before anyone signs in. POST registers a
// passkey on this device for the signed-in owner: the API server checks the Web Session and
// verifies the answer to the challenge from /auth/passkeys/options.
export async function GET() {
  return relayOwnerAccountCall("GET", "/passkeys");
}

export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the passkey");
  if (refused) return refused;
  return relayOwnerAccountCall("POST", "/passkeys", {
    body: { response: await passkeyResponseFrom(request) },
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}
