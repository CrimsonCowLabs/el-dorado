"use client";

import CredentialsForm from "../../components/auth/CredentialsForm";

// The sign-in page (#17): the only page served while signed out, once the account exists.
export default function SignInPage() {
  return <CredentialsForm title="SIGN IN" intro="Sign in to El Dorado." submitLabel="Sign in" />;
}
