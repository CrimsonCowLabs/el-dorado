import type { ReactNode } from "react";
import SettingsShell from "../../components/settings/SettingsShell";

/** The Settings page (#51, ADR-0018; #84): the board of every item and the panel of the one the
 * URL names. The page under it draws nothing (see [[...item]]/page.tsx). */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SettingsShell />
      {children}
    </>
  );
}
