"use client";

import { useState } from "react";
import CredentialsForm, { goToNextPage } from "./CredentialsForm";
import PasskeyOffer from "./PasskeyOffer";

/**
 * The Setup Wizard's first step (#17, ADR-0016, ADR-0021), the /setup page: it creates the first
 * User, who is an Admin. It is a page of its own, the only one served before any User exists,
 * because the workspace behind the gate can't load until someone can sign in. Creating the User
 * signs in, then offers to register a passkey (#18), which can be skipped. The workspace then
 * opens and the rest of the wizard runs there. Drawn on the signed-out panel, in the split-flap
 * board look (#73, #77).
 */
export default function SetupFirstUser() {
  const [created, setCreated] = useState(false);
  if (created) return <PasskeyOffer onDone={goToNextPage} />;
  return (
    <CredentialsForm
      title="SETUP · CREATE THE FIRST USER"
      intro={
        <>
          Choose the username and password of El Dorado&apos;s first User, who is an Admin and can add other Users
          later. Until that User exists, anyone who can reach this page can create it, so do this first. If you forget
          the password, reset it on the server with <code>npm run reset-password -w server</code> (in Docker,{" "}
          <code>docker compose exec api npm run reset-password</code>; see the README).
        </>
      }
      submitLabel="Create the first User"
      createAccount
      onSignedIn={() => setCreated(true)}
    />
  );
}
