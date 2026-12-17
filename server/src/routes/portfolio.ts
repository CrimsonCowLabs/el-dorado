import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../db.js";
import { accountTypeGroupOf, accountTypeSchema, DEFAULT_ACCOUNT_TYPE, type AccountType } from "../accountTypes.js";
import { txSchema } from "../schemas/transaction.js";
import { creditSpreadRequestSchema, validateCreditSpreadLegs } from "../schemas/creditSpread.js";
import { heldPairKey } from "../creditSpreadScanner.js";
import { getOptionChain } from "./market.js";
import { evaluateCreditSpreadPosition } from "../creditSpreadManagement.js";
import { parseNumericQueryParam } from "../queryParsing.js";
import { brokerRegistry } from "../plugins/brokers.js";
import { cashBalanceSchema, LINKED_PORTFOLIO_CASH, portfolioCash, setCashBalance } from "../cashBalance.js";
import { fetchPrices, portfolioValue } from "../portfolioValues.js";
import { holdings } from "../holdings.js";
import { currentUser } from "../auth.js";
import { onlyOwnPortfolio, PORTFOLIO_USER_SQL, usersPortfolios } from "../portfolioOwnership.js";
// Linked Portfolios (ADR-0011, eodgooch/OpenTerminal#196): refuseIfLinked guards every hand-entered ledger write.
import {
  allPortfolioLinks,
  isLinkedPortfolio,
  linkAccount,
  refuseIfLinked,
  linkedBalances,
  linkedPositions,
  syncLinkedPortfolio,
  unlinkPortfolio,
  viewLink,
} from "../linkedPortfolios.js";
// A Linked Portfolio's Transactions are imported from its Broker's fills (eodgooch/OpenTerminal#197).
import { catchUpFills, importOlderFills } from "../linkedPortfolioFills.js";
import { portfolioImportInfo } from "../positionsImport/service.js";

export const portfolioRouter = Router();

// Every route under one Portfolio, /:id/..., is for one of the current User's own (ADR-0021, #61).
portfolioRouter.param("id", onlyOwnPortfolio);

// Each Portfolio with its `link` to a Broker account (ADR-0011, eodgooch/OpenTerminal#196), or null for a manual one.
// A link says whether its Broker is available (eodgooch/OpenTerminal#198): while its Plugin is off, it isn't.
const linkOf = (portfolioId: number, links = allPortfolioLinks()) => {
  const link = links.get(portfolioId);
  return link ? viewLink(brokerRegistry, link) : null;
};
// A Portfolio as the API lists it: with its Account Type (ADR-0019, #54), its link, and a manual
// one's Cash Balance and when it was last set (#55); null for a Linked one, whose cash its Broker reports.
// With `positionsImport` (ADR-0024, #103): the broker account a Positions Import matches it by,
// masked, and its latest import, which can be undone; null until a positions file's account is matched to it.
type PortfolioRow = {
  id: number;
  name: string;
  created_at: string;
  account_type: AccountType;
  cash_balance: number;
  cash_updated_at: string | null;
  broker_account_number: string | null;
};
const PORTFOLIO_ROW_SQL = "SELECT id, name, created_at, account_type, cash_balance, cash_updated_at, broker_account_number FROM portfolios";
const viewPortfolio = ({ account_type, cash_balance, cash_updated_at, broker_account_number, ...p }: PortfolioRow, links = allPortfolioLinks()) => {
  const link = linkOf(p.id, links);
  return {
    ...p,
    accountType: account_type,
    cashBalance: link ? null : cash_balance,
    cashUpdatedAt: link ? null : cash_updated_at,
    link,
    positionsImport: portfolioImportInfo({ id: p.id, broker_account_number }),
  };
};
portfolioRouter.get("/", (req, res) => {
  const links = allPortfolioLinks();
  const rows = db.prepare(`${PORTFOLIO_ROW_SQL} WHERE user_id = ? ORDER BY id`).all(currentUser(req).id) as PortfolioRow[];
  res.json(rows.map((row) => viewPortfolio(row, links)));
});

