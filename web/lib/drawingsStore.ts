"use client";

// The page's copy of the User's Drawings (#160), per symbol, kept in step with the server's
// (`/api/drawings`). Every chart widget of a symbol reads the same copy, so an edit in one shows
// in the others at once. Each edit changes the copy first and is then saved; one that fails stays
// in the page and is tried again with the next edit, when the tab is focused, and on the next
// refresh, unless the server refused it for good (a Drawing it can't take, or a symbol at its
// limit): that edit is dropped, the symbol's Drawings are taken from the server again, and the
// chart says why. A refresh (on opening a symbol, on focus and every minute) takes the server's Drawings,
// those of another device included, except where this page has an edit not saved yet.
//
// Undo and redo are per symbol, over the edits made in this page: placing, moving, restyling,
// locking, hiding and deleting.
//
// A Drawing's Price Alerts (#166) go when it is deleted (the server deletes them with it), or are
// kept on the price when the delete says so. An undo or redo that takes a Drawing away records
// the alerts on it then, as a delete does; one that puts it back makes them again once the Drawing
// is saved. So undoing and redoing never leaves an alert on a Drawing that isn't there, and never
// loses one: what is taken away with a Drawing comes back with it.
import { create } from "zustand";
import { ApiError, apiGet, apiPut } from "./api";
import { createAlert, type PriceAlertInput } from "./priceAlerts";
import {
  EMPTY_HISTORY,
  readDrawing,
  recordEdit,
  redoEdit,
  undoEdit,
  type Drawing,
  type DrawingEdit,
  type DrawingHistory,
} from "./drawings";

/** An edit to send, and what to do once it is saved (make a Drawing's alerts again, say). */
type Pending = ({ op: "put"; drawing: Drawing } | { op: "delete"; symbol: string; keepAlerts?: boolean }) & {
  then?: () => Promise<void>;
};

/** The alerts on a Drawing now, as an undo or redo that takes it away records them. */
export type AlertsOn = (drawingId: string) => PriceAlertInput[];

type SymbolDrawings = { loaded: boolean; drawings: Drawing[]; history: DrawingHistory };

type DrawingsState = {
  bySymbol: Record<string, SymbolDrawings>;
  /** Edits not saved yet, by Drawing id; the latest for each. */
  pending: Record<string, Pending>;
  /** Why the last save failed, until one succeeds. */
  saveError: string | null;
  /** Why a Drawing's alerts couldn't be made again after an undo or redo, until they next are. */
  alertError: string | null;
  /** Goes up each time a saved edit changed the User's alerts, so the lists of them refresh. */
  alertsVersion: number;
  /** Takes the server's Drawings on the symbol, keeping this page's unsaved edits over them. */
  load: (symbol: string) => Promise<void>;
  /** Makes an edit: places, changes or (with `after` null) deletes a Drawing, then saves it. */
  edit: (symbol: string, edit: DrawingEdit) => void;
  /** Undoes the symbol's last edit; false with nothing to undo. `alertsOn` names the alerts on a
   * Drawing the undo takes away, so a redo can make them again. */
  undo: (symbol: string, alertsOn?: AlertsOn) => boolean;
  /** Redoes the symbol's last undone edit; false with nothing to redo. */
  redo: (symbol: string, alertsOn?: AlertsOn) => boolean;
  /** Sends every unsaved edit. */
  flush: () => Promise<void>;
  /** Resolves once the Drawing has no edit waiting to be saved (or after `timeoutMs`), so an
   * alert on a Drawing just placed is made only once the server has it. */
  whenSaved: (id: string, timeoutMs?: number) => Promise<void>;
};

/** A refusal that sending again won't change: the server can't take this edit. */
const refusedForGood = (err: unknown) => err instanceof ApiError && [400, 409, 413].includes(err.status);

const EMPTY: SymbolDrawings = { loaded: false, drawings: [], history: EMPTY_HISTORY };

