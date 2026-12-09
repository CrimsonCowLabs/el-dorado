import type { NextRequest } from "next/server";
import { createAccount, credentialsFrom, respondWithSession } from "@/lib/webSession";

// The Setup Wizard's first step (#17): creates the one Owner Account and signs in with it. The
// API server refuses a second account, so once one exists this route only ever answers 409.
export async function POST(request: NextRequest) {
  const { username, password } = await credentialsFrom(request);
  return respondWithSession(await createAccount(username, password), request, 201);
}
