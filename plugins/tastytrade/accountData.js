// @ts-check
// tastytrade's account data as the Broker contract's shapes (#206): accounts, balances,
// positions and fills. Pure mapping, no I/O.
//
// Facts relied on (docs/research/tastytrade-api.md, "Accounts, balances, positions and
// transactions"):
// - Keys are dasherized and decimals are JSON strings ("150.25").
// - A position's `quantity` is unsigned; `quantity-direction` (Long, Short, Zero) gives its side,
//   and Zero (or a quantity of 0) is a closed position.
// - Money amounts with a direction come with an `-effect`: Credit (money in), Debit (money out)
//   or None.
// - An equity option's symbol is its OCC symbol, "AAPL  191004P00275000": the root padded to six
//   characters, the expiration as YYMMDD, C or P, and the strike times 1,000 in eight digits.

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerAccount} BrokerAccount */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerBalances} BrokerBalances */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerFill} BrokerFill */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerPosition} BrokerPosition */
/** @typedef {import("./tastytradeApi.js").TastytradeEnvironment} TastytradeEnvironment */
/** @typedef {import("./decimal.js").Decimal} Decimal */

import { ZERO, negate, parseDecimal, plus, sign, toNumber, withSign } from "./decimal.js";

/** A Decimal as a contract field: a number, or null for none. @param {Decimal | null} d */
const contractNumber = (d) => (d === null ? null : toNumber(d));

/**
 * A tastytrade decimal (a string, or now and then a number) as a contract field's number, or
 * null. Only for a value going straight into a contract shape: arithmetic uses `parseDecimal`.
 * @param {unknown} value
 */
export const decimal = (value) => contractNumber(parseDecimal(value));

/**
 * The amount `raw[key]` signed by its `-effect`, exactly: negative for Debit, positive for
 * Credit or None. Null when there is no amount.
 * @param {any} raw
 * @param {string} key
 * @returns {Decimal | null}
 */
export function signedDecimal(raw, key) {
  const d = parseDecimal(raw?.[key]);
  if (d === null) return null;
  return withSign(d, raw?.[`${key}-effect`] === "Debit");
}

/** `signedDecimal` as a contract field. @param {any} raw @param {string} key */
export const signed = (raw, key) => contractNumber(signedDecimal(raw, key));

/**
 * The Broker's account id for one of tastytrade's account numbers: prefixed with its
 * environment, because the sandbox and production are separate systems whose numbers could
 * collide, and every call is routed by the id alone.
 * @param {TastytradeEnvironment} environment
 * @param {string} accountNumber
 */
export const accountId = (environment, accountNumber) => `${environment}:${accountNumber}`;

/**
 * The environment and tastytrade account number an account id names, or null for one this
 * Broker never gave out.
 * @param {string} id
 * @returns {{ environment: TastytradeEnvironment; accountNumber: string } | null}
 */
export function parseAccountId(id) {
  const match = /^(sandbox|production):(.+)$/.exec(String(id));
  if (!match) return null;
  return { environment: /** @type {TastytradeEnvironment} */ (match[1]), accountNumber: match[2] };
}

/**
 * What the login may do with an account, from an item of GET /customers/me/accounts: its
 * `authority-level` (`owner`, `trade-only` or `read-only`; #27), or null when it has none.
 * @param {any} item
 * @returns {string | null}
 */
export function authorityLevel(item) {
  const level = item?.["authority-level"];
  return typeof level === "string" && level.trim() !== "" ? level.trim() : null;
}

/** The authority level whose orders the Broker refuses before any request (#27). */
export const READ_ONLY = "read-only";

/**
 * One item of GET /customers/me/accounts as a BrokerAccount, or null for a closed or unusable one.
 * Its name carries its authority level unless that is `owner` or absent (#27), e.g.
 * "Joint (5WT0001) · read-only"; a level the plugin doesn't know is shown as it comes.
 * @param {any} item
 * @param {TastytradeEnvironment} environment
 * @returns {BrokerAccount | null}
 */
export function toAccount(item, environment) {
  const account = item?.account;
  const number = account?.["account-number"];
  if (typeof number !== "string" || number === "" || account["is-closed"] === true) return null;
  const label = [account.nickname, account["account-type-name"]].find((s) => typeof s === "string" && s.trim() !== "") ?? "Account";
  const level = authorityLevel(item);
  const authority = level && level !== "owner" ? ` · ${level}` : "";
  return { id: accountId(environment, number), name: `${label.trim()} (${number})${authority}`, environment };
}

/**
 * An equity option's OCC symbol, parsed, or null when it isn't one.
 * @param {string} symbol
 * @returns {{ root: string; expiration: string; optionType: "CALL" | "PUT"; strike: number } | null}
 */
