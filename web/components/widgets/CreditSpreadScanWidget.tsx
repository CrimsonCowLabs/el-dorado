"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, fmt, pctClass } from "../../lib/api";
import { useTerminal } from "../../store/terminal";

// Mirrors the Candidate shape routes/market.ts's GET
// /api/credit-spread-candidates returns (issue eodgooch/OpenTerminal#90): the same
// per-candidate shape the existing single-ticker
// GET /options/:symbol/credit-spread-candidates already returns, aggregated
// across the whole S&P 500 + Nasdaq 100 universe and filtered to exclude any
// (symbol, expiration) pair already held as an open Credit Spread Position.
type Candidate = {
  symbol: string;
  side: "call" | "put";
  expiration: string;
  shortStrike: number;
  longStrike: number;
  longTargetDelta: 0.13 | 0.08;
  width: number;
  credit: number;
  creditToWidthRatio: number;
  shortDelta: number;
  longDelta: number;
};

function variantLabel(longTargetDelta: number): string {
  return longTargetDelta === 0.13 ? "Wide (13Δ)" : "Narrow (8Δ)";
}

// Shape of GET /api/credit-spread-candidates/latest (issue eodgooch/OpenTerminal#91): the
// daily scheduled scan's last result, read from the server's cache rather
// than re-running the ~500-ticker scan on every page load. `lastError` is
// set when the most recent scheduled attempt failed -- the candidates (and
// scannedAt) in that case are whatever the last *successful* run produced,
// not necessarily fresh, so the UI must say so rather than presenting them
// as if they were just scanned.
type LatestScan = {
  candidates: Candidate[];
  scannedAt: string | null;
  lastError: { message: string; attemptedAt: string } | null;
};

function formatScannedAt(scannedAt: string | null): string {
  if (!scannedAt) return "never";
  return new Date(scannedAt).toLocaleString();
}

export default function CreditSpreadScanWidget() {
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const [results, setResults] = useState<Candidate[] | null>(null);

  // Auto-fetches the daily scheduled scan's last result on mount (issue eodgooch/OpenTerminal#91)
  // so the panel shows something without requiring a manual click. Polls
  // occasionally so a scheduled run that completes while this panel is open
  // shows up without a page reload; cheap since it's just a local cache read
  // on the server, not a live provider-hitting scan.
  const latest = useQuery({
    queryKey: ["credit-spread-candidates", "latest"],
    queryFn: () => apiGet<LatestScan>("/api/credit-spread-candidates/latest"),
    refetchInterval: 60_000,
  });

  // Manually-triggered ("Scan now"), not auto-fetched -- useMutation rather
  // than useQuery, same convention PortfolioWidget.tsx uses for its
  // transaction/spread submits. A bulk scan across ~500 tickers is too slow
  // and provider-heavy to run automatically on mount or on an interval; this
  // is the on-demand live rescan, separate from the scheduled one above.
  const scan = useMutation({
    mutationFn: () => apiGet<Candidate[]>("/api/credit-spread-candidates"),
    onSuccess: (data) => setResults(data),
  });

  // Once the user has triggered a manual rescan, its results take over the
  // table; until then, show the scheduled scan's last result.
  const shown = results ?? latest.data?.candidates ?? null;
  const scannedAt = results ? null : latest.data?.scannedAt ?? null;
  const scheduledError = results ? null : latest.data?.lastError ?? null;

  return (
    <div>
      <div className="flex gap-2 p-1 items-center flex-wrap">
        <button className="term-btn" onClick={() => scan.mutate()} disabled={scan.isPending}>
          {scan.isPending ? "SCANNING…" : "SCAN NOW"}
        </button>
        {scan.isPending && <span className="dim">Scanning S&amp;P 500 + Nasdaq 100 universe…</span>}
        {scan.error && <span className="down">{(scan.error as Error).message}</span>}
        {!results && scannedAt && <span className="dim">Last scheduled scan: {formatScannedAt(scannedAt)}</span>}
        {scheduledError && (
          <span className="down" title={scheduledError.message}>
            Scheduled scan failed at {formatScannedAt(scheduledError.attemptedAt)} — showing last good results
          </span>
        )}
        {!scan.isPending && shown && (
          <span className="ml-auto dim">
            {shown.length} candidate{shown.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {shown === null && !scan.isPending ? (
        <div className="dim p-2">
          {latest.isLoading ? "Loading last scheduled scan…" : "Click SCAN NOW to scan the universe for 18Δ credit-spread candidates."}
        </div>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Sym</th>
              <th>Side</th>
              <th>Expiration</th>
              <th>Short</th>
              <th>Long</th>
              <th>Variant</th>
              <th>Credit</th>
              <th>Delta (S/L)</th>
            </tr>
          </thead>
          <tbody>
            {(shown ?? []).map((c) => (
              <tr
                key={`${c.symbol}-${c.side}-${c.expiration}-${c.shortStrike}-${c.longStrike}`}
                onClick={() => setActiveSymbol(c.symbol)}
              >
                <td className="font-bold">{c.symbol}</td>
                <td className={c.side === "call" ? "down" : "up"}>{c.side.toUpperCase()}</td>
                <td className="!text-left dim">{c.expiration}</td>
                <td>{fmt(c.shortStrike)}</td>
                <td>{fmt(c.longStrike)}</td>
                <td className="dim">{variantLabel(c.longTargetDelta)}</td>
                <td className={pctClass(c.credit)}>{fmt(c.credit)}</td>
                <td className="dim">
                  {fmt(c.shortDelta, 2)} / {fmt(c.longDelta, 2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
