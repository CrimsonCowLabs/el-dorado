"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet } from "../../lib/api";
import { tableGroups, type AccountsBalance } from "../../lib/accountBalances";
import type { BrokerSummary, Portfolio } from "../../lib/linkedPortfolio";
import { selectedChange, selectedMarks, selectedSeries, type ChartSelection, type ValuationHistory, type ValuationRange } from "../../lib/valuationHistory";
import BoardError from "./BoardError";
import HoldingsTable from "./HoldingsTable";
import LinkAccountPanel from "./LinkAccountPanel";
import NewPortfolioPanel from "./NewPortfolioPanel";
import { usePanelSwitch } from "./panelSwitch";
import PortfolioTable from "./PortfolioTable";
import PositionsImportPanel from "./PositionsImportPanel";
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
 *
 * Editing is in steel panels (#98), one open at a time (usePanelSwitch): a Portfolio's Edit panel
 * under its row, and New Portfolio's under the table, opened by its button. With no Portfolios,
 * there is no chart, tiles or table: one line explains Portfolios, and New Portfolio's panel is
 * open.
 *
 * Beside New Portfolio, Import positions CSV (#103) opens its panel under the table: a broker's
 * positions file makes each of its accounts' manual Portfolios match it (ADR-0024). The chart marks
 * the day a Portfolio's first import landed, where its series starts.
 *
 * Between them, Link account (#227) opens the Portfolio widget's own Link form in its panel under
 * the table, the empty page's too: the account it links is a new Linked Portfolio, listed with
 * the rest at once.
 *
 * Under the Portfolio table, Holdings (#104): every Position across the Portfolios the chosen tile
 * shows (every one on Balance, and while a Portfolio is charted), merged and priced by the server
 * as the values are and refreshed with them, so its total is the tile's value.
 *
 * The balance, the groups, their totals, their Portfolios and their Holdings are all the server's,
 * from one priced snapshot (GET /api/portfolios/values, #112): this page groups and adds up
 * nothing itself. Until the snapshot first comes, Balance is the one tile and the table lists
 * every Portfolio under no group.
 */
export default function AccountsList() {
  const qc = useQueryClient();
  const chartRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<ValuationRange>("1Y");
  const [selection, setSelection] = useState<ChartSelection>({ kind: "total" });
  const panels = usePanelSwitch();
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const linkButtonRef = useRef<HTMLButtonElement>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const { report } = panels;
  const reportNew = useCallback((edits: boolean) => report("new", edits), [report]);
  const valuationHistoryQuery = useQuery({
    queryKey: ["valuation-history", range],
    queryFn: () => apiGet<ValuationHistory>(`/api/portfolios/valuations?range=${range}`),
  });
  const portfoliosQuery = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const valuesQuery = useQuery({
    queryKey: ["portfolio-values"],
    queryFn: () => apiGet<AccountsBalance>("/api/portfolios/values"),
    refetchInterval: VALUES_REFRESH_MS,
  });
  const balance = valuesQuery.data;
  // Each series ends at today's live value (#110), which the server reads at the Linked Portfolios'
  // last sync: asked for again each time the values load (they sync them), however they were asked
  // for (a refresh, an edit, the AI), the chart's last point stays the tiles'.
  const valuesUpdatedAt = valuesQuery.dataUpdatedAt;
  useEffect(() => {
    if (valuesUpdatedAt > 0) qc.invalidateQueries({ queryKey: ["valuation-history"] });
  }, [qc, valuesUpdatedAt]);
  const { data: brokers = [] } = useQuery({ queryKey: ["brokers"], queryFn: () => apiGet<BrokerSummary[]>("/api/brokers") });
  const portfolios = portfoliosQuery.data ?? [];
  const groups = tableGroups(portfolios, balance);
  // The stored closes, ending at today's live values as the server read them, the tiles' (#56, #110).
  const { data: valuationHistory } = valuationHistoryQuery;
  const chosenGroup = selection.kind === "group" ? balance?.groups.find((g) => g.id === selection.id) : undefined;
  const chartLabel =
    selection.kind === "total"
      ? "Balance"
      : selection.kind === "group"
        ? (chosenGroup?.label ?? "")
        : (portfolios.find((p) => p.id === selection.id)?.name ?? "");
  // Balance, then the server's groups once they come, each tile's value the server's total.
  const tiles: SelectorTile[] = [
    { id: "total", selection: { kind: "total" }, label: "Balance", value: balance ? balance.total : null, empty: portfolios.length === 0 },
    ...(balance?.groups ?? []).map((g) => ({
      id: g.id,
      selection: { kind: "group", id: g.id } as const,
      label: g.label,
      value: g.total,
      empty: g.portfolioIds.length === 0,
    })),
  ];
  // The chosen tile's Holdings, from the same snapshot as its value; Balance's while a Portfolio is charted.
  const shownHoldings = selection.kind === "group" ? chosenGroup?.holdings : balance?.holdings;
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
  const empty = !portfoliosQuery.isLoading && portfolios.length === 0;

  return (
    <div className="accounts-list" data-testid="accounts-list">
      {/* While the Portfolios load the chart's frame holds the page's top, saying so. */}
      {(portfoliosQuery.isLoading || portfolios.length > 0) && (
        <div ref={chartRef} className="accounts-chart-anchor">
          <ValuationChart
            label={chartLabel}
            points={selectedSeries(valuationHistory, selection)}
            change={selectedChange(valuationHistory, selection)}
            range={range}
            onRange={setRange}
            loading={portfoliosQuery.isLoading || valuationHistoryQuery.isLoading}
            marks={selectedMarks(valuationHistory, selection, (id) => balance?.groups.find((g) => g.portfolioIds.includes(id))?.id)}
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
            valuesFailed={valuesQuery.isError}
            brokers={brokers}
            history={valuationHistory}
            selection={selection}
            onSelect={selectRow}
            panels={panels}
            onChanged={refresh}
            onRebuilt={() => qc.invalidateQueries({ queryKey: ["valuation-history"] })}
          />
          <HoldingsTable
            holdings={shownHoldings}
            label={selection.kind === "group" ? chartLabel : "Balance"}
            loading={valuesQuery.isLoading}
            error={valuesQuery.error}
          />
        </>
      )}
      {empty && (
        <p className="accounts-empty" data-testid="accounts-empty">
          A Portfolio holds an account&apos;s Positions, Transactions and cash. Make your first one below.
        </p>
      )}
      {!portfoliosQuery.isLoading && (
        <div className="accounts-new">
          {!empty && (
            <button
              ref={newButtonRef}
              type="button"
              className="so-btn accounts-new-btn"
              aria-expanded={panels.open === "new"}
              onClick={() => panels.go(panels.open === "new" ? null : "new")}
            >
              New Portfolio
            </button>
          )}
          <button
            ref={linkButtonRef}
            type="button"
            className="so-btn accounts-new-btn"
            aria-expanded={panels.open === "link"}
            onClick={() => panels.go(panels.open === "link" ? null : "link")}
          >
            {APP_LABELS.ACCOUNTS_LINK_ACCOUNT}
          </button>
          <button
            ref={importButtonRef}
            type="button"
            className="so-btn accounts-new-btn"
            aria-expanded={panels.open === "import"}
            onClick={() => panels.go(panels.open === "import" ? null : "import")}
          >
            {APP_LABELS.IMPORT_POSITIONS_CSV}
          </button>
        </div>
      )}
      {panels.open === "link" && (
        <LinkAccountPanel
          autoFocus
          onClose={() => {
            if (panels.go(null)) linkButtonRef.current?.focus();
          }}
          onLinked={() => {
            qc.invalidateQueries({ queryKey: ["broker-accounts"] });
            refresh();
          }}
        />
      )}
      {panels.open === "import" && (
        <PositionsImportPanel
          onClose={() => {
            if (panels.go(null)) importButtonRef.current?.focus();
          }}
          onChanged={refresh}
        />
      )}
      {((empty && panels.open === null) || panels.open === "new") && (
        <NewPortfolioPanel
          autoFocus={!empty}
          onClose={
            empty
              ? undefined
              : () => {
                  if (panels.go(null)) newButtonRef.current?.focus();
                }
          }
          onUnsaved={reportNew}
          onCreated={() => {
            // The empty page's panel stays open, saying what it added, once the page has a Portfolio.
            panels.keep("new");
            refresh();
          }}
        />
      )}
    </div>
  );
}
