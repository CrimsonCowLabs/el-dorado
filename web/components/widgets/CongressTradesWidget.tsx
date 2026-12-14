"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "../../lib/api";
import { isSafeHttpUrl } from "../../lib/links";
import { sortCongressTrades, type CongressTradeSortKey } from "../../lib/congressTrades";
import { useWidgetSymbol, type WidgetInstance } from "../../store/terminal";

type CongressTrade = {
  id: number;
  chamber: "house" | "senate";
  memberName: string;
  ownerType: "self" | "spouse" | "dependent-child";
  ticker: string | null;
  assetDescription: string;
  transactionType: "buy" | "sell" | "exchange" | null;
  transactionDate: string | null;
  disclosureDate: string;
  amountRangeLow: number | null;
  amountRangeHigh: number | null;
  amountRangeLabel: string;
  sourceUrl: string;
  parseable: boolean;
};

const OWNER_LABEL: Record<string, string> = {
  spouse: "Spouse",
  "dependent-child": "Dependent Child",
};

type ChamberFilter = "all" | "house" | "senate";
type TypeFilter = "all" | "buy" | "sell";
type RangeFilter = "all" | "7d" | "30d" | "90d";

// Issue eodgooch/OpenTerminal#113's global feed filters by disclosure_date on the server (see
// market.ts's buildCongressTradesQuery for why); these presets compute that
// range client-side so the widget can offer simple terminal-style buttons
// instead of a date-picker.
function presetRange(preset: RangeFilter, now = new Date()): { from?: string; to?: string } {
  if (preset === "all") return {};
  const days = preset === "7d" ? 7 : preset === "30d" ? 30 : 90;
  const from = new Date(now.getTime() - days * 86_400_000);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(from), to: iso(now) };
}

// Issue eodgooch/OpenTerminal#114: a symbol-scoped mode alongside the global feed from eodgooch/OpenTerminal#113,
// toggled the same way NewsWidget.tsx toggles between "symbol" and "global"
// (see that file's `mode` state + useWidgetSymbol usage). Defaults to
// "global" rather than NewsWidget's "symbol" default, since that's this
// widget's pre-eodgooch/OpenTerminal#114 behavior -- an existing dashboard with this widget
// already saved shouldn't change what it shows on next load.
type Mode = "symbol" | "global";

