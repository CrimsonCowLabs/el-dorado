// Linked Portfolios (ADR-0011, eodgooch/OpenTerminal#196): a Portfolio tied to one account at one Broker. The Broker
// is the truth for its Positions and balances, so they come from the Broker's last-synced
// report (portfolio_links in db.ts) rather than the average-cost fold over its Transactions,
// and its Transactions can't be added, edited or deleted by hand or by an AI Pending Action.
//
// Brokers are reached only through the Broker registry (plugins/brokers.ts), and only while
// their plugin is switched on. While one can't be reached (switched off, failing or slow), its
// Linked Portfolios keep showing their last sync.
import type { Response } from "express";
import type { Broker, BrokerAccount, BrokerBalances, BrokerPosition, OrderEnvironment } from "@crimsoncowlabs/el-dorado-plugin-api";
import { BROKER_INSTRUMENT_TYPES } from "@crimsoncowlabs/el-dorado-plugin-api";
import { accountTypeOf, type AccountType, type AccountTypeSource } from "./accountTypes.js";
import { db } from "./db.js";
import { portfolioUser } from "./portfolioOwnership.js";
import type { BrokerRegistry } from "./plugins/brokers.js";
import type { SingleLegPosition } from "./positionsFold.js";

/** Why a hand-entered (or AI-proposed) ledger write to a Linked Portfolio is refused. */
export const LINKED_PORTFOLIO_LOCKED =
  "this is a Linked Portfolio: its Transactions come from its Broker and can't be added, edited or deleted by hand";

/** How long the core waits for a Broker's positions and balances before showing the last sync. */
export const BROKER_SYNC_TIMEOUT_MS = 5_000;

/** A Linked Portfolio's link to its Broker account, as the API returns it. */
export interface PortfolioLink {
  /** The id of the plugin that registered the Broker. */
  brokerId: string;
  accountId: string;
  accountName: string;
  environment: OrderEnvironment;
  linkedAt: string;
  /**
   * How far back its imported Transactions go: every Broker fill executed since then has been
   * imported (eodgooch/OpenTerminal#197). Null before the first import.
   */
  fillsFrom: string | null;
  /** Up to when its Broker's fills were last fetched, or null before the first import. */
  fillsThrough: string | null;
}

/** A Linked Portfolio's balances as its Broker last reported them. */
export interface LinkedBalances {
  cash: number;
  buyingPower: number | null;
  netLiquidation: number | null;
  currency: string;
  /** When they were synced from the Broker, or null before the first sync. */
  syncedAt: string | null;
}

type LinkRow = {
  portfolio_id: number;
  broker_id: string;
  account_id: string;
  account_name: string;
  environment: OrderEnvironment;
  linked_at: string;
  positions: string | null;
  balances: string | null;
  synced_at: string | null;
  fills_from: string | null;
  fills_through: string | null;
};

function toLink(row: LinkRow): PortfolioLink {
  return {
    brokerId: row.broker_id,
    accountId: row.account_id,
    accountName: row.account_name,
    environment: row.environment,
    linkedAt: row.linked_at,
    fillsFrom: row.fills_from,
    fillsThrough: row.fills_through,
  };
}

function linkRow(portfolioId: number | string): LinkRow | undefined {
  return db.prepare("SELECT * FROM portfolio_links WHERE portfolio_id = ?").get(portfolioId) as LinkRow | undefined;
}

/** The Portfolio's link to its Broker account, or null for a manual Portfolio. */
export function getPortfolioLink(portfolioId: number | string): PortfolioLink | null {
  const row = linkRow(portfolioId);
  return row ? toLink(row) : null;
}

export function isLinkedPortfolio(portfolioId: number | string): boolean {
  return db.prepare("SELECT 1 FROM portfolio_links WHERE portfolio_id = ?").get(portfolioId) !== undefined;
}

/** Every Linked Portfolio's link, keyed by Portfolio id. */
export function allPortfolioLinks(): Map<number, PortfolioLink> {
  const rows = db.prepare("SELECT * FROM portfolio_links").all() as LinkRow[];
  return new Map(rows.map((row) => [row.portfolio_id, toLink(row)]));
}

