// @ts-check
// Robinhood's account data as the Broker contract's shapes (#125): accounts, balances, positions
// and the option contracts held. Pure mapping, no I/O.
//
// Facts relied on (docs/research/robinhood-mcp.md and robinhood-mcp-tools.json, the output schemas):
// - Decimals are JSON strings ("150.25").
// - A stock position's `quantity` is negative when short. An option position's side is its `type`
//   (long or short), and its `quantity` the contracts held.
// - An option position names its contract by `option_id` only: its strike and whether it is a call
//   or a put come from get_option_instruments.
// - An option position's `average_price` is a "signed cost basis per contract", negative for a
//   credit. We read that as dollars for the whole contract (250 for one bought at 2.50), so it is
//   divided by the contract's multiplier. No position has been seen live yet (#135).
import { RobinhoodError } from "./http.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerAccount} BrokerAccount */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerBalances} BrokerBalances */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerPosition} BrokerPosition */

/** An option contract's terms. @typedef {{ optionType: "CALL" | "PUT"; strike: number; expiration: string }} Contract */
/**
 * An option position before its contract is looked up.
 * @typedef {{ optionId: string; symbol: string; expiration: string; quantity: number; averagePrice: number | null; multiplier: number }} UnresolvedOption
 */

/** One of Robinhood's decimals as a number, or null when it isn't one. @param {unknown} value */
export function decimal(value) {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === "string" && value.trim() !== "";

/** An account number as it may be shown: its last 4 digits, as Robinhood asks. @param {string} accountNumber */
export const masked = (accountNumber) => `••••${accountNumber.slice(-4)}`;

/** `text` with every mention of the account number masked. @param {string} text @param {string} accountNumber */
export const maskedIn = (text, accountNumber) => text.replaceAll(accountNumber, masked(accountNumber));

/** A nickname as it may be shown: no account number, nor any other long number, in full. @param {string} nickname @param {string} accountNumber */
const shownNickname = (nickname, accountNumber) => maskedIn(nickname.trim(), accountNumber).replace(/\d{5,}/g, masked);

/** @param {string} what */
export const unreadable = (what) => new RobinhoodError("failed", `Robinhood answered with ${what} El Dorado can't read.`);

/**
 * Robinhood's account types that are one of El Dorado's. Any other (an inherited IRA, a trust, an
 * ISA) is left unsaid, so the User confirms what the link picker guesses from the name.
 * @type {Record<string, import("@crimsoncowlabs/el-dorado-plugin-api").AccountType>}
 */
const ACCOUNT_TYPES = { individual: "taxable", ira_traditional: "traditional_ira", ira_roth: "roth_ira" };

/** How Robinhood's account types read. @type {Record<string, string>} */
const TYPE_LABELS = {
  individual: "Individual",
  ira_traditional: "Traditional IRA",
  ira_roth: "Roth IRA",
  ira_traditional_inherited: "Inherited Traditional IRA",
  ira_roth_inherited: "Inherited Roth IRA",
  isa_stocks_and_shares: "Stocks and Shares ISA",
  trust_revocable: "Revocable trust",
};

/** @param {unknown} type */
function typeLabel(type) {
  if (!isText(type)) return "Account";
  if (Object.hasOwn(TYPE_LABELS, type)) return TYPE_LABELS[type];
  const words = type.trim().replaceAll("_", " ");
  return words[0].toUpperCase() + words.slice(1);
}

/**
 * One of get_accounts' accounts as a BrokerAccount, e.g. "Nest egg · Roth IRA (••••1234)", or null
 * for one closed for good. Its id is Robinhood's account number. Every account is real money: there
 * is no Robinhood sandbox, and the contract takes one that names no environment for one (ADR-0026).
 * @param {any} raw
 * @returns {BrokerAccount | null}
 */
export function toAccount(raw) {
  const number = raw?.account_number;
  if (!isText(number)) throw unreadable("an account");
  if (raw.permanently_deactivated === true) return null;
  const type = raw.brokerage_account_type;
  const label = isText(raw.nickname) ? `${shownNickname(raw.nickname, number)} · ${typeLabel(type)}` : typeLabel(type);
  const notes = [raw.agentic_allowed === true ? "MCP account" : "", raw.deactivated === true ? "deactivated" : ""].filter(Boolean);
  const accountType = isText(type) && Object.hasOwn(ACCOUNT_TYPES, type) ? ACCOUNT_TYPES[type] : undefined;
  return {
    id: number,
    name: [`${label} (${masked(number)})`, ...notes].join(" · "),
    environment: "production",
    ...(accountType ? { accountType } : {}),
  };
}

/**
 * get_portfolio's answer as BrokerBalances. `netLiquidation` is Robinhood's whole account value,
 * with the crypto, futures, event contracts and funds that aren't Positions here, as tastytrade's
 * is. A Portfolio's value and its Daily Valuation don't use it: they are its Positions plus `cash`.
 * @param {any} raw
 * @returns {BrokerBalances}
 */
export function toBalances(raw) {
  const cash = decimal(raw?.cash);
  if (cash === null) throw unreadable("balances");
  return {
    cash,
    buyingPower: decimal(raw.buying_power?.buying_power),
    netLiquidation: decimal(raw.total_value),
    currency: isText(raw.currency) ? raw.currency : "USD",
  };
}

/**
 * A stock's symbol as El Dorado spells it: a class share has a hyphen (BRK-B), where Robinhood has
 * a point (BRK.B).
 * @param {string} symbol
 */
export const fromRobinhoodSymbol = (symbol) => symbol.trim().replace(/\.(?=[A-Z]+$)/, "-");

/**
 * How Robinhood spells one of El Dorado's symbols, or null for one that can't be a US stock or ETF:
 * an index (^GSPC), a coin's pair, a currency or a future.
 * @param {string} symbol
 */
export function toRobinhoodSymbol(symbol) {
  const stock = /^([A-Z]{1,5})(?:[.-]([A-Z]))?$/.exec(symbol);
  return stock ? stock[1] + (stock[2] ? `.${stock[2]}` : "") : null;
}

/**
 * One of get_equity_positions' positions, or null for one with no shares (only orders or option
 * events pending). `average_buy_price` is left out while Robinhood reconciles the position.
 * @param {any} raw
 * @returns {BrokerPosition | null}
 */
export function toEquityPosition(raw) {
  const size = decimal(raw?.quantity);
  if (!isText(raw?.symbol) || size === null) throw unreadable("a stock position");
  if (size === 0) return null;
  return {
    symbol: fromRobinhoodSymbol(raw.symbol),
    instrumentType: "EQUITY",
    optionType: null,
    strike: null,
    expiration: null,
    quantity: raw.type === "short" ? -Math.abs(size) : size,
    averagePrice: decimal(raw.average_buy_price),
    multiplier: 1,
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One of get_option_positions' positions, or null for a closed one.
 * @param {any} raw
 * @returns {UnresolvedOption | null}
 */
export function toUnresolvedOption(raw) {
  const size = decimal(raw?.quantity);
  if (size === 0) return null;
  const multiplier = decimal(raw?.trade_value_multiplier);
  const side = raw?.type === "long" ? 1 : raw?.type === "short" ? -1 : null;
  if (size === null || side === null || multiplier === null || multiplier <= 0 || !isText(raw.option_id) || !isText(raw.chain_symbol) || !DATE.test(raw.expiration_date)) {
    throw unreadable("an option position");
  }
  const cost = decimal(raw.average_price);
  return {
    optionId: raw.option_id,
    symbol: fromRobinhoodSymbol(raw.chain_symbol),
    expiration: raw.expiration_date,
    quantity: side * Math.abs(size),
    averagePrice: cost === null ? null : Math.abs(cost) / multiplier,
    multiplier,
  };
}

/** One of get_option_instruments' contracts, or null when it lacks a term. @param {any} raw @returns {Contract | null} */
export function toContract(raw) {
  const strike = decimal(raw?.strike_price);
  const optionType = raw?.type === "call" ? "CALL" : raw?.type === "put" ? "PUT" : null;
  if (strike === null || strike <= 0 || !optionType || !DATE.test(raw.expiration_date)) return null;
  return { optionType, strike, expiration: raw.expiration_date };
}

/** The contract an order's Leg names, or null. An approval's strike is an amount of money. @param {any} leg */
export const legContract = (leg) => toContract({ type: leg?.option_type, expiration_date: leg?.expiration_date, strike_price: leg?.strike_price?.amount ?? leg?.strike_price });

/**
 * The newest trade in one of get_equity_quotes' quotes, in or out of regular hours, and when it was
 * made (epoch ms, null if unsaid), or null when it has none.
 * @param {any} quote
 */
export function newestTrade(quote) {
  if (!quote || quote.has_traded === false) return null;
  const trade = (/** @type {unknown} */ price, /** @type {unknown} */ time) => {
    const at = isText(time) ? Date.parse(time) : NaN;
    return { price: decimal(price) ?? 0, at: Number.isFinite(at) ? at : null };
  };
  const regular = trade(quote.last_trade_price, quote.venue_last_trade_time);
  const outside = trade(quote.last_non_reg_trade_price, quote.venue_last_non_reg_trade_time);
  const newest = outside.price > 0 && (outside.at ?? 0) > (regular.at ?? 0) ? outside : regular;
  return newest.price > 0 ? newest : null;
}

/** A stock's mark: its newest trade's price, or null when it has none. @param {any} quote */
export const equityMark = (quote) => newestTrade(quote)?.price ?? null;
