import { NextResponse, type NextRequest } from "next/server";
import { pageGate } from "@/lib/pageGate";
import { ownerAccountExists, isSignedIn, SESSION_COOKIE } from "@/lib/webSession";

// The page gate (#17, ADR-0016): every page needs a live Web Session. Before the Owner Account
// exists only the Setup Wizard's /setup is served; while signed out only /sign-in. It fails
// closed: when the API server can't answer, no page is served.
//
// Not matched, so not gated here: /api (the proxy gates itself, answering 401 rather than
// redirecting), /auth (sign-in, account creation and sign-out themselves) and Next's static
// assets under /_next.
export async function middleware(request: NextRequest) {
  try {
    const signedIn = await isSignedIn(request.cookies.get(SESSION_COOKIE)?.value);
    const gate = pageGate({
      pathname: request.nextUrl.pathname,
      // A live session means the account exists; only ask when signed out.
      ownerAccountExists: signedIn || (await ownerAccountExists()),
      signedIn,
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
