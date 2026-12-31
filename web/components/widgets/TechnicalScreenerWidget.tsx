"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchIndicators } from "../../lib/indicatorsApi";
import { conditionsParamsProblem, describeCondition, indicatorLineOptions, isIndicatorCondition } from "../../lib/priceAlerts";
import {
  createSavedScreen,
  DEFAULT_SCREEN_CONDITIONS,
  deleteSavedScreen,
  fetchSavedScreenResult,
  fetchSavedScreens,
  formatBarDate,
  formatRunDate,
  formatScreenValue,
  runScreen,
  SAVED_SCREENS_QUERY_KEY,
  screenDraftProblem,
  universeKey,
  universeOfKey,
  updateSavedScreen,
  type SavedScreen,
  type SavedScreenInput,
  type SavedScreenResult,
  type ScreenInput,
  type ScreenResult,
  type ScreenUniverse,
} from "../../lib/screener";
import { fetchWatchlists, WATCHLISTS_QUERY_KEY, WATCHLISTS_STALE_MS } from "../../lib/watchlists";
import { useTerminal } from "../../store/terminal";
import ConditionListFields, { useConditionRows } from "../alerts/ConditionListFields";

/**
 * The Technical Screener (#202): a condition list, written as a Price Alert's (up to five joined
 * with AND, on the price and on Indicators), run by the server on demand over a Watchlist of the
 * User's or the S&P 500, on 1D Price Bars from stored history. It lists the symbols every
 * condition holds on, with each condition's values at the last bar; a row sets the active
 * symbol. Symbols whose history is missing are listed apart, with why, never as non-matches.
 *
 * A screen can be saved by name (#203), set to run after each close or not; picking a saved
 * screen opens it in the form and shows its last run after the close, its new matches marked.
 */
