import type { NextRequest } from "next/server";
import { credentialsFrom, refuseCrossSite, refuseNonJson, respondWithSession, signIn } from "@/lib/webSession";

// Signs in with the Owner Account's username and password (#17). Outside the gate, like the
// sign-in page. The API server checks the password and limits failed attempts.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request) ?? refuseNonJson(request);
  if (refused) return refused;
  const { username, password } = await credentialsFrom(request);
  return respondWithSession(await signIn(username, password), request, 200);
}
