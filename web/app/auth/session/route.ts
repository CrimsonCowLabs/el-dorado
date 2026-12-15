import { NextResponse, type NextRequest } from "next/server";
import { currentSession, SESSION_COOKIE } from "@/lib/webSession";

// Whether this browser's Web Session is still live (#17), so an open page can go to the
// sign-in page once it has ended (expired, signed out elsewhere, or the password was reset),
// and, while it is, the signed-in username the TopBar's user menu shows (#52) and the User's
// role, which decides whether the Settings page shows its Server group (#64).
export async function GET(request: NextRequest) {
  try {
    const session = await currentSession(request.cookies.get(SESSION_COOKIE)?.value);
    return NextResponse.json(
      session ? { signedIn: true, username: session.username, role: session.role } : { signedIn: false }
    );
  } catch {
    return NextResponse.json({ error: "The API server isn't reachable." }, { status: 503 });
  }
}
