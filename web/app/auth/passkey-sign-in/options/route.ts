import type { NextRequest } from "next/server";
import { refuseCrossSite, refuseNonJson, relayOwnerAccountCall } from "@/lib/webSession";

// The challenge and options for signing in with a passkey (#18). Outside the gate, like the
// sign-in page. The API server keeps the challenge until it is answered once or expires.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the request");
  if (refused) return refused;
  return relayOwnerAccountCall("POST", "/sessions/passkey/options", { body: {} });
}
