"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, fmt, pctClass } from "../../lib/api";
import { useTerminal } from "../../store/terminal";

// Mirrors the Candidate shape routes/market.ts's GET
// /api/market/credit-spread-candidates returns (issue #90): the same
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

export default function CreditSpreadScanWidget() {
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const [results, setResults] = useState<Candidate[] | null>(null);

  // Manually-triggered ("Scan now"), not auto-fetched -- useMutation rather
  // than useQuery, same convention PortfolioWidget.tsx uses for its
  // transaction/spread submits. A bulk scan across ~500 tickers is too slow
  // and provider-heavy to run automatically on mount or on an interval.
  const scan = useMutation({
    mutationFn: () => apiGet<Candidate[]>("/api/market/credit-spread-candidates"),
    onSuccess: (data) => setResults(data),
  });

  return (
    <div>
      <div className="flex gap-2 p-1 items-center flex-wrap">
        <button className="term-btn" onClick={() => scan.mutate()} disabled={scan.isPending}>
          {scan.isPending ? "SCANNING…" : "SCAN NOW"}
        </button>
        {scan.isPending && <span className="dim">Scanning S&amp;P 500 + Nasdaq 100 universe…</span>}
        {scan.error && <span className="down">{(scan.error as Error).message}</span>}
        {!scan.isPending && results && (
          <span className="ml-auto dim">
            {results.length} candidate{results.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {results === null && !scan.isPending ? (
        <div className="dim p-2">Click SCAN NOW to scan the universe for 18Δ credit-spread candidates.</div>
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
            {(results ?? []).map((c) => (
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
