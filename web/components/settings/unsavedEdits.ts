"use client";

import { createContext, useContext, useEffect } from "react";

/** Where a Settings panel, or an Accounts page panel (#98), reports whether it has unsaved edits; SettingsShell and AccountsShell provide it. */
export const UnsavedEditsContext = createContext<(unsaved: boolean) => void>(() => {});

/** A Settings item's panel says whether it has unsaved edits (#85), so leaving it asks first. */
export function useUnsavedEdits(unsaved: boolean) {
  const report = useContext(UnsavedEditsContext);
  useEffect(() => {
    report(unsaved);
    return () => report(false);
  }, [report, unsaved]);
}
