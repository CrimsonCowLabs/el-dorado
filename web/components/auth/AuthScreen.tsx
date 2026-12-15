import type { ReactNode } from "react";
import "./signedOut.css";

/**
 * The signed-out pages' screen (#73, #74): the sign-in, sign-up, setup and choose-password
 * pages' panel sits on it, in the split-flap board look. Its `.signed-out` root scopes that look's
 * tokens and faces (signedOut.css), so no signed-in page changes. `aside` goes beside the panel
 * on wide screens and above it below about 800px: the sign-in page's wordmark and session board.
 * It follows the panel in the markup, so the form comes first for screen readers and the keyboard.
 */
export default function AuthScreen({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="signed-out">
      <main className={aside ? "so-screen so-screen--with-aside" : "so-screen"}>
        {children}
        {aside && <div className="so-aside">{aside}</div>}
      </main>
    </div>
  );
}
