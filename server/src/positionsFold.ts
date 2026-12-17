// The I/O-free half of the Positions module (positions.ts, #108): folding a Portfolio's ledger, its
// Transactions and Spread Closes, into Positions by the average-cost method, now or as of the end
// of a past day. Kept apart from positions.ts, which reads terminal.db and the Brokers, so the
// Daily Valuation paths that fold a past day (backfill and revalue) load without a database or a
// market. Callers outside the Daily Valuation paths import it through positions.ts.
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { validateCreditSpreadLegs } from "./schemas/creditSpread.js";

export const OPTION_CONTRACT_MULTIPLIER = 100;

function multiplierFor(instrumentType: string): number {
  return instrumentType === "OPTION" ? OPTION_CONTRACT_MULTIPLIER : 1;
}

/** One Transaction as positions are folded from it: a `transactions` row, in the order executed. */
export type TxRow = {
  symbol: string;
  side: string;
  source: string;
  quantity: number;
  price: number;
  instrument_type: string;
  option_type: string | null;
  strike: number | null;
  expiration: string | null;
  spread_id: string | null;
  executed_at: string;
};

type LegFold = { qty: number; avgPrice: number; realizedPnl: number };

/**
 * Advances one Leg's own running qty/avgPrice/realizedPnl by one of that
 * Leg's chronological Transactions. `opens` is the side that *opens or adds
 * to* this Leg -- "BUY" for an ordinary long holding (equities, and the long
 * Leg of a Credit Spread) or "SELL" for a Credit Spread's short Leg, which is
 * sold to open with no prior BUY. This generalizes the average-cost fold
 * already used for every non-spread position (in foldPositions's main loop)
 * to the short-Leg case: that original fold assumes
 * a position only ever opens via BUY, so a bare SELL against a flat position
 * is a silent no-op there (`sold = min(quantity, 0) = 0`) -- correct for a
 * long-only holding, wrong for a Leg sold to open. The two sides' realized
 * P&L math is mirrored: a long Leg profits on (exit price − entry avg cost);
 * a short Leg profits on (entry avg credit − exit/buyback price).
 */
function stepLeg(leg: LegFold, tx: TxRow, opens: "BUY" | "SELL"): LegFold {
  const multiplier = multiplierFor(tx.instrument_type);
  if (tx.side === opens) {
    const totalCost = leg.avgPrice * leg.qty + tx.price * tx.quantity;
    const qty = leg.qty + tx.quantity;
    return { qty, avgPrice: qty > 0 ? totalCost / qty : 0, realizedPnl: leg.realizedPnl };
  }
  const closed = Math.min(tx.quantity, leg.qty);
  const pnlDelta =
    opens === "BUY"
      ? (tx.price - leg.avgPrice) * closed * multiplier
      : (leg.avgPrice - tx.price) * closed * multiplier;
  const qty = leg.qty - closed;
  return { qty, avgPrice: qty === 0 ? 0 : leg.avgPrice, realizedPnl: leg.realizedPnl + pnlDelta };
}

/**
 * Determines, for one spread_id's group of Transactions, which strike is the
 * short Leg and which is the long Leg -- or returns null if the group
 * doesn't have the 2-distinct-strikes/opposite-opening-sides shape ADR-0004
 * guarantees for a spread written via POST /:id/credit-spreads. A group can
 * fail this shape in practice if, e.g., DELETE /:id/transactions/:txId
 * removed one Leg's only row, leaving an orphaned single-strike group, or a
 * Leg's spread_id was hand-edited directly in the DB. Rather than drop those
 * Transactions from the Positions, foldPositions falls back to folding
 * them through the ordinary non-spread composite-key path -- degrading
 * gracefully to single-leg OPTION positions instead of losing data.
 */