/**
 * GET /values (ADR-0019, #55): each of the User's Portfolios' value, oldest first: its Positions' market value
 * plus its cash (see portfolioValues.ts), with when its cash was last set or synced. Linked
 * Portfolios are synced from their Brokers first, and keep their last sync when one can't be
 * reached. The Accounts page totals these into the balance and its Account Type groups.
 */
portfolioRouter.get("/values", async (req, res) => {
  const { portfolios, prices } = await pricedPortfolios(usersPortfolios(currentUser(req).id));
  res.json(portfolios.map((p) => portfolioValue(p, prices)));
});

/**
 * GET /holdings[?group=taxable|retirement|other] (#104): the Accounts page's Holdings, every
 * Position across the User's Portfolios, or only those of one Account Type group's, a stock or
 * fund held in several merged into one row, with one cash row (see holdings.ts). Priced as
 * GET /values is, so the rows total what that group's tile shows. A Linked Portfolio is read at
 * its last sync, not synced again: the page asks for its values alongside, which syncs it, and
 * two syncs a minute would double the Broker calls and race each other. 400 for a group that
 * isn't one.
 */
portfolioRouter.get("/holdings", async (req, res) => {
  const group = z.enum(["taxable", "retirement", "other"]).optional().safeParse(req.query.group);
  if (!group.success) return res.status(400).json({ error: "group must be taxable, retirement or other" });
  const shown = usersPortfolios(currentUser(req).id).filter((p) => group.data === undefined || accountTypeGroupOf(p.accountType) === group.data);
  const links = allPortfolioLinks();
  const { portfolios, prices } = await pricedPortfolios(shown, { sync: false });
  res.json(holdings(portfolios.map((p) => ({ ...p, linked: links.has(p.id) })), prices));
});

/**
 * Portfolios with their Positions and cash and the live prices of all their Positions (#55,
 * shared with Holdings since #104). With `sync` (the default), Linked ones are synced from their
 * Brokers first, keeping their last sync when one can't be reached; without, read at their last sync.
 */
async function pricedPortfolios<P extends { id: number }>(list: readonly P[], { sync = true } = {}) {
  if (sync) await Promise.all(list.map((p) => syncLinkedPortfolio(brokerRegistry, p.id)));
  const portfolios = list.map((p) => {
    const { cash, asOf } = portfolioCash(p.id) ?? { cash: 0, asOf: null };
    return { ...p, positions: computePositions(p.id), cash, cashAsOf: asOf };
  });
  const prices = await fetchPrices(portfolios.flatMap((p) => p.positions));
  return { portfolios, prices };
}

/**
 * POST /linked (ADR-0011, eodgooch/OpenTerminal#196): links one account at a registered Broker as a new Linked
 * Portfolio, named `name` or after the Broker and account, syncs its Positions and balances
 * from the Broker, and imports the last 365 days of its fills as Transactions (eodgooch/OpenTerminal#197). A failed
 * import still links: the server's fill importer tries again on its next round. Its Account Type
 * is the one the picker sends, as the user confirmed it (#54), or else the account's own.
 */
portfolioRouter.post("/linked", async (req, res) => {
  const parsed = z
    .object({
      brokerId: z.string().min(1),
      accountId: z.string().min(1),
      name: z.string().min(1).max(64).optional(),
      accountType: accountTypeSchema.optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  const result = await linkAccount(brokerRegistry, { ...parsed.data, userId: currentUser(req).id });
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  await catchUpFills(brokerRegistry, result.portfolio.id);
  res.status(201).json({ ...result.portfolio, link: linkOf(result.portfolio.id) });
});

/**
 * POST /:id/fills/import-older (eodgooch/OpenTerminal#197): imports the 365 days of a Linked Portfolio's Broker
 * fills before its history starts, and answers how many it imported and where its history
 * now starts. 404 for a manual Portfolio, 409 while its Broker's plugin is off, 502 when the
 * Broker fails.
 */
portfolioRouter.post("/:id/fills/import-older", async (req, res) => {
  const result = await importOlderFills(brokerRegistry, Number(req.params.id));
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ imported: result.imported, fillsFrom: result.fillsFrom });
});

