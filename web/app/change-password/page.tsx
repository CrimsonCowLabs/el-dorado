"use client";

import ChooseOwnPassword from "../../components/auth/ChooseOwnPassword";

// Where a User signed in with a temporary password chooses their own (#67): the page gate serves
// them nothing else until they have (lib/pageGate.ts), and sends anyone else away from it.
export default function ChangePasswordPage() {
  return <ChooseOwnPassword />;
}
