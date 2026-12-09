import type { NextRequest } from "next/server";
import {
  createOwnerAccount,
  credentialsFrom,
  refuseCrossSite,
  refuseNonJson,
  respondWithSession,
} from "@/lib/webSession";

// The Setup Wizard's first step (#17): creates the one Owner Account and signs in with it. The
// API server refuses a second Owner Account, so once one exists this route only answers 409.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request);
  if (refused) return refused;
  const { username, password } = await credentialsFrom(request);
  return respondWithSession(await createOwnerAccount(username, password), request, 201);
}