/**
 * DELETE /:id/link (eodgooch/OpenTerminal#198): unlinks a Linked Portfolio, even while its Broker's Plugin is off.
 * It becomes a manual Portfolio that keeps every Transaction (see unlinkPortfolio). 404 for a
 * Portfolio that isn't linked.
 */
portfolioRouter.delete("/:id/link", (req, res) => {
  if (!unlinkPortfolio(req.params.id)) return res.status(404).json({ error: "not a Linked Portfolio" });
  res.status(204).end();
});

/**
 * POST / makes a manual Portfolio of the User's, of the Account Type given (ADR-0019, #54) or else
 * `taxable`. 409 for a name one of the User's Portfolios already has.
 */
portfolioRouter.post("/", (req, res) => {
  const parsed = z.object({ name: z.string().min(1).max(64), accountType: accountTypeSchema.optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  const { name, accountType = DEFAULT_ACCOUNT_TYPE } = parsed.data;
  try {
    const info = db
      .prepare("INSERT INTO portfolios (name, account_type, user_id) VALUES (?, ?, ?)")
      .run(name, accountType, currentUser(req).id);
    res.status(201).json({ id: info.lastInsertRowid, name, accountType, cashBalance: 0, cashUpdatedAt: null });
  } catch {
    res.status(409).json({ error: "portfolio name already exists" });
  }
});

/**
 * PATCH /:id changes a Portfolio's Account Type (ADR-0019, #54), a Linked Portfolio's included:
 * the type is the user's to say, whatever its Broker reported. It also sets a manual Portfolio's
 * Cash Balance (#55), as of now; a Linked Portfolio's is refused with 409, since its cash is its
 * Broker's. Answers the Portfolio as GET / lists it; 404 for a Portfolio that doesn't exist.
 */
portfolioRouter.patch("/:id", (req, res) => {
  const parsed = z
    .object({ accountType: accountTypeSchema.optional(), cashBalance: cashBalanceSchema.optional() })
    .strict()
    .refine((b) => b.accountType !== undefined || b.cashBalance !== undefined, "give accountType or cashBalance")
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  const id = Number(req.params.id);
  const { accountType, cashBalance } = parsed.data;
  if (!db.prepare("SELECT 1 FROM portfolios WHERE id = ?").get(id)) return res.status(404).json({ error: "no such Portfolio" });
  if (cashBalance !== undefined && isLinkedPortfolio(id)) return res.status(409).json({ error: LINKED_PORTFOLIO_CASH });
  db.transaction(() => {
    if (accountType !== undefined) db.prepare("UPDATE portfolios SET account_type = ? WHERE id = ?").run(accountType, id);
    if (cashBalance !== undefined) setCashBalance(id, cashBalance);
  })();
  res.json(viewPortfolio(db.prepare(`${PORTFOLIO_ROW_SQL} WHERE id = ?`).get(id) as PortfolioRow));
});

portfolioRouter.delete("/:id", (req, res) => {
  db.prepare("DELETE FROM transactions WHERE portfolio_id = ?").run(req.params.id);
  db.prepare("DELETE FROM portfolios WHERE id = ?").run(req.params.id);
  res.status(204).end();
});

portfolioRouter.get("/:id/transactions", (req, res) => {
  res.json(
    db
      .prepare("SELECT * FROM transactions WHERE portfolio_id = ? ORDER BY executed_at DESC, id DESC")
      .all(req.params.id)
  );
});

// A hand-entered Transaction, its User its Portfolio's: the Portfolio's id is bound twice.
const insertTransaction = db.prepare(
  `INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, instrument_type, option_type, strike, expiration, spread_id)
   VALUES (?, ${PORTFOLIO_USER_SQL}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);

portfolioRouter.post("/:id/transactions", (req, res) => {
  if (refuseIfLinked(res, req.params.id)) return;
  const parsed = txSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  const t = parsed.data;
  try {
    // Includes spread_id (validated, but nullable/optional, by txSchema) so a
    // manually-entered closing transaction -- e.g. buying back part of a
    // Credit Spread's short Leg -- can be linked to the spread it's closing
    // out, for GET /:id/positions (issue eodgooch/OpenTerminal#52) to fold it into that spread's
    // aggregated entry instead of surfacing it as an unrelated OPTION
    // position. Before eodgooch/OpenTerminal#52 this column was silently dropped on insert even
    // though txSchema already validated it.
    const info = insertTransaction.run(
      req.params.id,
      req.params.id,
      t.symbol,
      t.side,
      t.quantity,
      t.price,
      t.executed_at,
      t.instrument_type,
      t.option_type,
      t.strike,
      t.expiration,
      t.spread_id
    );
    res.status(201).json({ id: info.lastInsertRowid, ...t });
  } catch {
    res.status(404).json({ error: "portfolio not found" });
  }
});

/**
 * POST /:id/credit-spreads (issue eodgooch/OpenTerminal#51, ADR-0004): submits both Legs of a Credit
 * Spread as one linked write instead of two independent manual entries with no
 * relationship to each other. The request shares one underlying symbol/
 * option_type/expiration/quantity/executed_at across both Legs and gives each
 * its own strike + price, so the short Leg (SELL) and long Leg (BUY) it builds
 * below always match on symbol/option_type/expiration and always land on
 * opposite sides by construction. validateCreditSpreadLegs still checks all
 * four ADR-0004 invariants generically (not just the two reachable from this
 * shape — different strikes and net credit) since it scopes to any two
 * Transactions sharing a spread_id, not just ones submitted this way; see its
 * unit tests in schemas/creditSpread.test.ts for the invariants this
 * particular request body can't violate.
 *
 * Reuses txSchema (ADR-0002: the same validation must apply everywhere a
 * Transaction is written) to validate each Leg, and writes both rows in one
 * db.transaction so a spread is never persisted half-written. Does not touch
 * position-aggregation (GET /:id/positions still folds each Leg into its own
 * Position) — that's issue eodgooch/OpenTerminal#52.
 */
portfolioRouter.post("/:id/credit-spreads", (req, res) => {
  if (refuseIfLinked(res, req.params.id)) return;
  const parsedReq = creditSpreadRequestSchema.safeParse(req.body);
  if (!parsedReq.success) return res.status(400).json({ error: parsedReq.error.message });
  const r = parsedReq.data;

  const spreadId = randomUUID();
  const shortLegRaw = {
    symbol: r.symbol,
    side: "SELL" as const,
    quantity: r.quantity,
    price: r.short_price,
    executed_at: r.executed_at,
    instrument_type: "OPTION" as const,
    option_type: r.option_type,
    strike: r.short_strike,
    expiration: r.expiration,
    spread_id: spreadId,
  };
  const longLegRaw = { ...shortLegRaw, side: "BUY" as const, price: r.long_price, strike: r.long_strike };

  const parsedShort = txSchema.safeParse(shortLegRaw);
  const parsedLong = txSchema.safeParse(longLegRaw);
  if (!parsedShort.success) return res.status(400).json({ error: parsedShort.error.message });
  if (!parsedLong.success) return res.status(400).json({ error: parsedLong.error.message });

  const invariantErrors = validateCreditSpreadLegs(parsedShort.data, parsedLong.data);
  if (invariantErrors.length > 0) return res.status(400).json({ error: invariantErrors.join("; ") });

  const insertSpread = db.transaction((short: typeof parsedShort.data, long: typeof parsedLong.data) => {
    const insertLeg = (t: typeof short) =>
      insertTransaction.run(
        req.params.id,
        req.params.id,
        t.symbol,
        t.side,
        t.quantity,
        t.price,
        t.executed_at,
        t.instrument_type,
        t.option_type,
        t.strike,
        t.expiration,
        t.spread_id
      );
    const shortInfo = insertLeg(short);
    const longInfo = insertLeg(long);
    return { shortId: shortInfo.lastInsertRowid, longId: longInfo.lastInsertRowid };
  });

  try {
    const { shortId, longId } = insertSpread(parsedShort.data, parsedLong.data);
    res.status(201).json({
      spread_id: spreadId,
      legs: [
        { id: shortId, ...parsedShort.data },
        { id: longId, ...parsedLong.data },
      ],
    });
  } catch {
    res.status(404).json({ error: "portfolio not found" });
  }
});

portfolioRouter.delete("/:id/transactions/:txId", (req, res) => {
  if (refuseIfLinked(res, req.params.id)) return;
  db.prepare("DELETE FROM transactions WHERE id = ? AND portfolio_id = ?").run(req.params.txId, req.params.id);
  res.status(204).end();
});

const OPTION_CONTRACT_MULTIPLIER = 100;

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
 * `GET /:id/positions` already used for every non-spread position (inlined
 * below in the main loop) to the short-Leg case: that original fold assumes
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
 * Transactions from the response, the caller below falls back to folding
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
  // from the query below), so legTxs[0] is each Leg's opening Transaction.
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
const isBrokerOrderGroup = (spreadId: string | null): spreadId is string => spreadId?.startsWith("broker-order:") ?? false;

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

/**
 * Aggregated positions with average cost and realized PnL (FIFO-free,
 * average-cost method). Transactions sharing a `spread_id` (ADR-0004, issue
 * eodgooch/OpenTerminal#52) are folded Leg-by-Leg and combined into one `CREDIT_SPREAD` entry
 * instead of surfacing as two unrelated OPTION positions; a null `spread_id`
 * continues to use the original composite-key fold below, unchanged.
 *
 * Exported (issue eodgooch/OpenTerminal#90) so the bulk credit-spread-candidate scan
 * (heldCreditSpreadPairs below, and ultimately routes/market.ts) can reuse
 * this exact computation across every portfolio instead of re-deriving
 * positions from raw Transactions a second time -- same reuse pattern as
 * getOptionChain/getQuotes being exported from routes/market.ts for
 * llm/marketTools.ts.
 */
export function computePositions(portfolioId: number | string): Position[] {
  // A Linked Portfolio's Positions are the ones its Broker last reported (ADR-0011, eodgooch/OpenTerminal#196).
  const fromBroker = linkedPositions(portfolioId);
  if (fromBroker) return fromBroker;
  return foldPositions(portfolioTransactions(portfolioId), portfolioSpreadCloses(portfolioId));
}

/** A Spread Close (ADR-0022): some of a Credit Spread's contracts closed at one net debit per share. */
export type SpreadCloseRow = { spread_id: string; quantity: number; price: number; executed_at: string };

/** A Portfolio's Spread Closes, oldest first. */
export function portfolioSpreadCloses(portfolioId: number | string): SpreadCloseRow[] {
  return db
    .prepare("SELECT spread_id, quantity, price, executed_at FROM spread_closes WHERE portfolio_id = ? ORDER BY executed_at, id")
    .all(portfolioId) as SpreadCloseRow[];
}

/**
 * The open, hand-entered Credit Spread Position `spreadId` names in a Portfolio, the only kind a
 * Spread Close can close: a Broker order's spread (`broker-order:`) is closed by the Broker's own
 * fills. Undefined if there is none, or none still open.
 */
export function openHandEnteredSpread(portfolioId: number | string, spreadId: string): CreditSpreadPosition | undefined {
  if (isBrokerOrderGroup(spreadId)) return undefined;
  return computePositions(portfolioId).find(
    (p): p is CreditSpreadPosition => p.instrumentType === "CREDIT_SPREAD" && (p as CreditSpreadPosition).spreadId === spreadId && p.quantity > 0
  );
}

/** A Portfolio's Transactions, oldest first: the order foldPositions folds them in. */
export function portfolioTransactions(portfolioId: number | string): TxRow[] {
  return db.prepare("SELECT * FROM transactions WHERE portfolio_id = ? ORDER BY executed_at, id").all(portfolioId) as TxRow[];
}

/**
 * The Positions `txs` and `closes` (each oldest first) add up to, as computePositions folds a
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
      // Transaction (see the spread_id fix on POST /:id/transactions above)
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

// A Linked Portfolio is synced from its Broker first; if the Broker can't be reached, its
// last sync is served.
portfolioRouter.get("/:id/positions", async (req, res) => {
  await syncLinkedPortfolio(brokerRegistry, req.params.id);
  res.json(computePositions(req.params.id));
});

/**
 * GET /:id/balances (ADR-0011, eodgooch/OpenTerminal#196): a Linked Portfolio's balances, as its Broker reports them.
 * `reachable` (eodgooch/OpenTerminal#198) says whether this read reached the Broker; when it didn't (its Plugin is
 * off, or it failed), they are the last sync's, from `syncedAt`.
 */
portfolioRouter.get("/:id/balances", async (req, res) => {
  const reachable = await syncLinkedPortfolio(brokerRegistry, req.params.id);
  const balances = linkedBalances(req.params.id);
  if (!balances) return res.status(404).json({ error: "a manual Portfolio has no Broker balances" });
  res.json({ ...balances, reachable });
});

/**
 * GET /:id/positions/evaluate-credit-spread (issue eodgooch/OpenTerminal#92): evaluates one open
 * Credit Spread Position against roll/close/expire rules, using live option
 * prices and eodgooch/OpenTerminal#88's delta calculation. There's no stored position id
 * (computePositions recomputes positions fresh from Transactions every
 * call -- see that function's own doc comment), so the caller identifies
 * which spread it means via symbol/expiration/shortStrike/longStrike, the
 * same natural key classifySpreadGroup/heldCreditSpreadPairs already use.
 * Query params only (no request body for a GET), parsed manually rather
 * than with zod -- this router never validates query/path params with zod,
 * only POST bodies (see txSchema/creditSpreadRequestSchema above).
 */
portfolioRouter.get("/:id/positions/evaluate-credit-spread", async (req, res) => {
  const symbol = typeof req.query.symbol === "string" ? req.query.symbol.toUpperCase() : null;
  const expiration = typeof req.query.expiration === "string" ? req.query.expiration : null;
  const shortStrike = parseNumericQueryParam(req.query.shortStrike);
  const longStrike = parseNumericQueryParam(req.query.longStrike);

  if (!symbol) return res.status(400).json({ error: "symbol is required" });
  if (!expiration) return res.status(400).json({ error: "expiration is required" });
  if (isNaN(shortStrike)) return res.status(400).json({ error: "shortStrike is required and must be numeric" });
  if (isNaN(longStrike)) return res.status(400).json({ error: "longStrike is required and must be numeric" });

  // instrumentType on the shared Position union is typed as plain `string`
  // on SingleLegPosition (not a literal), so an `instrumentType ===
  // "CREDIT_SPREAD"` check alone doesn't let TS narrow the union down to
  // CreditSpreadPosition -- cast explicitly after confirming it at runtime.
  const position = computePositions(req.params.id).find((p) => {
    if (p.instrumentType !== "CREDIT_SPREAD") return false;
    const spread = p as CreditSpreadPosition;
    return (
      spread.symbol === symbol &&
      spread.expiration === expiration &&
      spread.shortStrike === shortStrike &&
      spread.longStrike === longStrike
    );
  }) as CreditSpreadPosition | undefined;
  if (!position) {
    return res.status(404).json({ error: "no credit spread position matches symbol/expiration/shortStrike/longStrike" });
  }
  if (position.quantity <= 0) {
    return res.status(404).json({ error: "credit spread position is not currently open (quantity <= 0)" });
  }

  try {
    const chain = await getOptionChain(symbol, expiration);
    // Same "did we actually get the requested expiry" guard as
    // scanSymbolForCandidates in routes/market.ts -- the yahoo fallback
    // path ignores the requested expiry and always returns front-month
    // data, which would silently evaluate the wrong expiration's chain.
    if (chain.selectedDate !== expiration) {
      return res.status(502).json({
        error: `option chain provider returned expiration ${chain.selectedDate} instead of the requested ${expiration}`,
      });
    }

    const result = evaluateCreditSpreadPosition(position, chain);
    if (!result.ok) return res.status(502).json({ error: result.error });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "failed to evaluate credit spread position" });
  }
});

