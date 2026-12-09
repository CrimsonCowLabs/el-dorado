import { NextResponse, type NextRequest } from "next/server";
import { SIGN_IN_PATH } from "@/lib/pageGate";
import { endSession, refuseCrossSite, SESSION_COOKIE } from "@/lib/webSession";

// Signing out (#17): ends the Web Session on the API server, so its id stops working everywhere,
// clears the cookie and goes to the sign-in page. A form POST, so it works without JavaScript.
// One from another site is refused, so it can't clear the cookie behind the owner's back.
export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const sessionId = request.cookies.get(SESSION_COOKIE)?.value;
  if (sessionId) await endSession(sessionId).catch(() => undefined);
  const res = NextResponse.redirect(new URL(SIGN_IN_PATH, request.url), 303);
  res.cookies.set({ name: SESSION_COOKIE, value: "", path: "/", maxAge: 0 });
  return res;
}
