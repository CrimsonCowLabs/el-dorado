import type { NextRequest } from "next/server";
import { relayOwnerAccountCall, SESSION_COOKIE } from "@/lib/webSession";

// Settings › Passkeys (#19): the registered passkeys, each with its name and when it was added
// and last used. The API server answers 401 without a live Web Session.
export async function GET(request: NextRequest) {
  return relayOwnerAccountCall("GET", "/passkeys/registered", {
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}
