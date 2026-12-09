"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { SETUP_PATH, SIGN_IN_PATH } from "../../lib/pageGate";

const CHECK_EVERY_MS = 60_000;

/**
 * Sends an open page to the sign-in page once its Web Session has ended (#17): it expired, was
 * signed out in another tab, or the password was reset on the server. Until then every proxied
 * call would just fail with 401. Checks every minute and whenever the tab comes back into view.
 */
export default function SessionWatch() {
  const pathname = usePathname();
  const gated = pathname !== SIGN_IN_PATH && pathname !== SETUP_PATH;

  useEffect(() => {
    if (!gated) return;
    const check = async () => {
      const res = await fetch("/auth/session", { cache: "no-store" }).catch(() => null);
      if (!res?.ok) return; // Unreachable: say nothing, and check again later.
      const { signedIn } = (await res.json()) as { signedIn: boolean };
      if (!signedIn) window.location.assign(SIGN_IN_PATH);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [gated]);

  return null;
}
