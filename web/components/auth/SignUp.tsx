"use client";

import { useEffect, useState } from "react";
import { fetchSignUpStatus, inviteFrom, signUpPage, type SignUpPage } from "../../lib/signUp";
import { SIGN_IN_PATH } from "../../lib/pageGate";
import AuthPanel from "./AuthPanel";
import CredentialsForm from "./CredentialsForm";
import PasskeyOffer from "./PasskeyOffer";

const TITLE = "SIGN UP";

/**
 * The sign-up page (ADR-0021): with Sign-up mode Invite (#70), whoever opens an Admin's invite link,
 * and with Open (#71) anyone, from the sign-in page's Create account, chooses their username and
 * password here and becomes a User, signed straight in, then is offered a passkey as the first
 * User is at /setup. A link that is used, expired or revoked, Sign-up switched to Closed, or Open
 * with the server's maximum number of Users reached, gets a message saying so instead of the form.
 */
export default function SignUp() {
  // undefined while it asks whether the invite can be used.
  const [page, setPage] = useState<SignUpPage | undefined>(undefined);
  const [signedUp, setSignedUp] = useState(false);

  useEffect(() => {
    const invite = inviteFrom(window.location.search);
    void fetchSignUpStatus(invite).then((status) => setPage(signUpPage(invite, status)));
  }, []);

  if (signedUp) return <PasskeyOffer title="SIGN UP · ADD A PASSKEY" onDone={() => window.location.assign("/")} />;
  return <SignUpView page={page} onSignedUp={() => setSignedUp(true)} />;
}

/** What the sign-up page shows: the form, why there is none, or a wait while it asks, each in
 * place in the signed-out panel, in the split-flap board look (#73, #76). */
export function SignUpView({ page, onSignedUp }: { page: SignUpPage | undefined; onSignedUp?: () => void }) {
  if (page === undefined) {
    return (
      <AuthPanel title={TITLE}>
        <p className="so-intro" role="status">
          Checking whether you can sign up…
        </p>
      </AuthPanel>
    );
  }
  if (page.kind === "refused") {
    return (
      <AuthPanel title={TITLE} footer={<SignInInstead />}>
        <p className="so-error" role="alert">
          {page.message}
        </p>
      </AuthPanel>
    );
  }
  return (
    <CredentialsForm
      title={TITLE}
      intro={
        page.invite === undefined
          ? "Create an account on El Dorado. Choose the username and password you'll sign in with."
          : "You've been invited to El Dorado. Choose the username and password you'll sign in with."
      }
      submitLabel="Create account"
      signUp={page.invite === undefined ? {} : { invite: page.invite }}
      onSignedIn={onSignedUp}
      footer={<SignInInstead />}
    />
  );
}

/** The way back to the sign-in page, in the panel's footer. */
function SignInInstead() {
  return (
    <a className="so-link" href={SIGN_IN_PATH}>
      Sign in instead
    </a>
  );
}
