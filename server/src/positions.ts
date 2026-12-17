// Positions (#108): what a Portfolio holds. The one place its open and closed Positions, its cash
// and whether it is Linked come from, for the Portfolio routes, Holdings, the Daily Valuation
// paths and Positions Import alike.
//
// - A manual Portfolio's Positions are folded from its ledger, its Transactions and Spread Closes,
//   by the average-cost method (positionsFold.ts); its cash is its Cash Balance (ADR-0019).
// - A Linked Portfolio's Positions and cash are its Broker's last-synced report (ADR-0011): its
//   ledger of imported fills is history, not what it holds.
//
// Reading never calls a Broker. A caller that wants a Linked Portfolio current first awaits
// syncFromBroker, then reads; one that doesn't (Holdings, a Positions Import, anything inside a
// database transaction) just reads, and gets the last sync. That is the one way the sync is chosen.
//
// Every Position is answered, a closed one (quantity 0) included for its realized P&L, as the
// Positions endpoint reports it; a caller that values or lists what is held skips those
// (dailyValuation.ts's openPositions).
import { portfolioCash } from "./cashBalance.js";
import { heldPairKey } from "./creditSpreadScanner.js";
import { db } from "./db.js";
import { linkedPositions, syncLinkedPortfolio } from "./linkedPortfolios.js";
import { brokerRegistry } from "./plugins/brokers.js";
import { usersPortfolios } from "./portfolioOwnership.js";
import { foldPositions, isBrokerOrderGroup, positionsAsOf, type CreditSpreadPosition, type Ledger, type Position, type SpreadCloseRow, type TxRow } from "./positionsFold.js";

export {
  foldPositions,
  positionsAsOf,
  transactionDay,
  type CreditSpreadPosition,
  type Ledger,
  type Position,
  type SingleLegPosition,
  type SpreadCloseRow,
  type TxRow,
} from "./positionsFold.js";

/** A Portfolio's cash and whether it is Linked, as portfolioCashAndLink answers them. */
export interface PortfolioCashAndLink {
  portfolioId: number;
  /** Whether it is a Linked Portfolio, whose Positions and cash are its Broker's last-synced report. */
  linked: boolean;
  /** A manual Portfolio's Cash Balance, or a Linked one's cash as its Broker last reported it (0 before its first sync). */
  cash: number;
  /** When its cash was last set (manual) or synced (Linked), or null if never. */
  cashAsOf: string | null;
}

/** What a Portfolio holds, as portfolioHoldings answers it: its cash and link, and its Positions. */
export interface PortfolioHoldings extends PortfolioCashAndLink {
  /** Every Position, a closed one (quantity 0) included for its realized P&L. */
  positions: Position[];
}

/**
 * A Portfolio's cash, when it was set or synced, and whether it is Linked, without folding its
 * Positions; read as portfolioHoldings reads them. Null for no such Portfolio.
 */
export function portfolioCashAndLink(portfolioId: number | string): PortfolioCashAndLink | null {
  const cash = portfolioCash(portfolioId);
  if (cash === null) return null;
  return { portfolioId: Number(portfolioId), linked: linkedPositions(portfolioId) !== null, cash: cash.cash, cashAsOf: cash.asOf };
}

/**
 * Syncs a Linked Portfolio's Positions and balances from its Broker. True when the Portfolio is
 * now current: always for a manual one (no Broker is called), and for a Linked one when its Broker
 * was reached. When it wasn't (its Plugin is off, it failed or timed out), false, and its last
 * sync is kept. Never throws.
 */
export async function syncFromBroker(portfolioId: number | string): Promise<boolean> {
  if (linkedPositions(portfolioId) === null) return true;
  return syncLinkedPortfolio(brokerRegistry, portfolioId);
}

/**
 * What a Portfolio holds now, or with `asOf` (YYYY-MM-DD, ET) at the end of that day: its
 * Positions folded from the Transactions and Spread Closes dated on or before it. A Cash Balance
 * has no past, so `cash` is the current one either way. Reads only, never a Broker: a Linked
 * Portfolio is read at its last sync (see syncFromBroker). Null for no such Portfolio, and for a
 * Linked Portfolio `asOf` a day, since its past Positions are known only to its Broker.
 */
export function portfolioHoldings(portfolioId: number | string, { asOf }: { asOf?: string } = {}): PortfolioHoldings | null {
  const cash = portfolioCashAndLink(portfolioId);
  if (cash === null) return null;
  if (cash.linked) return asOf === undefined ? { ...cash, positions: linkedPositions(portfolioId) ?? [] } : null;
  const ledger = portfolioLedger(portfolioId);
  return { ...cash, positions: asOf === undefined ? foldPositions(ledger.transactions, ledger.spreadCloses) : positionsAsOf(ledger, asOf) };
}

