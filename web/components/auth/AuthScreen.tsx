import type { ReactNode } from "react";

/**
 * The full screen the sign-in and setup pages' panel sits on, centred on black. `aside` goes
 * beside the panel: the sign-in page's welcome (ADR-0018, #53). It follows the panel in the
 * markup, so the form comes first; where it shows, and at which widths, is up to the aside.
 */
export default function AuthScreen({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center gap-12 p-4 bg-black">
      {children}
      {aside}
    </div>
  );
}
