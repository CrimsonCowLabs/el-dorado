"use client";

import { useState, type ReactNode } from "react";
import { money } from "../../lib/accountBalances";
import {
  DEFAULT_HOLDINGS_SORT,
  gainParts,
  holdingName,
  priceNote,
  quantityText,
  shareText,
  sortHoldings,
  type CashLine,
  type Holding,
  type Holdings,
  type HoldingsSort,
  type PriceSource,
} from "../../lib/holdings";
import BoardError from "./BoardError";
import { Figure, formatWhen } from "./PortfolioTable";

/** How many columns the table has, for the rows that span them all. */
const COLUMN_COUNT = 7;

/** A sortable column's heading: which sort it is, and its name. */
const SORTABLE: Record<HoldingsSort["by"], string> = { name: "Holding", value: "Value", gain: "Gain / loss" };

/** A value, with what its price was when that was a fallback. */
function Value({ value, priced }: { value: number; priced?: PriceSource }) {
  const note = priced && priceNote(priced);
  return (
    <>
      <Figure text={money(value)} />
      {note && <span className="accounts-holdings-note">{note}</span>}
    </>
  );
}

/** A gain or loss by sign and arrow, its percent under it. */
function Gain({ gain, gainPct }: { gain: number; gainPct: number | null }) {
  const parts = gainParts({ gain, gainPct });
  return (
    <>
      <span className="accounts-change-amount">
        <Figure text={parts.amount} />
      </span>
      {parts.percent && <span className="accounts-change-pct"> {parts.percent}</span>}
    </>
  );
}

/** Where a Portfolio's cash comes from, and how old it is. */
const cashSource = (line: CashLine, when: (iso: string) => string) =>
  line.linked
    ? line.asOf
      ? `Broker cash, synced ${when(line.asOf)}`
      : "Broker cash, not synced yet"
    : line.asOf
      ? `Cash Balance, set ${when(line.asOf)}`
      : "Cash Balance, never set";

/** The Portfolio column of a row: an option's or spread's own, or how many a merged row spans. */
const portfolioText = (row: Holding) =>
  row.kind === "option" || row.kind === "credit_spread"
    ? row.portfolioName
    : row.lines.length === 1
      ? row.lines[0].portfolioName
      : `${row.lines.length} Portfolios`;

/**
 * The Accounts page's Holdings (#104), under the Portfolio table: every Position across the
 * Portfolios the chosen tile shows, in the table's board look, captioned with that tile. Columns:
 * holding · Portfolio · quantity · average cost · value · gain or loss (sign and arrow, its
 * percent under it, never colour) · share of the total; the total in the foot. A symbol's longs
 * and its shorts are two rows, never netted, the short's name tagged "short". A stock or fund
 * several Portfolios hold, and the cash row, open (their name's button, or a click on the row)
 * to one line per Portfolio. A value priced by a fallback says so under it ("at Broker mark",
 * "at cost"). Sorted by value, largest first, until a column's heading button sorts it; a second
 * press turns the order around.
 */
export default function HoldingsTable({
  holdings,
  label,
  loading,
  error,
  when = formatWhen,
}: {
  holdings: Holdings | undefined;
  /** What the chosen tile shows: Balance, Taxable, Retirement or Other. */
  label: string;
  loading: boolean;
  error: unknown;
  when?: (iso: string) => string;
}) {
  const [sort, setSort] = useState<HoldingsSort>(DEFAULT_HOLDINGS_SORT);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const sortBy = (by: HoldingsSort["by"]) =>
    setSort((was) => (was.by === by ? { by, descending: !was.descending } : { by, descending: by !== "name" }));
  const rows = holdings ? sortHoldings(holdings.rows, sort) : [];

  const heading = (by: HoldingsSort["by"], className?: string) => (
    <th scope="col" className={className} aria-sort={sort.by === by ? (sort.descending ? "descending" : "ascending") : undefined}>
      <button type="button" className="accounts-holdings-sort" onClick={() => sortBy(by)}>
        {SORTABLE[by]}
        <span aria-hidden="true">{sort.by === by ? (sort.descending ? " ▼" : " ▲") : ""}</span>
      </button>
    </th>
  );

  return (
    <section className="accounts-holdings" data-testid="holdings">
      {error ? <BoardError error={error} /> : null}
      <div className="accounts-table-frame">
        <div className="accounts-table-face">
          <table className="accounts-table accounts-holdings-table">
            <caption>Holdings · {label}</caption>
            <thead>
              <tr>
                {heading("name")}
                <th scope="col" className="accounts-col-portfolio">
                  Portfolio
                </th>
                <th scope="col" className="accounts-col-num accounts-col-qty">
                  Quantity
                </th>
                <th scope="col" className="accounts-col-num accounts-col-avg">
                  Avg cost
                </th>
                {heading("value", "accounts-col-num")}
                {heading("gain", "accounts-col-num")}
                <th scope="col" className="accounts-col-num accounts-col-share">
                  Share
                </th>
              </tr>
            </thead>
            <tbody>
              {holdings && rows.length === 0 && (
                <tr>
                  <td colSpan={COLUMN_COUNT} className="accounts-holdings-empty">
                    Nothing held here yet.
                  </td>
                </tr>
              )}
              {rows.map((row) => (
                <HoldingRows key={row.key} row={row} open={open.has(row.key)} onToggle={() => toggle(row.key)} when={when} />
              ))}
            </tbody>
            <tfoot>
              <tr className="accounts-holdings-total">
                {/* A cell per column, not a span, so the columns a narrow table drops drop here too */}
                <th scope="row">Total</th>
                <td className="accounts-col-portfolio" />
                <td className="accounts-col-qty" />
                <td className="accounts-col-avg" />
                <td className="accounts-col-num" data-testid="holdings-total">
                  {holdings && !loading ? <Figure text={money(holdings.total)} /> : "—"}
                </td>
                <td />
                <td className="accounts-col-share" />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </section>
  );
}

