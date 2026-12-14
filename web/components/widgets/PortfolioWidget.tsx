"use client";

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, apiPost, apiDelete, fmt, pctClass } from "../../lib/api";
import { useQuotes } from "../../lib/useQuotes";
import { validateCreditSpreadForm, type CreditSpreadFormInput } from "../../lib/creditSpread";
import { computeCreditSpreadPnl } from "../../lib/creditSpreadPnl";
import { recommendationClass, recommendationLabel } from "../../lib/creditSpreadRecommendation";
import { useTerminal } from "../../store/terminal";
import BrokerPluginLink from "./BrokerPluginLink";
import {
  showsBrokerUnavailable,
  describeLink,
  unlinkConfirmation,
  type BrokerSummary,
  type LinkedBalances,
  type Portfolio,
} from "../../lib/linkedPortfolio";
import LinkAccountForm from "./LinkAccountForm";
import TransactionsTable, { type Tx } from "./TransactionsTable";

// How often a Linked Portfolio's Transactions and Positions are fetched again, so fills the
// server imports from its Broker (live, or by polling; eodgooch/OpenTerminal#197) appear without a reload. The same
// interval as this widget's other live data.
const LINKED_REFRESH_MS = 30_000;

// A Portfolio's `link` (ADR-0011, eodgooch/OpenTerminal#196) is set when it is a Linked Portfolio: its Positions and
// balances come from its Broker, and its Transactions can't be added, edited or deleted here.
// A single-leg holding (issue eodgooch/OpenTerminal#52 keeps these keyed by symbol, or by
// symbol/option_type/strike/expiration for an OPTION).
type SingleLegPosition = {
  symbol: string;
  instrumentType: "EQUITY" | "OPTION";
  optionType: "CALL" | "PUT" | null;
  strike: number | null;
  expiration: string | null;
  quantity: number;
  avgCost: number;
  realizedPnl: number;
  multiplier: number;
  /** A Linked Portfolio's Broker-reported mark (eodgooch/OpenTerminal#206), when its Broker reports one. */
  markPrice?: number;
};
// A Credit Spread's two Legs folded into one entry (issue eodgooch/OpenTerminal#52, ADR-0004).
// Deliberately has no `avgCost` — see issue eodgooch/OpenTerminal#54 Part B: the totals reducer
// below must not assume every position has one.
type CreditSpreadPosition = {
  symbol: string;
  instrumentType: "CREDIT_SPREAD";
  optionType: "CALL" | "PUT" | null;
  expiration: string | null;
  shortStrike: number;
  longStrike: number;
  quantity: number;
  shortQuantity: number;
  longQuantity: number;
  netCredit: number;
  maxRisk: number;
  realizedPnl: number;
  multiplier: number;
};
type Position = SingleLegPosition | CreditSpreadPosition;
// Mirrors the shape of GET /api/options/:symbol (see OptionsWidget.tsx) — only
// the fields a position's mark-to-market lookup needs.
type OptionChain = { calls: Array<{ strike: number | null; lastPrice: number | null }>; puts: Array<{ strike: number | null; lastPrice: number | null }> };
// Mirrors the success shape of GET /:id/positions/evaluate-credit-spread
// (issue eodgooch/OpenTerminal#92, server/src/creditSpreadManagement.ts's
// EvaluateCreditSpreadPositionResult's `ok: true` branch). On failure the
// server returns a 4xx/502 with `{ error }`, which apiGet surfaces as a
// thrown Error instead — see the per-row isError handling below.
type EvaluateCreditSpreadResult = {
  ok: true;
  recommendation: "CLOSE" | "ROLL" | "LET_EXPIRE" | "HOLD";
  currentCostToClose: number;
  unrealizedPnl: number;
  pctMaxProfitCaptured: number;
  shortLegDelta: number;
  shortLegInTheMoney: boolean;
  daysToExpiration: number;
};

/**
 * An open Credit Spread's recommendation cell. It keys off `data` rather than `isLoading`: in
 * TanStack Query v5 a query can be pending without fetching (paused while the browser is offline
 * or just woke from sleep), so neither `isLoading` nor `isError` is set and there is still no data.
 */
