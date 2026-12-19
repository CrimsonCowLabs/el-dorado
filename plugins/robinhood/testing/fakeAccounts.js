// @ts-check
// Robinhood accounts for the fake MCP server (#125): the account, balance, position, order, contract,
// quote and Price Bar tools, answering in the shapes the spike recorded. Every call's arguments and every answer
// are checked against that tool's own schemas in docs/research/robinhood-mcp-tools.json, so a test
// can't pass on a shape Robinhood doesn't have. All numbers are made up.
import { readFileSync } from "node:fs";
import { EQUITY_SESSION_MINUTES, etClock, marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

/** @type {{ name: string; inputSchema: any; outputSchema?: any }[]} */
const RECORDED = JSON.parse(readFileSync(new URL("../../../docs/research/robinhood-mcp-tools.json", import.meta.url), "utf8"));
const validator = new AjvJsonSchemaValidator();

/** @param {string} what @param {any} schema @param {unknown} value */
function check(what, schema, value) {
  const { valid, errorMessage } = validator.getValidator(schema)(value);
  if (!valid) throw new Error(`${what} isn't Robinhood's: ${errorMessage}`);
}

/** @param {Record<string, unknown> & { account_number: string }} over */
export const account = (over) => ({
  rhs_account_number: over.account_number,
  type: "margin",
  brokerage_account_type: "individual",
  is_default: false,
  agentic_allowed: false,
  option_level: "option_level_2",
  state: "active",
  deactivated: false,
  permanently_deactivated: false,
  ...over,
});

/** @param {Record<string, unknown>} [over] */
export const portfolio = (over) => ({
  total_value: "0",
  equity_value: "0",
  options_value: "0",
  futures_value: "0",
  event_contracts_value: "0",
  crypto_value: "0",
  cash: "0",
  pending_deposits: "0",
  mutual_funds_value: "0",
  fixed_income_value: "0",
  currency: "USD",
  buying_power: { buying_power: "0", unleveraged_buying_power: "0", display_currency: "USD" },
  ...over,
});

/** @param {string} symbol @param {string} quantity @param {Record<string, unknown>} [over] */
export const stock = (symbol, quantity, over) => ({
  symbol,
  quantity,
  intraday_quantity: "0",
  average_buy_price: "100.0000",
  shares_available_for_sells: "0",
  shares_held_for_sells: "0",
  shares_held_for_stock_grants: "0",
  shares_held_for_options_events: "0",
  shares_held_for_asset_transfer: "0",
  shares_pending_from_options_events: "0",
  type: "long",
  ...over,
});

/** @param {string} optionId @param {Record<string, unknown>} [over] */
export const option = (optionId, over) => ({
  option_id: optionId,
  chain_id: "chain-1",
  chain_symbol: "SPY",
  type: "long",
  quantity: "1.0000",
  average_price: "250.0000",
  expiration_date: "2027-01-15",
  trade_value_multiplier: "100.0000",
  intraday_average_open_price: "0",
  intraday_quantity: "0",
  pending_buy_quantity: "0",
  pending_sell_quantity: "0",
  pending_exercise_quantity: "0",
  pending_assignment_quantity: "0",
  pending_expiration_quantity: "0",
  ...over,
});

/** @param {string} id @param {Record<string, unknown>} [over] */
export const contract = (id, over) => ({
  id,
  chain_id: "chain-1",
  chain_symbol: "SPY",
  underlying_type: "equity",
  expiration_date: "2027-01-15",
  sellout_datetime: "2027-01-15T20:30:00Z",
  strike_price: "600.0000",
  type: "call",
  state: "active",
  tradability: "tradable",
  trade_value_multiplier: "100.0000",
  min_ticks: { above_tick: "0.05", below_tick: "0.01", cutoff_price: "3.00" },
  ...over,
});

/** One fill of a stock order. @param {string} id @param {string} quantity @param {string} price @param {string} timestamp @param {string} [fees] */
export const stockExecution = (id, quantity, price, timestamp, fees = "0.00") => ({ id, quantity, price, timestamp, fees });

/** A stock order, filled unless `over` says otherwise. @param {string} id @param {Record<string, unknown>} [over] */
export const stockOrder = (id, over) => ({
  id,
  instrument_id: "instrument-1",
  symbol: "AAPL",
  side: "buy",
  type: "limit",
  state: "filled",
  quantity: "1.000000",
  cumulative_quantity: "1.000000",
  price: "100.00",
  stop_price: null,
  average_price: "100.00",
  fees: "0.00",
  dollar_based_amount: null,
  time_in_force: "gfd",
  market_hours: "regular_hours",
  trigger: "immediate",
  placed_agent: "user",
  agent_initiated: false,
  created_at: "2026-12-21T14:00:00Z",
  last_transaction_at: "2026-12-21T14:30:00Z",
  executions: null,
  ...over,
});

/** One fill of an option order's leg. @param {string} id @param {string} quantity @param {string} price @param {string} timestamp */
export const optionExecution = (id, quantity, price, timestamp) => ({ id, quantity, price, timestamp, trade_date: timestamp.slice(0, 10), settlement_date: timestamp.slice(0, 10) });

/** One leg of an option order. @param {string} id @param {Record<string, unknown>} [over] */
export const leg = (id, over) => ({
  id,
  option_id: `option-of-${id}`,
  side: "buy",
  position_effect: "open",
  ratio_quantity: 1,
  expiration_date: "2027-01-15",
  strike_price: "600.0000",
  option_type: "call",
  executions: null,
  ...over,
});

/** An option order, filled unless `over` says otherwise. @param {string} id @param {any[] | null} legs @param {Record<string, unknown>} [over] */
export const optionOrder = (id, legs, over) => ({
  id,
  chain_id: "chain-1",
  chain_symbol: "SPY",
  state: "filled",
  type: "limit",
  trigger: "immediate",
  direction: "debit",
  quantity: "1.00000",
  processed_quantity: "1.00000",
  pending_quantity: "0.00000",
  canceled_quantity: "0.00000",
  price: "2.50000000",
  stop_price: null,
  premium: "250.00000000",
  processed_premium: "250.0000",
  trade_value_multiplier: "100.0000",
  time_in_force: "gfd",
  market_hours: "regular_hours",
  opening_strategy: null,
  closing_strategy: null,
  placed_agent: "user",
  agent_initiated: false,
  created_at: "2026-12-21T14:00:00Z",
  last_transaction_at: "2026-12-21T14:30:00Z",
  is_replaceable: false,
  legs,
  ...over,
});

/** An advanced order's link to one of its stock orders, with that order unless `order` is undefined. @param {string | null} orderId @param {any} [order] */
export const link = (orderId, order) => ({ order_id: orderId, is_primary: null, ...(order === undefined ? {} : { order }) });

/** An OCO order, filled unless `over` says otherwise. @param {string} id @param {any[] | null} links @param {Record<string, unknown>} [over] */
export const advancedOrder = (id, links, over) => ({
  id,
  account_number: "5RH98765432",
  ref_id: `ref-of-${id}`,
  contingency_type: "oco",
  proportional_triggering: false,
  auto_send_enabled: false,
  state: "filled",
  created_at: "2026-12-21T14:00:00Z",
  updated_at: "2026-12-21T14:30:00Z",
  advanced_order_links: links,
  ...over,
});

/** @param {string} symbol @param {string} price @param {Record<string, unknown>} [over] */
export const stockQuote = (symbol, price, over) => ({
  symbol,
  last_trade_price: price,
  venue_last_trade_time: "2026-12-21T14:59:58Z",
  last_non_reg_trade_price: null,
  venue_last_non_reg_trade_time: null,
  adjusted_previous_close: price,
  previous_close: price,
  previous_close_date: "2026-12-18",
  bid_price: price,
  venue_bid_time: "2026-12-21T14:59:58Z",
  ask_price: price,
  venue_ask_time: "2026-12-21T14:59:58Z",
  has_traded: true,
  state: "active",
  ...over,
});

/** An option chain, SPY's standard one unless `over` says otherwise. @param {string[]} dates @param {Record<string, unknown>} [over] */
export const chain = (dates, over) => ({
  id: "chain-1",
  symbol: "SPY",
  can_open_position: true,
  cash_component: null,
  expiration_dates: dates,
  trade_value_multiplier: "100.0000",
  underlying_instruments: [{ instrument: "https://example.test/instruments/1/", symbol: "SPY" }],
  min_ticks: { above_tick: "0.05", below_tick: "0.01", cutoff_price: "3.00" },
  late_close_state: "enabled",
  extended_hours_state: "disabled",
  settle_on_open: false,
  sellout_time_to_expiration: 1800,
  ...over,
});

/** An option's quote, without greeks, as the spike saw it. @param {string} id @param {string} mark @param {Record<string, unknown>} [over] */
export const optionQuote = (id, mark, over) => ({
  instrument_id: id,
  ask_price: mark,
  ask_size: 1,
  bid_price: mark,
  bid_size: 1,
  break_even_price: "0",
  adjusted_mark_price: mark,
  mark_price: mark,
  high_fill_rate_buy_price: mark,
  low_fill_rate_buy_price: mark,
  high_fill_rate_sell_price: mark,
  low_fill_rate_sell_price: mark,
  previous_close_price: mark,
  previous_close_date: "2026-12-18",
  implied_volatility: null,
  delta: null,
  gamma: null,
  rho: null,
  theta: null,
  vega: null,
  open_interest: 0,
  volume: 0,
  chance_of_profit_long: null,
  chance_of_profit_short: null,
  updated_at: "2026-12-21T14:59:58Z",
  ...over,
});

/** Robinhood's bar lengths in seconds, those a chart could use. @type {Record<string, number>} */
const BAR_SECONDS = { "15second": 15, "30second": 30, minute: 60, "5minute": 300, "10minute": 600, "15minute": 900, "30minute": 1800, hour: 3600, "4hour": 14_400, day: 86_400 };

/** Whether some bounds cover an instant, as the spike found them. @param {string} bounds @param {number} time epoch seconds */
function inBounds(bounds, time) {
  const at = new Date(time * 1000);
  if (bounds === "regular") return marketSession(at).equity === "core";
  if (bounds !== "24_5") throw new Error(`The fake has no bounds ${bounds}.`);
  const { weekday, minutes } = etClock(at);
  const evening = minutes >= EQUITY_SESSION_MINUTES.lateClose;
  return weekday === 0 ? evening : weekday === 5 ? !evening : weekday !== 6;
}

/**
 * get_equity_historicals for one symbol, from the price it traded at in every 15 seconds, 5 shares
 * each time (null when it didn't trade). As Robinhood does, it answers only completed bars, fills the
 * gaps in the hours it covers with interpolated ones, and turns down an empty range or one of more than 5,000 bars.
 * @param {(time: number) => number | null} priceAt @param {any} args
 */
function historicals(priceAt, { symbols, interval, bounds = "regular", start_time, end_time }) {
  const seconds = BAR_SECONDS[interval];
  const floor = (/** @type {number} */ time) => Math.floor(time / seconds) * seconds;
  const end = floor(Math.min(Date.parse(end_time ?? "") || Infinity, Date.now()) / 1000);
  const start = Math.ceil(Date.parse(start_time) / 1000 / seconds) * seconds;
  if (start >= end) throw new Error("start_time must be before end_time.");
  // Coarser steps for long bars keep the tests fast.
  const step = seconds >= 86_400 ? 1800 : seconds >= 300 ? 60 : 15;
  const bars = [];
  let last = 1;
  for (let time = start; time < end; time += seconds) {
    const times = Array.from({ length: seconds / step }, (_, i) => time + i * step).filter((t) => inBounds(bounds, t));
    if (times.length === 0) continue;
    const prices = times.map(priceAt).filter((price) => price !== null);
    const [open, high, low, close] = prices.length > 0 ? [prices[0], Math.max(...prices), Math.min(...prices), prices[prices.length - 1]] : [last, last, last, last];
    last = close;
    bars.push({
      begins_at: new Date(time * 1000).toISOString().replace(".000Z", "Z"),
      open_price: open.toFixed(6),
      close_price: close.toFixed(6),
      high_price: high.toFixed(6),
      low_price: low.toFixed(6),
      volume: prices.length * (step / 15) * 5,
      session: marketSession(new Date(time * 1000)).equity === "core" ? "reg" : "post",
      ...(prices.length > 0 ? {} : { interpolated: true }),
    });
  }
  if (bars.length > 5000) throw new Error("The range spans more than 5000 bars.");
  return bars.length > 0 ? { results: [{ symbol: symbols[0], interval, bounds, bars }] } : { results: null, notice: "No complete bar falls in the range." };
}

/**
 * @typedef {{
 *   accounts: any[] | null;
 *   portfolios: Record<string, any>;
 *   stocks: Record<string, any[]>;
 *   options: Record<string, any[]>;
 *   stockOrders: Record<string, any[]>;
 *   optionOrders: Record<string, any[]>;
 *   advancedOrders: Record<string, any[]>;
 *   unlistedStockOrders: Record<string, any[]>;
 *   contracts: any[];
 *   stockQuotes: any[];
 *   trades: Record<string, (time: number) => number | null>;
 *   chains: any[];
 *   optionMarks: Record<string, string>;
 *   optionQuotes: any[];
 *   pageSize: number;
 *   failing: (name: string, args: any) => string | undefined;
 *   desk: import("./fakeOrders.js").OrderDesk | null;
 * }} Book `failing` names the tool error to answer a call with, if any. `unlistedStockOrders` are the
 *   stock orders get_equity_orders gives only when asked for one by its id. `trades` are what each
 *   stock's Price Bars are made of: its price at a time in epoch seconds, or null. `optionMarks` quote an
 *   option by its mark alone, `optionQuotes` in full. `desk` takes orders (fakeOrders.js); without one the order tools are unknown.
 */

/** An empty book, for a test to fill in. @param {Partial<Book>} [over] @returns {Book} */
export const book = (over) => ({
  accounts: [],
  portfolios: {},
  stocks: {},
  options: {},
  stockOrders: {},
  optionOrders: {},
  advancedOrders: {},
  unlistedStockOrders: {},
  contracts: [],
  stockQuotes: [],
  trades: {},
  chains: [],
  optionMarks: {},
  optionQuotes: [],
  pageSize: 2,
  failing: () => undefined,
  desk: null,
  ...over,
});

/**
 * Answers the tools a book covers, read afresh on every call, and undefined for any other.
 * @param {Book} held
 * @returns {(name: string, args: any) => any}
 */
export function answersFrom(held) {
  /** @param {string} key @param {any[] | undefined} items @param {string | undefined} cursor */
  const page = (key, items, cursor) => {
    const from = cursor ? Number(cursor.replace("cursor-", "")) : 0;
    const to = from + held.pageSize;
    // As Robinhood may, an empty list is null and the last page has no next.
    return { [key]: items?.length ? items.slice(from, to) : null, ...(items && to < items.length ? { next: `cursor-${to}` } : {}) };
  };
  /**
   * A page of an account's orders, newest first, under the two time filters both order tools have.
   * An order last changed at its last fill, cancel or reject.
   * @param {any[] | undefined} orders @param {any} args
   */
  const orderPage = (orders, args) => {
    /** @param {string} at @param {string | undefined} bound */
    const notBefore = (at, bound) => bound === undefined || Date.parse(at) >= Date.parse(bound);
    const ended = ["filled", "cancelled", "partially_filled_rest_cancelled", "rejected", "failed", "locate_failed", "voided"];
    for (const order of orders ?? []) held.desk?.onRead(order);
    const inGroup = (/** @type {any} */ o) => args.state_group !== "open" || !ended.includes(o.state);
    const found = (orders ?? []).filter((o) => o === null || (inGroup(o) && notBefore(o.created_at, args.created_at_gte) && notBefore(o.last_transaction_at ?? o.created_at, args.updated_at_gte)));
    return page("orders", found.sort((a, b) => Date.parse(b?.created_at) - Date.parse(a?.created_at)), args.cursor);
  };
  /** @param {string} name @param {any} args */
  const dataOf = (name, args) => {
    switch (name) {
      case "get_accounts":
        return { accounts: held.accounts };
      case "get_portfolio":
        return held.portfolios[args.account_number];
      case "get_equity_positions":
        return page("positions", held.stocks[args.account_number], args.cursor);
      case "get_option_positions":
        return page("positions", held.options[args.account_number], args.cursor);
      case "get_equity_orders":
        if (args.order_id) {
          const all = [...(held.stockOrders[args.account_number] ?? []), ...(held.unlistedStockOrders[args.account_number] ?? [])];
          const found = all.filter((o) => o.id === args.order_id);
          held.desk?.onRead(found[0]);
          return page("orders", found, args.cursor);
        }
        return orderPage(held.stockOrders[args.account_number], args);
      case "get_advanced_orders": {
        const since = args.created_at_gte === undefined ? -Infinity : Date.parse(args.created_at_gte);
        return page("advanced_orders", (held.advancedOrders[args.account_number] ?? []).filter((o) => o === null || Date.parse(o.created_at) >= since), args.cursor);
      }
      case "get_option_orders":
        if (args.order_id) {
          const found = (held.optionOrders[args.account_number] ?? []).filter((o) => o.id === args.order_id);
          held.desk?.onRead(found[0]);
          return page("orders", found, args.cursor);
        }
        return orderPage((held.optionOrders[args.account_number] ?? []).filter((o) => !args.chain_ids || args.chain_ids.split(",").includes(o?.chain_id)), args);
      case "get_option_instruments": {
        const ids = args.ids?.split(",");
        const dates = args.expiration_dates?.split(",");
        const matches = (/** @type {any} */ c) => (!ids || ids.includes(c.id)) && (!dates || dates.includes(c.expiration_date)) && (!args.chain_id || c.chain_id === args.chain_id) && (!args.type || c.type === args.type) && (!args.strike_price || Number(c.strike_price) === Number(args.strike_price));
        return page("instruments", held.contracts.filter((c) => matches(c) && c.state === (args.state ?? "active")), args.cursor);
      }
      case "get_equity_quotes": {
        const found = held.stockQuotes.filter((q) => args.symbols.includes(q.symbol));
        const missing = args.symbols.filter((/** @type {string} */ s) => !found.some((q) => q.symbol === s));
        return {
          results: found.map((quote) => ({ symbol: quote.symbol, quote })),
          ...(args.symbols.length > 20 ? { closes_error: "too many symbols" } : {}),
          ...(missing.length > 0 ? { not_found: missing } : {}),
        };
      }
      case "get_equity_historicals": {
        const [symbol] = args.symbols;
        return symbol in held.trades ? historicals(held.trades[symbol], args) : { results: null, not_found: [symbol] };
      }
      case "get_option_chains": {
        // An index's chain has no underlying stock, only its own symbol.
        const found = held.chains.filter((c) => c.symbol === args.underlying_symbol || c.underlying_instruments?.some((/** @type {any} */ u) => u.symbol === args.underlying_symbol));
        return { chains: found.length > 0 ? found : null };
      }
      case "get_option_quotes": {
        const inFull = new Map(held.optionQuotes.map((q) => [q.instrument_id, q]));
        const quotes = args.instrument_ids.flatMap((/** @type {string} */ id) => inFull.get(id) ?? (id in held.optionMarks ? optionQuote(id, held.optionMarks[id]) : []));
        return { results: quotes.map((/** @type {any} */ quote) => ({ quote })), ...(args.instrument_ids.length > 20 ? { closes_error: "too many contracts" } : {}) };
      }
      default:
        return held.desk?.answer(held, name, args);
    }
  };
  return (name, args) => {
    const failure = held.failing(name, args);
    if (failure) throw new Error(failure);
    const data = dataOf(name, args);
    if (data === undefined) return undefined;
    const recorded = RECORDED.find((t) => t.name === name);
    if (!recorded) throw new Error(`Robinhood has no tool ${name}`);
    check(`${name}'s arguments`, recorded.inputSchema, args);
    // decline_trade_approval's answer isn't in the recording.
    if (recorded.outputSchema) check(`${name}'s answer`, recorded.outputSchema, { data, guide: "" });
    return data;
  };
}
