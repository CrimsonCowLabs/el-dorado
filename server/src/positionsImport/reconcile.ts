// Reconciling one account of a positions file with its manual Portfolio (ADR-0024, #103): the
// adjusting Transactions that bring each Position to the file's quantity and total cost basis,
// the Cash Balance its cash rows set, and the rows it can't value, skipped with the reason. It
// never deletes: a Position the file no longer lists is sold. Pure, so the preview and the apply
// plan the same changes from the same inputs.
import type { PositionsRow } from "./format.js";

/** A stock or fund the Portfolio holds now: its quantity and total cost basis. */
export type Held = { symbol: string; quantity: number; totalCost: number };

/** One adjusting Transaction and the change it makes to its Position's quantity. */
export type PlannedChange = {
  /** `added` a new holding, `increased` or `decreased` one held, `closed` one the file no longer lists. */
  kind: "added" | "increased" | "decreased" | "closed";
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  from: number;
  to: number;
};

export type SkippedRow = { symbol: string; description: string; reason: string };

export type AccountPlan = {
  changes: PlannedChange[];
  /** The Cash Balance's change, or null when the file has no cash row or it says what's there. */
  cash: { from: number; to: number } | null;
  skipped: SkippedRow[];
};

/** Quantities closer than this are the same: the file writes at most a few decimals. */
const EPSILON = 1e-6;
const tidy = (n: number) => Math.round(n * 1e9) / 1e9;
const cents = (n: number) => Math.round(n * 100) / 100;

/** Why a row isn't imported, or null for a holding or cash row it can use. */
function skipReason(row: PositionsRow): string | null {
  switch (row.kind) {
    case "option":
      return "an option: options aren't imported yet";
    case "other":
      return "not a holding";
    case "cash":
      return row.currentValue === null ? "a cash row with no value" : null;
    case "security":
      if (row.lastPrice === null) return "no price (delisted or not traded)";
      if (row.quantity === null || row.quantity <= 0) return "no quantity";
      return null;
  }
}

/**
 * The changes that make a Portfolio holding `held` with Cash Balance `cash` match one account's
 * `rows`. A holding the file no longer lists is sold at `lastKnownPrice` for it, else at its
 * average cost. Each new holding comes first in file order, then closed ones in `held` order.
 */
export function reconcileAccount({
  rows,
  held,
  cash,
  lastKnownPrice,
}: {
  rows: readonly PositionsRow[];
  held: readonly Held[];
  cash: number;
  lastKnownPrice: (symbol: string) => number | null;
}): AccountPlan {
  const skipped: SkippedRow[] = [];
  const listed = new Set<string>();
  let fileCash: number | null = null;
  // The file's holdings by symbol, a symbol listed twice (Cash and Margin) added up.
  const wanted = new Map<string, { quantity: number; costBasisTotal: number | null; lastPrice: number }>();
  for (const row of rows) {
    const symbol = row.symbol.toUpperCase();
    listed.add(symbol);
    const reason = skipReason(row);
    if (reason !== null) {
      skipped.push({ symbol: row.symbol, description: row.description, reason });
      continue;
    }
    if (row.kind === "cash") {
      fileCash = cents((fileCash ?? 0) + (row.currentValue as number));
      continue;
    }
    const quantity = row.quantity as number;
    const cost = row.costBasisTotal ?? (row.averageCostBasis !== null ? row.averageCostBasis * quantity : null);
    const before = wanted.get(symbol);
    wanted.set(symbol, {
      quantity: tidy((before?.quantity ?? 0) + quantity),
      costBasisTotal: before === undefined ? cost : before.costBasisTotal === null || cost === null ? null : before.costBasisTotal + cost,
      lastPrice: row.lastPrice as number,
    });
  }

  const holding = new Map(held.map((h) => [h.symbol.toUpperCase(), h]));
  const changes: PlannedChange[] = [];
  for (const [symbol, want] of wanted) {
    const have = holding.get(symbol);
    const from = have?.quantity ?? 0;
    const diff = tidy(want.quantity - from);
    if (Math.abs(diff) < EPSILON) continue;
    if (diff > 0) {
      // Priced so the total cost basis becomes the file's; at the last price when it has none.
      const price = want.costBasisTotal === null ? want.lastPrice : Math.max(0, (want.costBasisTotal - (have?.totalCost ?? 0)) / diff);
      changes.push({ kind: have ? "increased" : "added", symbol, side: "BUY", quantity: diff, price: tidy(price), from, to: want.quantity });
    } else {
      changes.push({ kind: "decreased", symbol, side: "SELL", quantity: -diff, price: want.lastPrice, from, to: want.quantity });
    }
  }
  for (const [symbol, have] of holding) {
    if (listed.has(symbol) || have.quantity < EPSILON) continue;
    const price = lastKnownPrice(symbol) ?? have.totalCost / have.quantity;
    changes.push({ kind: "closed", symbol, side: "SELL", quantity: have.quantity, price: tidy(price), from: have.quantity, to: 0 });
  }

  return { changes, cash: fileCash === null || Math.abs(fileCash - cash) < 0.005 ? null : { from: cash, to: fileCash }, skipped };
}

/** Whether a plan changes nothing: the same file again, or one that says what's there. */
export const noChanges = (plan: AccountPlan) => plan.changes.length === 0 && plan.cash === null;
