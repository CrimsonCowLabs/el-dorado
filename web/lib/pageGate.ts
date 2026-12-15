// Where a page request goes (#17, ADR-0016), decided from whether any User exists and
// whether the request has a live Web Session. middleware.ts applies it to every page; /api calls
// are gated by the proxy itself (app/api/[...path]/route.ts), which answers 401 instead. A User
// signed in with a temporary password an Admin gave them (#67) sees only the page where they
// choose their own; the API refuses them everything else too, with 403.

export const SIGN_IN_PATH = "/sign-in";
/** The Setup Wizard's first step, creating the account; the rest of it runs in the workspace. */
export const SETUP_PATH = "/setup";
/** Where a User signed in with a temporary password chooses their own (#67). */
export const CHANGE_PASSWORD_PATH = "/change-password";

export function pageGate({
  pathname,
  usersExist,
  signedIn,
  mustChangePassword = false,
}: {
  pathname: string;
  usersExist: boolean;
  signedIn: boolean;
  /** The signed-in User has a temporary password, and must choose their own first (#67). */
  mustChangePassword?: boolean;
}): { redirect: string } | null {
  if (!usersExist) return pathname === SETUP_PATH ? null : { redirect: SETUP_PATH };
  if (signedIn && mustChangePassword) return pathname === CHANGE_PASSWORD_PATH ? null : { redirect: CHANGE_PASSWORD_PATH };
  if (signedIn) {
    return pathname === SIGN_IN_PATH || pathname === SETUP_PATH || pathname === CHANGE_PASSWORD_PATH ? { redirect: "/" } : null;
  }
  if (pathname === SIGN_IN_PATH) return null;
  if (pathname === "/" || pathname === SETUP_PATH) return { redirect: SIGN_IN_PATH };
  return { redirect: `${SIGN_IN_PATH}?next=${encodeURIComponent(pathname)}` };
}

/** The page to open after signing in: `next` when it is a path on this site, else "/". */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  return next;
}
