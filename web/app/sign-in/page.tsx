"use client";

import SignIn from "../../components/auth/SignIn";

// The sign-in page (#17, #18): the only page served while signed out, once the account exists.
// A passkey is the default way in and the password the fallback. It doubles as the landing page,
// with a short branded welcome beside the form; there is no public page apart from it (ADR-0018, #53).
export default function SignInPage() {
  return <SignIn />;
}
