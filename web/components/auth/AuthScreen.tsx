import type { ReactNode } from "react";
import Wordmark from "./Wordmark";
import "../board/board.css";
import "./signedOut.css";

/**
 * The signed-out pages' screen (#73, #74): the sign-in, sign-up, setup and choose-password
 * pages' panel sits on it, in the split-flap board look. Its root opts into the board world with
 * `.board-world` (board.css: the faces, tokens and shared classes, #82) and scopes the signed-out
 * shell with `.signed-out` (signedOut.css), so a page without that root keeps globals.css's
 * look. `aside` goes beside the panel on wide screens and above it below about 800px: the
 * sign-in page's wordmark and session board.
 * A page with no aside gets the wordmark alone, above its panel at every width (#78), so no
 * signed-out page is a bare panel. Either follows the panel in the markup, so the form comes first
 * for screen readers and the keyboard.
 */
export default function AuthScreen({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="board-world signed-out">
      <main className={aside ? "so-screen so-screen--with-aside" : "so-screen"}>
        {children}
        <div className="so-aside">{aside ? aside : <Wordmark />}</div>
      </main>
    </div>
  );
}
