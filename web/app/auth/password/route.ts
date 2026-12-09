import type { NextRequest } from "next/server";
import { refuseCrossSite, refuseNonJson, relayOwnerAccountCall, SESSION_COOKIE } from "@/lib/webSession";

// Changes the password from Settings (#19). The API server wants the Web Session and, in the
// same request, proof: the current password, or a passkey's answer to a fresh confirmation
// challenge (/auth/password/options). Every other session ends; this browser stays signed in.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the passwords");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as {
    newPassword?: unknown;
    currentPassword?: unknown;
    passkey?: unknown;
  } | null;
  return relayOwnerAccountCall("POST", "/password", {
    body: { newPassword: body?.newPassword, currentPassword: body?.currentPassword, passkey: body?.passkey },
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}
