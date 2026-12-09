// Where a page request goes (#17, ADR-0016), decided from whether the Owner Account exists and
// whether the request has a live Web Session. middleware.ts applies it to every page; /api calls
// are gated by the proxy itself (app/api/[...path]/route.ts), which answers 401 instead.

export const SIGN_IN_PATH = "/sign-in";
/** The Setup Wizard's first step, creating the account; the rest of it runs in the workspace. */
export const SETUP_PATH = "/setup";

export function pageGate({
  pathname,
  ownerAccountExists,
  signedIn,
}: {
  pathname: string;
  ownerAccountExists: boolean;
  signedIn: boolean;
}): { redirect: string } | null {
  if (!ownerAccountExists) return pathname === SETUP_PATH ? null : { redirect: SETUP_PATH };
  if (signedIn) return pathname === SIGN_IN_PATH || pathname === SETUP_PATH ? { redirect: "/" } : null;
  if (pathname === SIGN_IN_PATH) return null;
  if (pathname === "/" || pathname === SETUP_PATH) return { redirect: SIGN_IN_PATH };
  return { redirect: `${SIGN_IN_PATH}?next=${encodeURIComponent(pathname)}` };
}

/** The page to open after signing in: `next` when it is a path on this site, else "/". */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  return next;
}
