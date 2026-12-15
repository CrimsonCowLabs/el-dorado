"use client";

import SignUp from "../../components/auth/SignUp";

// The sign-up page (ADR-0021): an invite link opens it (#70). Served only while signed out, like
// the sign-in page (lib/pageGate.ts); the API server decides whether anyone may sign up.
export default function SignUpPage() {
  return <SignUp />;
}
