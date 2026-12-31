// Placing an order from the chart (#215, ADR-0029): a right-click on a price offers a buy or a
// sell there, and picking one opens the order ticket filled in with it, to be previewed and placed
// there as any other order is. Nothing here sends anything: it only says which orders make sense at
// a price and fills in the ticket's fields.
import { formatAlertPrice } from "./priceAlerts";
import { EMPTY_TICKET, type OrderTicketForm } from "./orderTicket";
import { isSpreadSymbol } from "./symbol";

/** One order a right-click on a price offers. */
export type ChartOrderChoice = { side: "BUY" | "SELL"; type: "limit" | "stop"; price: number };

/**
 * The orders that make sense at `price`, from the last price: below it a buy is a limit (it waits
 * for the price to come down) and a sell a stop (it waits for the price to fall to it); above it a
 * buy is a stop and a sell a limit. At the last price only the limits, since a stop there would
 * trigger at once. Nothing without a last price, which tells them apart, or at a price of 0 or less.
 */
export function chartOrderChoices(price: number, last: number | null): ChartOrderChoice[] {
  if (last === null || !Number.isFinite(price) || price <= 0) return [];
  if (price < last) return [{ side: "BUY", type: "limit", price }, { side: "SELL", type: "stop", price }];
  if (price > last) return [{ side: "BUY", type: "stop", price }, { side: "SELL", type: "limit", price }];
  return [{ side: "BUY", type: "limit", price }, { side: "SELL", type: "limit", price }];
}

/** How the menu names a choice: "Buy AAPL limit at 95.00". */
export function chartOrderLabel(choice: ChartOrderChoice, symbol: string): string {
  return `${choice.side === "BUY" ? "Buy" : "Sell"} ${symbol} ${choice.type} at ${formatAlertPrice(choice.price)}`;
}

/**
 * The order ticket's fields for a choice: an equity order in `symbol` of that side and type at its
 * price, for the day, in core hours. The quantity is left empty, as the ticket's is, for the User to
 * enter: the chart never guesses one.
 */
export function chartTicketForm(symbol: string, choice: ChartOrderChoice): OrderTicketForm {
  const price = String(choice.price);
  return {
    ...EMPTY_TICKET,
    symbol: symbol.trim().toUpperCase(),
    side: choice.side,
    type: choice.type,
    limitPrice: choice.type === "limit" ? price : "",
    stopPrice: choice.type === "stop" ? price : "",
  };
}

/** Whether a chart's symbol is one an equity order can be placed in: not an index (^VIX) or a Spread. */
export const chartTradable = (symbol: string) => !symbol.startsWith("^") && !isSpreadSymbol(symbol);
