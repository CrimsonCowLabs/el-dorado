import type { NextRequest } from "next/server";
import {
  passkeyResponseFrom,
  refuseCrossSite,
  refuseNonJson,
  respondWithSession,
  signInWithPasskey,
} from "@/lib/webSession";

// Signs in with a passkey (#18): the API server verifies the answer to its challenge and opens
// the same Web Session a password sign-in does, so the cookie is set the same way.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the passkey");
  if (refused) return refused;
  return respondWithSession(await signInWithPasskey(await passkeyResponseFrom(request)), request, 200);
}
