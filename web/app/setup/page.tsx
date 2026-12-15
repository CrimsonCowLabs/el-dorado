"use client";

import SetupFirstUser from "../../components/auth/SetupFirstUser";

// The Setup Wizard's first step (#17, ADR-0016, ADR-0021): creating the first User, an Admin,
// the only page served before any User exists. See SetupFirstUser.
export default function SetupPage() {
  return <SetupFirstUser />;
}