/** One holding's row, and while it is open, one line under it per Portfolio. */
function HoldingRows({ row, open, onToggle, when }: { row: Holding; open: boolean; onToggle: () => void; when: (iso: string) => string }) {
  const opens = row.kind === "stock" || row.kind === "cash";
  // A short is its symbol and a muted "short" tag, so it reads apart from the long row beside it
  const name =
    row.kind === "stock" && row.direction === "short" ? (
      <>
        {row.symbol}
        <span className="accounts-holdings-short"> short</span>
      </>
    ) : (
      holdingName(row)
    );
  let lines: ReactNode = null;
  if (open && row.kind === "stock") {
    lines = row.lines.map((l) => (
      <Line key={l.portfolioId} name={l.portfolioName}>
        <td className="accounts-col-portfolio" />
        <td className="accounts-col-num accounts-col-qty">{quantityText(l.quantity)}</td>
        <td className="accounts-col-num accounts-col-avg">{l.quantity === 0 ? "" : <Figure text={money(l.cost / l.quantity)} />}</td>
        <td className="accounts-col-num">
          <Value value={l.value} priced={l.priced} />
        </td>
        <td className="accounts-col-num accounts-col-change">
          <Gain gain={l.gain} gainPct={l.gainPct} />
        </td>
        <td className="accounts-col-num accounts-col-share" />
      </Line>
    ));
  } else if (open && row.kind === "cash") {
    lines = row.lines.map((l) => (
      <Line key={l.portfolioId} name={l.portfolioName}>
        <td className="accounts-col-portfolio">{cashSource(l, when)}</td>
        <td className="accounts-col-num accounts-col-qty" />
        <td className="accounts-col-num accounts-col-avg" />
        <td className="accounts-col-num">
          <Value value={l.cash} />
        </td>
        <td className="accounts-col-num accounts-col-change" />
        <td className="accounts-col-num accounts-col-share" />
      </Line>
    ));
  }

  return (
    <>
      <tr
        className="accounts-row accounts-holdings-row"
        data-testid="holding-row"
        data-opens={opens ? "" : undefined}
        data-open={open ? "" : undefined}
        onClick={opens ? (e) => (e.target as Element).closest("button") === null && onToggle() : undefined}
      >
        <th scope="row" className="accounts-col-name">
          {opens ? (
            <button type="button" className="accounts-row-name" aria-expanded={open} onClick={onToggle}>
              {name}
            </button>
          ) : (
            <span className="accounts-row-name">{name}</span>
          )}
        </th>
        <td className="accounts-col-portfolio">{portfolioText(row)}</td>
        <td className="accounts-col-num accounts-col-qty">{row.kind === "cash" ? "" : quantityText(row.quantity)}</td>
        <td className="accounts-col-num accounts-col-avg">
          {(row.kind === "stock" || row.kind === "option") && row.avgCost !== null ? <Figure text={money(row.avgCost)} /> : ""}
        </td>
        <td className="accounts-col-num">
          <Value value={row.value} priced={row.kind === "cash" ? undefined : row.priced} />
        </td>
        <td className="accounts-col-num accounts-col-change">{row.kind === "cash" ? "" : <Gain gain={row.gain} gainPct={row.gainPct} />}</td>
        <td className="accounts-col-num accounts-col-share">{shareText(row.share)}</td>
      </tr>
      {lines}
    </>
  );
}

/** A Portfolio's line under an open holding: its name, then its figures. */
function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <tr className="accounts-row accounts-holdings-line" data-testid="holding-line">
      <th scope="row" className="accounts-col-name">
        <span className="accounts-holdings-line-name">{name}</span>
      </th>
      {children}
    </tr>
  );
}