/** Names every User's Portfolios, for a server-wide sweep, where a User's id would name only theirs. */
export const EVERY_USER = "every User";

/**
 * Every currently-open Credit Spread Position across *every* portfolio,
 * paired with the portfolio id it belongs to. Extracted out of
 * heldCreditSpreadPairs (below) so issue eodgooch/OpenTerminal#94's scheduled management-eval
 * sweep can reuse this exact "enumerate every portfolio, computePositions
 * each, filter to open CREDIT_SPREAD positions with a non-null expiration"
 * loop instead of re-deriving it a third time (heldCreditSpreadPairs was
 * already the second copy, ported from routes/market.ts's original inline
 * version -- see that function's own history). `whose` says whose Portfolios
 * (ADR-0021, #61): one User's id, or EVERY_USER for the server's own sweeps.
 */
export function allOpenCreditSpreadPositions(
  whose: number | typeof EVERY_USER
): Array<{ portfolioId: number; position: CreditSpreadPosition }> {
  const portfolioIds =
    whose === EVERY_USER
      ? (db.prepare("SELECT id FROM portfolios").all() as Array<{ id: number }>).map((p) => p.id)
      : usersPortfolios(whose).map((p) => p.id);
  const result: Array<{ portfolioId: number; position: CreditSpreadPosition }> = [];
  for (const id of portfolioIds) {
    for (const position of computePositions(id)) {
      // computePositions deliberately keeps a fully-closed spread (quantity 0)
      // around when it has nonzero realized P&L, so gain/loss isn't hidden --
      // but that means it's not actually "held" anymore and must not block the
      // scanner from re-surfacing that ticker/expiration, nor be re-evaluated
      // by the scheduled sweep.
      if (position.instrumentType !== "CREDIT_SPREAD" || position.expiration === null) continue;
      if (position.quantity <= 0) continue;
      // instrumentType on the shared Position union is typed as plain
      // `string` on SingleLegPosition (not a literal), so the check above
      // alone doesn't let TS narrow the union down to CreditSpreadPosition --
      // same cast-after-runtime-check pattern as the evaluate-credit-spread
      // route handler above.
      result.push({ portfolioId: id, position: position as CreditSpreadPosition });
    }
  }
  return result;
}

/**
 * Open Credit Spread Positions across *every* portfolio, as a skip-set of
 * "symbol:expiration" pairs (see creditSpreadScanner.ts's heldPairKey) --
 * issue eodgooch/OpenTerminal#90's bulk universe scan must not re-surface a candidate on a
 * ticker/expiration the user already holds a Credit Spread Position on.
 * There is no single default-portfolio guarantee (db.ts only seeds one named
 * "Main" if none exist at all -- the app fully supports multiple
 * portfolios), so this reuses allOpenCreditSpreadPositions rather than
 * assuming one portfolio. `whose` says whose Portfolios count (ADR-0021, #61): a User's id for a
 * scan run for them, or EVERY_USER for the server's one daily scan.
 */
export function heldCreditSpreadPairs(whose: number | typeof EVERY_USER): Set<string> {
  const pairs = new Set<string>();
  for (const { position } of allOpenCreditSpreadPositions(whose)) {
    pairs.add(heldPairKey(position.symbol, position.expiration as string));
  }
  return pairs;
}
