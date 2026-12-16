"use client";

import { createContext, useContext, useEffect } from "react";

/** Where a Settings panel reports whether it has unsaved edits; SettingsShell provides it. */
export const UnsavedEditsContext = createContext<(unsaved: boolean) => void>(() => {});

/** A section of the Settings page says whether it has unsaved edits, so leaving it asks first. */
export function useUnsavedEdits(unsaved: boolean) {
  const report = useContext(UnsavedEditsContext);
  useEffect(() => {
    report(unsaved);
    return () => report(false);
  }, [report, unsaved]);
}
