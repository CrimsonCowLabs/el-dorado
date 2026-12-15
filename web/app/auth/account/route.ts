import type { NextRequest } from "next/server";
import {
  createFirstUser,
  credentialsFrom,
  refuseCrossSite,
  refuseNonJson,
  respondWithSession,
} from "@/lib/webSession";

// The Setup Wizard's first step (#17): creates the first User, an Admin, and signs in as them.
// The API server makes only the first User here, so once one exists this route only answers 409.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request);
  if (refused) return refused;
  const { username, password } = await credentialsFrom(request);
  return respondWithSession(await createFirstUser(username, password), request, 201);
}
