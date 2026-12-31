"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createChart, LineSeries, type UTCTimestamp } from "lightweight-charts";
import {
  DEFAULT_ENTRY,
  DEFAULT_EXIT,
  formatMoney,
  formatPercent,
  ruleDraftProblem,
  runBacktest,
  yearsBefore,
  type BacktestInput,
  type BacktestResult,
  type BacktestSide,
} from "../../lib/backtest";
import { useBacktestChart } from "../../lib/backtestChart";
import { CANVAS } from "../../lib/chartCanvas";
import { LINE_COLOR } from "../../lib/chartTypes";
import { fetchIndicators } from "../../lib/indicatorsApi";
import { conditionsParamsProblem, describeCondition, formatAlertPrice, indicatorLineOptions, type IndicatorLineOption } from "../../lib/priceAlerts";
import { formatBarDate } from "../../lib/screener";
import { useWidgetSymbol, type WidgetInstance } from "../../store/terminal";
import ConditionListFields, { useConditionRows, type ConditionRows } from "../alerts/ConditionListFields";

/**
 * The Backtest (#204): entry and exit rules, each written as a Price Alert's condition list (up to
 * five joined with AND, on the price and on Indicators, never a script), run by the server over
 * the widget's symbol's stored 1D Price Bars in a range. Long or short, one position at a time, a
 * fixed number of shares, filled at the next bar's open with slippage and a commission. It reports
 * the summary figures, draws the equity curve and lists every trade.
 *
 * Its last run's trades are marked on every chart of the run's symbol (#205, backtestChart.ts)
 * while the report shows, and a trade clicked in the list scrolls those charts to it.
 */
