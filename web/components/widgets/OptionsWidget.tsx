"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, fmt, fmtBig } from "../../lib/api";
import { useWidgetSymbol, type WidgetInstance } from "../../store/terminal";
import OptionsSessionStatus from "../OptionsSessionStatus";

type OptionRow = {
  strike: number | null; lastPrice: number | null; bid: number | null; ask: number | null;
  volume: number | null; openInterest: number | null; impliedVolatility?: number | null; inTheMoney: boolean;
  // Greeks: the server works out delta for every chain; gamma, theta and vega come only
  // from a plugin's Market Data Source that supplies them (ADR-0011, eodgooch/OpenTerminal#194).
  delta?: number | null; gamma?: number | null; theta?: number | null; vega?: number | null;
};
type Chain = {
  symbol: string; underlyingPrice: number | null; expirationDates: string[];
  selectedDate: string | null; calls: OptionRow[]; puts: OptionRow[];
  // The Market Data Source that served it, read through the Market Data Source order (#189):
  // `plugin:<id>`, or a free fallback, `nasdaq` or `yahoo`; and whether its prices lag.
  source: string; delayed: boolean;
};

const FALLBACK_SOURCE_NAMES: Record<string, string> = { nasdaq: "Nasdaq", yahoo: "Yahoo" };

/** A chain's source as the widget names it: a Plugin's id, or a free fallback's name. */
function sourceName(source: string): string {
  if (source.startsWith("plugin:")) return source.slice("plugin:".length);
  return FALLBACK_SOURCE_NAMES[source] ?? source;
}

/** Whether the chain carries greeks from its source, so the widget shows them. */
function hasGreeks(chain: Chain): boolean {
  return [...chain.calls, ...chain.puts].some((r) => r.gamma != null || r.theta != null || r.vega != null);
}

const ivText = (iv: number | null | undefined) => (iv ? fmt(iv * 100, 0) + "%" : "—");

/** One side's cells for a strike: prices and volume, then OI with IV, or OI and the greeks. */
function SideCells({ row, greeks, itmClass }: { row?: OptionRow; greeks: boolean; itmClass: string }) {
  const cls = row?.inTheMoney ? itmClass : "";
  return (
    <>
      <td className={cls}>{fmt(row?.lastPrice)}</td>
      <td className={cls}>{fmt(row?.bid)}</td>
      <td className={cls}>{fmt(row?.ask)}</td>
      <td className={cls}>{fmtBig(row?.volume)}</td>
      {greeks ? (
        <>
          <td className={cls}>{fmtBig(row?.openInterest)}</td>
          <td className={cls}>{fmt(row?.delta)}</td>
          <td className={cls}>{fmt(row?.gamma, 3)}</td>
          <td className={cls}>{fmt(row?.theta)}</td>
          <td className={cls}>{fmt(row?.vega)}</td>
          <td className={cls}>{ivText(row?.impliedVolatility)}</td>
        </>
      ) : (
        <td className={cls}>
          {fmtBig(row?.openInterest)} · {ivText(row?.impliedVolatility)}
        </td>
      )}
    </>
  );
}

function SideHeaders({ greeks }: { greeks: boolean }) {
  return (
    <>
      <th>Last</th><th>Bid</th><th>Ask</th><th>Vol</th>
      {greeks ? (
        <>
          <th>OI</th><th>Δ</th><th>Γ</th><th>Θ</th><th>Vega</th><th>IV</th>
        </>
      ) : (
        <th>OI · IV</th>
      )}
    </>
  );
}

export default function OptionsWidget({ widget }: { widget: WidgetInstance }) {
  const symbol = useWidgetSymbol(widget);
  const [expiry, setExpiry] = useState<string | undefined>();

  const { data, error, isLoading } = useQuery({
    queryKey: ["options", symbol, expiry],
    queryFn: () => apiGet<Chain>(`/api/options/${encodeURIComponent(symbol)}${expiry ? `?expiry=${encodeURIComponent(expiry)}` : ""}`),
    refetchInterval: 20_000,
    retry: 0,
  });

  if (error)
    return (
      <div className="p-2">
        <div className="down">Option chain unavailable for {symbol}</div>
        <div className="dim">{(error as Error).message}</div>
      </div>
    );
  if (isLoading || !data) return <div className="p-2 dim">Loading option chain…</div>;

  const byStrike = new Map<number, { call?: OptionRow; put?: OptionRow }>();
  for (const c of data.calls) if (c.strike !== null) byStrike.set(c.strike, { ...byStrike.get(c.strike), call: c });
  for (const p of data.puts) if (p.strike !== null) byStrike.set(p.strike, { ...byStrike.get(p.strike), put: p });
  const strikes = [...byStrike.keys()].sort((a, b) => a - b);
  const greeks = hasGreeks(data);
  const sideColumns = greeks ? 10 : 5;

  return (
    <div>
      <div className="flex gap-2 items-center p-1">
        <span className="dim">Underlying</span>
        <span className="amber font-bold">{fmt(data.underlyingPrice)}</span>
        <span className="dim ml-2">Expiry</span>
        <select
          value={expiry ?? data.selectedDate ?? ""}
          onChange={(e) => setExpiry(e.target.value)}
        >
          {data.expirationDates.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
        <span className="ml-auto" data-testid="option-chain-source">
          <span className="dim">from </span>
          {sourceName(data.source)}{" "}
          <span
            className={data.delayed ? "amber" : "up"}
            title={data.delayed ? "Prices may lag the market." : "Prices are real-time."}
          >
            {data.delayed ? "DELAYED" : "REAL-TIME"}
          </span>
        </span>
        <span className="ml-2">
          <OptionsSessionStatus underlying={data.symbol || symbol} />
        </span>
      </div>
      <table className="data-table">
        <thead>
          <tr>
            <th colSpan={sideColumns} className="!text-center up">CALLS</th>
            <th className="!text-center">STRIKE</th>
            <th colSpan={sideColumns} className="!text-center down">PUTS</th>
          </tr>
          <tr>
            <SideHeaders greeks={greeks} />
            <th></th>
            <SideHeaders greeks={greeks} />
          </tr>
        </thead>
        <tbody>
          {strikes.map((strike) => {
            const { call, put } = byStrike.get(strike)!;
            return (
              <tr key={strike}>
                <SideCells row={call} greeks={greeks} itmClass="bg-[#0d2010]" />
                <td className="!text-center font-bold amber">{fmt(strike)}</td>
                <SideCells row={put} greeks={greeks} itmClass="bg-[#200d0d]" />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
