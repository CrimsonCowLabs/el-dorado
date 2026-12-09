import type { NextRequest } from "next/server";
import { refuseCrossSite, refuseNonJson, relayOwnerAccountCall, SESSION_COOKIE } from "@/lib/webSession";

// Settings' **Sign out other sessions** (#19): ends every Web Session except this browser's,
// which keeps its cookie and stays signed in. Answers { ended }, how many were ended.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the request");
  if (refused) return refused;
  return relayOwnerAccountCall("DELETE", "/sessions/others", {
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}
