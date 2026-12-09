import { NextResponse, type NextRequest } from "next/server";
import { isSignedIn, SESSION_COOKIE } from "@/lib/webSession";

// Whether this browser's Web Session is still live (#17), so an open workspace can go to the
// sign-in page once it has ended (expired, signed out elsewhere, or the password was reset).
export async function GET(request: NextRequest) {
  try {
    return NextResponse.json({ signedIn: await isSignedIn(request.cookies.get(SESSION_COOKIE)?.value) });
  } catch {
    return NextResponse.json({ error: "The API server isn't reachable." }, { status: 503 });
  }
}