/** A Portfolio's Positions now, as portfolioHoldings answers them: none for no such Portfolio. */
const positionsOf = (portfolioId: number | string): Position[] => portfolioHoldings(portfolioId)?.positions ?? [];

/**
 * A Portfolio's ledger, oldest first: its Transactions and Spread Closes. For folding a manual
 * Portfolio on many past days (positionsAsOf) after reading it once. Empty for no such Portfolio.
 */
export function portfolioLedger(portfolioId: number | string): Ledger {
  return {
    transactions: db.prepare("SELECT * FROM transactions WHERE portfolio_id = ? ORDER BY executed_at, id").all(portfolioId) as TxRow[],
    spreadCloses: db
      .prepare("SELECT spread_id, quantity, price, executed_at FROM spread_closes WHERE portfolio_id = ? ORDER BY executed_at, id")
      .all(portfolioId) as SpreadCloseRow[],
  };
}

/** Whether a Credit Spread Position still has contracts open on both Legs. */
const isOpenSpread = (p: Position): p is CreditSpreadPosition => p.instrumentType === "CREDIT_SPREAD" && p.quantity > 0;

/**
 * The open, hand-entered Credit Spread Position `spreadId` names in a Portfolio, the only kind a
 * Spread Close can close: a Broker order's spread (`broker-order:`) is closed by the Broker's own
 * fills. Undefined if there is none, or none still open.
 */
export function openHandEnteredSpread(portfolioId: number | string, spreadId: string): CreditSpreadPosition | undefined {
  if (isBrokerOrderGroup(spreadId)) return undefined;
  return positionsOf(portfolioId).find((p): p is CreditSpreadPosition => isOpenSpread(p) && p.spreadId === spreadId);
}

/**
 * The open Credit Spread Position in a Portfolio with this symbol, expiration and strikes, the
 * natural key a caller names one by (Positions have no stored id). Undefined if there is none;
 * "closed" for one whose contracts are all closed.
 */
export function creditSpreadPosition(
  portfolioId: number | string,
  key: { symbol: string; expiration: string; shortStrike: number; longStrike: number }
): CreditSpreadPosition | "closed" | undefined {
  const spread = positionsOf(portfolioId).find(
    (p): p is CreditSpreadPosition =>
      p.instrumentType === "CREDIT_SPREAD" &&
      p.symbol === key.symbol &&
      p.expiration === key.expiration &&
      (p as CreditSpreadPosition).shortStrike === key.shortStrike &&
      (p as CreditSpreadPosition).longStrike === key.longStrike
  );
  if (spread === undefined) return undefined;
  return spread.quantity > 0 ? spread : "closed";
}

/** Names every User's Portfolios, for a server-wide sweep, where a User's id would name only theirs. */
export const EVERY_USER = "every User";

/**
 * Every open Credit Spread Position with an expiration across `whose` Portfolios (ADR-0021, #61):
 * one User's id, or EVERY_USER for the server's own sweeps (issue eodgooch/OpenTerminal#94's
 * scheduled management evaluation). A fully closed spread kept for its realized P&L isn't held:
 * it must not block the scanner from re-surfacing its ticker/expiration, nor be re-evaluated.
 */
export function allOpenCreditSpreadPositions(whose: number | typeof EVERY_USER): Array<{ portfolioId: number; position: CreditSpreadPosition }> {
  const portfolioIds =
    whose === EVERY_USER
      ? (db.prepare("SELECT id FROM portfolios").all() as Array<{ id: number }>).map((p) => p.id)
      : usersPortfolios(whose).map((p) => p.id);
  return portfolioIds.flatMap((portfolioId) =>
    positionsOf(portfolioId)
      .filter(isOpenSpread)
      .filter((position) => position.expiration !== null)
      .map((position) => ({ portfolioId, position }))
  );
}

/**
 * Open Credit Spread Positions across `whose` Portfolios as a skip-set of "symbol:expiration"
 * pairs (creditSpreadScanner.ts's heldPairKey): issue eodgooch/OpenTerminal#90's bulk universe
 * scan must not re-surface a candidate on a ticker/expiration already held as a Credit Spread.
 * `whose` is a User's id for a scan run for them, or EVERY_USER for the server's one daily scan.
 */
export function heldCreditSpreadPairs(whose: number | typeof EVERY_USER): Set<string> {
  return new Set(allOpenCreditSpreadPositions(whose).map(({ position }) => heldPairKey(position.symbol, position.expiration as string)));
}
