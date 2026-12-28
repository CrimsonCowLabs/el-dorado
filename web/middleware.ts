import { NextResponse, type NextRequest } from "next/server";
import { pageGate } from "@/lib/pageGate";
import { currentSession, usersExist, SESSION_COOKIE } from "@/lib/webSession";

// The page gate (#17, ADR-0016): every page needs a live Web Session. Before the first User
// exists only the Setup Wizard's /setup is served; while signed out only /sign-in and /sign-up
// (an invite link's, #70). It fails
// closed: when the API server can't answer, no page is served. A User signed in with a temporary
// password (#67) is served only the page where they choose their own.
//
// Not matched, so not gated here: /api (the proxy gates itself, answering 401 rather than
// redirecting), /auth (sign-in, account creation and sign-out themselves) and Next's static
// assets under /_next.
export async function middleware(request: NextRequest) {
  try {
    const session = await currentSession(request.cookies.get(SESSION_COOKIE)?.value);
    const signedIn = session !== null;
    const gate = pageGate({
      pathname: request.nextUrl.pathname,
      search: request.nextUrl.search,
      // A live session means the account exists; only ask when signed out.
      usersExist: signedIn || (await usersExist()),
      signedIn,
      mustChangePassword: session?.mustChangePassword ?? false,
    });
    return gate ? NextResponse.redirect(new URL(gate.redirect, request.url)) : NextResponse.next();
  } catch {
    return new NextResponse("El Dorado's API server isn't reachable yet. Reload in a moment.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "5" },
    });
  }
}

export const config = {
  // Node.js, not the edge runtime: lib/api-key.ts reads the API key file from disk.
  runtime: "nodejs",
  matcher: ["/((?!api/|auth/|_next/|favicon\\.ico$).*)"],
};
