"use client";

import { createContext, useContext } from "react";

/**
 * Asked before a link or command leaves the page (or a section of it): true to go on. The
 * Settings page provides one that asks while a section has unsaved edits (#51); everywhere else
 * there is nothing to lose, so it always goes on. The TopBar's tabs and user menu and the
 * Command Palette ask it (#52).
 */
export const LeaveGuardContext = createContext<() => boolean>(() => true);

export function useLeaveGuard(): () => boolean {
  return useContext(LeaveGuardContext);
}
