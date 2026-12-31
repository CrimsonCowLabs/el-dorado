// A chart's order and position lines (#214, ADR-0029), kept free of React: the User's working
// orders and open Position in the charted equity, from every Linked Portfolio, as lines at their
// prices. They come from the same queries the Open Orders and Portfolio widgets read
// (openOrdersQuery, positionsQuery), so they share their cache and refetches, and they only read:
// nothing here places, changes or cancels an order.
//
// Each Linked Portfolio's lines are its own, never combined with another's: an order line is one
// working order, and a position line is one Portfolio's Position at its own average price, each
// labelled with its Portfolio's name. A line's `key` is stable across refetches (the Portfolio and
// the Broker's order id), for placing and dragging orders from the chart (#215, #216).
//
// An order line can be dragged to a new price (#216): the drag only moves the line; the
// replacement it describes is sent only from the Open Orders widget's own replace view
// (ReplaceOrderForm), after its Order Preview.
import type { BrokerOrderStatus } from "@crimsoncowlabs/el-dorado-plugin-api";
import { fmt } from "./api";
import { DOWN, UP } from "./chartTypes";
import type { OpenOrder, ReplaceForm } from "./openOrders";

/** What a position line reads of a Position, as GET /api/portfolios/:id/positions lists it. */
export type ChartPosition = {
  symbol: string;
  instrumentType: string;
  quantity: number;
  avgCost?: number;
  multiplier?: number;
  /** A Linked Portfolio's Broker-reported mark, when its Broker reports one. */
  markPrice?: number;
};

/** One Linked Portfolio's part of the chart's lines: its orders and Positions as last fetched (none yet: undefined). */
export type PortfolioLines = {
  portfolio: { id: number; name: string };
  orders?: readonly OpenOrder[];
  positions?: readonly ChartPosition[];
};

export type BrokerLine = {
  /** Stable across refetches: `order:<portfolio id>:<Broker order id>` or `position:<portfolio id>:<symbol>`. */
  key: string;
  kind: "order" | "position";
  portfolioId: number;
  /** The Broker's id for an order line's order; null on a position line. */
  orderId: string | null;
  /** An order's side, or a position's: BUY for a long, SELL for a short. */
  side: "BUY" | "SELL";
  price: number;
  color: string;
  /** An order line is dashed; a position line is solid. */
  dashed: boolean;
  /** Its words on the chart, e.g. "BUY 10 LMT · Paper" or "LONG 100 · P&L +25.00 · Paper". */
  title: string;
  /** A position line's unrealized P&L at the chart's price, null when no price is known; null on an order line. */
  pnl: number | null;
};

/** A position line with no price to work out its P&L at. */
export const NEUTRAL = "#9da3ab";

/** The statuses of an order still working, drawn; a filled, cancelled, rejected or expired one isn't. */
const WORKING: ReadonlySet<BrokerOrderStatus> = new Set(["awaiting_approval", "pending", "open", "partially_filled"]);

const TYPE_SHORT: Record<OpenOrder["type"], string> = { market: "MKT", limit: "LMT", stop: "STP", stop_limit: "STP LMT" };

const sameSymbol = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/**
 * Where an order is drawn: a limit order at its limit price, a stop order at its stop, a stop-limit
 * at its stop (the trigger; its limit is in its title). A market order has no price, so none.
 */
export function orderLinePrice(order: Pick<OpenOrder, "type" | "limitPrice" | "stopPrice">): number | null {
  const price = order.type === "limit" ? order.limitPrice : order.type === "stop" || order.type === "stop_limit" ? order.stopPrice : null;
  return price != null && Number.isFinite(price) && price > 0 ? price : null;
}

/** A Linked Portfolio's working single-Leg equity orders in `symbol` that have a price, as lines. Option and multi-Leg orders aren't drawn. */
export function orderLines(symbol: string, portfolio: PortfolioLines["portfolio"], orders: readonly OpenOrder[]): BrokerLine[] {
  const lines: BrokerLine[] = [];
  for (const order of orders) {
    if (!WORKING.has(order.status) || order.legs.length !== 1) continue;
    const [leg] = order.legs;
    if (leg.instrumentType !== "EQUITY" || !sameSymbol(leg.symbol, symbol)) continue;
    const price = orderLinePrice(order);
    if (price === null) continue;
    const limit = order.type === "stop_limit" && order.limitPrice != null ? ` ${fmt(order.limitPrice)}` : "";
    lines.push({
      key: `order:${portfolio.id}:${order.id}`,
      kind: "order",
      portfolioId: portfolio.id,
      orderId: order.id,
      side: leg.side,
      price,
      color: leg.side === "BUY" ? UP : DOWN,
      dashed: true,
      title: `${leg.side} ${leg.quantity} ${TYPE_SHORT[order.type]}${limit} · ${portfolio.name}`,
      pnl: null,
    });
  }
  return lines;
}