function classifySpreadGroup(group: TxRow[]): { shortStrike: number; longStrike: number } | null {
  const byStrike = new Map<number, TxRow[]>();
  for (const tx of group) {
    const strike = tx.strike as number;
    const legTxs = byStrike.get(strike) ?? [];
    legTxs.push(tx);
    byStrike.set(strike, legTxs);
  }
  if (byStrike.size !== 2) return null;
  // group is already in chronological (executed_at, id) order (inherited
  // from the ledger, read oldest first), so legTxs[0] is each Leg's opening Transaction.
  const legs = [...byStrike.entries()].map(([strike, legTxs]) => ({ strike, opens: legTxs[0].side }));
  const shortLeg = legs.find((l) => l.opens === "SELL");
  const longLeg = legs.find((l) => l.opens === "BUY");
  if (!shortLeg || !longLeg) return null;
  return { shortStrike: shortLeg.strike, longStrike: longLeg.strike };
}

/**
 * The spread_id the fill import (eodgooch/OpenTerminal#197) gives the Legs of one multi-leg Broker order. Such a
 * group is an order, not an ADR-0004 Credit Spread: it may have up to 4 Legs, mix shares and
 * options, or close a spread opened by an earlier order. So once its Portfolio is unlinked
 * (eodgooch/OpenTerminal#198) it is never folded as a spread group; see brokerCreditSpreadOrder for when it makes
 * a Credit Spread Position.
 */
export const isBrokerOrderGroup = (spreadId: string | null): spreadId is string => spreadId?.startsWith("broker-order:") ?? false;

/**
 * Keys one instrument's Position: by symbol for an EQUITY, or by
 * symbol/option_type/strike/expiration for an OPTION. JSON-encoded (rather
 * than joined with a plain separator) so a symbol can't be crafted to
 * collide with another position's key — e.g. a plain `${symbol}|${strike}`
 * join would let an EQUITY symbol like "AAPL|150|2026-01-01" collide with a
 * real option's key; JSON.stringify of an array with differing lengths/types
 * can't.
 */
function instrumentKey(tx: TxRow): string {
  return tx.instrument_type === "OPTION"
    ? JSON.stringify(["OPTION", tx.symbol, tx.option_type, tx.strike, tx.expiration])
    : JSON.stringify(["EQUITY", tx.symbol]);
}

/** Below this, a signed position's quantity is float residue, and it is flat. */
const FLAT_EPSILON = 1e-9;

/**
 * Advances a position that can be long or short by one Transaction (eodgooch/OpenTerminal#198): a BUY adds to a
 * long position or covers a short one, a SELL reduces a long one or opens or adds to a short
 * one, and one that goes past flat opens the other way at its own price. `qty` is negative
 * while short, and `avgPrice` is the average entry price either way. Used for an instrument
 * with Transactions imported from a Broker, since a Broker account holds short options (the
 * short Leg of a Credit Spread, a covered call), which the long-only fold (stepLeg with
 * opens="BUY") would drop.
 */
function stepSigned(pos: LegFold, tx: TxRow): LegFold {
  const delta = tx.side === "BUY" ? tx.quantity : -tx.quantity;
  // A Broker may fill fractional shares, whose sums carry float residue (0.1 + 0.2 − 0.3).
  const raw = pos.qty + delta;
  const qty = Math.abs(raw) < FLAT_EPSILON ? 0 : raw;
  if (qty === 0 && pos.qty === 0) return pos;
  if (pos.qty === 0 || Math.sign(pos.qty) === Math.sign(delta)) {
    const avgPrice = (pos.avgPrice * Math.abs(pos.qty) + tx.price * tx.quantity) / Math.abs(qty);
    return { qty, avgPrice, realizedPnl: pos.realizedPnl };
  }
  const closed = Math.min(tx.quantity, Math.abs(pos.qty));
  const perUnit = pos.qty > 0 ? tx.price - pos.avgPrice : pos.avgPrice - tx.price;
  const realizedPnl = pos.realizedPnl + perUnit * closed * multiplierFor(tx.instrument_type);
  if (qty === 0) return { qty, avgPrice: 0, realizedPnl };
  // Still on the same side, or flipped past flat to open the other way at this price.
  return { qty, avgPrice: Math.sign(qty) === Math.sign(pos.qty) ? pos.avgPrice : tx.price, realizedPnl };
}

