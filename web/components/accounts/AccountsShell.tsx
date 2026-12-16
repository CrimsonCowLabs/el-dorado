"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { confirmLeaving } from "../../lib/pluginsPage";
import { LeaveGuardContext } from "../leaveGuard";
import PageFrame from "../PageFrame";
import { UnsavedEditsContext } from "../settings/unsavedEdits";

/**
 * The Accounts page's frame (#98): PageFrame with the page's leave guard round it, as Settings
 * has one (SettingsShell). While a panel has unsaved edits (useUnsavedEdits), leaving the page by
 * the TopBar's tabs, its user menu or the Command Palette asks first, and so does closing or
 * reloading the tab.
 */
export default function AccountsShell({ children }: { children: ReactNode }) {
  const [unsaved, setUnsaved] = useState(false);
  const report = useCallback((edits: boolean) => setUnsaved(edits), []);
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsaved]);
  const confirmLeave = useCallback(() => confirmLeaving(unsaved, (q) => window.confirm(q)), [unsaved]);

  return (
    <UnsavedEditsContext.Provider value={report}>
      <LeaveGuardContext.Provider value={confirmLeave}>
        <PageFrame>{children}</PageFrame>
      </LeaveGuardContext.Provider>
    </UnsavedEditsContext.Provider>
  );
}
