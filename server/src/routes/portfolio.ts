import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../db.js";
import { accountTypeGroupOf, accountTypeSchema, DEFAULT_ACCOUNT_TYPE, type AccountType } from "../accountTypes.js";
import { txSchema } from "../schemas/transaction.js";
import { creditSpreadRequestSchema, validateCreditSpreadLegs } from "../schemas/creditSpread.js";
import { getOptionChain } from "./market.js";
import { evaluateCreditSpreadPosition } from "../creditSpreadManagement.js";
import { parseNumericQueryParam } from "../queryParsing.js";
import { brokerRegistry } from "../plugins/brokers.js";
import { cashBalanceSchema, LINKED_PORTFOLIO_CASH, setCashBalance } from "../cashBalance.js";
import { fetchPrices, portfolioValue } from "../portfolioValues.js";
import { holdings } from "../holdings.js";
import { currentUser } from "../auth.js";
import { onlyOwnPortfolio, PORTFOLIO_USER_SQL, usersPortfolios } from "../portfolioOwnership.js";
// What a Portfolio holds: its Positions, cash and whether it is Linked (#108).
import { creditSpreadPosition, portfolioHoldings, syncFromBroker, type PortfolioHoldings } from "../positions.js";
// Linked Portfolios (ADR-0011, eodgooch/OpenTerminal#196): refuseIfLinked guards every hand-entered ledger write.
import {
  allPortfolioLinks,
  isLinkedPortfolio,
  linkAccount,
  refuseIfLinked,
  linkedBalances,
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
  const { portfolios, prices } = await pricedPortfolios(shown, { sync: false });
  res.json(holdings(portfolios, prices));
});

/**
 * Portfolios with their Positions and cash and the live prices of all their Positions (#55,
 * shared with Holdings since #104). With `sync` (the default), Linked ones are synced from their
 * Brokers first, keeping their last sync when one can't be reached; without, read at their last sync.
 */
async function pricedPortfolios<P extends { id: number }>(list: readonly P[], { sync = true } = {}) {
  if (sync) await Promise.all(list.map((p) => syncFromBroker(p.id)));
  // One deleted since it was listed holds nothing.
  const none = (id: number): PortfolioHoldings => ({ portfolioId: id, linked: false, positions: [], cash: 0, cashAsOf: null });
  const portfolios = list.map((p) => ({ ...p, ...(portfolioHoldings(p.id) ?? none(p.id)) }));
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

// A Linked Portfolio is synced from its Broker first; if the Broker can't be reached, its
// last sync is served.
portfolioRouter.get("/:id/positions", async (req, res) => {
  await syncFromBroker(req.params.id);
  res.json(portfolioHoldings(req.params.id)?.positions ?? []);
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
 * (Positions are folded fresh on every read, see positions.ts), so the caller identifies
 * which spread it means via symbol/expiration/shortStrike/longStrike (creditSpreadPosition).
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

  const position = creditSpreadPosition(req.params.id, { symbol, expiration, shortStrike, longStrike });
  if (!position) {
    return res.status(404).json({ error: "no credit spread position matches symbol/expiration/shortStrike/longStrike" });
  }
  if (position === "closed") {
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
