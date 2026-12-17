// Holdings (#104): the Accounts page's list of every Position across the Portfolios it is given,
// which the route picks by the selector tile (Balance, Taxable, Retirement or Other). A stock or
// fund held in several Portfolios is one row, its quantity, value and cost summed and its average
// cost weighted by cost, opening to one line per Portfolio. An option or a Credit Spread is a row
// of its own, labelled with its Portfolio, never merged into its underlying. Cash is one row,
// opening to each Portfolio's cash. Positions are priced as a Portfolio's value is
// (portfolioValues.ts), so the rows total what the Portfolios are worth, and each says whether its
// price was live or a fallback (a Broker mark, or cost). A closed Position (quantity 0) has no row.
import { pricedPosition, type PriceSource, type Prices } from "./portfolioValues.js";
import type { CreditSpreadPosition, Position, SingleLegPosition } from "./routes/portfolio.js";

/** A Portfolio as Holdings takes it: its Positions and its cash. */
export interface HoldingsPortfolio {
  id: number;
  name: string;
  linked: boolean;
  positions: readonly Position[];
  /** A manual Portfolio's Cash Balance, or a Linked one's Broker cash. */
  cash: number;
  /** When its cash was last set or synced, or null if never. */
  cashAsOf: string | null;
}

/** What every non-cash row has: its value, what it cost, its gain or loss, and its share of the total. */
interface Figures {
  value: number;
  /** What it cost: quantity × average cost × multiplier (a Credit Spread's net credit, negative). */
  cost: number;
  /** value − cost. */
  gain: number;
  /** gain over the size of cost, or null when it cost nothing. */
  gainPct: number | null;
  /** Its value over the total, or null when the total is zero. */
  share: number | null;
  /** The least sure price among its Positions: live, else a Broker mark, else cost. */
  priced: PriceSource;
}

/** One Portfolio's part of a merged stock or fund. */
export interface HoldingLine {
  portfolioId: number;
  portfolioName: string;
  quantity: number;
  value: number;
  cost: number;
  /** value − cost. */
  gain: number;
  /** gain over the size of cost, or null when it cost nothing. */
  gainPct: number | null;
  priced: PriceSource;
}

/** Whether a stock or fund row holds the symbol (long) or owes it (short, a negative quantity). */
export type Direction = "long" | "short";

/**
 * A stock or fund, merged across the Portfolios that hold it the same way: its longs one row, its
 * shorts another. A short row's quantity, value and cost are negative, as its Positions' are, so
 * it takes its part off the total; its gain is value − cost, so it gains as the price falls.
 */
export interface StockHolding extends Figures {
  kind: "stock";
  /** "stock:XYZ" for the longs, "stock:XYZ:short" for the shorts. */
  key: string;
  symbol: string;
  direction: Direction;
  quantity: number;
  /** cost over quantity: the average cost weighted by each Portfolio's cost. */
  avgCost: number | null;
  /** Each Portfolio's part, largest value first. */
  lines: HoldingLine[];
}

/** One option contract in one Portfolio. */
export interface OptionHolding extends Figures {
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
}

/** One Credit Spread in one Portfolio. */
export interface CreditSpreadHolding extends Figures {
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
}

/** One Portfolio's cash. */
export interface CashLine {
  portfolioId: number;
  portfolioName: string;
  linked: boolean;
  cash: number;
  asOf: string | null;
}

/** Every Portfolio's cash, as one row. */
export interface CashHolding {
  kind: "cash";
  key: "cash";
  value: number;
  share: number | null;
  /** Each Portfolio's cash, most first. */
  lines: CashLine[];
}

/** One row of Holdings: a merged stock or fund, an option, a Credit Spread, or the cash. */
export type Holding = StockHolding | OptionHolding | CreditSpreadHolding | CashHolding;

/** The Holdings of some Portfolios: their rows, largest value first, and their total value. */
export interface Holdings {
  total: number;
  rows: Holding[];
}

/** How far each price source is from a live price, so a merged row can take its least sure line's. */
const SURENESS: Record<PriceSource, number> = { live: 0, mark: 1, cost: 2 };
/** The least sure of `sources`: cost before a Broker mark before live. */
const leastSure = (sources: readonly PriceSource[]): PriceSource =>
  sources.reduce<PriceSource>((worst, s) => (SURENESS[s] > SURENESS[worst] ? s : worst), "live");

