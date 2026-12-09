import { NextResponse, type NextRequest } from "next/server";
import { SIGN_IN_PATH } from "@/lib/pageGate";
import { endSession, SESSION_COOKIE } from "@/lib/webSession";

// Signing out (#17): ends the Web Session on the API server, so its id stops working everywhere,
// clears the cookie and goes to the sign-in page. A form POST, so it works without JavaScript;
// SameSite=Lax keeps another site's form from sending the cookie.
export async function POST(request: NextRequest) {
  const sessionId = request.cookies.get(SESSION_COOKIE)?.value;
  if (sessionId) await endSession(sessionId).catch(() => undefined);
  const res = NextResponse.redirect(new URL(SIGN_IN_PATH, request.url), 303);
  res.cookies.set({ name: SESSION_COOKIE, value: "", path: "/", maxAge: 0 });
  return res;
}
