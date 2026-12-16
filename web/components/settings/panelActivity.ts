"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ConnectionTestResult } from "../../lib/connectionTest";
import type { SettingsItemId } from "../../lib/settingsBoard";

/**
 * What a Settings panel says it is doing, so its board row shows it (#87): its lamp dimmed to
 * breathing glass while it saves or a check runs, and relit, its value flipped, once a save is
 * done. A save is the panel's until it ends, even when the panel goes first: its row keeps
 * saving, its value held, and flips once when the save is done.
 */
export type PanelActivity = {
  /** Whether the panel is saving, and whether a check of it runs; either left out stays as it was. */
  busy: (state: { saving?: boolean; checking?: boolean }) => void;
  /** A save succeeded: the row stops saving and flips, even when its value stayed the same. Call
   * it from useMutation's own onSuccess, which runs even after the panel has gone. */
  saved: () => void;
  /** A save failed: the row stops saving, and nothing flips. From useMutation's own onError. */
  saveFailed: () => void;
  /** The LLM Provider's last Test connection result, which its lamp shows; null, none. */
  llmChecked: (result: ConnectionTestResult | null) => void;
};

const IDLE: PanelActivity = { busy: () => {}, saved: () => {}, saveFailed: () => {}, llmChecked: () => {} };

/** Where a panel says what it is doing; SettingsShell provides it, bound to the item the panel
 * was opened for (usePanelActivityState's activityFor). */
export const PanelActivityContext = createContext<PanelActivity>(IDLE);

type RowActivity = { saving: boolean; checking: boolean; saves: number };
const NONE: RowActivity = { saving: false, checking: false, saves: 0 };

/** What the panels have said, as the board is drawn from it. */
export type PanelActivityState = {
  /** The context value for the panel of the item `id`, the same each time for one item. */
  activityFor: (id: SettingsItemId | undefined) => PanelActivity;
  saving: SettingsItemId[];
  checking: SettingsItemId[];
  /** Each item's successful saves on this page so far. */
  saves: Record<SettingsItemId, number>;
  llmCheck: ConnectionTestResult | null;
};

/** SettingsShell keeps what each item's panel says it is doing (#87). */
export function usePanelActivityState(): PanelActivityState {
  const [rows, setRows] = useState<Record<SettingsItemId, RowActivity>>({});
  const [llmCheck, setLlmCheck] = useState<ConnectionTestResult | null>(null);
  // One context value per item, made once, so a panel's effects never run again for a new one.
  const [made] = useState(() => new Map<SettingsItemId, PanelActivity>());
  const activityFor = useCallback((id: SettingsItemId | undefined): PanelActivity => {
    if (id === undefined) return IDLE;
    const known = made.get(id);
    if (known) return known;
    const change = (next: (row: RowActivity) => RowActivity) =>
      setRows((all) => {
        const row = all[id] ?? NONE;
        const changed = next(row);
        return changed.saving === row.saving && changed.checking === row.checking && changed.saves === row.saves
          ? all
          : { ...all, [id]: changed };
      });
    const activity: PanelActivity = {
      busy: ({ saving = undefined, checking = undefined }) =>
        change((row) => ({ ...row, saving: saving ?? row.saving, checking: checking ?? row.checking })),
      saved: () => change((row) => ({ ...row, saving: false, saves: row.saves + 1 })),
      saveFailed: () => change((row) => ({ ...row, saving: false })),
      llmChecked: setLlmCheck,
    };
    made.set(id, activity);
    return activity;
  }, [made]);
  const ids = Object.keys(rows);
  return {
    activityFor,
    saving: ids.filter((i) => rows[i].saving),
    checking: ids.filter((i) => rows[i].checking),
    saves: Object.fromEntries(ids.map((i) => [i, rows[i].saves])),
    llmCheck,
  };
}

/** The panel's activity, to call `saved` and `saveFailed` from a save's end. */
export const usePanelActivity = (): PanelActivity => useContext(PanelActivityContext);

/**
 * A Settings panel says whether it is saving, or checking, while it shows. Gone, it checks
 * nothing; a save under way is still its row's until `saved` or `saveFailed` says it ended.
 */
export function usePanelBusy(saving: boolean, checking = false) {
  const { busy } = usePanelActivity();
  useEffect(() => {
    if (saving) busy({ saving });
  }, [busy, saving]);
  useEffect(() => {
    busy({ checking });
  }, [busy, checking]);
  useEffect(() => () => busy({ checking: false }), [busy]);
}

/**
 * The LLM Provider's panel says what its Test connection found, so the row's lamp goes red on a
 * failure without the panel open. Only a change is said: opening the panel again, with no result
 * yet, leaves the last one on the row.
 */
export function useLlmCheckResult(result: ConnectionTestResult | null) {
  const { llmChecked } = usePanelActivity();
  const shown = useRef(result);
  useEffect(() => {
    if (result === shown.current) return;
    shown.current = result;
    llmChecked(result);
  }, [llmChecked, result]);
}
