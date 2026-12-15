// The sign-up page (ADR-0021), in the browser: what it shows, from what the API server says about
// Sign-up mode and, for an invite link (#70), the invite, or with Open (#71) whether there is
// room. The API server checks it all again when the form is sent, and has the last word.

import type { SignUpMode } from "./users";

export type InviteStatus = "valid" | "used" | "expired" | "unknown";

/** What GET /auth/sign-up answers. */
export type SignUpStatus = { signUpMode: SignUpMode; invite?: InviteStatus; full?: boolean };

/** The sign-up page: its form (with Open, `invite` is undefined), or why there isn't one. */
export type SignUpPage = { kind: "form"; invite?: string } | { kind: "refused"; message: string };

export const SIGN_UP_STATUS_PATH = "/auth/sign-up";

/** The invite link's token, from the page's `?invite=`, or undefined. */
export function inviteFrom(search: string): string | undefined {
  return new URLSearchParams(search).get("invite") || undefined;
}

/** Asks whether the invite can be used; null when the web app couldn't say. */
export async function fetchSignUpStatus(invite: string | undefined): Promise<SignUpStatus | null> {
  try {
    const res = await fetch(invite === undefined ? SIGN_UP_STATUS_PATH : `${SIGN_UP_STATUS_PATH}?invite=${encodeURIComponent(invite)}`, {
      cache: "no-store",
    });
    return res.ok ? ((await res.json()) as SignUpStatus) : null;
  } catch {
    return null;
  }
}

/** Whether the sign-in page offers Create account (#71): only while Sign-up is Open and there is
 * room for another User. */
export function offersSignUp(status: SignUpStatus | null): boolean {
  return status?.signUpMode === "open" && status.full !== true;
}

const ASK_AN_ADMIN = "Ask an Admin of this El Dorado for a new invite link.";

/** What the sign-up page shows for this invite (or none), given what the API server said. With
 * Open, nobody needs an invite, so one in the link is ignored. */
export function signUpPage(invite: string | undefined, status: SignUpStatus | null): SignUpPage {
  if (status === null) return { kind: "refused", message: "El Dorado couldn't check whether you can sign up. Reload in a moment." };
  if (status.signUpMode === "closed") {
    return { kind: "refused", message: "Sign-up is closed on this El Dorado: an Admin creates every account. Ask one for yours." };
  }
  if (status.signUpMode === "open") {
    if (status.full) {
      return { kind: "refused", message: "This El Dorado has as many Users as its Admins allow, so no more accounts can be created. Ask an Admin for one." };
    }
    return { kind: "form" };
  }
  if (invite === undefined) return { kind: "refused", message: `You need an invite link to sign up here. ${ASK_AN_ADMIN}` };
  switch (status.invite) {
    case "valid":
      return { kind: "form", invite };
    case "used":
      return { kind: "refused", message: `This invite has already been used. ${ASK_AN_ADMIN}` };
    case "expired":
      return { kind: "refused", message: `This invite has expired: invites last 7 days. ${ASK_AN_ADMIN}` };
    default:
      return { kind: "refused", message: `This invite link isn't valid: it may have been revoked. ${ASK_AN_ADMIN}` };
  }
}