export function parseOccSymbol(symbol) {
  const match = /^(.{1,6}?)\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(String(symbol));
  if (!match) return null;
  const [, root, yy, mm, dd, cp, strike] = match;
  return {
    root: root.trim(),
    expiration: `20${yy}-${mm}-${dd}`,
    optionType: cp === "C" ? "CALL" : "PUT",
    strike: toNumber(/** @type {Decimal} */ (parseDecimal(`${strike}e-3`))),
  };
}

/**
 * The instrument a tastytrade position or transaction is in, in the contract's terms, or null
 * for one the contract doesn't carry (futures, crypto, bonds...).
 * @param {any} raw
 */
export function instrumentOf(raw) {
  const type = raw?.["instrument-type"];
  const symbol = raw?.symbol;
  if (typeof symbol !== "string" || symbol.trim() === "") return null;
  if (type === "Equity") {
    return { symbol: symbol.trim(), instrumentType: /** @type {const} */ ("EQUITY"), optionType: null, strike: null, expiration: null };
  }
  if (type === "Equity Option") {
    const occ = parseOccSymbol(symbol);
    if (!occ) return null;
    const underlying = typeof raw["underlying-symbol"] === "string" && raw["underlying-symbol"].trim() !== "" ? raw["underlying-symbol"].trim() : occ.root;
    return { symbol: underlying, instrumentType: /** @type {const} */ ("OPTION"), optionType: occ.optionType, strike: occ.strike, expiration: occ.expiration };
  }
  return null;
}

/**
 * One tastytrade position (CurrentPosition) as a BrokerPosition: signed quantity, its average
 * open price, its multiplier and, when tastytrade sent one (GET …/positions with
 * include-marks), its mark. Null for a closed position or an instrument the contract doesn't
 * carry.
 * @param {any} raw
 * @returns {BrokerPosition | null}
 */
export function toPosition(raw) {
  const instrument = instrumentOf(raw);
  const size = parseDecimal(raw?.quantity);
  const direction = raw?.["quantity-direction"];
  if (!instrument || size === null || sign(size) === 0 || direction === "Zero") return null;
  const quantity = toNumber(withSign(size, direction === "Short"));
  const multiplier = decimal(raw.multiplier);
  return {
    ...instrument,
    quantity,
    averagePrice: decimal(raw["average-open-price"]),
    multiplier: multiplier !== null && multiplier > 0 ? multiplier : instrument.instrumentType === "OPTION" ? 100 : 1,
    realizedPnl: signed(raw, "realized-today"),
    markPrice: decimal(raw["mark-price"]) ?? decimal(raw.mark),
  };
}

/**
 * tastytrade's AccountBalance as BrokerBalances, or null when it has no cash balance.
 * @param {any} raw
 * @returns {BrokerBalances | null}
 */
export function toBalances(raw) {
  const cash = decimal(raw?.["cash-balance"]);
  if (cash === null) return null;
  return {
    cash,
    buyingPower: decimal(raw["equity-buying-power"]) ?? decimal(raw["derivative-buying-power"]),
    netLiquidation: decimal(raw["net-liquidating-value"]),
    currency: typeof raw.currency === "string" && raw.currency !== "" ? raw.currency : "USD",
  };
}

/** The fee fields of a transaction, each with its own `-effect`. */
const FEE_FIELDS = ["commission", "clearing-fees", "regulatory-fees", "proprietary-index-option-fees", "currency-conversion-fees"];

/**
 * One tastytrade transaction as a BrokerFill, or null when it isn't a fill: only `Trade`
 * transactions with a Buy or Sell action in an equity or equity option are (assignments,
 * exercises and expirations are `Receive Deliver`, and change positions without trading).
 * Its id is the transaction's own, stable across fetches; its fees are what the transaction
 * charged (a rebate counts against them).
 * @param {any} raw
 * @returns {BrokerFill | null}
 */
export function toFill(raw) {
  if (raw?.["transaction-type"] !== "Trade") return null;
  const action = typeof raw.action === "string" ? raw.action : "";
  const side = action.startsWith("Buy") ? "BUY" : action.startsWith("Sell") ? "SELL" : null;
  const instrument = instrumentOf(raw);
  const quantity = decimal(raw.quantity);
  const price = decimal(raw.price);
  const executedAt = typeof raw["executed-at"] === "string" ? new Date(raw["executed-at"]) : null;
  if (raw.id === undefined || raw.id === null || !side || !instrument || quantity === null || quantity <= 0 || price === null || price < 0) {
    return null;
  }
  if (!executedAt || Number.isNaN(executedAt.getTime())) return null;
  // A Debit is a fee charged and a Credit a rebate: the total is what was charged, exactly.
  const fees = FEE_FIELDS.reduce((total, field) => {
    const amount = signedDecimal(raw, field);
    return amount === null ? total : plus(total, negate(amount));
  }, ZERO);
  return {
    id: String(raw.id),
    orderId: raw["order-id"] === undefined || raw["order-id"] === null ? null : String(raw["order-id"]),
    ...instrument,
    side,
    quantity,
    price,
    executedAt: executedAt.toISOString(),
    fees: toNumber(fees),
  };
}