export function SpreadEvaluationCell({
  evaluation,
}: {
  evaluation: { data?: EvaluateCreditSpreadResult; isError: boolean; error: unknown } | undefined;
}) {
  if (evaluation?.isError) {
    return (
      <span className="down" title={(evaluation.error as Error | null)?.message}>
        Couldn&apos;t evaluate
      </span>
    );
  }
  const data = evaluation?.data;
  if (!data) return <span className="dim">Evaluating…</span>;
  return (
    <span className={recommendationClass(data.recommendation)}>
      {recommendationLabel(data.recommendation)}
      <span className="dim">
        {" "}
        ({fmt(data.pctMaxProfitCaptured * 100, 0)}% captured, {data.daysToExpiration}d)
      </span>
    </span>
  );
}

const emptyForm = {
  symbol: "",
  side: "BUY",
  quantity: "",
  price: "",
  instrumentType: "EQUITY",
  optionType: "CALL",
  strike: "",
  expiration: "",
};

const emptySpreadForm: CreditSpreadFormInput = {
  symbol: "",
  optionType: "CALL",
  expiration: "",
  quantity: "",
  shortStrike: "",
  shortPrice: "",
  longStrike: "",
  longPrice: "",
};

export default function PortfolioWidget() {
  const qc = useQueryClient();
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const [portfolioId, setPortfolioId] = useState<number | null>(null);
  const [showTx, setShowTx] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [entryMode, setEntryMode] = useState<"SINGLE" | "SPREAD">("SINGLE");
  const [spreadForm, setSpreadForm] = useState<CreditSpreadFormInput>(emptySpreadForm);
  const [spreadError, setSpreadError] = useState<string | null>(null);

  // Clears a stale inline validation error as soon as the user edits any
  // field, rather than leaving it displayed (misleadingly) until the next
  // submit attempt.
  function updateSpreadField<K extends keyof CreditSpreadFormInput>(key: K, value: CreditSpreadFormInput[K]) {
    setSpreadForm((f) => ({ ...f, [key]: value }));
    setSpreadError(null);
  }

  const { data: portfolios = [] } = useQuery({
    queryKey: ["portfolios"],
    queryFn: () => apiGet<Portfolio[]>("/api/portfolios"),
  });
  const pid = portfolioId ?? portfolios[0]?.id;
  const portfolio = portfolios.find((p) => p.id === pid);
  const link = portfolio?.link ?? null;

  const { data: brokers = [] } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<BrokerSummary[]>("/api/brokers"),
    enabled: !!link,
  });
  const { data: balances } = useQuery({
    queryKey: ["balances", pid],
    queryFn: () => apiGet<LinkedBalances>(`/api/portfolios/${pid}/balances`),
    enabled: !!pid && !!link,
    refetchInterval: 30_000,
  });

  const { data: positions = [] } = useQuery({
    queryKey: ["positions", pid],
    queryFn: () => apiGet<Position[]>(`/api/portfolios/${pid}/positions`),
    enabled: !!pid,
    refetchInterval: link ? LINKED_REFRESH_MS : false,
  });

  const { data: txs = [] } = useQuery({
    queryKey: ["transactions", pid],
    queryFn: () => apiGet<Tx[]>(`/api/portfolios/${pid}/transactions`),
    enabled: !!pid && showTx,
    refetchInterval: link ? LINKED_REFRESH_MS : false,
  });

  // "Import older history" (eodgooch/OpenTerminal#197): a Linked Portfolio's Broker fills from the year before its history starts.
  const importOlder = useMutation({
    mutationFn: () => apiPost<{ imported: number; fillsFrom: string }>(`/api/portfolios/${pid}/fills/import-older`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portfolios"] });
      qc.invalidateQueries({ queryKey: ["transactions", pid] });
    },
  });

  // Unlinking (eodgooch/OpenTerminal#198): the Portfolio becomes a manual one that keeps its Transactions.
  const unlink = useMutation({
    mutationFn: () => apiDelete(`/api/portfolios/${pid}/link`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portfolios"] });
      qc.invalidateQueries({ queryKey: ["positions", pid] });
      qc.invalidateQueries({ queryKey: ["transactions", pid] });
      qc.invalidateQueries({ queryKey: ["balances", pid] });
      qc.invalidateQueries({ queryKey: ["broker-accounts"] });
    },
  });
  // While its Broker is unavailable (eodgooch/OpenTerminal#198), a Linked Portfolio is frozen at its last sync.
  const frozen = link !== null && showsBrokerUnavailable(link, balances);

  const symbols = [...new Set(positions.filter((p) => p.instrumentType === "EQUITY").map((p) => p.symbol))];
  const { bySymbol: quotesBySymbol } = useQuotes(symbols, { intervalMs: 30_000 });

  // Options are priced off their own contract (strike/expiration/type), not the
  // underlying's equity quote — one option-chain fetch per unique (symbol,
  // expiration) pair covers every position sharing that pair regardless of
  // strike. A CREDIT_SPREAD entry needs the same chain (it already covers
  // both its legs' strikes in one fetch), so it shares this key set — no
  // second fetch needed per issue eodgooch/OpenTerminal#54's "what to build" note.
  const optionChainKeys = [
    ...new Set(
      positions
        .filter((p) => p.instrumentType === "OPTION" || p.instrumentType === "CREDIT_SPREAD")
        .map((p) => `${p.symbol}|${p.expiration}`)
    ),
  ];
  const optionChainResults = useQueries({
    queries: optionChainKeys.map((key) => {
      const [symbol, expiration] = key.split("|");
      return {
        queryKey: ["pf-option-chain", symbol, expiration],
        queryFn: () => apiGet<OptionChain>(`/api/options/${encodeURIComponent(symbol)}?expiry=${encodeURIComponent(expiration)}`),
        refetchInterval: 30_000,
      };
    }),
  });

  function chainFor(symbol: string, expiration: string | null): OptionChain | undefined {
    const idx = optionChainKeys.indexOf(`${symbol}|${expiration}`);
    return optionChainResults[idx]?.data;
  }

  // Issue eodgooch/OpenTerminal#93: one evaluate-credit-spread call per open (quantity > 0)
  // CREDIT_SPREAD position with a known expiration, mirroring the chainFor/
  // useQueries pattern above exactly (one query per position rather than a
  // single batched call — eodgooch/OpenTerminal#92's endpoint only takes one spread at a time).
  // refetchInterval matches this file's other live-data queries (quotes,
  // option chains) — there's no manual refresh control in this widget, so
  // "refreshed on demand" is satisfied the same way those already are.
  const openCreditSpreads = positions.filter(
    (p): p is CreditSpreadPosition => p.instrumentType === "CREDIT_SPREAD" && p.quantity > 0 && p.expiration !== null
  );
  const evaluationResults = useQueries({
    queries: openCreditSpreads.map((p) => ({
      queryKey: ["evaluate-credit-spread", pid, p.symbol, p.expiration, p.shortStrike, p.longStrike],
      queryFn: () =>
        apiGet<EvaluateCreditSpreadResult>(
          `/api/portfolios/${pid}/positions/evaluate-credit-spread?symbol=${encodeURIComponent(p.symbol)}&expiration=${encodeURIComponent(p.expiration as string)}&shortStrike=${p.shortStrike}&longStrike=${p.longStrike}`
        ),
      enabled: !!pid,
      refetchInterval: 30_000,
    })),
  });

  function evaluationFor(symbol: string, expiration: string | null, shortStrike: number, longStrike: number) {
    const idx = openCreditSpreads.findIndex(
      (p) => p.symbol === symbol && p.expiration === expiration && p.shortStrike === shortStrike && p.longStrike === longStrike
    );
    return evaluationResults[idx];
  }

  function priceAtStrike(chain: OptionChain | undefined, optionType: "CALL" | "PUT" | null, strike: number): number | null {
    if (!chain) return null;
    const rows = optionType === "PUT" ? chain.puts : chain.calls;
    return rows.find((r) => r.strike === strike)?.lastPrice ?? null;
  }

  // A live quote or chain price first, then the Broker's own mark for a Linked Portfolio (eodgooch/OpenTerminal#206).
  function lastPriceFor(p: SingleLegPosition): number | null {
    const mark = p.markPrice ?? null;
    if (p.instrumentType !== "OPTION") {
      return quotesBySymbol.get(p.symbol)?.price ?? mark;
    }
    if (p.strike === null) return mark;
    return priceAtStrike(chainFor(p.symbol, p.expiration), p.optionType, p.strike) ?? mark;
  }

  // Shared by the per-row display (issue eodgooch/OpenTerminal#54 Part A) and the totals reducer
  // (Part B) so both compute a spread's live P&L the same way — the kind of
  // duplication the eodgooch/OpenTerminal#52 server-side code review flagged, avoided here by
  // pulling the math into computeCreditSpreadPnl (web/lib/creditSpreadPnl.ts)
  // and only looking up the two legs' chain prices in each caller.
  function creditSpreadPnlFor(p: CreditSpreadPosition) {
    const chain = chainFor(p.symbol, p.expiration);
    return computeCreditSpreadPnl({
      quantity: p.quantity,
      netCredit: p.netCredit,
      multiplier: p.multiplier,
      shortLastPrice: priceAtStrike(chain, p.optionType, p.shortStrike),
      longLastPrice: priceAtStrike(chain, p.optionType, p.longStrike),
    });
  }

  const addTx = useMutation({
    mutationFn: () => {
      const base = {
        symbol: form.symbol,
        side: form.side,
        quantity: Number(form.quantity),
        price: Number(form.price),
        executed_at: new Date().toISOString(),
        instrument_type: form.instrumentType,
      };
      const payload =
        form.instrumentType === "OPTION"
          ? {
              ...base,
              option_type: form.optionType,
              strike: Number(form.strike),
              expiration: form.expiration,
            }
          : base;
      return apiPost(`/api/portfolios/${pid}/transactions`, payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["positions", pid] });
      qc.invalidateQueries({ queryKey: ["transactions", pid] });
      setForm(emptyForm);
    },
  });

  // Submits both Legs of a Credit Spread as one linked write via POST
  // /:id/credit-spreads (issue eodgooch/OpenTerminal#51/ADR-0004). Always builds short=SELL/
  // long=BUY sharing one symbol/option_type/expiration, so the server's
  // "opposite sides" and "same underlying" invariants can't be violated from
  // this form; validateCreditSpreadForm mirrors the two invariants that can
  // (different strikes, net credit) for inline validation before submit.
  const addSpread = useMutation({
    mutationFn: () => {
      const payload = {
        symbol: spreadForm.symbol.toUpperCase(),
        option_type: spreadForm.optionType,
        expiration: spreadForm.expiration,
        quantity: Number(spreadForm.quantity),
        executed_at: new Date().toISOString(),
        short_strike: Number(spreadForm.shortStrike),
        short_price: Number(spreadForm.shortPrice),
        long_strike: Number(spreadForm.longStrike),
        long_price: Number(spreadForm.longPrice),
      };
      return apiPost(`/api/portfolios/${pid}/credit-spreads`, payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["positions", pid] });
      qc.invalidateQueries({ queryKey: ["transactions", pid] });
      setSpreadForm(emptySpreadForm);
      setSpreadError(null);
    },
  });

  const totals = positions.reduce(
    (acc, p) => {
      // issue eodgooch/OpenTerminal#54 Part B: CREDIT_SPREAD has no avgCost (see the eodgooch/OpenTerminal#52
      // aggregation shape) — the single-leg math below would divide/compare
      // against `undefined` and produce NaN, so it's branched out here and
      // computed via the same computeCreditSpreadPnl used for the per-row
      // display, instead of assuming avgCost unconditionally.
      if (p.instrumentType === "CREDIT_SPREAD") {
        const pnl = creditSpreadPnlFor(p);
        // Falls back to costBasis (always known) while the chain hasn't
        // loaded yet, mirroring the `last ?? avgCost` fallback below — both
        // keep a position's contribution to unrealized P&L at exactly 0
        // until live prices are available, rather than NaN.
        acc.marketValue += pnl.marketValue ?? pnl.costBasis;
        acc.cost += pnl.costBasis;
        acc.realized += p.realizedPnl;
        return acc;
      }
      const last = lastPriceFor(p);
      const mv = (last ?? p.avgCost) * p.quantity * p.multiplier;
      acc.marketValue += mv;
      acc.cost += p.avgCost * p.quantity * p.multiplier;
      acc.realized += p.realizedPnl;
      return acc;
    },
    { marketValue: 0, cost: 0, realized: 0 }
  );
  const unrealized = totals.marketValue - totals.cost;

  return (
    <div>
      <div className="flex gap-2 p-1 items-center flex-wrap">
        <select value={pid ?? ""} onChange={(e) => setPortfolioId(Number(e.target.value))}>
          {portfolios.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <button className={`term-btn ${showTx ? "active" : ""}`} onClick={() => setShowTx(!showTx)}>
          TRANSACTIONS
        </button>
        <button className={`term-btn ${showLink ? "active" : ""}`} onClick={() => setShowLink(!showLink)}>
          LINK ACCOUNT
        </button>
        <span className="ml-auto">
          MV <span className="amber">{fmt(totals.marketValue)}</span>{" "}
          <span className="dim">Unrl</span> <span className={pctClass(unrealized)}>{fmt(unrealized)}</span>{" "}
          <span className="dim">Rlzd</span> <span className={pctClass(totals.realized)}>{fmt(totals.realized)}</span>
        </span>
      </div>

      {showLink && (
        <LinkAccountForm
          onLinked={(portfolio) => {
            qc.invalidateQueries({ queryKey: ["portfolios"] });
            qc.invalidateQueries({ queryKey: ["broker-accounts"] });
            setPortfolioId(portfolio.id);
            setShowLink(false);
          }}
        />
      )}

      {link ? (
        // A Linked Portfolio (ADR-0011, eodgooch/OpenTerminal#196): no entry forms, since its Broker is the truth.
        <div className="flex gap-2 p-1 items-center flex-wrap border-b border-[var(--border)]" data-testid="linked-portfolio">
          <span className="amber">LINKED</span>
          <span>{describeLink(link, brokers)}</span>
          <span className="dim">Cash</span> <span>{fmt(balances?.cash)}</span>
          <span className="dim">BP</span> <span>{fmt(balances?.buyingPower)}</span>
          <span className="dim">Net Liq</span> <span>{fmt(balances?.netLiquidation)}</span>
          {link.fillsFrom && <span className="dim">History from {new Date(link.fillsFrom).toLocaleDateString()}</span>}
          <button className="term-btn" disabled={importOlder.isPending || frozen} onClick={() => importOlder.mutate()}>
            IMPORT OLDER HISTORY
          </button>
          {importOlder.error && <span className="down">{(importOlder.error as Error).message}</span>}
          {importOlder.data && <span className="dim">{importOlder.data.imported} imported</span>}
          <button
            className="term-btn"
            disabled={unlink.isPending}
            onClick={() => {
              if (window.confirm(unlinkConfirmation(portfolio?.name ?? "this Portfolio"))) unlink.mutate();
            }}
          >
            UNLINK
          </button>
          {unlink.error && <span className="down">{(unlink.error as Error).message}</span>}
          <span className="dim ml-auto">Positions and balances come from the Broker; its fills are imported as Transactions, which can&apos;t be edited here.</span>
          {frozen && (
            // eodgooch/OpenTerminal#198: its Plugin is off or it can't be reached. Nothing is lost, and syncing resumes once it's back.
            <div className="w-full down" data-testid="broker-unavailable">
              BROKER UNAVAILABLE{" "}
              <span className="dim">
                Frozen at the last sync
                {balances?.syncedAt ? ` (${new Date(balances.syncedAt).toLocaleString()})` : ""}. No orders can be placed
                until it&apos;s back{link.brokerAvailable ? "" : ": its Plugin is switched off on the Plugins page"}.
              </span>{" "}
              <BrokerPluginLink pluginId={link.brokerId} />
            </div>
          )}
        </div>
      ) : (
      <>
      <div className="flex gap-2 p-1 items-center">
        <button
          className={`term-btn ${entryMode === "SINGLE" ? "active" : ""}`}
          onClick={() => setEntryMode("SINGLE")}
        >
          SINGLE LEG
        </button>
        <button
          className={`term-btn ${entryMode === "SPREAD" ? "active" : ""}`}
          onClick={() => setEntryMode("SPREAD")}
        >
          CREDIT SPREAD
        </button>
      </div>

      {entryMode === "SINGLE" ? (
        <form
          className="flex gap-1 p-1 border-b border-[var(--border)]"
          onSubmit={(e) => {
            e.preventDefault();
            const ok =
              form.symbol && form.quantity && form.price &&
              (form.instrumentType !== "OPTION" || (form.optionType && form.strike && form.expiration));
            if (ok) addTx.mutate();
          }}
        >
          <input className="w-20" placeholder="Ticker" value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value.toUpperCase() })} />
          <select value={form.side} onChange={(e) => setForm({ ...form, side: e.target.value })}>
            <option>BUY</option><option>SELL</option>
          </select>
          <select value={form.instrumentType} onChange={(e) => setForm({ ...form, instrumentType: e.target.value })}>
            <option>EQUITY</option><option>OPTION</option>
          </select>
          <input className="w-20" placeholder="Qty" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
          <input className="w-24" placeholder="Price" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          {form.instrumentType === "OPTION" && (
            <>
              <select value={form.optionType} onChange={(e) => setForm({ ...form, optionType: e.target.value })}>
                <option>CALL</option><option>PUT</option>
              </select>
              <input className="w-20" placeholder="Strike" value={form.strike} onChange={(e) => setForm({ ...form, strike: e.target.value })} />
              <input className="w-32" type="date" value={form.expiration} onChange={(e) => setForm({ ...form, expiration: e.target.value })} />
            </>
          )}
          <button className="term-btn" type="submit">ADD</button>
          {addTx.error && <span className="down">{(addTx.error as Error).message}</span>}
        </form>
      ) : (
        <form
          className="flex gap-1 p-1 border-b border-[var(--border)] flex-wrap items-center"
          onSubmit={(e) => {
            e.preventDefault();
            const err = validateCreditSpreadForm(spreadForm);
            setSpreadError(err);
            if (!err) addSpread.mutate();
          }}
        >
          <input className="w-20" placeholder="Ticker" value={spreadForm.symbol} onChange={(e) => updateSpreadField("symbol", e.target.value.toUpperCase())} />
          <select value={spreadForm.optionType} onChange={(e) => updateSpreadField("optionType", e.target.value as "CALL" | "PUT")}>
            <option>CALL</option><option>PUT</option>
          </select>
          <input className="w-32" type="date" value={spreadForm.expiration} onChange={(e) => updateSpreadField("expiration", e.target.value)} />
          <input className="w-16" placeholder="Qty" value={spreadForm.quantity} onChange={(e) => updateSpreadField("quantity", e.target.value)} />
          <span className="dim">Short</span>
          <input className="w-20" placeholder="Strike" value={spreadForm.shortStrike} onChange={(e) => updateSpreadField("shortStrike", e.target.value)} />
          <input className="w-20" placeholder="Price" value={spreadForm.shortPrice} onChange={(e) => updateSpreadField("shortPrice", e.target.value)} />
          <span className="dim">Long</span>
          <input className="w-20" placeholder="Strike" value={spreadForm.longStrike} onChange={(e) => updateSpreadField("longStrike", e.target.value)} />
          <input className="w-20" placeholder="Price" value={spreadForm.longPrice} onChange={(e) => updateSpreadField("longPrice", e.target.value)} />
          <button className="term-btn" type="submit">ADD SPREAD</button>
          {(spreadError || addSpread.error) && (
            <span className="down">{spreadError ?? (addSpread.error as Error).message}</span>
          )}
        </form>
      )}
      </>
      )}

      {!showTx ? (
        <table className="data-table">
          <thead>
            <tr><th>Sym</th><th>Type</th><th>Qty</th><th>Avg Cost</th><th>Last</th><th>Mkt Val</th><th>Unrl PnL</th><th>Rlzd PnL</th><th>Action</th></tr>
          </thead>
          <tbody>
            {positions.map((p) => {
              // Issue eodgooch/OpenTerminal#54 Part A: a CREDIT_SPREAD position (both Legs already
              // folded server-side per eodgooch/OpenTerminal#52) renders as one row instead of two
              // unrelated OPTION rows. Reuses this same table/columns rather
              // than a parallel one — "Avg Cost" and "Last" don't apply to a
              // two-leg spread, so this row repurposes them to show net
              // credit and max risk, which this ticket's acceptance criteria
              // require surfacing per-row.
              if (p.instrumentType === "CREDIT_SPREAD") {
                const pnl = creditSpreadPnlFor(p);
                const sideLabel = p.optionType === "PUT" ? "Put" : "Call";
                const typeLabel = `$${p.shortStrike}/${p.longStrike} ${sideLabel} Credit Spread exp ${p.expiration}`;
                // Issue eodgooch/OpenTerminal#93: only open (quantity > 0) spreads with a known
                // expiration are evaluated at all (see openCreditSpreads
                // above). A closed spread can still appear here (the server
                // keeps a fully-closed, quantity-0 spread row around so its
                // realized P&L isn't hidden — see computePositions' filter
                // in routes/portfolio.ts) with no matching evaluation query;
                // isOpenSpread below renders those the same inapplicable
                // "N/A" placeholder as a single-leg row, not a perpetual
                // "Evaluating…".
                const isOpenSpread = p.quantity > 0 && p.expiration !== null;
                const evaluation = isOpenSpread ? evaluationFor(p.symbol, p.expiration, p.shortStrike, p.longStrike) : undefined;
                return (
                  <tr
                    key={`${p.symbol}-CREDIT_SPREAD-${p.optionType ?? ""}-${p.shortStrike}-${p.longStrike}-${p.expiration ?? ""}`}
                    onClick={() => setActiveSymbol(p.symbol)}
                  >
                    <td className="font-bold">{p.symbol}</td>
                    <td className="dim">{typeLabel}</td>
                    <td>{fmt(p.quantity, 4)}</td>
                    <td>Net {fmt(p.netCredit)}</td>
                    <td>Risk {fmt(p.maxRisk)}</td>
                    <td>{fmt(pnl.marketValue)}</td>
                    <td className={pctClass(pnl.unrealizedPnl)}>{fmt(pnl.unrealizedPnl)}</td>
                    <td className={pctClass(p.realizedPnl)}>{fmt(p.realizedPnl)}</td>
                    <td>
                      {!isOpenSpread ? <span className="dim">—</span> : <SpreadEvaluationCell evaluation={evaluation} />}
                    </td>
                  </tr>
                );
              }
              const last = lastPriceFor(p);
              const mv = last !== null ? last * p.quantity * p.multiplier : null;
              const upnl = last !== null ? (last - p.avgCost) * p.quantity * p.multiplier : null;
              const typeLabel =
                p.instrumentType === "OPTION"
                  ? `${p.optionType} $${p.strike} ${p.expiration}`
                  : "EQUITY";
              return (
                <tr
                  key={`${p.symbol}-${p.instrumentType}-${p.optionType ?? ""}-${p.strike ?? ""}-${p.expiration ?? ""}`}
                  onClick={() => setActiveSymbol(p.symbol)}
                >
                  <td className="font-bold">{p.symbol}</td>
                  <td className="dim">{typeLabel}</td>
                  <td>{fmt(p.quantity, 4)}</td>
                  <td>{fmt(p.avgCost)}</td>
                  <td>{fmt(last)}</td>
                  <td>{fmt(mv)}</td>
                  <td className={pctClass(upnl)}>{fmt(upnl)}</td>
                  <td className={pctClass(p.realizedPnl)}>{fmt(p.realizedPnl)}</td>
                  <td className="dim">—</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <TransactionsTable
          txs={txs}
          // A Linked Portfolio's Transactions can't be deleted by hand (eodgooch/OpenTerminal#196).
          onDelete={
            link
              ? undefined
              : async (t) => {
                  await apiDelete(`/api/portfolios/${pid}/transactions/${t.id}`);
                  qc.invalidateQueries({ queryKey: ["positions", pid] });
                  qc.invalidateQueries({ queryKey: ["transactions", pid] });
                }
          }
        />
      )}
    </div>
  );
}
