"use client";

import SignIn from "../../components/auth/SignIn";

// The sign-in page (#17, #18): the only page served while signed out, once the account exists.
// A passkey is the default way in and the password the fallback.
export default function SignInPage() {
  return <SignIn />;
}