/** A Linked Portfolio's open equity Position in `symbol`, if it holds one. */
export function openPositionIn(symbol: string, positions: readonly ChartPosition[]): ChartPosition | undefined {
  return positions.find((p) => p.instrumentType === "EQUITY" && sameSymbol(p.symbol, symbol) && p.quantity !== 0);
}

/** How a P&L reads: its sign always, a loss with the minus sign (U+2212). */
export function signedAmount(n: number): string {
  return `${n < 0 ? "\u2212" : "+"}${fmt(Math.abs(n))}`;
}

/**
 * A Linked Portfolio's open equity Position in `symbol` as a line at its average price, with its
 * quantity and its unrealized P&L at `price` (the chart's live price), or at the Broker's mark
 * when the chart has none. A closed Position (quantity 0) and options aren't drawn.
 */
export function positionLine(
  symbol: string,
  portfolio: PortfolioLines["portfolio"],
  positions: readonly ChartPosition[],
  price: number | null
): BrokerLine | null {
  const position = openPositionIn(symbol, positions);
  if (!position || position.avgCost == null || !Number.isFinite(position.avgCost) || position.avgCost <= 0) return null;
  const at = price ?? position.markPrice ?? null;
  const pnl = at === null || !Number.isFinite(at) ? null : (at - position.avgCost) * position.quantity * (position.multiplier ?? 1);
  const long = position.quantity > 0;
  return {
    key: `position:${portfolio.id}:${position.symbol.toUpperCase()}`,
    kind: "position",
    portfolioId: portfolio.id,
    orderId: null,
    side: long ? "BUY" : "SELL",
    price: position.avgCost,
    color: pnl === null ? NEUTRAL : pnl >= 0 ? UP : DOWN,
    dashed: false,
    title: `${long ? "LONG" : "SHORT"} ${Math.abs(position.quantity)} · P&L ${pnl === null ? "—" : signedAmount(pnl)} · ${portfolio.name}`,
    pnl,
  };
}

/** Every Linked Portfolio's lines for `symbol`: each one's Position, then its orders, in the order the Portfolios come. */
export function brokerLines(symbol: string, portfolios: readonly PortfolioLines[], price: number | null): BrokerLine[] {
  return portfolios.flatMap(({ portfolio, orders, positions }) => {
    const position = positions ? positionLine(symbol, portfolio, positions, price) : null;
    return [...(position ? [position] : []), ...(orders ? orderLines(symbol, portfolio, orders) : [])];
  });
}

/** The Broker order ids of `before` no longer in `after`: orders that filled, were cancelled or expired since. */
export function goneOrders(before: readonly Pick<OpenOrder, "id">[] | undefined, after: readonly Pick<OpenOrder, "id">[] | undefined): string[] {
  if (!before || !after) return [];
  const now = new Set(after.map((o) => o.id));
  return before.filter((o) => !now.has(o.id)).map((o) => o.id);
}

/** How near an order line (in px) a press grabs it, by mouse or pen and by touch; and how far it must travel to be a drag. */
export const LINE_GRAB = { mouse: 5, touch: 12, dragPx: 4 } as const;

/**
 * The order line under the pointer's height `y`, the nearest within `tolerance` px, or null.
 * Only an order line: a position line is a Position, which no drag changes.
 */
export function orderLineAt(lines: readonly BrokerLine[], y: number, toY: (price: number) => number | null, tolerance: number): BrokerLine | null {
  let best: { line: BrokerLine; off: number } | null = null;
  for (const line of lines) {
    if (line.kind !== "order") continue;
    const at = toY(line.price);
    if (at === null) continue;
    const off = Math.abs(at - y);
    if (off <= tolerance && (!best || off < best.off)) best = { line, off };
  }
  return best?.line ?? null;
}

/** An order line dragged to `price`, until its replacement is sent or the drag is given up. */
export function movedLine(line: BrokerLine, price: number): BrokerLine {
  return { ...line, price, title: `${line.title} · from ${fmt(line.price)}` };
}

/** Without the float noise of a sum (120.5 - 1.75). */
const tidy = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The replace form for `order` with its line dragged to `price`, the rest as `form` has it. The
 * line is the price drawn (orderLinePrice): a limit's limit, a stop's stop, and a stop-limit's
 * stop, whose limit moves by as much, so the gap between trigger and limit stays as it was. Null
 * when a price would come out 0 or less.
 */
export function draggedForm(order: OpenOrder, form: ReplaceForm, price: number): ReplaceForm | null {
  if (!(price > 0)) return null;
  if (order.type === "limit") return { ...form, limitPrice: String(price) };
  if (order.type === "stop") return { ...form, stopPrice: String(price) };
  if (order.type === "stop_limit" && order.stopPrice != null && order.limitPrice != null) {
    const limit = tidy(order.limitPrice + (price - order.stopPrice));
    return limit > 0 ? { ...form, stopPrice: String(price), limitPrice: String(limit) } : null;
  }
  return null;
}
