"use client";

import { useState } from "react";
import CredentialsForm, { goToNextPage } from "../../components/auth/CredentialsForm";
import PasskeyOffer from "../../components/auth/PasskeyOffer";

// The Setup Wizard's first step (#17, ADR-0016): creating the one account. It is a page of its
// own, the only one served before the account exists, because the workspace behind the gate
// can't load until someone can sign in. Creating the account signs in, then offers to register
// a passkey (#18), which can be skipped. The workspace then opens and the rest of the wizard
// runs there as before.
export default function SetupPage() {
  const [created, setCreated] = useState(false);
  if (created) return <PasskeyOffer onDone={goToNextPage} />;
  return (
    <CredentialsForm
      title="SETUP · CREATE YOUR ACCOUNT"
      intro={
        <>
          Choose the username and password that sign in to El Dorado. There is only one account, and anyone who can
          reach this page before it exists can create it, so do this first. If you forget the password, reset it on
          the server (see the README).
        </>
      }
      submitLabel="Create account"
      createAccount
      onSignedIn={() => setCreated(true)}
    />
  );
}
