// Linked Portfolios (ADR-0011, #196): a Portfolio tied to one account at one Broker. The Broker
// is the truth for its Positions and balances, so they come from the Broker's last-synced
// report (portfolio_links in db.ts) rather than the average-cost fold over its Transactions,
// and its Transactions can't be added, edited or deleted by hand or by an AI Pending Action.
//
// Brokers are reached only through the Broker registry (plugins/brokers.ts), and only while
// their plugin is switched on. While one can't be reached (switched off, failing or slow), its
// Linked Portfolios keep showing their last sync.
import type { Broker, BrokerAccount, BrokerBalances, BrokerEnvironment, BrokerPosition } from "@openterminal/plugin-api";
import { BROKER_INSTRUMENT_TYPES } from "@openterminal/plugin-api";
import { db } from "./db.js";
import type { BrokerRegistry } from "./plugins/brokers.js";
import type { SingleLegPosition } from "./routes/portfolio.js";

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
  environment: BrokerEnvironment;
  linkedAt: string;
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
  environment: BrokerEnvironment;
  linked_at: string;
  positions: string | null;
  balances: string | null;
  synced_at: string | null;
};

function toLink(row: LinkRow): PortfolioLink {
  return {
    brokerId: row.broker_id,
    accountId: row.account_id,
    accountName: row.account_name,
    environment: row.environment,
    linkedAt: row.linked_at,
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

/** The Linked Portfolio an account is linked to, keyed by account id, for one Broker. */
export function linkedAccountIds(brokerId: string): Map<string, number> {
  const rows = db.prepare("SELECT account_id, portfolio_id FROM portfolio_links WHERE broker_id = ?").all(brokerId) as Array<{
    account_id: string;
    portfolio_id: number;
  }>;
  return new Map(rows.map((r) => [r.account_id, r.portfolio_id]));
}

function environmentOf(account: BrokerAccount): BrokerEnvironment {
  return account.environment === "production" ? "production" : "sandbox";
}

/** A Broker's accounts as the account picker lists them: the usable ones, with their environment. */
export function normalizeAccounts(raw: unknown): Array<{ id: string; name: string; environment: BrokerEnvironment }> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    if (typeof a !== "object" || a === null) return [];
    const { id, name } = a as Record<string, unknown>;
    if (typeof id !== "string" || id === "") return [];
    return [{ id, name: typeof name === "string" && name !== "" ? name : id, environment: environmentOf(a as BrokerAccount) }];
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A Broker's usable accounts. Throws when the Broker throws or takes longer than BROKER_SYNC_TIMEOUT_MS. */
export async function readBrokerAccounts(broker: Broker): Promise<Array<{ id: string; name: string; environment: BrokerEnvironment }>> {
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
  const broker = registry.get(row.broker_id);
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
  | { ok: true; portfolio: { id: number; name: string; link: PortfolioLink } }
  | { ok: false; status: 404 | 409 | 502; error: string };

/**
 * Makes a new Linked Portfolio for one account at a registered, switched-on Broker, named
 * `name` or else after the Broker and account, and syncs its Positions and balances. An
 * account links to one Portfolio at most, so one login with several accounts gives one
 * Linked Portfolio per linked account.
 */
export async function linkAccount(
  registry: BrokerRegistry,
  { brokerId, accountId, name }: { brokerId: string; accountId: string; name?: string }
): Promise<LinkAccountResult> {
  const broker = registry.get(brokerId);
  if (!broker) return { ok: false, status: 404, error: `no switched-on Broker "${brokerId}"` };
  let accounts;
  try {
    accounts = await readBrokerAccounts(broker);
  } catch (err) {
    return { ok: false, status: 502, error: `the Broker's accounts couldn't be read: ${err instanceof Error ? err.message : String(err)}` };
  }
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return { ok: false, status: 404, error: `the Broker has no account "${accountId}"` };
  const portfolioName = name ?? `${broker.name} ${account.name}`;

  const create = db.transaction(() => {
    const taken = db
      .prepare("SELECT portfolio_id FROM portfolio_links WHERE broker_id = ? AND environment = ? AND account_id = ?")
      .get(brokerId, account.environment, account.id);
    if (taken) return { error: "that account is already linked to a Portfolio" };
    if (db.prepare("SELECT 1 FROM portfolios WHERE name = ?").get(portfolioName)) return { error: "portfolio name already exists" };
    const id = Number(db.prepare("INSERT INTO portfolios (name) VALUES (?)").run(portfolioName).lastInsertRowid);
    db.prepare(
      "INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name, environment) VALUES (?, ?, ?, ?, ?)"
    ).run(id, brokerId, account.id, account.name, account.environment);
    return { id };
  });
  const created = create();
  if ("error" in created) return { ok: false, status: 409, error: created.error as string };

  await syncLinkedPortfolio(registry, created.id);
  return { ok: true, portfolio: { id: created.id, name: portfolioName, link: getPortfolioLink(created.id) as PortfolioLink } };
}
