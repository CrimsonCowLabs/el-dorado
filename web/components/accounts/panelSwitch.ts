"use client";

import { useCallback, useState } from "react";
import { confirmLeaving } from "../../lib/pluginsPage";
import { useUnsavedEdits } from "../settings/unsavedEdits";

/** An Accounts page panel (#98): a Portfolio's Edit panel by its id, New Portfolio's, Link account's (#227), or Import positions CSV's (#103). */
export type PanelId = number | "new" | "link" | "import";

export type PanelSwitch = {
  /** The panel open, if any: one at a time. */
  open: PanelId | null;
  /** The panel with unsaved edits, if any: only the open one can have them. */
  unsaved: PanelId | null;
  /** Opens a panel, or with null closes the open one, asking first while the open one has
   * unsaved edits; going on drops them. Whether it went ahead. */
  go: (to: PanelId | null) => boolean;
  /** A panel says whether it has unsaved edits; the same function each time. */
  report: (id: PanelId, unsaved: boolean) => void;
  /** Makes a panel the open one without asking: one the page already shows, such as the empty
   * page's New Portfolio once it has added the first Portfolio, so it stays. */
  keep: (id: PanelId) => void;
  /** The open panel whose last save worked and which hasn't been edited since, if any. Kept here,
   * not in the panel, since a new Account Type moves a Portfolio's row, and its panel with it,
   * to another group, which mounts the panel anew. */
  saved: PanelId | null;
  /** A panel says its save worked (true), or that it has been edited since (false). */
  markSaved: (id: PanelId, saved: boolean) => void;
};

/**
 * Which of the Accounts page's panels is open (#98), and whether it has unsaved edits, as
 * Settings keeps its items' (SettingsShell): opening another panel or closing this one asks
 * first while it has some, and the page's leave guard (AccountsShell) is told, so leaving the
 * page or closing the tab asks too.
 */
export function usePanelSwitch(): PanelSwitch {
  const [open, setOpen] = useState<PanelId | null>(null);
  const [unsaved, setUnsaved] = useState<PanelId | null>(null);
  const [saved, setSaved] = useState<PanelId | null>(null);
  useUnsavedEdits(unsaved !== null);
  const go = (to: PanelId | null) => {
    if (to === open) return true;
    if (!confirmLeaving(unsaved !== null, (q) => window.confirm(q))) return false;
    setOpen(to);
    setSaved(null);
    return true;
  };
  const report = useCallback(
    (id: PanelId, edits: boolean) => setUnsaved((current) => (edits ? id : current === id ? null : current)),
    []
  );
  const markSaved = useCallback(
    (id: PanelId, done: boolean) => setSaved((current) => (done ? id : current === id ? null : current)),
    []
  );
  return { open, unsaved, go, report, keep: setOpen, saved, markSaved };
}