/**
 * The short and long Legs of a Broker order that opened a Credit Spread (eodgooch/OpenTerminal#198): exactly two
 * OPTION instruments, each only sold or only bought, in equal quantities, meeting ADR-0004's
 * invariants (same symbol, option_type and expiration, different strikes, a net credit).
 * Null for any other order: an iron condor, a 3-Leg ratio, shares with an option, a debit
 * spread, or the order that closed a Credit Spread. Only the order's own fills count: a
 * Transaction entered by hand with its spread_id (to close part of it, say) doesn't change
 * what the order was.
 */
function brokerCreditSpreadOrder(group: TxRow[]): { shortKey: string; longKey: string; shortStrike: number; longStrike: number } | null {
  const byKey = new Map<string, TxRow[]>();
  for (const tx of group.filter((t) => t.source === "broker")) byKey.set(instrumentKey(tx), [...(byKey.get(instrumentKey(tx)) ?? []), tx]);
  if (byKey.size !== 2) return null;
  const legs = [...byKey.entries()].map(([key, txs]) => {
    const quantity = txs.reduce((n, t) => n + t.quantity, 0);
    const side = txs.every((t) => t.side === "SELL") ? "SELL" : txs.every((t) => t.side === "BUY") ? "BUY" : null;
    return { key, first: txs[0], side, quantity, price: txs.reduce((n, t) => n + t.price * t.quantity, 0) / quantity };
  });
  const [a, b] = legs;
  if (a.first.instrument_type !== "OPTION" || b.first.instrument_type !== "OPTION") return null;
  if (a.side === null || b.side === null || a.quantity !== b.quantity) return null;
  const asLeg = (l: (typeof legs)[number]) => ({ ...l.first, side: l.side as "BUY" | "SELL", option_type: l.first.option_type as "CALL" | "PUT" | null, price: l.price });
  if (validateCreditSpreadLegs(asLeg(a), asLeg(b)).length > 0) return null;
  const [short, long] = a.side === "SELL" ? [a, b] : [b, a];
  return { shortKey: short.key, longKey: long.key, shortStrike: short.first.strike as number, longStrike: long.first.strike as number };
}

export type SingleLegPosition = {
  symbol: string;
  instrumentType: string;
  optionType: string | null;
  strike: number | null;
  expiration: string | null;
  quantity: number;
  avgCost: number;
  realizedPnl: number;
  multiplier: number;
  /** A Linked Portfolio's Broker-reported mark (eodgooch/OpenTerminal#206), only when the Broker reported one. */
  markPrice?: number;
};

export type CreditSpreadPosition = {
  /** The spread_id its Legs share (ADR-0004), which a Spread Close names (ADR-0022). */
  spreadId: string;
  symbol: string;
  instrumentType: "CREDIT_SPREAD";
  optionType: string | null;
  expiration: string | null;
  shortStrike: number;
  longStrike: number;
  quantity: number;
  shortQuantity: number;
  longQuantity: number;
  netCredit: number;
  maxRisk: number;
  realizedPnl: number;
  multiplier: number;
};

export type Position = SingleLegPosition | CreditSpreadPosition;

/** A Spread Close (ADR-0022): some of a Credit Spread's contracts closed at one net debit per share. */
export type SpreadCloseRow = { spread_id: string; quantity: number; price: number; executed_at: string };

/**
 * The Positions `txs` and `closes` (each oldest first) add up to, as positions.ts folds a
 * manual Portfolio's Transactions and Spread Closes. Kept free of I/O so a Daily Valuation can
 * be backfilled (#57) from the Transactions and Spread Closes up to a past day.
 */