export default function CongressTradesWidget({ widget }: { widget: WidgetInstance }) {
  const symbol = useWidgetSymbol(widget);
  const [mode, setMode] = useState<Mode>("global");
  const [chamber, setChamber] = useState<ChamberFilter>("all");
  const [type, setType] = useState<TypeFilter>("all");
  const [range, setRange] = useState<RangeFilter>("all");
  const [sort, setSort] = useState<CongressTradeSortKey>("disclosureDate");
  const [dir, setDir] = useState<"asc" | "desc">("desc");

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (mode === "symbol") params.set("ticker", symbol);
    if (chamber !== "all") params.set("chamber", chamber);
    if (type !== "all") params.set("type", type);
    const { from, to } = presetRange(range);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return params.toString();
  }, [mode, symbol, chamber, type, range]);

  const { data = [], isLoading, error } = useQuery({
    queryKey: ["congress-trades", mode, symbol, query],
    queryFn: () => apiGet<CongressTrade[]>(`/api/congress-trades${query ? `?${query}` : ""}`),
    refetchInterval: 60_000,
  });

  const rows = sortCongressTrades(data, sort, dir);

  const th = (key: CongressTradeSortKey, label: string) => (
    <th
      onClick={() => {
        if (sort === key) setDir(dir === "asc" ? "desc" : "asc");
        else {
          setSort(key);
          setDir("desc");
        }
      }}
      className={sort === key ? "!text-[var(--amber)]" : ""}
    >
      {label} {sort === key ? (dir === "desc" ? "▼" : "▲") : ""}
    </th>
  );

  return (
    <div>
      {/* Bargo attribution credit (ADR-0007 / eodgooch/OpenTerminal#131, House-fallback coverage verified by eodgooch/OpenTerminal#133):
          Bargo's terms require "a visible, above-the-fold credit linking back to Bargo
          wherever you display the data" for any surface that can render Bargo-sourced
          trades. eodgooch/OpenTerminal#131 wired Bargo in as the Senate daily-sync primary (fetchSenateTradesForDailySync
          in congressTradesIngest.ts) and worded this credit as "Senate trade data provided
          in part by Bargo" -- deliberately scoped to Senate only, since that was accurate at
          the time. eodgooch/OpenTerminal#132 later added houseTradesWithBargoFallback, so House rows can now be
          Bargo-sourced too whenever the House Clerk scan fails, which made that Senate-only
          wording stale/inaccurate for House-fallback-sourced rows even though this element
          itself was always rendered unconditionally. Generalized to cover both chambers here;
          still rendered unconditionally, first in the widget, so it's never scrolled past
          regardless of chamber/mode/filter state or which tier actually served a given row. */}
      <div className="dim text-[10px] px-2 pt-1">
        Congress trade data provided in part by{" "}
        <a href="https://www.bargo.ai/free-apis/congress" target="_blank" rel="noreferrer" className="underline">
          Bargo
        </a>
        .
      </div>
      <div className="flex flex-wrap gap-1 p-1">
        <button className={`term-btn ${mode === "symbol" ? "active" : ""}`} onClick={() => setMode("symbol")}>
          {symbol}
        </button>
        <button className={`term-btn ${mode === "global" ? "active" : ""}`} onClick={() => setMode("global")}>
          GLOBAL
        </button>
        <button className={`term-btn ${chamber === "all" ? "active" : ""}`} onClick={() => setChamber("all")}>
          ALL
        </button>
        <button className={`term-btn ${chamber === "house" ? "active" : ""}`} onClick={() => setChamber("house")}>
          HOUSE
        </button>
        <button className={`term-btn ${chamber === "senate" ? "active" : ""}`} onClick={() => setChamber("senate")}>
          SENATE
        </button>
        <button className={`term-btn ${type === "all" ? "active" : ""}`} onClick={() => setType("all")}>
          BUY+SELL
        </button>
        <button className={`term-btn ${type === "buy" ? "active" : ""}`} onClick={() => setType("buy")}>
          BUY
        </button>
        <button className={`term-btn ${type === "sell" ? "active" : ""}`} onClick={() => setType("sell")}>
          SELL
        </button>
        <button className={`term-btn ${range === "all" ? "active" : ""}`} onClick={() => setRange("all")}>
          ALL TIME
        </button>
        <button className={`term-btn ${range === "7d" ? "active" : ""}`} onClick={() => setRange("7d")}>
          7D
        </button>
        <button className={`term-btn ${range === "30d" ? "active" : ""}`} onClick={() => setRange("30d")}>
          30D
        </button>
        <button className={`term-btn ${range === "90d" ? "active" : ""}`} onClick={() => setRange("90d")}>
          90D
        </button>
      </div>
      <div className="dim text-[10px] px-2 pb-1">
        Disclosure can lag up to 45 days under the STOCK Act — this is never real-time data.
      </div>
      {error && <div className="p-2 down">Error: {(error as Error).message}</div>}
      {isLoading && <div className="p-2 dim">Loading congress trades…</div>}
      {!isLoading && !error && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Member</th>
              <th>Ticker</th>
              <th>Type</th>
              {th("amountLow", "Amount")}
              <th>Traded on</th>
              {th("disclosureDate", "Disclosed on")}
              <th>Filing</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                <td className="!text-left">
                  {t.memberName}
                  {t.ownerType !== "self" && <span className="dim"> ({OWNER_LABEL[t.ownerType]})</span>}
                  <span className="dim"> · {t.chamber === "house" ? "House" : "Senate"}</span>
                </td>
                <td className="!text-left truncate max-w-[160px]" title={t.ticker ? undefined : t.assetDescription}>
                  {t.ticker ?? t.assetDescription}
                </td>
                <td className={t.transactionType === "buy" ? "up" : t.transactionType === "sell" ? "down" : "dim"}>
                  {t.transactionType ? t.transactionType.toUpperCase() : "—"}
                </td>
                <td>{t.amountRangeLabel}</td>
                <td className="dim">{t.transactionDate ?? "—"}</td>
                <td className="dim">{t.disclosureDate}</td>
                <td>
                  {isSafeHttpUrl(t.sourceUrl) ? (
                    <a
                      href={t.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      title={t.parseable ? "Source filing" : "Source filing (unparsed paper filing)"}
                    >
                      {t.parseable ? "PDF" : "PDF*"}
                    </a>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="dim p-3">
                  No congress trades match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