/** A Linked Portfolio's link as the API lists it, with whether its Broker is available (eodgooch/OpenTerminal#198). */
export type PortfolioLinkView = PortfolioLink & { brokerAvailable: boolean };

/** `link` with whether its Broker is available right now (see isBrokerAvailable). */
export function viewLink(registry: BrokerRegistry, link: PortfolioLink): PortfolioLinkView {
  return { ...link, brokerAvailable: registry.available(link.brokerId) };
}

/** The given Users' Linked Portfolios, by id, with each one's name and its link as the API lists
 * it, oldest first. No one else's (#63). */
export function listLinkedPortfolios(
  registry: BrokerRegistry,
  userIds: readonly number[]
): Array<{ id: number; name: string; link: PortfolioLinkView }> {
  if (userIds.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT p.id, p.name, l.* FROM portfolios p JOIN portfolio_links l ON l.portfolio_id = p.id
       WHERE p.user_id IN (${userIds.map(() => "?").join(", ")}) ORDER BY p.id`
    )
    .all(...userIds) as Array<LinkRow & { id: number; name: string }>;
  return rows.map((row) => ({ id: row.id, name: row.name, link: viewLink(registry, toLink(row)) }));
}

/** `userId`'s own Linked Portfolios at the Broker `brokerId` registered, oldest first: the ones
 * switching its Plugin off freezes for them (#225). No one else's. */
export function linkedPortfoliosAt(
  registry: BrokerRegistry,
  userId: number,
  brokerId: string
): Array<{ id: number; name: string; accountName: string }> {
  return listLinkedPortfolios(registry, [userId])
    .filter((p) => p.link.brokerId === brokerId)
    .map((p) => ({ id: p.id, name: p.name, accountName: p.link.accountName }));
}

/**
 * Whether a Linked Portfolio's Broker is available (eodgooch/OpenTerminal#198): registered by a Plugin that is
 * switched on. While it isn't, the Linked Portfolio is frozen at its last sync and takes no
 * orders, so the order path (orders.ts, eodgooch/OpenTerminal#199) checks this before anything reaches a Broker. False for a
 * manual Portfolio, which has no Broker.
 */
export function isBrokerAvailable(registry: BrokerRegistry, portfolioId: number | string): boolean {
  const link = getPortfolioLink(portfolioId);
  return link !== null && viewLink(registry, link).brokerAvailable;
}

/**
 * Unlinks a Linked Portfolio (ADR-0011, eodgooch/OpenTerminal#198), whether or not its Broker is available: it
 * becomes a manual Portfolio of the same name that keeps every Transaction. Its imported ones
 * stay marked as from the Broker (`source = 'broker'`, with the Broker's fill and order ids),
 * which is still true, but they can now be edited like any other, and its Positions are worked
 * out from them again. Only the link and the Broker's last-synced report go; nothing else is
 * deleted. The fill importer stops at its next round, and a fill arriving before then isn't
 * imported. The cash its Broker last reported becomes its Cash Balance (ADR-0019, #55), as of
 * when it was synced; one never synced keeps the Cash Balance it had. Returns false when the
 * Portfolio isn't linked.
 */
export function unlinkPortfolio(portfolioId: number | string): boolean {
  return db.transaction(() => {
    const row = linkRow(portfolioId);
    if (!row) return false;
    const balances = row.balances ? (JSON.parse(row.balances) as Omit<LinkedBalances, "syncedAt">) : null;
    if (balances) {
      // cashBalance.ts's setCashBalance, written out here since that module imports this one.
      db.prepare("UPDATE portfolios SET cash_balance = ?, cash_updated_at = ? WHERE id = ?").run(
        balances.cash,
        row.synced_at ?? new Date().toISOString(),
        row.portfolio_id
      );
    }
    db.prepare("DELETE FROM portfolio_links WHERE portfolio_id = ?").run(row.portfolio_id);
    return true;
  })();
}

/**
 * Answers 409 and returns true when the Portfolio is a Linked Portfolio, whose Transactions
 * come from its Broker and can't be added, edited or deleted by hand or by a Pending Action.
 */
export function refuseIfLinked(res: Response, portfolioId: number | string): boolean {
  if (!isLinkedPortfolio(portfolioId)) return false;
  res.status(409).json({ error: LINKED_PORTFOLIO_LOCKED });
  return true;
}

/**
 * One of a Broker's accounts as the core uses it: a usable id and name, its Order Environment,
 * and the Account Type linking it gives its Linked Portfolio unless the user picks another
 * (ADR-0019, #54): the Broker's own, or else a guess from its name.
 */
export interface LinkableAccount {
  id: string;
  name: string;
  environment: OrderEnvironment;
  accountType: AccountType;
  /** Whether `accountType` is the Broker's (`broker`) or guessed from `name` (`guess`), for the user to confirm. */
  accountTypeSource: AccountTypeSource;
}

/** One Broker's accounts, each with the User's Linked Portfolio it is linked to, if any (ADR-0021, #61). */
export function withLinkedPortfolios(
  userId: number,
  brokerId: string,
  accounts: readonly LinkableAccount[]
): Array<LinkableAccount & { linkedPortfolioId: number | null }> {
  const rows = db.prepare("SELECT account_id, portfolio_id FROM portfolio_links WHERE broker_id = ? AND user_id = ?").all(brokerId, userId) as Array<{
    account_id: string;
    portfolio_id: number;
  }>;
  const linked = new Map(rows.map((r) => [r.account_id, r.portfolio_id]));
  return accounts.map((a) => ({ ...a, linkedPortfolioId: linked.get(a.id) ?? null }));
}

function environmentOf(account: BrokerAccount): OrderEnvironment {
  return account.environment === "production" ? "production" : "sandbox";
}

/** A Broker's accounts as the account picker lists them: the usable ones, with their environment and Account Type. */
export function normalizeAccounts(raw: unknown): LinkableAccount[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    if (typeof a !== "object" || a === null) return [];
    const { id, name, accountType } = a as Record<string, unknown>;
    if (typeof id !== "string" || id === "") return [];
    const label = typeof name === "string" && name !== "" ? name : id;
    return [{ id, name: label, environment: environmentOf(a as BrokerAccount), ...accountTypeOf({ name: label, accountType }) }];
  });
}

/** `promise`, or a rejection once `ms` have passed without it settling. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A Broker's usable accounts. Throws when the Broker throws or takes longer than BROKER_SYNC_TIMEOUT_MS. */
export async function readBrokerAccounts(broker: Broker): Promise<LinkableAccount[]> {
  return normalizeAccounts(await withTimeout(Promise.resolve().then(() => broker.accounts()), BROKER_SYNC_TIMEOUT_MS));
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const OPTION_TYPES = new Set(["CALL", "PUT"]);

/** A Broker's position as a Linked Portfolio's Position, or null when it isn't usable. */
function toPosition(raw: unknown): SingleLegPosition | null {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as Partial<Record<keyof BrokerPosition, unknown>>;
  if (typeof p.symbol !== "string" || p.symbol === "") return null;
  if (!(BROKER_INSTRUMENT_TYPES as readonly unknown[]).includes(p.instrumentType)) return null;
  const quantity = num(p.quantity);
  if (quantity === null) return null;
  const isOption = p.instrumentType === "OPTION";
  const markPrice = num(p.markPrice);
  return {
    symbol: p.symbol,
    instrumentType: p.instrumentType as string,
    optionType: isOption && typeof p.optionType === "string" && OPTION_TYPES.has(p.optionType) ? p.optionType : null,
    strike: isOption ? num(p.strike) : null,
    expiration: isOption && typeof p.expiration === "string" ? p.expiration : null,
    quantity,
    avgCost: num(p.averagePrice) ?? 0,
    realizedPnl: num(p.realizedPnl) ?? 0,
    multiplier: num(p.multiplier) ?? (isOption ? 100 : 1),
    ...(markPrice !== null ? { markPrice } : {}),
  };
}

function toBalances(raw: unknown): Omit<LinkedBalances, "syncedAt"> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const b = raw as Partial<Record<keyof BrokerBalances, unknown>>;
  const cash = num(b.cash);
  if (cash === null) return null;
  return {
    cash,
    buyingPower: num(b.buyingPower),
    netLiquidation: num(b.netLiquidation),
    currency: typeof b.currency === "string" && b.currency !== "" ? b.currency : "USD",
  };
}

/**
 * Asks a Linked Portfolio's Broker for its account's positions and balances and stores them
 * as its last sync. Returns whether it synced. Never throws: a manual Portfolio, a Broker
 * that isn't registered or is switched off, or one that fails, times out or answers something
 * unusable leaves the last sync as it was.
 */
export async function syncLinkedPortfolio(
  registry: BrokerRegistry,
  portfolioId: number | string,
  { timeoutMs = BROKER_SYNC_TIMEOUT_MS }: { timeoutMs?: number } = {}
): Promise<boolean> {
  const row = linkRow(portfolioId);
  if (!row) return false;
  const broker = registry.get(row.broker_id, portfolioUser(row.portfolio_id));
  if (!broker) return false;
  let rawPositions: unknown;
  let rawBalances: unknown;
  try {
    [rawPositions, rawBalances] = await withTimeout(
      Promise.all([
        Promise.resolve().then(() => broker.positions(row.account_id)),
        Promise.resolve().then(() => broker.balances(row.account_id)),
      ]),
      timeoutMs
    );
  } catch {
    return false;
  }
  const balances = toBalances(rawBalances);
  if (!Array.isArray(rawPositions) || !balances) return false;
  const positions = rawPositions.map(toPosition).filter((p): p is SingleLegPosition => p !== null);
  db.prepare(
    "UPDATE portfolio_links SET positions = ?, balances = ?, synced_at = ? WHERE portfolio_id = ? AND broker_id = ? AND account_id = ?"
  ).run(JSON.stringify(positions), JSON.stringify(balances), new Date().toISOString(), row.portfolio_id, row.broker_id, row.account_id);
  return true;
}

/** A Linked Portfolio's Positions as its Broker last reported them, or null for a manual Portfolio. */
export function linkedPositions(portfolioId: number | string): SingleLegPosition[] | null {
  const row = linkRow(portfolioId);
  if (!row) return null;
  return row.positions ? (JSON.parse(row.positions) as SingleLegPosition[]) : [];
}

/** A Linked Portfolio's balances as its Broker last reported them, or null for a manual Portfolio. */
export function linkedBalances(portfolioId: number | string): LinkedBalances | null {
  const row = linkRow(portfolioId);
  if (!row) return null;
  if (!row.balances) return { cash: 0, buyingPower: null, netLiquidation: null, currency: "USD", syncedAt: null };
  return { ...(JSON.parse(row.balances) as Omit<LinkedBalances, "syncedAt">), syncedAt: row.synced_at };
}

export type LinkAccountResult =
  | { ok: true; portfolio: { id: number; name: string; accountType: AccountType; link: PortfolioLink } }
  | { ok: false; status: 404 | 409 | 502; error: string };

/** Why linking into a manual Portfolio with Pending Actions still waiting is refused (#228). */
function pendingActionsWaiting(name: string, count: number): string {
  return `${name} has ${count === 1 ? "a Pending Action" : `${count} Pending Actions`} still waiting, which can't be confirmed once it is a Linked Portfolio: confirm or reject ${count === 1 ? "it" : "them"} first`;
}

/**
 * Links one account at a registered, switched-on Broker and syncs its Positions and balances.
 *
 * Without `portfolioId`, it makes a new Linked Portfolio, named `name` or else after the Broker
 * and account. Its Account Type is `accountType`, as the user confirmed it in the link picker, or
 * else the account's own (the Broker's, or a guess from its name; ADR-0019, #54).
 *
 * With `portfolioId`, it links the account into that manual Portfolio of `userId`'s instead (#228),
 * the reverse of UNLINK: the Portfolio keeps its id, name, Account Type, Daily Valuations and
 * Transactions (each with its `source` as it was), and from then on its Positions and cash are
 * its Broker's; its Transactions are read-only while it is linked, and count again beside the
 * imported fills if it is unlinked. It keeps its own Account Type even where the Broker reports
 * (or its name suggests) another: the User chose it, and can change it as for any Portfolio.
 * `name` and `accountType` aren't taken with it. Refused (409) while the Portfolio has a Pending
 * Action still waiting, since none could be confirmed once it is linked, and when it is already
 * linked; 404 for a Portfolio that isn't `userId`'s.
 *
 * An account links to one Portfolio at most, so one login with several accounts gives one Linked
 * Portfolio per linked account. The Linked Portfolio is `userId`'s (ADR-0021, #61), and a new
 * one's name unique among theirs.
 */
export async function linkAccount(
  registry: BrokerRegistry,
  {
    userId,
    brokerId,
    accountId,
    name,
    accountType,
    portfolioId,
  }: { userId: number; brokerId: string; accountId: string; name?: string; accountType?: AccountType; portfolioId?: number }
): Promise<LinkAccountResult> {
  const broker = registry.get(brokerId, userId);
  if (!broker) return { ok: false, status: 404, error: `no switched-on Broker "${brokerId}"` };
  let accounts;
  try {
    accounts = await readBrokerAccounts(broker);
  } catch (err) {
    return { ok: false, status: 502, error: `the Broker's accounts couldn't be read: ${err instanceof Error ? err.message : String(err)}` };
  }
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return { ok: false, status: 404, error: `the Broker has no account "${accountId}"` };

  type Linked = { id: number; name: string; accountType: AccountType } | { status: 404 | 409; error: string };
  const create = db.transaction((): Linked => {
    const taken = db
      .prepare("SELECT portfolio_id FROM portfolio_links WHERE broker_id = ? AND account_id = ?")
      .get(brokerId, account.id);
    if (taken) return { status: 409, error: "that account is already linked to a Portfolio" };
    let target: { id: number; name: string; accountType: AccountType };
    if (portfolioId !== undefined) {
      const row = db.prepare("SELECT id, name, account_type FROM portfolios WHERE id = ? AND user_id = ?").get(portfolioId, userId) as
        | { id: number; name: string; account_type: AccountType }
        | undefined;
      if (!row) return { status: 404, error: "no such Portfolio" };
      if (linkRow(row.id)) return { status: 409, error: `${row.name} is already a Linked Portfolio` };
      const { waiting } = db
        .prepare("SELECT COUNT(*) AS waiting FROM pending_actions WHERE portfolio_id = ? AND status = 'pending'")
        .get(row.id) as { waiting: number };
      if (waiting > 0) return { status: 409, error: pendingActionsWaiting(row.name, waiting) };
      target = { id: row.id, name: row.name, accountType: row.account_type };
    } else {
      const portfolioName = name ?? `${broker.name} ${account.name}`;
      const portfolioType = accountType ?? account.accountType;
      if (db.prepare("SELECT 1 FROM portfolios WHERE name = ? AND user_id = ?").get(portfolioName, userId)) {
        return { status: 409, error: "portfolio name already exists" };
      }
      const id = Number(
        db.prepare("INSERT INTO portfolios (name, account_type, user_id) VALUES (?, ?, ?)").run(portfolioName, portfolioType, userId)
          .lastInsertRowid
      );
      target = { id, name: portfolioName, accountType: portfolioType };
    }
    db.prepare(
      "INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name, environment, user_id) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(target.id, brokerId, account.id, account.name, account.environment, userId);
    return target;
  });
  const linked = create();
  if ("error" in linked) return { ok: false, status: linked.status, error: linked.error };

  await syncLinkedPortfolio(registry, linked.id);
  return { ok: true, portfolio: { ...linked, link: getPortfolioLink(linked.id) as PortfolioLink } };
}
