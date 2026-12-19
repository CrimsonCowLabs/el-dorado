// Option Expiry (ADR-0025): an option still open in a manual Portfolio at the close of its
// expiration day leaves it through the ledger, so Positions, Holdings, realized P&L, the Audit Log
// and the Daily Valuation all agree that it is gone. Before this, nothing on the Positions path
// handled expiration: an expired option stayed open until someone recorded its close.
//
// The underlying's daily close on the expiration day (or the last trading day before it, when the
// expiration isn't one) decides the outcome:
// - Worth nothing (every Leg out of the money): written at once, as a Recorded Fill is (ADR-0023),
//   an `applied` pending_actions row the user can undo from the Pending Actions panel. A
//   hand-entered Credit Spread gets a Spread Close at net debit 0 for its open contracts; a lone
//   option a closing Transaction at 0 (SELL to close a long one, BUY to close a short one).
// - In the money (any Leg with intrinsic value): proposed as a Pending Action to confirm, a
//   CLOSE_SPREAD at the intrinsic net debit (capped at the strikes' width) or an ADD closing
//   Transaction at intrinsic, since what was assigned or exercised is the Broker's to say.
// Either is dated at the expiration day's close by the market calendar (ADR-0012). With no close
// for the underlying yet nothing is written: the job's retries or its next run settle it. Each
// open contract is settled once: an expiry the user undid, rejected or hasn't answered is never
// written or proposed again.
//
// A Linked Portfolio is left alone: its Positions are what its Broker reports (ADR-0011), and the
// Broker removes an expired option itself.
import { coreHours, EQUITY_SESSION_MINUTES, etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { writeAuditLog } from "./audit.js";
import { db } from "./db.js";
import { insertAiSpreadClose, insertAiTransaction } from "./ledgerWrites.js";
import { insertPendingAction } from "./llm/transactionTools.js";
import { PORTFOLIO_USER_SQL, portfolioUser } from "./portfolioOwnership.js";
import { isBrokerOrderGroup } from "./positionsFold.js";
import { portfolioHoldings, type CreditSpreadPosition, type Position, type SingleLegPosition } from "./positions.js";
import type { SpreadClose } from "./schemas/spreadClose.js";
import type { Tx } from "./schemas/transaction.js";

/** An underlying's daily close on a day (YYYY-MM-DD, ET), or null when there's none. */
export type CloseOn = (symbol: string, day: string) => number | null;

/** What expiry does to one open option or Credit Spread: written at once when worthless, else proposed. */
export type ExpiryDecision = { key: string; worthless: boolean; summary: string } & (
  | { operation: "CLOSE_SPREAD"; close: SpreadClose; spread: CreditSpreadPosition }
  | { operation: "ADD"; tx: Tx }
);

const DAY_MS = 86_400_000;
const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** Core hours of an ET date, read at its midday. */
const coreHoursOn = (day: string) => coreHours(new Date(`${day}T17:00:00Z`));

/** The trading day whose close settles an option expiring on `expiration`: that day, or the last trading day before it. */
export function settlementDay(expiration: string): string {
  let day = expiration;
  for (let i = 0; i < 10 && coreHoursOn(day) === null; i++) day = shiftDay(day, -1);
  return day;
}

/** The instant of a trading day's core close (16:00 ET, 13:00 on an early close), as an ISO string. */
export function closeInstant(day: string): string {
  const close = coreHoursOn(day)?.close ?? EQUITY_SESSION_MINUTES.coreClose;
  for (const offsetHours of [5, 4]) {
    const at = new Date(Date.parse(`${day}T00:00:00Z`) + (close + offsetHours * 60) * 60_000);
    const et = etClock(at);
    if (et.date === day && et.minutes === close) return at.toISOString();
  }
  return new Date(Date.parse(`${day}T00:00:00Z`) + (close + 5 * 60) * 60_000).toISOString();
}

/** A contract's intrinsic value per share at an underlying's close. */
function intrinsic(optionType: string | null, strike: number, close: number): number | null {
  const type = optionType?.toUpperCase();
  if (type === "CALL") return Math.max(0, close - strike);
  if (type === "PUT") return Math.max(0, strike - close);
  return null;
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

function spreadDecision(s: CreditSpreadPosition, close: number, day: string): ExpiryDecision | null {
  const short = intrinsic(s.optionType, s.shortStrike, close);
  const long = intrinsic(s.optionType, s.longStrike, close);
  if (short === null || long === null) return null;
  const width = Math.abs(s.shortStrike - s.longStrike);
  const netDebit = round(Math.min(width, Math.max(0, short - long)));
  const worthless = short === 0 && long === 0;
  const name = `${s.symbol} ${s.expiration} ${s.shortStrike}/${s.longStrike} ${s.optionType ?? ""}`.trim();
  return {
    key: `spread:${s.spreadId}`,
    worthless,
    summary: worthless
      ? `${s.quantity} ${name} spread expired worthless (${s.symbol} closed at ${close})`
      : `${s.quantity} ${name} spread expired in the money (${s.symbol} closed at ${close}): close at ${netDebit} net debit`,
    operation: "CLOSE_SPREAD",
    close: { spread_id: s.spreadId, quantity: s.quantity, price: netDebit, executed_at: closeInstant(day) },
    spread: s,
  };
}

/** A lone option's (or a Broker order Leg's) expiry: closed by the opposite side at its intrinsic value. */
function optionDecision(o: Pick<SingleLegPosition, "symbol" | "optionType" | "strike" | "expiration" | "quantity">, close: number, day: string): ExpiryDecision | null {
  if (o.strike === null || o.quantity === 0) return null;
  const value = intrinsic(o.optionType, o.strike, close);
  if (value === null) return null;
  const worthless = value === 0;
  const side = o.quantity > 0 ? "SELL" : "BUY";
  const quantity = Math.abs(o.quantity);
  const name = `${o.symbol} ${o.expiration} ${o.strike} ${o.optionType}`;
  return {
    key: `option:${o.symbol.toUpperCase()}|${o.optionType}|${o.strike}|${o.expiration}`,
    worthless,
    summary: worthless
      ? `${quantity} ${name} expired worthless (${o.symbol} closed at ${close})`
      : `${quantity} ${name} expired in the money (${o.symbol} closed at ${close}): ${side} to close at ${round(value)}`,
    operation: "ADD",
    tx: {
      symbol: o.symbol.toUpperCase(),
      side,
      quantity,
      price: round(value),
      executed_at: closeInstant(day),
      instrument_type: "OPTION",
      option_type: o.optionType as "CALL" | "PUT",
      strike: o.strike,
      expiration: o.expiration,
      spread_id: null,
    },
  };
}

/**
 * What expiry does to `positions` once every close through `through` (YYYY-MM-DD, ET) is in: one
 * decision per open option or hand-entered Credit Spread whose settlement day is on or before it
 * and whose underlying has a close that day. A Broker order's Credit Spread (`broker-order:`)
 * can't take a Spread Close, so its two Legs are closed as lone options are.
 */
export function expiryDecisions(positions: readonly Position[], through: string, closeOn: CloseOn): ExpiryDecision[] {
  const decisions: ExpiryDecision[] = [];
  for (const p of positions) {
    if (p.expiration === null || p.quantity === 0) continue;
    const day = settlementDay(p.expiration);
    if (day > through) continue;
    const close = closeOn(p.symbol.toUpperCase(), day);
    if (close === null) continue;
    if (p.instrumentType === "CREDIT_SPREAD") {
      const s = p as CreditSpreadPosition;
      if (!isBrokerOrderGroup(s.spreadId)) {
        const d = spreadDecision(s, close, day);
        if (d) decisions.push(d);
        continue;
      }
      for (const [strike, quantity] of [
        [s.shortStrike, -s.quantity],
        [s.longStrike, s.quantity],
      ] as const) {
        const d = optionDecision({ symbol: s.symbol, optionType: s.optionType, strike, expiration: s.expiration, quantity }, close, day);
        if (d) decisions.push(d);
      }
      continue;
    }
    if (p.instrumentType !== "OPTION") continue;
    const d = optionDecision(p as SingleLegPosition, close, day);
    if (d) decisions.push(d);
  }
  return decisions;
}

/** The underlyings of a Portfolio's open options settling on or before `through`, each with its settlement day. */
export function expiringUnderlyings(portfolioId: number, through: string): Array<{ symbol: string; day: string }> {
  const h = portfolioHoldings(portfolioId);
  if (!h || h.linked) return [];
  return h.positions
    .filter((p) => (p.instrumentType === "OPTION" || p.instrumentType === "CREDIT_SPREAD") && p.expiration !== null && p.quantity !== 0)
    .map((p) => ({ symbol: p.symbol.toUpperCase(), day: settlementDay(p.expiration as string) }))
    .filter((u) => u.day <= through);
}

/** Whether an expiry with this key was already written or proposed in the Portfolio, whatever became of it. */
function alreadySettled(portfolioId: number, key: string): boolean {
  return db.prepare("SELECT 1 FROM pending_actions WHERE portfolio_id = ? AND json_extract(payload, '$.option_expiry') = ? LIMIT 1").get(portfolioId, key) !== undefined;
}

/** Writes a worthless expiry at once: its `applied` pending_actions row, its Audit Log Entry and its ledger row. */
function recordWorthless(portfolioId: number, d: ExpiryDecision): number {
  const payload =
    d.operation === "CLOSE_SPREAD"
      ? {
          ...d.close,
          symbol: d.spread.symbol,
          option_type: d.spread.optionType,
          expiration: d.spread.expiration,
          short_strike: d.spread.shortStrike,
          long_strike: d.spread.longStrike,
          option_expiry: d.key,
        }
      : { ...d.tx, option_expiry: d.key };
  const info = db
    .prepare(
      `INSERT INTO pending_actions (portfolio_id, user_id, operation, status, resolved_at, transaction_id, payload)
       VALUES (?, ${PORTFOLIO_USER_SQL}, ?, 'applied', datetime('now'), NULL, ?)`
    )
    .run(portfolioId, portfolioId, d.operation, JSON.stringify(payload));
  const id = Number(info.lastInsertRowid);
  writeAuditLog({
    userId: portfolioUser(portfolioId),
    eventType: "pending_action",
    summary: `recorded ${d.operation} at its expiration (pending action #${id}): ${d.summary}`,
    detail: { action: "applied", operation: d.operation, pendingActionId: id, payload },
  });
  if (d.operation === "CLOSE_SPREAD") insertAiSpreadClose(portfolioId, d.close, id);
  else insertAiTransaction(portfolioId, d.tx, id);
  return id;
}

/** Proposes an in-the-money expiry as a Pending Action for the user to confirm. */
function proposeInTheMoney(portfolioId: number, d: ExpiryDecision): number {
  if (d.operation === "CLOSE_SPREAD") {
    return insertPendingAction(portfolioId, "CLOSE_SPREAD", null, {
      ...d.close,
      symbol: d.spread.symbol,
      option_type: d.spread.optionType,
      expiration: d.spread.expiration,
      short_strike: d.spread.shortStrike,
      long_strike: d.spread.longStrike,
      option_expiry: d.key,
    });
  }
  return insertPendingAction(portfolioId, "ADD", null, { ...d.tx, option_expiry: d.key });
}

/**
 * Settles every option of a manual Portfolio whose settlement day's close, on or before `through`,
 * is known from `closeOn`: writes the worthless ones and proposes the rest, each once, in one db
 * transaction. Returns the pending_actions ids it wrote (`recorded`) and proposed. Nothing for a
 * Linked Portfolio or no such Portfolio.
 */
export function settleExpiredOptions(portfolioId: number, through: string, closeOn: CloseOn): { recorded: number[]; proposed: number[] } {
  return db.transaction(() => {
    const recorded: number[] = [];
    const proposed: number[] = [];
    const h = portfolioHoldings(portfolioId);
    if (!h || h.linked) return { recorded, proposed };
    for (const d of expiryDecisions(h.positions, through, closeOn)) {
      if (alreadySettled(portfolioId, d.key)) continue;
      if (d.worthless) recorded.push(recordWorthless(portfolioId, d));
      else proposed.push(proposeInTheMoney(portfolioId, d));
    }
    return { recorded, proposed };
  })();
}
