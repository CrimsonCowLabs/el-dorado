import type { NextRequest } from "next/server";
import { passkeyPath, refuseCrossSite, refuseNonJson, relayOwnerAccountCall, SESSION_COOKIE } from "@/lib/webSession";

// Renames (PATCH { name }) or removes (DELETE) one passkey from Settings (#19). The API server
// checks the Web Session. A removed passkey can no longer sign in; the password always stays,
// so removing the last one never locks the owner out.
type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, ctx: RouteContext) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request, "the name");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  return relayOwnerAccountCall("PATCH", passkeyPath((await ctx.params).id), {
    body: { name: body?.name ?? null },
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}

export async function DELETE(request: NextRequest, ctx: RouteContext) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  return relayOwnerAccountCall("DELETE", passkeyPath((await ctx.params).id), {
    sessionId: request.cookies.get(SESSION_COOKIE)?.value,
  });
}
