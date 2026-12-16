"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { apiGet, apiPost } from "../../lib/api";
import { DEFAULT_ACCOUNT_TYPE, type AccountType } from "../../lib/accountTypes";
import { accountBalances, type PortfolioValue } from "../../lib/accountBalances";
import type { BrokerSummary, Portfolio } from "../../lib/linkedPortfolio";
import { selectedSeries, type ChartSelection, type ValuationHistory, type ValuationRange } from "../../lib/valuationHistory";
import AccountTypeSelect from "../AccountTypeSelect";
import BoardError from "./BoardError";
import PortfolioTable from "./PortfolioTable";
import SelectorTiles, { type SelectorTile } from "./SelectorTiles";
import { ValuationChart } from "./ValuationChart";

/** How long the Accounts page waits before asking for its Portfolios' values again. */
const VALUES_REFRESH_MS = 60_000;

/**
 * The Accounts page's Portfolios (ADR-0018, ADR-0019, #54, #55): the balance, the sum of every
 * Portfolio's value, and each Account Type group's subtotal; then the Portfolios under Taxable,
 * Retirement and Other. Below them, a form makes a new manual Portfolio. Above it all, the
 * valuation history (ADR-0020, #56) charts the balance, a group or a Portfolio over the range chosen.
 *
 * In the board world since #96: the chart leads, in its steel frame, and under it the selector
 * tiles (Balance, Taxable, Retirement, Other) are one radio group choosing what it charts. Under
 * them, the Portfolio table (#97), whose rows chart their Portfolios: the tiles and the table
 * share one selection. Choosing a row scrolls the chart into view only if it isn't already.
 * Errors show in place as `so-error`.
 */
export default function AccountsList() {
  const qc = useQueryClient();
  const chartRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<ValuationRange>("1Y");
  const [selection, setSelection] = useState<ChartSelection>({ kind: "total" });
  const valuationHistoryQuery = useQuery({
    queryKey: ["valuation-history", range],
    queryFn: () => apiGet<ValuationHistory>(`/api/portfolios/valuations?range=${range}`),
  });
  const valuationHistory = valuationHistoryQuery.data;
  const portfoliosQuery = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const valuesQuery = useQuery({
    queryKey: ["portfolio-values"],
    queryFn: () => apiGet<PortfolioValue[]>("/api/portfolios/values"),
    refetchInterval: VALUES_REFRESH_MS,
  });
  const { data: brokers = [] } = useQuery({ queryKey: ["brokers"], queryFn: () => apiGet<BrokerSummary[]>("/api/brokers") });
  const portfolios = portfoliosQuery.data ?? [];
  const { total, groups } = accountBalances(portfolios, valuesQuery.data ?? []);
  const chartLabel =
    selection.kind === "total"
      ? "Balance"
      : selection.kind === "group"
        ? (groups.find((g) => g.id === selection.id)?.label ?? "")
        : (portfolios.find((p) => p.id === selection.id)?.name ?? "");
  const tiles: SelectorTile[] = [
    { id: "total", selection: { kind: "total" }, label: "Balance", value: valuesQuery.data ? total : null, empty: portfolios.length === 0 },
    ...groups.map((g) => ({
      id: g.id,
      selection: { kind: "group", id: g.id } as const,
      label: g.label,
      value: valuesQuery.data ? g.subtotal : null,
      empty: g.portfolios.length === 0,
    })),
  ];
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["portfolios"] });
    qc.invalidateQueries({ queryKey: ["portfolio-values"] });
    // A changed Account Type moves a Portfolio's history to another group.
    qc.invalidateQueries({ queryKey: ["valuation-history"] });
  };
  /** Charts a row's Portfolio, bringing the chart into view when it is off screen ("nearest" leaves a chart in view where it is). */
  const selectRow = (next: ChartSelection) => {
    setSelection(next);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    chartRef.current?.scrollIntoView?.({ block: "nearest", behavior: still ? "auto" : "smooth" });
  };

  if (portfoliosQuery.error) return <BoardError error={portfoliosQuery.error} />;

  return (
    <div className="accounts-list" data-testid="accounts-list">
      {/* While the Portfolios load the chart's frame holds the page's top, saying so. */}
      {(portfoliosQuery.isLoading || portfolios.length > 0) && (
        <div ref={chartRef} className="accounts-chart-anchor">
          <ValuationChart
            label={chartLabel}
            points={selectedSeries(valuationHistory, selection)}
            range={range}
            onRange={setRange}
            loading={portfoliosQuery.isLoading || valuationHistoryQuery.isLoading}
          />
        </div>
      )}
      {portfolios.length > 0 && (
        <>
          {valuationHistoryQuery.error && <BoardError error={valuationHistoryQuery.error} />}
          <SelectorTiles tiles={tiles} selection={selection} onSelect={setSelection} />
          {valuesQuery.error && <BoardError error={valuesQuery.error} />}
          <PortfolioTable
            groups={groups}
            valuesLoaded={valuesQuery.data !== undefined}
            valuesFailed={valuesQuery.isError}
            brokers={brokers}
            history={valuationHistory}
            selection={selection}
            onSelect={selectRow}
            onChanged={refresh}
            onRebuilt={() => qc.invalidateQueries({ queryKey: ["valuation-history"] })}
          />
        </>
      )}
      {!portfoliosQuery.isLoading && portfolios.length === 0 && <p className="dim">No Portfolios yet.</p>}
      <NewPortfolioForm onCreated={refresh} />
    </div>
  );
}

/** Makes a new manual Portfolio of the Account Type chosen, `taxable` unless another is (#54). */
function NewPortfolioForm({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [accountType, setAccountType] = useState<AccountType>(DEFAULT_ACCOUNT_TYPE);
  const create = useMutation({
    mutationFn: () => apiPost<Portfolio>("/api/portfolios", { name: name.trim(), accountType }),
    onSuccess: () => {
      setName("");
      setAccountType(DEFAULT_ACCOUNT_TYPE);
      onCreated();
    },
  });
  return (
    <form
      className="flex gap-1 items-center flex-wrap"
      data-testid="new-portfolio"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) create.mutate();
      }}
    >
      <span className="dim">New Portfolio</span>
      <input aria-label="New Portfolio's name" placeholder="Name" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
      <AccountTypeSelect label="New Portfolio's Account Type" value={accountType} onChange={setAccountType} />
      <button className="term-btn" type="submit" disabled={!name.trim() || create.isPending}>
        ADD
      </button>
      {create.error && <BoardError error={create.error} />}
    </form>
  );
}
