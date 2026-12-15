import type { ReactNode } from "react";
import SettingsShell from "../../components/settings/SettingsShell";

/** The Settings page (#51, ADR-0018): its left nav around whichever section the URL names. */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <SettingsShell>{children}</SettingsShell>;
}
