"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ConnectionTestResult } from "../../lib/connectionTest";
import type { SettingsItemId } from "../../lib/settingsBoard";

/**
 * Where a Settings panel says what it is doing, so its board row shows it (#87): its lamp out
 * while it saves, breathing while a check runs, and relit, its value flipped, once a save is
 * done. SettingsShell provides it, bound to the item the panel was opened for, so a save that
 * finishes after the panel has gone still lands on its own row.
 */
export type PanelActivity = {
  /** The panel is saving (true) or no longer is (false), and whether a check of it runs. */
  busy: (state: { saving: boolean; checking: boolean }) => void;
  /** A save succeeded: the row stops saving and flips, even when its value stayed the same. */
  saved: () => void;
  /** The LLM Provider's last Test connection result, which its lamp shows; null, none. */
  llmChecked: (result: ConnectionTestResult | null) => void;
};

const IDLE: PanelActivity = { busy: () => {}, saved: () => {}, llmChecked: () => {} };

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
      busy: ({ saving, checking }) => change((row) => ({ ...row, saving, checking })),
      saved: () => change((row) => ({ ...row, saving: false, saves: row.saves + 1 })),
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

/** The panel's activity, to call `saved` from a save's success. */
export const usePanelActivity = (): PanelActivity => useContext(PanelActivityContext);

/** A Settings panel says whether it is saving, or checking, while it shows; gone, it is neither. */
export function usePanelBusy(saving: boolean, checking = false) {
  const { busy } = usePanelActivity();
  useEffect(() => {
    busy({ saving, checking });
  }, [busy, saving, checking]);
  useEffect(() => () => busy({ saving: false, checking: false }), [busy]);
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
