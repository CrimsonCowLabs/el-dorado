"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { fetchIndicators } from "../../lib/indicatorsApi";
import { conditionsParamsProblem, describeCondition, indicatorLineOptions, isIndicatorCondition } from "../../lib/priceAlerts";
import {
  DEFAULT_SCREEN_CONDITIONS,
  formatBarDate,
  formatScreenValue,
  runScreen,
  screenDraftProblem,
  universeKey,
  universeOfKey,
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
 */
export default function TechnicalScreenerWidget() {
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const [picked, setUniverse] = useState<ScreenUniverse>({ kind: "sp500" });
  const list = useConditionRows(DEFAULT_SCREEN_CONDITIONS);
  const { conditions } = list;
  const { data: watchlists } = useQuery({ queryKey: WATCHLISTS_QUERY_KEY, queryFn: fetchWatchlists, staleTime: WATCHLISTS_STALE_MS });
  const { data: infos } = useQuery({ queryKey: ["indicators"], queryFn: fetchIndicators, staleTime: 30_000 });
  // A Watchlist that's gone since it was picked falls back to the S&P 500.
  const universe: ScreenUniverse =
    picked.kind === "watchlist" && watchlists && !watchlists.some((w) => w.id === picked.watchlistId) ? { kind: "sp500" } : picked;
  const options = useMemo(() => (infos ? indicatorLineOptions(infos) : null), [infos]);
  const run = useMutation({ mutationFn: runScreen });

  const paramsProblem = conditionsParamsProblem(conditions, infos);
  const problem = screenDraftProblem(conditions) ?? paramsProblem ?? null;
  const result = run.data;
  // The latest bar any match was read at; one read at an older bar (history that stopped) shows its own.
  const lastBar = result && result.matches.length > 0 ? Math.max(...result.matches.map((m) => m.barTime)) : undefined;

  return (
    <div className="technical-screener flex flex-col text-[11px]">
      <form
        className="flex flex-col gap-2 p-2"
        aria-label="Screen"
        onSubmit={(e) => {
          e.preventDefault();
          if (problem || run.isPending) return;
          run.mutate({ universe, conditions });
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
          <button type="submit" className="term-btn amber" disabled={!!problem || run.isPending}>
            {run.isPending ? "Running…" : "Run"}
          </button>
          {run.error && (
            <span className="down" role="alert">
              {run.error instanceof Error ? run.error.message : "Couldn't run it."}
            </span>
          )}
        </div>
      </form>
      {result && (
        <div className="flex flex-col" aria-label="Screen results">
          <p className="px-2 dim" role="status">
            {result.counts.matched} of {result.counts.symbols} on {result.universe.name} match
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
                  <td className="font-bold">{m.symbol}</td>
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
      )}
    </div>
  );
}
