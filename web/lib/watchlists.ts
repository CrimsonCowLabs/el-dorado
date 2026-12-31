"use client";

// A User's Watchlists (#196): their named lists of symbols, kept on the server
// (`/api/watchlists`, server/src/watchlists.ts) so every device shows the same ones. The page
// keeps one copy under WATCHLISTS_QUERY_KEY that every Watchlist widget, the Command Palette, the
// Calendar and the AI chat read. A change shows at once and is sent to the server in the order it
// was made; one the server refuses puts the server's copy back and says why.
//
// Each Watchlist widget remembers the list it shows in its Workspace entry's state
// (`watchlistId`); one naming none, or a list since deleted, shows the User's first.
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { WidgetInstance } from "../store/terminal";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "./api";
import { PRICE_ALERTS_QUERY_KEY } from "./priceAlerts";

export type Watchlist = { id: number; name: string; symbols: string[] };

export const WATCHLISTS_PATH = "/api/watchlists";
export const WATCHLISTS_QUERY_KEY = ["watchlists"] as const;
/** How long the page's copy is used before it is fetched again: only this User changes it. */
export const WATCHLISTS_STALE_MS = 60_000;

/** The User's Watchlists, in their order. */
export const fetchWatchlists = () => apiGet<{ watchlists: Watchlist[] }>(WATCHLISTS_PATH).then((body) => body.watchlists);

/** The list a Watchlist widget's state names, if any. */
export function widgetWatchlistId(widget: WidgetInstance): number | undefined {
  const id = widget.state?.watchlistId;
  return typeof id === "number" ? id : undefined;
}

/** The list with this id, or the User's first when there is none by it. */
export function chosenWatchlist(lists: readonly Watchlist[], id: number | undefined): Watchlist | undefined {
  return lists.find((w) => w.id === id) ?? lists[0];
}

/** The list the Command Palette adds a symbol to: the one the Workspace's first Watchlist widget
 * shows, or the User's first without one. */
export function paletteWatchlistId(widgets: readonly WidgetInstance[], lists: readonly Watchlist[]): number | undefined {
  const first = widgets.find((w) => w.type === "watchlist");
  return chosenWatchlist(lists, first && widgetWatchlistId(first))?.id;
}

/** The lists' ids with one moved a place up (-1) or down (1), or null when it is already at that end. */
export function movedWatchlistIds(lists: readonly Watchlist[], id: number, by: -1 | 1): number[] | null {
  const ids = lists.map((w) => w.id);
  const at = ids.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= ids.length) return null;
  [ids[at], ids[to]] = [ids[to], ids[at]];
  return ids;
}

/** Every symbol on any of the lists, each once, in list order. */
export function everyWatchlistSymbol(lists: readonly Watchlist[]): string[] {
  return [...new Set(lists.flatMap((w) => w.symbols))];
}

// Every change is sent after the one before it has its answer, so the server ends up with the
// last one made, as the page shows. Once none is waiting, the page takes the server's copy again
// if one was refused; a fetch already under way when a change is made is dropped, so it never
// shows the list from before the change.
let sending: Promise<unknown> = Promise.resolve();
let waiting = 0;
let refused = false;

function queued<T>(qc: QueryClient, request: () => Promise<T>): Promise<T> {
  waiting++;
  const result = sending.then(request, request);
  sending = result.catch(() => {});
  const settled = () => {
    waiting--;
    if (waiting === 0 && refused) {
      refused = false;
      void qc.invalidateQueries({ queryKey: WATCHLISTS_QUERY_KEY });
    }
  };
  return result.then(
    (value) => {
      settled();
      return value;
    },
    (err: unknown) => {
      refused = true;
      settled();
      throw err;
    }
  );
}

/** Shows a change at once, then sends it. */
function send<T>(qc: QueryClient, shown: (lists: Watchlist[]) => Watchlist[], request: () => Promise<T>): Promise<T> {
  void qc.cancelQueries({ queryKey: WATCHLISTS_QUERY_KEY });
  qc.setQueryData<Watchlist[]>(WATCHLISTS_QUERY_KEY, (lists) => (lists ? shown(lists) : lists));
  return queued(qc, request);
}

const changed = (id: number, change: (w: Watchlist) => Watchlist) => (lists: Watchlist[]) =>
  lists.map((w) => (w.id === id ? change(w) : w));

export type Watchlists = {
  /** The User's Watchlists in their order, undefined until they load. */
  watchlists: Watchlist[] | undefined;
  error: Error | null;
  create: (name: string) => Promise<Watchlist>;
  rename: (id: number, name: string) => Promise<unknown>;
  move: (id: number, by: -1 | 1) => Promise<unknown>;
  remove: (id: number) => Promise<unknown>;
  /** Adds a symbol at the end of the list, unless it is on it already. */
  addSymbol: (id: number, symbol: string) => Promise<unknown>;
  removeSymbol: (id: number, symbol: string) => Promise<unknown>;
};

/** The User's Watchlists and the changes a User makes to them. */
export function useWatchlists(): Watchlists {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: WATCHLISTS_QUERY_KEY, queryFn: fetchWatchlists, staleTime: WATCHLISTS_STALE_MS });

  return useMemo(() => {
    const current = () => qc.getQueryData<Watchlist[]>(WATCHLISTS_QUERY_KEY) ?? [];
    const setSymbols = (id: number, symbols: (was: string[]) => string[]) => {
      const list = current().find((w) => w.id === id);
      if (!list) return Promise.resolve();
      const next = symbols(list.symbols);
      return send(qc, changed(id, (w) => ({ ...w, symbols: next })), () => apiPatch(`${WATCHLISTS_PATH}/${id}`, { symbols: next }));
    };
    return {
      watchlists: data,
      error: error as Error | null,
      // A new list shows once the server has made it, with the id it gave it.
      create: (name) =>
        queued(qc, () => apiPost<{ watchlist: Watchlist }>(WATCHLISTS_PATH, { name })).then(({ watchlist }) => {
          void qc.cancelQueries({ queryKey: WATCHLISTS_QUERY_KEY });
          qc.setQueryData<Watchlist[]>(WATCHLISTS_QUERY_KEY, (lists) => [...(lists ?? []), watchlist]);
          return watchlist;
        }),
      rename: (id, name) =>
        send(qc, changed(id, (w) => ({ ...w, name: name.trim() })), () => apiPatch(`${WATCHLISTS_PATH}/${id}`, { name })),
      move: (id, by) => {
        const ids = movedWatchlistIds(current(), id, by);
        if (!ids) return Promise.resolve();
        return send(
          qc,
          (lists) => ids.map((i) => lists.find((w) => w.id === i)!),
          () => apiPut(`${WATCHLISTS_PATH}/order`, { ids })
        );
      },
      // Its Watchlist alerts (#201) go with it, on the server.
      remove: (id) =>
        send(qc, (lists) => lists.filter((w) => w.id !== id), () => apiDelete(`${WATCHLISTS_PATH}/${id}`)).then((done) => {
          void qc.invalidateQueries({ queryKey: PRICE_ALERTS_QUERY_KEY });
          return done;
        }),
      addSymbol: (id, symbol) => setSymbols(id, (was) => (was.includes(symbol) ? was : [...was, symbol])),
      removeSymbol: (id, symbol) => setSymbols(id, (was) => was.filter((s) => s !== symbol)),
    };
  }, [qc, data, error]);
}