export default function BacktestWidget({ widget }: { widget: WidgetInstance }) {
  const symbol = useWidgetSymbol(widget);
  const [side, setSide] = useState<BacktestSide>("long");
  const [from, setFrom] = useState(() => yearsBefore(new Date(), 5));
  const [to, setTo] = useState("");
  const [quantity, setQuantity] = useState("100");
  const [commission, setCommission] = useState("1");
  const [slippage, setSlippage] = useState("0.05");
  const [capital, setCapital] = useState("10000");
  const entry = useConditionRows(DEFAULT_ENTRY);
  const exit = useConditionRows(DEFAULT_EXIT);
  const { data: infos } = useQuery({ queryKey: ["indicators"], queryFn: fetchIndicators, staleTime: 30_000 });
  const options = useMemo(() => (infos ? indicatorLineOptions(infos) : null), [infos]);
  const showOnCharts = useBacktestChart((s) => s.show);
  const dropFromCharts = useBacktestChart((s) => s.drop);
  const run = useMutation({ mutationFn: runBacktest });
  // The charts' trades go with the widget, as its report does.
  useEffect(() => () => dropFromCharts(widget.id), [dropFromCharts, widget.id]);

  const numbers = { quantity: Number(quantity), commission: Number(commission), slippagePercent: Number(slippage), capital: Number(capital) };
  const settingsProblem =
    !Number.isSafeInteger(numbers.quantity) || numbers.quantity <= 0
      ? "Shares is a whole number, at least 1."
      : commission.trim() === "" || !(numbers.commission >= 0)
        ? "Commission is 0 or more."
        : slippage.trim() === "" || !(numbers.slippagePercent >= 0 && numbers.slippagePercent < 100)
          ? "Slippage is a percent from 0 to under 100."
          : !(numbers.capital > 0)
            ? "Capital is above 0."
            : from !== "" && to !== "" && from > to
              ? "The range starts on or before it ends."
              : null;
  const problem =
    ruleDraftProblem("Entry", entry.conditions) ??
    ruleDraftProblem("Exit", exit.conditions) ??
    conditionsParamsProblem([...entry.conditions, ...exit.conditions], infos) ??
    settingsProblem;

  const input: BacktestInput = {
    symbol,
    side,
    entry: entry.conditions,
    exit: exit.conditions,
    ...(from !== "" && { from }),
    ...(to !== "" && { to }),
    ...numbers,
  };

  return (
    <div className="backtest flex flex-col text-[11px]">
      <form
        className="flex flex-col gap-2 p-2"
        aria-label="Backtest"
        onSubmit={(e) => {
          e.preventDefault();
          if (problem || run.isPending) return;
          // Given to this run alone, so a run that ends after the widget went puts nothing up.
          run.mutate(input, { onSuccess: (result) => showOnCharts(widget.id, result) });
        }}
        // Keys typed here are the form's, not the Workspace's shortcuts.
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold">{symbol}</span>
          <select aria-label="Side" value={side} onChange={(e) => setSide(e.target.value as BacktestSide)}>
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
          <span className="dim">on 1D bars from</span>
          <input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span className="dim">to</span>
          <input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <NumberField label="Shares" value={quantity} onChange={setQuantity} />
          <NumberField label="Commission $" value={commission} onChange={setCommission} />
          <NumberField label="Slippage %" value={slippage} onChange={setSlippage} />
          <NumberField label="Capital $" value={capital} onChange={setCapital} />
        </div>
        <RuleFields name="Entry" list={entry} options={options} />
        <RuleFields name="Exit" list={exit} options={options} />
        <p className="dim">
          Each rule is read at a bar&apos;s close and fills at the next bar&apos;s open; a crossing is one that crossed on that bar. Slippage is against each fill, the
          commission paid on each.
        </p>
        {problem && (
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
      {run.data && <BacktestReport result={run.data} owner={widget.id} />}
    </div>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-1">
      <span className="dim">{label}</span>
      <input aria-label={label} inputMode="decimal" className="w-16" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function RuleFields({ name, list, options }: { name: "Entry" | "Exit"; list: ConditionRows; options: IndicatorLineOption[] | null }) {
  return (
    <fieldset className="flex flex-col gap-1" aria-label={`${name} rule`}>
      <legend className="dim">{name === "Entry" ? "Enter when" : "Exit when"}</legend>
      <ConditionListFields list={list} chartChoices={null} options={options} />
    </fieldset>
  );
}

const signed = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : "");

/** A run's report: the summary figures, the equity curve and every trade. */
function BacktestReport({ result, owner }: { result: BacktestResult; owner: string }) {
  const { summary: s } = result;
  const focusTrade = useBacktestChart((st) => st.focusTrade);
  const focused = useBacktestChart((st) => (st.focus?.owner === owner && st.focus.symbol === result.symbol ? st.focus.tradeId : null));
  return (
    <div className="flex flex-col gap-1" aria-label="Backtest report">
      <p className="px-2 dim" role="status">
        {result.symbol} {result.side} · {result.range.bars} 1D bars, {formatBarDate(result.range.from)} to {formatBarDate(result.range.to)} · enter{" "}
        {result.entry.map((c) => describeCondition(c, true)).join(" and ")} · exit {result.exit.map((c) => describeCondition(c, true)).join(" and ")}
      </p>
      {result.warmup.short && (
        <p className="px-2 amber">
          The history before the range is shorter than the rules&apos; {result.warmup.bars}-bar warmup: their Indicators read nothing on its first bars.
        </p>
      )}
      <dl className="backtest-summary grid grid-cols-3 gap-x-3 px-2 tabular-nums" aria-label="Summary">
        <Figure term="Net P&L" value={formatMoney(s.netPnl)} tone={signed(s.netPnl)} />
        <Figure term="Win rate" value={s.winRate === null ? "–" : `${formatPercent(s.winRate)} (${s.wins} of ${s.closedTrades})`} />
        <Figure term="Max drawdown" value={`${formatMoney(s.maxDrawdown)} (${formatPercent(s.maxDrawdownPercent)})`} />
        <Figure term="Trades" value={`${s.closedTrades} closed${s.openTrade ? ", 1 open" : ""}`} />
        <Figure term="Ending equity" value={formatMoney(s.endingEquity)} />
        <Figure term="Starting capital" value={formatMoney(s.startingCapital)} />
      </dl>
      <EquityCurve equity={result.equity} />
      <table className="data-table" aria-label="Trades">
        <thead>
          <tr>
            <th>#</th>
            <th>Entry</th>
            <th>Price</th>
            <th>Exit</th>
            <th>Price</th>
            <th>P&amp;L</th>
            <th>Return</th>
          </tr>
        </thead>
        <tbody>
          {result.trades.map((t) => (
            <tr key={t.id} data-trade-id={t.id} className={`backtest-trade ${focused === t.id ? "active" : ""}`} onClick={() => focusTrade(owner, result.symbol, t.id)}>
              <td>
                <button type="button" className="backtest-trade-show" aria-label={`Show trade ${t.id} on the chart`} title={`Scroll ${result.symbol}'s charts to this trade`}>
                  {t.id}
                </button>
              </td>
              <td>{formatBarDate(t.entryTime)}</td>
              <td className="tabular-nums">{formatAlertPrice(t.entryPrice)}</td>
              <td className={t.open ? "amber" : undefined}>{t.exitTime === null ? "open" : formatBarDate(t.exitTime)}</td>
              <td className="tabular-nums">{formatAlertPrice(t.exitPrice)}</td>
              <td className={`tabular-nums ${signed(t.pnl)}`}>{formatMoney(t.pnl)}</td>
              <td className={`tabular-nums ${signed(t.pnl)}`}>{formatPercent(t.returnPercent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.trades.length === 0 ? (
        <p className="p-2 dim">No trade: the entry rule never held with a bar after it.</p>
      ) : (
        <p className="px-2 dim">The trades are marked on {result.symbol}&apos;s charts (switched off with a chart&apos;s Trades); click one to scroll them to it.</p>
      )}
      {s.openTrade && <p className="px-2 dim">The open trade is marked to the last close, its exit commission not paid.</p>}
    </div>
  );
}

function Figure({ term, value, tone = "" }: { term: string; value: string; tone?: string }) {
  return (
    <div className="flex flex-col">
      <dt className="dim">{term}</dt>
      <dd className={tone}>{value}</dd>
    </div>
  );
}

/** The equity curve, one point at each bar's close, drawn with the chart's library. */
function EquityCurve({ equity }: { equity: BacktestResult["equity"] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = createChart(el, {
      layout: { background: { color: CANVAS.background }, textColor: CANVAS.text, fontSize: 11, fontFamily: CANVAS.font, attributionLogo: false },
      grid: { vertLines: { color: CANVAS.grid }, horzLines: { color: CANVAS.grid } },
      timeScale: { borderColor: CANVAS.rule },
      rightPriceScale: { borderColor: CANVAS.rule },
      autoSize: true,
      handleScroll: { mouseWheel: false },
      handleScale: { mouseWheel: false },
    });
    const line = chart.addSeries(LineSeries, { color: LINE_COLOR, lineWidth: 2, priceLineVisible: false });
    line.setData(equity.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [equity]);
  return <div ref={ref} className="h-40 mx-2" role="img" aria-label="Equity curve" />;
}