/** A gain or loss in dollars and as a fraction of the size of what it cost (null when it cost nothing). */
const gainOf = (value: number, cost: number) => ({ gain: value - cost, gainPct: cost === 0 ? null : (value - cost) / Math.abs(cost) });

/** Larger value first; ties by kind (stocks, options, spreads, cash), then key, so the order is fixed. */
const KIND_ORDER: Record<Holding["kind"], number> = { stock: 0, option: 1, credit_spread: 2, cash: 3 };
const byValue = (a: Holding, b: Holding) =>
  b.value - a.value || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** The Holdings of `portfolios`, priced at `prices`. No Portfolios, no rows; any Portfolio, a cash row. */
export function holdings(portfolios: readonly HoldingsPortfolio[], prices: Prices): Holdings {
  if (portfolios.length === 0) return { total: 0, rows: [] };
  const stocks = new Map<string, { symbol: string; direction: Direction; lines: HoldingLine[] }>();
  const rows: Array<Omit<StockHolding, "share"> | Omit<OptionHolding, "share"> | Omit<CreditSpreadHolding, "share"> | Omit<CashHolding, "share">> = [];

  for (const portfolio of portfolios) {
    const of = { portfolioId: portfolio.id, portfolioName: portfolio.name };
    for (const p of portfolio.positions) {
      // A closed Position (quantity 0) is kept only for its realized gain or loss: no row (#105).
      if (p.quantity === 0) continue;
      const { value, priced } = pricedPosition(p, prices);
      if (p.instrumentType === "CREDIT_SPREAD") {
        const s = p as CreditSpreadPosition;
        const cost = -s.netCredit;
        rows.push({
          kind: "credit_spread",
          key: `spread:${portfolio.id}:${s.spreadId}`,
          ...of,
          symbol: s.symbol,
          optionType: s.optionType,
          expiration: s.expiration,
          shortStrike: s.shortStrike,
          longStrike: s.longStrike,
          quantity: s.quantity,
          value,
          cost,
          ...gainOf(value, cost),
          priced,
        });
      } else if (p.instrumentType !== "OPTION") {
        const s = p as SingleLegPosition;
        const cost = s.avgCost * s.quantity * s.multiplier;
        const line: HoldingLine = { ...of, quantity: s.quantity, value, cost, ...gainOf(value, cost), priced };
        const direction: Direction = s.quantity < 0 ? "short" : "long";
        const key = direction === "short" ? `stock:${s.symbol}:short` : `stock:${s.symbol}`;
        const merged = stocks.get(key) ?? { symbol: s.symbol, direction, lines: [] };
        stocks.set(key, { ...merged, lines: [...merged.lines, line] });
      } else {
        const o = p as SingleLegPosition;
        const cost = o.avgCost * o.quantity * o.multiplier;
        rows.push({
          kind: "option",
          key: `option:${portfolio.id}:${o.symbol}:${o.optionType}:${o.strike}:${o.expiration}`,
          ...of,
          symbol: o.symbol,
          optionType: o.optionType,
          strike: o.strike,
          expiration: o.expiration,
          quantity: o.quantity,
          avgCost: o.avgCost,
          value,
          cost,
          ...gainOf(value, cost),
          priced,
        });
      }
    }
  }

  for (const [key, { symbol, direction, lines }] of stocks) {
    const quantity = lines.reduce((sum, l) => sum + l.quantity, 0);
    const value = lines.reduce((sum, l) => sum + l.value, 0);
    const cost = lines.reduce((sum, l) => sum + l.cost, 0);
    rows.push({
      kind: "stock",
      key,
      symbol,
      direction,
      quantity,
      avgCost: quantity === 0 ? null : cost / quantity,
      value,
      cost,
      ...gainOf(value, cost),
      priced: leastSure(lines.map((l) => l.priced)),
      lines: [...lines].sort((a, b) => b.value - a.value || a.portfolioId - b.portfolioId),
    });
  }

  const cashLines = portfolios
    .map((p): CashLine => ({ portfolioId: p.id, portfolioName: p.name, linked: p.linked, cash: p.cash, asOf: p.cashAsOf }))
    .sort((a, b) => b.cash - a.cash || a.portfolioId - b.portfolioId);
  rows.push({ kind: "cash", key: "cash", value: cashLines.reduce((sum, l) => sum + l.cash, 0), lines: cashLines });

  const total = rows.reduce((sum, r) => sum + r.value, 0);
  return { total, rows: rows.map((r) => ({ ...r, share: total === 0 ? null : r.value / total }) as Holding).sort(byValue) };
}
