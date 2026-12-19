// @ts-check
// What Robinhood must be asked before an order for one option contract is previewed or sent (#131):
// which contract it is, whether the account may trade it, and whether a close closes what is held.
// Nothing here sends an order: orders.js does.
//
// - **The contract is found, never guessed.** The order names an underlying, an expiration, a strike
//   and a call or put; exactly one standard contract must have them all.
// - **A close never becomes an open.** A sell always closes. A buy that doesn't say closes a short
//   position in that contract if there is one, and opens otherwise; what the preview settled on is
//   what is sent.
// - **No sell may leave a short option uncovered.** Selling to open is refused (optionOrderData.js),
//   and so is selling a contract in an underlying the account is short options in: it may be what
//   covers them.
import { EQUITY_SESSION_MINUTES, etClock, formatEtMinutes, optionsSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { decimal, legContract, toContract, unreadable } from "./accountData.js";
import { standardChains } from "./optionChains.js";
import { contractName, isOptionOrderSent, MULTIPLIER, toOptionArgs, toTicks } from "./optionOrderData.js";
import { approvalState, notSent } from "./orderData.js";
import { everyPage, listOf } from "./toolLists.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {import("./toolLists.js").CallTool} CallTool */
/** @typedef {import("./optionOrderData.js").OptionContract} OptionContract */
/** @typedef {import("./optionOrderData.js").OptionTerms} OptionTerms */
/** @typedef {import("./optionOrderData.js").OptionOrderArgs} OptionOrderArgs */

/** A quantity that must be there. @param {unknown} value */
function count(value) {
  const n = decimal(value);
  if (n === null) throw unreadable("an option position or order");
  return Math.abs(n);
}

/** Whether one of get_accounts' accounts is approved for single-leg options, level 2 or above. @param {any} account */
export function tradesOptions(account) {
  // On an account with several members each has a level of their own, which is the one that counts.
  const level = account?.brokerage_account_type === "trust_revocable" ? account.user_option_level : (account?.user_option_level ?? account?.option_level);
  return Number(/^option_level_(\d+)$/.exec(String(level))?.[1] ?? 0) >= 2;
}

/** Whether a contract's last trading day is over. @param {string} expiration @param {string} symbol @param {Date} at */
function hasExpired(expiration, symbol, at) {
  const { date, minutes } = etClock(at);
  return expiration < date || (expiration === date && minutes >= EQUITY_SESSION_MINUTES.coreOpen && optionsSession(at, symbol).phase !== "rth");
}

/** The one standard contract the order names, read afresh. @param {CallTool} call @param {OptionTerms} terms @param {Date} at @returns {Promise<OptionContract>} */
async function findContract(call, terms, at) {
  const { symbol, optionType, strike, expiration } = terms;
  const name = contractName(terms, symbol);
  if (hasExpired(expiration, symbol, at)) throw notSent(`${name} has expired.`);
  const chains = await call("get_option_chains", { underlying_symbol: symbol });
  const standard = standardChains(chains, symbol);
  if (standard.length === 0) throw notSent(`Robinhood has no standard options on ${symbol}. El Dorado doesn't order an index's, or ones adjusted after a corporate action.`);
  const listed = await Promise.all(
    standard.map(({ id }) => everyPage(call, "get_option_instruments", { chain_id: id, expiration_dates: expiration, strike_price: strike.toFixed(4), type: optionType.toLowerCase() }, "instruments"))
  );
  const matches = listed.flatMap((instruments, i) =>
    instruments.filter((raw) => {
      const contract = toContract(raw);
      return raw?.chain_id === standard[i].id && contract?.optionType === optionType && contract.strike === strike && contract.expiration === expiration;
    })
  );
  // The same contract on two pages is one.
  const [raw, ...others] = new Map(matches.map((found) => [found.id, found])).values();
  if (!raw) throw notSent(`Robinhood has no contract ${name}.`);
  if (others.length > 0) throw notSent(`Robinhood has more than one contract ${name}, and El Dorado won't choose between them.`);
  if (raw.underlying_type !== "equity" || decimal(raw.trade_value_multiplier) !== MULTIPLIER) throw notSent(`${name} isn't a standard contract on ${MULTIPLIER} shares, so El Dorado doesn't order it.`);
  if (raw.state !== "active" || raw.tradability !== "tradable") throw notSent(`Robinhood doesn't let ${name} be traded now.`);
  const ticks = toTicks(raw.min_ticks);
  if (typeof raw.id !== "string" || raw.id === "" || typeof raw.chain_symbol !== "string" || !ticks) throw unreadable("an option contract");
  const canOpen = chains.chains.find((/** @type {any} */ c) => c?.id === raw.chain_id)?.can_open_position === true;
  return { id: raw.id, chainSymbol: raw.chain_symbol, optionType, strike, expiration, canOpen, selloutAt: Date.parse(raw.sellout_datetime), ticks };
}

/**
 * The account's option positions and its option orders that may still trade: those working, and those
 * waiting for approval, which trade once the User approves them.
 * @param {CallTool} call @param {string} accountNumber
 */
async function readHeld(call, accountNumber) {
  const [positions, working, approvals] = await Promise.all([
    everyPage(call, "get_option_positions", { account_number: accountNumber, nonzero: true }, "positions"),
    everyPage(call, "get_option_orders", { account_number: accountNumber, state_group: "open" }, "orders"),
    everyPage(call, "get_trade_approvals", { account_number: accountNumber, asset_class: "ASSET_CLASS_OPTION" }, "approvals"),
  ]);
  const waiting = approvals.filter((raw) => approvalState(raw) === "PENDING").map((raw) => {
    const order = raw.proposed_order?.option;
    if (!Array.isArray(order?.legs)) throw unreadable("an order waiting for approval");
    return { ...order, processed_quantity: "0", canceled_quantity: "0" };
  });
  return { positions, orders: [...working, ...waiting] };
}
/** @typedef {Awaited<ReturnType<typeof readHeld>>} Held */

/** How many of a contract the account is long or short. @param {Held} held @param {OptionContract} contract @param {"long" | "short"} type */
const holds = ({ positions }, contract, type) => positions.filter((raw) => raw?.option_id === contract.id && raw.type === type).reduce((n, raw) => n + count(raw.quantity), 0);

/**
 * Refuses a close of more contracts than the account holds on the other side. As the place tool
 * says, contracts in an open closing order aren't available for another.
 * @param {Held} held @param {OptionTerms} terms @param {OptionContract} contract
 */
function checkClose(held, terms, contract) {
  const name = contractName(contract, terms.symbol);
  const type = terms.side === "sell" ? "long" : "short";
  const mine = held.positions.filter((raw) => raw?.option_id === contract.id && raw.type === type);
  const pending = mine.reduce((n, raw) => n + count(terms.side === "sell" ? raw.pending_sell_quantity : raw.pending_buy_quantity), 0);
  const leaving = mine.reduce((n, raw) => n + count(raw.pending_exercise_quantity) + count(raw.pending_assignment_quantity) + count(raw.pending_expiration_quantity), 0);
  const isSame = (/** @type {any} */ raw, /** @type {any} */ leg) => {
    if (leg?.option_id) return leg.option_id === contract.id;
    const named = legContract(leg);
    return raw.chain_symbol === contract.chainSymbol && named?.optionType === contract.optionType && named.strike === contract.strike && named.expiration === contract.expiration;
  };
  const closing = held.orders.reduce((n, raw) => {
    const left = count(raw?.quantity) - count(raw.processed_quantity) - count(raw.canceled_quantity);
    return n + (raw.legs ?? []).filter((/** @type {any} */ leg) => isSame(raw, leg) && leg.side === terms.side && leg.position_effect !== "open").reduce((/** @type {number} */ sum, /** @type {any} */ leg) => sum + left * (leg.ratio_quantity ?? 1), 0);
  }, 0);
  const free = Math.max(0, holds(held, contract, type) - Math.max(pending, closing) - leaving);
  if (free < terms.quantity) {
    const why = terms.side === "sell" ? "and El Dorado doesn't sell options to open at Robinhood" : "so it can't buy that many back";
    throw notSent(`This account has ${free} ${name} ${type === "long" ? "it can sell" : "sold short that it can buy back"} now, fewer than ${terms.quantity}, ${why}. Contracts in a closing order that is open, or waits for approval, don't count.`);
  }
  if (terms.side !== "sell") return;
  const isShort = held.positions.some((raw) => raw?.type === "short" && raw.chain_symbol === contract.chainSymbol && count(raw.quantity) > 0);
  const opensShort = held.orders.some((raw) => raw?.chain_symbol === contract.chainSymbol && (raw.legs ?? []).some((/** @type {any} */ leg) => leg?.side === "sell" && leg.position_effect !== "close"));
  if (isShort || opensShort) throw notSent(`This account is short ${terms.symbol} options, or has an order to be, and selling ${name} could leave them uncovered. Do it in the Robinhood app.`);
}

/** Refuses to open a contract Robinhood no longer lets be opened, or may already be closing. @param {OptionContract} contract @param {string} symbol @param {Date} at */
function checkOpen(contract, symbol, at) {
  const name = contractName(contract, symbol);
  if (!contract.canOpen) throw notSent(`Robinhood doesn't let new positions be opened in ${symbol} options now.`);
  if (Number.isNaN(contract.selloutAt)) throw unreadable("an option contract");
  if (contract.selloutAt <= at.getTime()) throw notSent(`${name} is about to expire, and Robinhood may already be closing positions in it, so El Dorado doesn't open one.`);
}

/** Refuses a stop that isn't below the ask, as Robinhood does. @param {CallTool} call @param {OptionContract} contract @param {number} stop */
async function checkStop(call, contract, stop) {
  const results = listOf(await call("get_option_quotes", { instrument_ids: [contract.id] }), "results");
  const ask = decimal(results.find((raw) => raw?.quote?.instrument_id === contract.id)?.quote?.ask_price);
  if (!ask) throw notSent("Robinhood has no asking price for this option now, and a stop order's stop must be below it.");
  if (stop >= ask) throw notSent(`A stop order's stop must be below the option's asking price, now $${ask.toFixed(2)}.`);
}

/**
 * The order ready to review or send, every check made against what Robinhood says now.
 * @param {CallTool} call @param {any} account The MCP account, just read.
 * @param {BrokerOrderRequest} order @param {OptionTerms} terms The order's. @param {Date} at
 * @param {OptionOrderArgs | null} previewed What its preview settled on, when it is being sent and that is known.
 * @param {boolean} sending
 */
export async function checkOptionOrder(call, account, order, terms, at, previewed, sending) {
  const accountNumber = account.account_number;
  const named = previewed ? previewed.legs[0].position_effect : terms.effect;
  // Sent before, it may have closed the position already, and would now look like an open.
  if (sending && !named) {
    throw notSent("El Dorado restarted since this order's preview, which settled whether it opens or closes. Look for the order in the Robinhood app, then preview it again.");
  }
  const [contract, held] = await Promise.all([findContract(call, terms, at), named === "open" ? null : readHeld(call, accountNumber)]);
  const effect = named ?? (held && holds(held, contract, "short") > 0 ? "close" : "open");
  const args = toOptionArgs(accountNumber, order, terms, contract, effect);
  if (effect === "open") checkOpen(contract, terms.symbol, at);
  else if (held) checkClose(held, terms, contract);
  if (order.type === "stop") await checkStop(call, contract, Number(args.stop_price));
  return { args, contract };
}

/** When Robinhood may close a position it opens today, if that is today. @param {OptionContract} contract @param {Date} at @returns {string[]} */
export function selloutNotes(contract, at) {
  if (Number.isNaN(contract.selloutAt)) return [];
  const sellout = etClock(new Date(contract.selloutAt));
  return sellout.date === etClock(at).date ? [`Robinhood may close a position in this contract itself from ${formatEtMinutes(sellout.minutes)} ET today.`] : [];
}

/** Whether a placed order, or the order an approval is for, is the one sent. @param {any} raw @param {Parameters<typeof isOptionOrderSent>[0] | null} read @param {BrokerOrderRequest} order @param {OptionOrderArgs} args */
export function isOptionAnswer(raw, read, order, args) {
  const id = raw?.legs?.[0]?.option_id;
  return (!id || id === args.legs[0].option_id) && (!read || isOptionOrderSent(read, order, args));
}
