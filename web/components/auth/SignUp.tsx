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

/** What the sign-up page shows: the form, why there is none, or a wait while it asks. */
export function SignUpView({ page, onSignedUp }: { page: SignUpPage | undefined; onSignedUp?: () => void }) {
  if (page === undefined) {
    return (
      <AuthPanel title={TITLE}>
        <div className="dim">…</div>
      </AuthPanel>
    );
  }
  if (page.kind === "refused") {
    return (
      <AuthPanel title={TITLE}>
        <div className="down" role="alert">
          {page.message}
        </div>
        <a className="dim underline self-start" href={SIGN_IN_PATH}>
          Sign in instead
        </a>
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
      footer={
        <a className="dim underline" href={SIGN_IN_PATH}>
          Sign in instead
        </a>
      }
    />
  );
}