export default function TechnicalScreenerWidget() {
  const client = useQueryClient();
  const [openId, setOpenId] = useState<string | null>(null);
  const { data: saved } = useQuery({ queryKey: SAVED_SCREENS_QUERY_KEY, queryFn: fetchSavedScreens });
  const opened = (openId !== null && saved?.find((s) => s.id === openId)) || null;
  const run = useMutation({ mutationFn: runScreen });
  const open = (id: string | null) => {
    run.reset();
    setOpenId(id);
  };
  const lastRun = useQuery({
    queryKey: [...SAVED_SCREENS_QUERY_KEY, openId, "result"],
    queryFn: () => fetchSavedScreenResult(openId!),
    enabled: opened !== null,
  });
  const refresh = () => client.invalidateQueries({ queryKey: SAVED_SCREENS_QUERY_KEY });

  return (
    <div className="technical-screener flex flex-col text-[11px]">
      <label className="flex items-center gap-2 px-2 pt-2">
        <span className="w-20 dim">Saved</span>
        <select aria-label="Saved screen" value={opened?.id ?? ""} onChange={(e) => open(e.target.value || null)}>
          <option value="">New screen</option>
          {saved?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {/* A screen opened, or a new one, starts the form afresh with its own fields. */}
      <ScreenForm
        key={opened?.id ?? "new"}
        opened={opened}
        running={run.isPending}
        runError={run.error}
        onRun={(screen) => run.mutate(screen)}
        onSaved={(screen) => {
          // Listed at once, so the form opens it rather than starting afresh while the list refetches.
          client.setQueryData<SavedScreen[]>(SAVED_SCREENS_QUERY_KEY, (old = []) =>
            old.some((s) => s.id === screen.id) ? old.map((s) => (s.id === screen.id ? screen : s)) : [...old, screen]
          );
          void refresh();
          setOpenId(screen.id);
        }}
        onDeleted={() => {
          void refresh();
          open(null);
        }}
      />
      {run.data ? (
        <ScreenResults result={run.data} />
      ) : opened && lastRun.data ? (
        <ScreenResults result={lastRun.data} saved={lastRun.data} />
      ) : opened && lastRun.data === null ? (
        <p className="px-2 dim" role="status">
          {opened.runAfterClose ? "It hasn't run after a close yet: it runs an hour after each one." : "It doesn't run after the close: Run it, or switch Run after each close on."}
        </p>
      ) : null}
    </div>
  );
}

function ScreenForm({
  opened,
  running,
  runError,
  onRun,
  onSaved,
  onDeleted,
}: {
  opened: SavedScreen | null;
  running: boolean;
  runError: Error | null;
  onRun: (screen: ScreenInput) => void;
  onSaved: (screen: SavedScreen) => void;
  onDeleted: () => void;
}) {
  const [picked, setUniverse] = useState<ScreenUniverse>(opened?.screen.universe ?? { kind: "sp500" });
  const list = useConditionRows(opened?.screen.conditions ?? DEFAULT_SCREEN_CONDITIONS);
  const { conditions } = list;
  const [name, setName] = useState(opened?.name ?? "");
  const [runAfterClose, setRunAfterClose] = useState(opened?.runAfterClose ?? true);
  const { data: watchlists } = useQuery({ queryKey: WATCHLISTS_QUERY_KEY, queryFn: fetchWatchlists, staleTime: WATCHLISTS_STALE_MS });
  const { data: infos } = useQuery({ queryKey: ["indicators"], queryFn: fetchIndicators, staleTime: 30_000 });
  // A Watchlist that's gone since it was picked falls back to the S&P 500.
  const universe: ScreenUniverse =
    picked.kind === "watchlist" && watchlists && !watchlists.some((w) => w.id === picked.watchlistId) ? { kind: "sp500" } : picked;
  const options = useMemo(() => (infos ? indicatorLineOptions(infos) : null), [infos]);
  const save = useMutation({
    mutationFn: (input: SavedScreenInput) => (opened ? updateSavedScreen(opened.id, input) : createSavedScreen(input)),
    onSuccess: onSaved,
  });
  const remove = useMutation({ mutationFn: (id: string) => deleteSavedScreen(id), onSuccess: onDeleted });

  const paramsProblem = conditionsParamsProblem(conditions, infos);
  const problem = screenDraftProblem(conditions) ?? paramsProblem ?? null;
  const failure = runError ?? save.error ?? remove.error;

  return (
    <form
      className="flex flex-col gap-2 p-2"
      aria-label="Screen"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || running) return;
        onRun({ universe, conditions });
      }}
      // Keys typed here are the form's, not the Workspace's shortcuts.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <label className="flex items-center gap-2">
        <span className="w-20 dim">Screen</span>
        <select aria-label="Universe" value={universeKey(universe)} onChange={(e) => setUniverse(universeOfKey(e.target.value))}>
          <option value="sp500">S&amp;P 500</option>
          {watchlists?.map((w) => (
            <option key={w.id} value={`watchlist:${w.id}`}>
              {w.name} ({w.symbols.length})
            </option>
          ))}
        </select>
        <span className="dim">on 1D bars</span>
      </label>
      <ConditionListFields list={list} chartChoices={null} options={options} />
      <p className="dim">Each condition is read at the last 1D bar; a crossing is one that crossed on that bar.</p>
      {problem && list.rows.some((r) => r.text !== "" || isIndicatorCondition(r.condition)) && (
        <p className="down" role="alert">
          {problem}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button type="submit" className="term-btn amber" disabled={!!problem || running}>
          {running ? "Running…" : "Run"}
        </button>
        {failure && (
          <span className="down" role="alert">
            {failure instanceof Error ? failure.message : "Couldn't do it."}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Screen name" placeholder="Name" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={runAfterClose} onChange={(e) => setRunAfterClose(e.target.checked)} />
          Run after each close
        </label>
        <button
          type="button"
          className="term-btn"
          disabled={!!problem || name.trim() === "" || save.isPending}
          onClick={() => save.mutate({ name: name.trim(), screen: { universe, conditions }, runAfterClose })}
        >
          {opened ? "Save changes" : "Save"}
        </button>
        {opened && (
          <button type="button" className="term-btn" disabled={remove.isPending} onClick={() => remove.mutate(opened.id)}>
            Delete
          </button>
        )}
      </div>
      {runAfterClose && <p className="dim">Saved, it runs an hour after each close; the symbols that newly match come as a notice, by ntfy and Telegram too where set up.</p>}
    </form>
  );
}

/** A run's results: those every condition holds on, and the missing apart. A saved screen's run
 * after the close says its day and marks its new matches. */
function ScreenResults({ result, saved }: { result: ScreenResult; saved?: SavedScreenResult }) {
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const fresh = new Set(saved?.newMatches ?? []);
  // The latest bar any match was read at; one read at an older bar (history that stopped) shows its own.
  const lastBar = result.matches.length > 0 ? Math.max(...result.matches.map((m) => m.barTime)) : undefined;
  return (
    <div className="flex flex-col" aria-label="Screen results">
      <p className="px-2 dim" role="status">
        {saved && `Run after the close of ${formatRunDate(saved.date)}: `}
        {result.counts.matched} of {result.counts.symbols} on {result.universe.name} match
        {saved && ` · ${saved.newMatches.length} new`}
        {result.counts.missing > 0 && ` · ${result.counts.missing} with missing history`}
        {lastBar !== undefined && ` · 1D bar of ${formatBarDate(lastBar)}`}
      </p>
      {result.timedOut && (
        <p className="px-2 amber">The run stopped at its {Math.round(result.timeBoundMs / 1000)}-second bound; run it again to read the rest, whose bars are being stored.</p>
      )}
      <table className="data-table">
        <thead>
          <tr>
            <th>Sym</th>
            <th>1D bar</th>
            {result.conditions.map((c, i) => (
              <th key={i} className="!text-left">
                {describeCondition(c, true)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.matches.map((m) => (
            <tr key={m.symbol} onClick={() => setActiveSymbol(m.symbol)}>
              <td className={fresh.has(m.symbol) ? "font-bold amber" : "font-bold"}>
                {m.symbol}
                {fresh.has(m.symbol) && " NEW"}
              </td>
              <td className={m.barTime === lastBar ? "dim" : "amber"}>{formatBarDate(m.barTime)}</td>
              {m.values.map((v, i) => (
                <td key={i} className="!text-left tabular-nums">
                  {formatScreenValue(v)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {result.matches.length === 0 && <p className="p-2 dim">No symbol matches.</p>}
      {result.missing.length > 0 && (
        <details className="p-2">
          <summary className="dim">
            {result.missing.length} {result.missing.length === 1 ? "symbol" : "symbols"} with missing history
          </summary>
          <ul>
            {result.missing.map((m) => (
              <li key={m.symbol}>
                <button type="button" className="font-bold" onClick={() => setActiveSymbol(m.symbol)}>
                  {m.symbol}
                </button>{" "}
                <span className="dim">{m.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
