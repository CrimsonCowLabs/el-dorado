"use client";

import { useEffect, useState } from "react";
import { fmt, fmtBig, pctClass } from "../../lib/api";
import { normalizeSymbol } from "../../lib/symbol";
import { useQuotes } from "../../lib/useQuotes";
import { chosenWatchlist, useWatchlists, widgetWatchlistId } from "../../lib/watchlists";
import { sortWatchlistRows, type WatchlistSortKey } from "../../lib/watchlistSort";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import Flash from "../Flash";

const NO_SYMBOLS: string[] = [];

/** One of the User's Watchlists (#196), picked from the list picker and remembered in the
 * widget's Workspace entry; the picker also makes, renames, reorders and deletes them. */
export default function WatchlistWidget({ widget }: { widget: WidgetInstance }) {
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const setWidgetState = useTerminal((s) => s.setWidgetState);
  const lists = useWatchlists();
  const shown = chosenWatchlist(lists.watchlists ?? [], widgetWatchlistId(widget));
  const watchlist = shown?.symbols ?? NO_SYMBOLS;
  const [input, setInput] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [sort, setSort] = useState<WatchlistSortKey>("symbol");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  /** Naming a new list, or renaming the shown one, and the name typed so far. */
  const [naming, setNaming] = useState<{ mode: "new" | "rename"; name: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // From the store's latest copy of the widget, as a new list is picked once the server made it.
  const choose = (id: number) => {
    const latest = useTerminal.getState().widgets.find((w) => w.id === widget.id)?.state;
    setWidgetState(widget.id, { ...latest, watchlistId: id });
  };
  const failed = (err: unknown) => setProblem(err instanceof Error ? err.message : String(err));
  const run = (change: Promise<unknown>) => {
    setProblem(null);
    change.catch(failed);
  };

  const { bySymbol } = useQuotes(watchlist, { intervalMs: 1_000 });

  // Reset to the default sort (Sym ascending) whenever the watched symbol
  // set itself changes (add/remove), rather than only on first mount.
  const watchedKey = watchlist.join(",");
  useEffect(() => {
    setSort("symbol");
    setDir("asc");
  }, [watchedKey]);

  const rows = watchlist.map((sym) => {
    const q = bySymbol.get(sym);
    return { symbol: sym, price: q?.price, changePercent: q?.changePercent, volume: q?.volume, quote: q };
  });
  const sortedRows = sortWatchlistRows(rows, sort, dir);

  const th = (key: WatchlistSortKey, label: string) => (
    <th
      onClick={() => {
        if (sort === key) setDir(dir === "asc" ? "desc" : "asc");
        else setSort(key);
      }}
      className={sort === key ? "!text-[var(--amber)]" : ""}
    >
      {label} {sort === key ? (dir === "desc" ? "▼" : "▲") : ""}
    </th>
  );

  const saveName = () => {
    if (!naming || !shown) return;
    const name = naming.name.trim();
    if (!name) return setNaming(null);
    setProblem(null);
    const saved = naming.mode === "new" ? lists.create(name).then((made) => choose(made.id)) : lists.rename(shown.id, name);
    saved.then(() => setNaming(null), failed);
  };

  if (lists.error && !lists.watchlists) return <div className="p-2 dim">Couldn&apos;t load your Watchlists: {lists.error.message}</div>;
  if (!shown) return <div className="p-2 dim">Loading…</div>;
  const at = lists.watchlists!.indexOf(shown);
  const count = lists.watchlists!.length;

  return (
    <div>
      {naming ? (
        <form
          className="flex gap-1 p-1"
          onSubmit={(e) => {
            e.preventDefault();
            saveName();
          }}
        >
          <input
            autoFocus
            value={naming.name}
            onChange={(e) => setNaming({ ...naming, name: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setNaming(null)}
            placeholder={naming.mode === "new" ? "New list's name…" : "List's name…"}
            aria-label={naming.mode === "new" ? "New Watchlist's name" : "Watchlist's name"}
            maxLength={64}
            className="flex-1"
          />
          <button className="term-btn" type="submit">Save</button>
          <button className="term-btn" type="button" onClick={() => setNaming(null)}>Cancel</button>
        </form>
      ) : (
        <div className="flex gap-1 p-1">
          <select
            value={shown.id}
            onChange={(e) => choose(Number(e.target.value))}
            aria-label="Watchlist"
            className="flex-1 min-w-0"
          >
            {lists.watchlists!.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </select>
          <button className="term-btn" type="button" title="New list" onClick={() => setNaming({ mode: "new", name: "" })}>New</button>
          <button className="term-btn" type="button" title="Rename this list" onClick={() => setNaming({ mode: "rename", name: shown.name })}>✎</button>
          <button className="term-btn" type="button" title="Move this list up" disabled={at <= 0} onClick={() => run(lists.move(shown.id, -1))}>▲</button>
          <button className="term-btn" type="button" title="Move this list down" disabled={at >= count - 1} onClick={() => run(lists.move(shown.id, 1))}>▼</button>
          <button
            className="term-btn"
            type="button"
            title={count <= 1 ? "Your last list can't be deleted" : "Delete this list"}
            disabled={count <= 1}
            onClick={() => {
              if (window.confirm(`Delete the Watchlist "${shown.name}" and its ${watchlist.length} symbols? Any Watchlist alerts on it are deleted too.`)) run(lists.remove(shown.id));
            }}
          >
            Del
          </button>
        </div>
      )}
      {problem && <div className="px-1 text-[var(--down)]" role="alert">{problem}</div>}
      <form
        className="flex gap-1 p-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (!input.trim()) return;
          const sym = normalizeSymbol(input);
          if (!sym) {
            setInvalid(true);
            return;
          }
          run(lists.addSymbol(shown.id, sym));
          setInput("");
        }}
      >
        <input
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setInvalid(false);
          }}
          placeholder="Add ticker…"
          title={invalid ? "Not a valid ticker symbol" : undefined}
          aria-invalid={invalid}
          className={`flex-1 ${invalid ? "!border-[var(--down)]" : ""}`}
        />
        <button className="term-btn" type="submit">+</button>
      </form>
      <table className="data-table">
        <thead>
          <tr>
            {th("symbol", "Sym")}
            {th("price", "Last")}
            {th("changePercent", "Chg%")}
            {th("volume", "Vol")}
            <th></th>
          </tr>
        </thead>
        <tbody>
          {sortedRows.map(({ symbol: sym, quote: q }) => (
            <tr key={sym} onClick={() => setActiveSymbol(sym)}>
              <td className="font-bold">{sym}</td>
              <td><Flash value={q?.price}>{fmt(q?.price)}</Flash></td>
              <td className={pctClass(q?.changePercent)}>
                <Flash value={q?.changePercent}>{fmt(q?.changePercent)}%</Flash>
              </td>
              <td>{fmtBig(q?.volume)}</td>
              <td>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    run(lists.removeSymbol(shown.id, sym));
                  }}
                  className="dim hover:text-[var(--down)]"
                >
                  ✕
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