/** The symbol's Drawings with one changed: replaced in its place, added last, or taken out. */
function applied(drawings: Drawing[], edit: DrawingEdit): Drawing[] {
  const id = (edit.after ?? edit.before)?.id;
  if (!id) return drawings;
  if (!edit.after) return drawings.filter((d) => d.id !== id);
  const at = drawings.findIndex((d) => d.id === id);
  if (at < 0) return [...drawings, edit.after];
  const next = drawings.slice();
  next[at] = edit.after;
  return next;
}

const inFlight = new Set<string>();
const loading = new Map<string, Promise<void>>();
/** How many edits each symbol has had in this page, so a refresh that an edit overtook is
 * dropped rather than undoing that edit on screen. */
const editCount = new Map<string, number>();

export const useDrawingsStore = create<DrawingsState>()((set, get) => {
  const alertsChanged = () => set((s) => ({ alertsVersion: s.alertsVersion + 1 }));

  /** Makes a Drawing's alerts again, once it is saved back. */
  const remake = (alerts: readonly PriceAlertInput[]) => async () => {
    const made = await Promise.allSettled(alerts.map((a) => createAlert(a)));
    const failed = made.find((r): r is PromiseRejectedResult => r.status === "rejected");
    set({ alertError: failed ? `Couldn't make its Price Alert again: ${failed.reason instanceof Error ? failed.reason.message : String(failed.reason)}` : null });
    alertsChanged();
  };

  /** What is done once an edit is saved: a delete that took alerts with it (or kept them on the
   * price) refreshes the alert lists; putting back a Drawing deleted with alerts makes them again. */
  const afterSave = (edit: DrawingEdit, restoring: boolean): Pending["then"] => {
    if (edit.after && restoring && edit.alerts?.length) return remake(edit.alerts);
    if (!edit.after && (edit.alerts?.length || edit.keepAlerts)) return async () => alertsChanged();
    return undefined;
  };

  const change = (
    symbol: string,
    edit: DrawingEdit,
    history: (h: DrawingHistory) => DrawingHistory,
    then?: Pending["then"]
  ) => {
    const id = (edit.after ?? edit.before)?.id;
    if (!id) return;
    editCount.set(symbol, (editCount.get(symbol) ?? 0) + 1);
    set((s) => {
      const current = s.bySymbol[symbol] ?? EMPTY;
      const was = s.pending[id];
      const pending: Pending = edit.after ? { op: "put", drawing: edit.after } : { op: "delete", symbol, keepAlerts: edit.keepAlerts };
      // A put not saved yet that still has alerts to make again keeps them through a move or
      // restyle; a delete drops them with the Drawing.
      const thens = [edit.after && was?.op === "put" ? was.then : undefined, then].filter((t) => t !== undefined);
      if (thens.length) pending.then = async () => void (await Promise.all(thens.map((t) => t())));
      return {
        bySymbol: { ...s.bySymbol, [symbol]: { ...current, drawings: applied(current.drawings, edit), history: history(current.history) } },
        pending: { ...s.pending, [id]: pending },
      };
    });
    void get().flush();
  };

  const send = async (id: string, pending: Pending) => {
    if (pending.op === "put") {
      await apiPut(`/api/drawings/${encodeURIComponent(id)}`, { drawing: pending.drawing });
      return;
    }
    const keep = pending.keepAlerts ? "?alerts=keep" : "";
    const res = await fetch(`/api/drawings/${encodeURIComponent(id)}${keep}`, { method: "DELETE" });
    // Already gone, as when it was never saved, is what a delete wants.
    if (!res.ok && res.status !== 404) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
    }
  };

  const loadNow = async (symbol: string) => {
    const edits = editCount.get(symbol) ?? 0;
    const body = await apiGet<{ drawings: unknown[] }>(`/api/drawings?symbol=${encodeURIComponent(symbol)}`);
    // An edit made while this was asked for may be saved already, and missing from the answer.
    if ((editCount.get(symbol) ?? 0) !== edits) return;
    const fromServer = body.drawings.map(readDrawing).filter((d): d is Drawing => d !== null && d.symbol === symbol);
    set((s) => {
      let drawings = fromServer;
      for (const [id, p] of Object.entries(s.pending)) {
        if (p.op === "delete") {
          if (p.symbol === symbol) drawings = drawings.filter((d) => d.id !== id);
        } else if (p.drawing.symbol === symbol) {
          drawings = applied(drawings, { before: null, after: p.drawing });
        }
      }
      const current = s.bySymbol[symbol] ?? EMPTY;
      return { bySymbol: { ...s.bySymbol, [symbol]: { ...current, loaded: true, drawings } } };
    });
  };

  return {
    bySymbol: {},
    pending: {},
    saveError: null,
    alertError: null,
    alertsVersion: 0,

    load(symbol) {
      // Every chart of the symbol asks at once on focus; one answer does for them all.
      const running = loading.get(symbol);
      if (running) return running;
      const done = loadNow(symbol).finally(() => loading.delete(symbol));
      loading.set(symbol, done);
      return done;
    },

    edit(symbol, edit) {
      change(symbol, edit, (h) => recordEdit(h, edit), afterSave(edit, false));
    },

    undo(symbol, alertsOn) {
      const undone = undoEdit(get().bySymbol[symbol]?.history ?? EMPTY_HISTORY);
      if (!undone) return false;
      const { edit } = undone;
      const applied: DrawingEdit = { before: edit.after, after: edit.before, alerts: edit.alerts, keepAlerts: edit.keepAlerts };
      // Undoing a placing takes the Drawing away, and its alerts with it: the redo makes them again.
      if (!applied.after && applied.before && alertsOn) {
        const alerts = alertsOn(applied.before.id);
        applied.alerts = alerts;
        undone.history.future[undone.history.future.length - 1] = { ...edit, alerts };
      }
      change(symbol, applied, () => undone.history, afterSave(applied, true));
      return true;
    },

    redo(symbol, alertsOn) {
      const redone = redoEdit(get().bySymbol[symbol]?.history ?? EMPTY_HISTORY);
      if (!redone) return false;
      const edit = { ...redone.edit };
      // Redoing a delete takes the alerts on the Drawing now, which an undo makes again (unless the
      // delete kept them on the price).
      // The alerts an undo is still making again (or the page hasn't heard of yet) are the
      // ones it recorded, so a quick undo and redo loses none.
      if (!edit.after && edit.before && alertsOn && !edit.keepAlerts) {
        const now = alertsOn(edit.before.id);
        edit.alerts = now.length ? now : edit.alerts;
      }
      redone.history.past[redone.history.past.length - 1] = edit;
      change(symbol, edit, () => redone.history, afterSave(edit, true));
      return true;
    },

    whenSaved(id, timeoutMs = 10_000) {
      if (!get().pending[id]) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          unsubscribe();
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        const unsubscribe = useDrawingsStore.subscribe((s) => {
          if (!s.pending[id]) done();
        });
      });
    },

    async flush() {
      const sends = Object.entries(get().pending)
        .filter(([id]) => !inFlight.has(id))
        .map(async ([id, pending]) => {
          inFlight.add(id);
          try {
            await send(id, pending);
            let saved = false;
            set((s) => {
              // A newer edit made meanwhile is still to be sent.
              if (s.pending[id] !== pending) return {};
              saved = true;
              const rest = { ...s.pending };
              delete rest[id];
              return { pending: rest, saveError: null };
            });
            if (saved && pending.then) await pending.then();
          } catch (err) {
            set({ saveError: err instanceof Error ? err.message : String(err) });
            if (refusedForGood(err) && get().pending[id] === pending) {
              set((s) => {
                const rest = { ...s.pending };
                delete rest[id];
                return { pending: rest };
              });
              const symbol = pending.op === "put" ? pending.drawing.symbol : pending.symbol;
              void get().load(symbol).catch(() => {});
            }
          } finally {
            inFlight.delete(id);
          }
          if (get().pending[id] && get().pending[id] !== pending) await get().flush();
        });
      await Promise.all(sends);
    },
  };
});

const NO_DRAWINGS: Drawing[] = [];

/** The symbol's Drawings, as every chart of it shows them. */
export function useDrawings(symbol: string): Drawing[] {
  return useDrawingsStore((s) => s.bySymbol[symbol]?.drawings ?? NO_DRAWINGS);
}