export function foldPositions(txs: readonly TxRow[], closes: readonly SpreadCloseRow[] = []): Position[] {
  // First pass: group by spread_id and classify each group's shape, so the
  // main loop below can decide per-transaction, in one pass, whether to fold
  // it as a spread Leg or through the ordinary composite-key path.
  // The Legs of a multi-leg Broker order (eodgooch/OpenTerminal#197) are kept apart: they fold per instrument, and
  // may make a Credit Spread Position afterwards (eodgooch/OpenTerminal#198).
  const spreadGroups = new Map<string, TxRow[]>();
  const brokerOrders = new Map<string, TxRow[]>();
  for (const tx of txs) {
    if (tx.spread_id == null) continue;
    const groups = isBrokerOrderGroup(tx.spread_id) ? brokerOrders : spreadGroups;
    const group = groups.get(tx.spread_id) ?? [];
    group.push(tx);
    groups.set(tx.spread_id, group);
  }
  const validSpreads = new Map<string, { shortStrike: number; longStrike: number }>();
  for (const [spreadId, group] of spreadGroups) {
    const classified = classifySpreadGroup(group);
    if (classified) validSpreads.set(spreadId, classified);
  }
  // An instrument with Transactions imported from a Broker (an unlinked Portfolio's, eodgooch/OpenTerminal#198)
  // folds long or short, as a Broker account holds it; any other keeps the long-only fold.
  const signedKeys = new Set(
    txs.filter((tx) => tx.source === "broker" && !(tx.spread_id != null && validSpreads.has(tx.spread_id))).map(instrumentKey)
  );

  const positions = new Map<
    string,
    {
      symbol: string;
      instrumentType: string;
      optionType: string | null;
      strike: number | null;
      expiration: string | null;
      qty: number;
      avgCost: number;
      realizedPnl: number;
    }
  >();
  const spreadStates = new Map<
    string,
    {
      symbol: string;
      optionType: string | null;
      expiration: string | null;
      shortStrike: number;
      longStrike: number;
      shortLeg: LegFold;
      longLeg: LegFold;
    }
  >();

  // A Spread Close (ADR-0022) closes `quantity` of a hand-entered spread's paired contracts on
  // both Legs at once, at one net debit: its realized P&L is the paired contracts' net credit
  // (short Leg's average less long Leg's) less that debit. It's folded in time order with the
  // Transactions (a Transaction first on a tie), so it closes what was open when it was made.
  // One naming no spread open then (never opened, or already closed) changes nothing.
  const applyClose = (close: SpreadCloseRow) => {
    const s = spreadStates.get(close.spread_id);
    if (!s) return;
    const closed = Math.min(close.quantity, s.shortLeg.qty, s.longLeg.qty);
    if (!(closed > 0)) return;
    const pnl = (s.shortLeg.avgPrice - s.longLeg.avgPrice - close.price) * closed * OPTION_CONTRACT_MULTIPLIER;
    const shrink = (leg: LegFold): LegFold => {
      const qty = leg.qty - closed;
      return { qty, avgPrice: qty === 0 ? 0 : leg.avgPrice, realizedPnl: leg.realizedPnl };
    };
    s.shortLeg = { ...shrink(s.shortLeg), realizedPnl: s.shortLeg.realizedPnl + pnl };
    s.longLeg = shrink(s.longLeg);
  };
  let nextClose = 0;

  for (const tx of txs) {
    while (nextClose < closes.length && closes[nextClose].executed_at < tx.executed_at) applyClose(closes[nextClose++]);
    const spreadInfo = tx.spread_id != null ? validSpreads.get(tx.spread_id) : undefined;
    if (spreadInfo) {
      let s = spreadStates.get(tx.spread_id as string);
      if (!s) {
        s = {
          symbol: tx.symbol,
          optionType: tx.option_type,
          expiration: tx.expiration,
          shortStrike: spreadInfo.shortStrike,
          longStrike: spreadInfo.longStrike,
          shortLeg: { qty: 0, avgPrice: 0, realizedPnl: 0 },
          longLeg: { qty: 0, avgPrice: 0, realizedPnl: 0 },
        };
        spreadStates.set(tx.spread_id as string, s);
      }
      if (tx.strike === spreadInfo.shortStrike) {
        s.shortLeg = stepLeg(s.shortLeg, tx, "SELL");
      } else {
        s.longLeg = stepLeg(s.longLeg, tx, "BUY");
      }
      continue;
    }

    const key = instrumentKey(tx);
    let p = positions.get(key);
    if (!p) {
      p = {
        symbol: tx.symbol,
        instrumentType: tx.instrument_type,
        optionType: tx.option_type,
        strike: tx.strike,
        expiration: tx.expiration,
        qty: 0,
        avgCost: 0,
        realizedPnl: 0,
      };
      positions.set(key, p);
    }
    // Reuses stepLeg (opens="BUY": every non-spread position, like a spread's
    // long Leg, only ever opens via BUY) instead of re-inlining the same
    // average-cost math a second time.
    const fold = { qty: p.qty, avgPrice: p.avgCost, realizedPnl: p.realizedPnl };
    const stepped = signedKeys.has(key) ? stepSigned(fold, tx) : stepLeg(fold, tx, "BUY");
    p.qty = stepped.qty;
    p.avgCost = stepped.avgPrice;
    p.realizedPnl = stepped.realizedPnl;
  }
  while (nextClose < closes.length) applyClose(closes[nextClose++]);

  // A Broker order that opened a Credit Spread makes one Credit Spread Position of its two
  // instruments, while the short one is still short (or flat) and the long one long (or flat),
  // whatever later orders closed of them (eodgooch/OpenTerminal#198). Each instrument goes into one spread at most,
  // the first such order's. Their paired contracts make the spread, and what is left over on
  // either Leg stays its own Position, so a naked short is never hidden inside a spread.
  const claimed = new Set<string>();
  for (const [spreadId, group] of brokerOrders) {
    const order = brokerCreditSpreadOrder(group);
    if (!order || claimed.has(order.shortKey) || claimed.has(order.longKey)) continue;
    const short = positions.get(order.shortKey);
    const long = positions.get(order.longKey);
    if (!short || !long || short.qty > 0 || long.qty < 0) continue;
    const paired = Math.min(-short.qty, long.qty);
    claimed.add(order.shortKey).add(order.longKey);
    spreadStates.set(spreadId, {
      symbol: short.symbol,
      optionType: short.optionType,
      expiration: short.expiration,
      shortStrike: order.shortStrike,
      longStrike: order.longStrike,
      shortLeg: { qty: paired, avgPrice: short.avgCost, realizedPnl: short.realizedPnl },
      longLeg: { qty: paired, avgPrice: long.avgCost, realizedPnl: long.realizedPnl },
    });
    // What's left over on each Leg, with its realized P&L already counted in the spread. As
    // for a Credit Spread entered by hand, the spread's average prices and realized P&L are
    // its instruments' whole history, including any trades in them outside this order.
    for (const [key, leg, left] of [
      [order.shortKey, short, short.qty + paired],
      [order.longKey, long, long.qty - paired],
    ] as const) {
      positions.set(key, { ...leg, qty: left, avgCost: left === 0 ? 0 : leg.avgCost, realizedPnl: 0 });
    }
  }

  const singleLegPositions = [...positions.values()]
    // A short position (qty < 0, eodgooch/OpenTerminal#198) is held as much as a long one.
    .filter((p) => p.qty !== 0 || p.realizedPnl !== 0)
    .map((p) => ({
      symbol: p.symbol,
      instrumentType: p.instrumentType,
      optionType: p.optionType,
      strike: p.strike,
      expiration: p.expiration,
      quantity: p.qty,
      avgCost: p.avgCost,
      realizedPnl: p.realizedPnl,
      multiplier: multiplierFor(p.instrumentType),
    }));

  const spreadPositions = [...spreadStates]
    .map(([spreadId, s]) => {
      // The remaining *paired* (hedged) quantity is the smaller of the two
      // Legs' own remaining open quantity. If a manually-entered closing
      // Transaction (see the spread_id fix on POST /:id/transactions in routes/portfolio.ts)
      // closed part of only one Leg, the Legs' remaining quantities diverge
      // and the excess on the other Leg is no longer hedged by this spread.
      // `quantity` below is this entry's primary, hedged-size figure (what
      // the acceptance criteria calls "quantity (contracts)"), but
      // shortQuantity/longQuantity are also exposed below so that divergence
      // is never silently hidden -- a caller can always recover each Leg's
      // own remaining size, even though this ticket doesn't attempt to
      // surface the unhedged excess as its own position (that would need a
      // "side" concept the plain OPTION/EQUITY position shape doesn't have
      // today, e.g. to tell a naked short Leg's credit-received basis apart
      // from a long Leg's cost basis -- left for a future ticket).
      const quantity = Math.min(s.shortLeg.qty, s.longLeg.qty);
      // Combined across BOTH Legs' full history, independent of `quantity`
      // above -- a closing Transaction's realized gain/loss doesn't depend
      // on how much of the other Leg is still open.
      const realizedPnl = s.shortLeg.realizedPnl + s.longLeg.realizedPnl;
      const multiplier = OPTION_CONTRACT_MULTIPLIER; // Credit Spreads are OPTION-only (ADR-0004).
      const strikeWidth = Math.abs(s.shortStrike - s.longStrike);
      // net_credit and max_risk are scaled to `quantity` -- the contracts
      // still open on BOTH Legs right now -- not to the spread's original
      // entry quantity. Once a partial close has realized P&L on part of a
      // Leg, that slice's risk is already resolved (and already counted in
      // realizedPnl above); max risk should describe what's still at stake
      // on the remaining paired contracts going forward, not the historical
      // trade size. Each Leg's avgPrice is already an average over that
      // Leg's own remaining open quantity (same average-cost convention as
      // the rest of this file), so scaling both by the shared `quantity`
      // keeps net credit and max risk on the same per-contract basis as the
      // position itself.
      const netCredit = (s.shortLeg.avgPrice - s.longLeg.avgPrice) * multiplier * quantity;
      const maxRisk = strikeWidth * multiplier * quantity - netCredit;
      return {
        spreadId,
        symbol: s.symbol,
        instrumentType: "CREDIT_SPREAD" as const,
        optionType: s.optionType,
        expiration: s.expiration,
        shortStrike: s.shortStrike,
        longStrike: s.longStrike,
        quantity,
        shortQuantity: s.shortLeg.qty,
        longQuantity: s.longLeg.qty,
        netCredit,
        maxRisk,
        realizedPnl,
        multiplier,
      };
    })
    // Same drop convention as the single-leg positions above: a spread with
    // no remaining paired quantity and no net realized P&L contributes
    // nothing and is omitted; a fully-closed spread with nonzero realized
    // P&L still appears (quantity 0) so that gain/loss isn't hidden.
    .filter((p) => p.quantity > 0 || p.realizedPnl !== 0);

  return [...singleLegPositions, ...spreadPositions];
}

