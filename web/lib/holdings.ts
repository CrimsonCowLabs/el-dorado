// Holdings (#104), kept free of React: the shapes of GET /api/portfolios/holdings, which tile's
// Holdings to ask for, and how a row is named, sorted and its figures said. The server merges
// and prices them (server/src/holdings.ts); this only shows them.

import { fmt } from "./api";
import { changeParts, type ChartSelection } from "./valuationHistory";

/** Where a value's price came from: a live quote, a Linked Portfolio's Broker mark, or cost. */
export type PriceSource = "live" | "mark" | "cost";

/** Whether a stock or fund row holds the symbol (long) or owes it (short, a negative quantity). */
export type Direction = "long" | "short";

/** What every non-cash row has. */
type Figures = {
  value: number;
  /** What it cost (a Credit Spread's net credit, negative). */
  cost: number;
  gain: number;
  /** gain over the size of cost (0.25 is 25%), or null when it cost nothing. */
  gainPct: number | null;
  /** Its value over the total (0.5 is half), or null when the total is zero. */
  share: number | null;
  /** The least sure price among its Positions. */
  priced: PriceSource;
};

/** One Portfolio's part of a merged stock or fund. */
export type HoldingLine = {
  portfolioId: number;
  portfolioName: string;
  quantity: number;
  value: number;
  cost: number;
  gain: number;
  gainPct: number | null;
  priced: PriceSource;
};

/** One Portfolio's cash: a manual one's Cash Balance, a Linked one's Broker cash. */
export type CashLine = { portfolioId: number; portfolioName: string; linked: boolean; cash: number; asOf: string | null };

/** One row of Holdings: a merged stock or fund, an option, a Credit Spread, or the cash. */
export type Holding =
  | (Figures & {
      kind: "stock";
      /** "stock:XYZ" for the longs, "stock:XYZ:short" for the shorts. */
      key: string;
      symbol: string;
      /** A symbol's longs and its shorts are two rows, never netted; a short's quantity, value and cost are negative. */
      direction: Direction;
      quantity: number;
      avgCost: number | null;
      lines: HoldingLine[];
    })
  | (Figures & {
      kind: "option";
      key: string;
      portfolioId: number;
      portfolioName: string;
      symbol: string;
      optionType: string | null;
      strike: number | null;
      expiration: string | null;
      quantity: number;
      avgCost: number;
    })
  | (Figures & {
      kind: "credit_spread";
      key: string;
      portfolioId: number;
      portfolioName: string;
      symbol: string;
      optionType: string | null;
      expiration: string | null;
      shortStrike: number;
      longStrike: number;
      quantity: number;
    })
  | { kind: "cash"; key: "cash"; value: number; share: number | null; lines: CashLine[] };

/** GET /api/portfolios/holdings: the rows, largest value first, and their total. */
export type Holdings = { total: number; rows: Holding[] };

/**
 * The Holdings the chosen tile shows: every Portfolio's on Balance, a group's on its tile. While a
 * Portfolio is charted no tile is chosen and Balance holds the tiles' place, so every Portfolio's.
 */
export function holdingsPath(selection: ChartSelection): string {
  return selection.kind === "group" ? `/api/portfolios/holdings?group=${encodeURIComponent(selection.id)}` : "/api/portfolios/holdings";
}

/** A row's name: a stock's symbol ("VTI short" for its shorts), an option's or a spread's contract, or Cash. */
export function holdingName(row: Holding): string {
  switch (row.kind) {
    case "stock":
      return row.direction === "short" ? `${row.symbol} short` : row.symbol;
    case "option":
      return [row.symbol, row.expiration, row.strike, row.optionType].filter((part) => part !== null).join(" ");
    case "credit_spread":
      return [row.symbol, row.expiration, `${row.shortStrike}/${row.longStrike}`, row.optionType, "spread"].filter((part) => part !== null).join(" ");
    case "cash":
      return "Cash";
  }
}

/** What a value priced by a fallback says of it; nothing for a live price. */
export function priceNote(priced: PriceSource): string | null {
  return priced === "mark" ? "at Broker mark" : priced === "cost" ? "at cost" : null;
}

/** A gain or loss as the board says a change: by sign and arrow, never colour, its percent beside it. */
export function gainParts({ gain, gainPct }: { gain: number; gainPct: number | null }): { amount: string; percent: string | null } {
  return changeParts({ change: gain, percent: gainPct === null ? null : gainPct * 100 });
}

/** A share of the total, "80.0%" (a negative one with U+2212), or "—" without a total. */
export function shareText(share: number | null): string {
  if (share === null) return "—";
  return `${share < 0 ? "−" : ""}${fmt(Math.abs(share) * 100, 1)}%`;
}

/** A quantity, whole shares as they are and a fund's fractional ones to at most 4 places: "40", "12.3457". */
export function quantityText(quantity: number): string {
  return quantity.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/** What the Holdings table can sort by. */
export type HoldingsSort = { by: "name" | "value" | "gain"; descending: boolean };

/** The table's first order: largest value first. */
export const DEFAULT_HOLDINGS_SORT: HoldingsSort = { by: "value", descending: true };

/** `rows` sorted, a new array. By gain, cash (which has none) goes last either way. Ties keep their order. */
export function sortHoldings(rows: readonly Holding[], { by, descending }: HoldingsSort): Holding[] {
  const sign = descending ? -1 : 1;
  const compare = (a: Holding, b: Holding): number => {
    if (by === "name") return sign * holdingName(a).localeCompare(holdingName(b));
    if (by === "value") return sign * (a.value - b.value);
    if (a.kind === "cash" || b.kind === "cash") return (a.kind === "cash" ? 1 : 0) - (b.kind === "cash" ? 1 : 0);
    return sign * (a.gain - b.gain);
  };
  return [...rows].sort(compare);
}
