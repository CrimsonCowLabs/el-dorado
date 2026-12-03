"use client";

import { useQuery } from "@tanstack/react-query";
import { apiGet, fmt, pctClass } from "../../lib/api";
import {
  etradeConnectionClass,
  etradeConnectionLabel,
  resolveEtradeConnectionState,
  type EtradeStatusResponse,
} from "../../lib/etradeConnection";

const POSITIONS_PATH = "/api/brokerage/etrade/positions";

export type EtradePosition = {
  symbol: string;
  quantity: number;
  pricePaid: number;
  marketValue: number;
  totalGain?: number;
  totalGainPct?: number;
};

// GET /api/brokerage/etrade/positions's response is a strict superset of
// GET /api/brokerage/etrade/status's response (EtradeStatusResponse) for every
// non-error case -- `positions`/`truncated` are only present when status === "connected".
export type EtradePositionsResponse = EtradeStatusResponse & { positions?: EtradePosition[]; truncated?: boolean };

/** Read-only "Linked positions" view of the user's live E*TRADE positions (issue #4).
 * Deliberately separate from EtradeConnectionWidget -- this is its own concern with
 * its own on-demand data fetch, not a continuously-polled one (this is a live call to
 * E*TRADE's API, not a cached/scheduled one like other widgets' 30s polling). */
export default function EtradePositionsWidget() {
  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ["etrade-positions"],
    queryFn: () => apiGet<EtradePositionsResponse>(POSITIONS_PATH),
  });

  const RefreshButton = (
    <button
      className="border border-[var(--amber-dim)] px-2 py-1 self-start"
      disabled={isFetching}
      onClick={() => refetch()}
    >
      {isFetching ? "Refreshing…" : "Refresh"}
    </button>
  );

  if (isLoading) return <div className="dim p-2 text-[12px]">Loading…</div>;

  // The 502 case (a genuine unexpected failure, e.g. a malformed response or network
  // error talking to E*TRADE) -- distinct from the reconnect-prompting states below,
  // since this is a transient failure, not "you need to reconnect."
  if (isError || !data) {
    return (
      <div className="p-2 text-[12px] flex flex-col gap-2">
        <div className="down">Failed to load E*TRADE positions — try again.</div>
        {RefreshButton}
      </div>
    );
  }

  const view = resolveEtradeConnectionState(data);

  return (
    <div className="p-2 text-[12px] flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="dim">Status:</span>
          <span className={etradeConnectionClass(view)}>{etradeConnectionLabel(view)}</span>
        </div>
        {RefreshButton}
      </div>

      {view.kind === "not_configured" && (
        <div className="dim">E*TRADE isn&apos;t configured on the server.</div>
      )}

      {view.kind === "not_connected" && (
        <div className="dim">Not connected to E*TRADE yet. Connect via the E*TRADE widget to see your live positions here.</div>
      )}

      {view.kind === "pending" && (
        <div className="dim">Finish connecting E*TRADE (paste the verification code in the E*TRADE widget) to see your live positions here.</div>
      )}

      {view.kind === "expired" && (
        <div className="dim">
          E*TRADE access tokens expire every day at midnight ET — reconnect via the E*TRADE widget to keep seeing your live positions here.
        </div>
      )}

      {view.kind === "connected" && (
        <>
          {data.truncated && (
            <div className="dim">
              This account has more positions than could be fetched (E*TRADE reported more pages than this app's cap) —
              the list below is incomplete.
            </div>
          )}
          <table className="w-full text-left">
            <thead>
              <tr className="dim">
                <th className="pr-2">Symbol</th>
                <th className="pr-2 text-right">Qty</th>
                <th className="pr-2 text-right">Price Paid</th>
                <th className="pr-2 text-right">Mkt Value</th>
                <th className="text-right">Total Gain</th>
              </tr>
            </thead>
            <tbody>
              {(data.positions ?? []).length === 0 && (
                <tr>
                  <td colSpan={5} className="dim py-2">
                    No open positions.
                  </td>
                </tr>
              )}
              {(data.positions ?? []).map((p, i) => (
                <tr key={`${p.symbol}-${i}`}>
                  <td className="pr-2 font-bold">{p.symbol}</td>
                  <td className="pr-2 text-right">{fmt(p.quantity, 0)}</td>
                  <td className="pr-2 text-right">{fmt(p.pricePaid)}</td>
                  <td className="pr-2 text-right">{fmt(p.marketValue)}</td>
                  <td className={`text-right ${pctClass(p.totalGain)}`}>
                    {fmt(p.totalGain)}
                    {p.totalGainPct !== undefined && p.totalGainPct !== null ? ` (${fmt(p.totalGainPct)}%)` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