/** A Portfolio's ledger, oldest first: what its Positions are folded from. */
export interface Ledger {
  transactions: readonly TxRow[];
  spreadCloses: readonly SpreadCloseRow[];
}

/** The ET trading day (YYYY-MM-DD) a Transaction's or Spread Close's `executed_at` falls on. */
export function transactionDay(executedAt: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(executedAt)) return executedAt;
  // An instant (with Z or an offset) is dated on the ET wall clock; a bare local time by its own date.
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(executedAt)) {
    const at = new Date(executedAt);
    if (!Number.isNaN(at.getTime())) return etClock(at).date;
  }
  return executedAt.slice(0, 10);
}

/**
 * The Positions `ledger` adds up to at the end of `day` (YYYY-MM-DD, ET): its Transactions and
 * Spread Closes dated on or before it (transactionDay), folded as foldPositions folds them.
 */
export function positionsAsOf(ledger: Ledger, day: string): Position[] {
  const { transactions, spreadCloses } = datedLedger(ledger);
  return foldPositions(
    transactions.filter((t) => t.day <= day).map((t) => t.row),
    spreadCloses.filter((c) => c.day <= day).map((c) => c.row)
  );
}

/** Each of a ledger's rows with its transactionDay, worked out once per ledger read however many days it is folded on. */
const dated = new WeakMap<Ledger, { transactions: Array<{ row: TxRow; day: string }>; spreadCloses: Array<{ row: SpreadCloseRow; day: string }> }>();
function datedLedger(ledger: Ledger) {
  let found = dated.get(ledger);
  if (!found) {
    found = {
      transactions: ledger.transactions.map((row) => ({ row, day: transactionDay(row.executed_at) })),
      spreadCloses: ledger.spreadCloses.map((row) => ({ row, day: transactionDay(row.executed_at) })),
    };
    dated.set(ledger, found);
  }
  return found;
}
