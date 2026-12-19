// A Linked Portfolio's Transactions, imported from its Broker's fills (ADR-0011, eodgooch/OpenTerminal#197). Each
// fill becomes one Transaction with source 'broker', keyed by the Broker's fill id, so a fill
// fetched again (by a re-import, a catch-up or the live stream) is never imported twice. The
// Legs of a multi-leg order share a spread_id (ADR-0004's amendment), for display only: the
// Portfolio's Positions stay the ones its Broker reports (linkedPortfolios.ts).
//
// Fills arrive three ways:
//   - linking imports the last FILL_HISTORY_DAYS days (catchUpFills, from POST /linked);
//   - "import older history" goes FILL_HISTORY_DAYS further back each time (importOlderFills);
//   - startFillImports, started with the server, catches up on the fills made while it was down,
//     then takes live fills from a Broker's update stream (Broker.subscribeFills), catching up
//     again every FILL_STREAM_CATCH_UP_MS in case the stream missed one, or polls a Broker that
//     has none.
// This is the core's own import path: it writes past the manual-edit lock, which only guards
// the hand-entry routes. Brokers are reached only through the registry, while switched on.
import type { Broker, BrokerFill, BrokerUnsubscribe } from "@crimsoncowlabs/el-dorado-plugin-api";
import { BROKER_INSTRUMENT_TYPES } from "@crimsoncowlabs/el-dorado-plugin-api";
import { db } from "./db.js";
import { PORTFOLIO_USER_SQL, portfolioUser } from "./portfolioOwnership.js";
import { allPortfolioLinks, getPortfolioLink, withTimeout } from "./linkedPortfolios.js";
import { auditImportedFill, followApproval } from "./orders.js";
import type { BrokerRegistry } from "./plugins/brokers.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days of fills linking imports, and how many more each "import older history" adds. */
export const FILL_HISTORY_DAYS = 365;
/**
 * How far before the last fetch a catch-up asks again, for fills a Broker reports late. What
 * was already imported is skipped by its fill id.
 */
export const FILL_CATCH_UP_OVERLAP_MS = DAY_MS;
/** How often a Broker with no update stream is asked for new fills. */
export const FILL_POLL_MS = 30_000;
/**
 * How often a Linked Portfolio whose Broker streams its fills is caught up all the same, in case
 * the stream dropped one or went quiet. A catch-up that failed is tried again on the next round.
 */
export const FILL_STREAM_CATCH_UP_MS = 5 * 60_000;
/** How long the core waits for a Broker's fills. Longer than a sync, since a year of fills can be many. */
export const FILL_IMPORT_TIMEOUT_MS = 30_000;

/** The start of the FILL_HISTORY_DAYS days before `to`, ISO 8601. */
const historyStartBefore = (to: Date) => new Date(to.getTime() - FILL_HISTORY_DAYS * DAY_MS).toISOString();

/** A Broker fill the core can import: every field a Transaction needs, checked. */
type UsableFill = {
  id: string;
  orderId: string | null;
  symbol: string;
  instrumentType: "EQUITY" | "OPTION";
  optionType: "CALL" | "PUT" | null;
  strike: number | null;
  expiration: string | null;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  executedAt: string;
  /** The id its order had while it waited for the user's approval, if it did (#130). */
  approvalId: string | null;
};

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const text = (s: unknown): s is string => typeof s === "string" && s !== "";

/** A Broker's fill as the core imports it, or null when it isn't usable. */
function toUsableFill(raw: unknown): UsableFill | null {
  if (typeof raw !== "object" || raw === null) return null;
  const f = raw as Partial<Record<keyof BrokerFill, unknown>>;
  if (!text(f.id) || !text(f.symbol)) return null;
  if (!(BROKER_INSTRUMENT_TYPES as readonly unknown[]).includes(f.instrumentType)) return null;
  if (f.side !== "BUY" && f.side !== "SELL") return null;
  if (!finite(f.quantity) || f.quantity <= 0 || !finite(f.price) || f.price < 0) return null;
  const executedAt = text(f.executedAt) ? new Date(f.executedAt) : null;
  if (!executedAt || Number.isNaN(executedAt.getTime())) return null;
  const isOption = f.instrumentType === "OPTION";
  if (isOption && ((f.optionType !== "CALL" && f.optionType !== "PUT") || !finite(f.strike) || f.strike <= 0 || !text(f.expiration))) {
    return null;
  }
  return {
    id: f.id,
    orderId: text(f.orderId) ? f.orderId : null,
    symbol: f.symbol,
    instrumentType: f.instrumentType as UsableFill["instrumentType"],
    optionType: isOption ? (f.optionType as "CALL" | "PUT") : null,
    strike: isOption ? (f.strike as number) : null,
    expiration: isOption ? (f.expiration as string) : null,
    side: f.side,
    quantity: f.quantity,
    price: f.price,
    executedAt: executedAt.toISOString(),
    approvalId: text(f.approvalId) ? f.approvalId : null,
  };
}

/** The spread_id the Legs of one Broker order share. */
const spreadIdOf = (orderId: string) => `broker-order:${orderId}`;

/**
 * Imports Broker fills into a Linked Portfolio as Transactions, skipping any already imported
 * and any that isn't usable, and returns how many it added. Fills of one order that trade more
 * than one instrument are its Legs and share a spread_id, including Legs imported earlier; the
 * fills of a single-instrument order (say, one order filled in parts) share none. Does nothing
 * for a Portfolio that isn't linked.
 */
export function importFills(portfolioId: number, rawFills: readonly unknown[]): number {
  const usable = rawFills.map(toUsableFill).filter((f): f is UsableFill => f !== null);
  const insert = db.prepare(
    `INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, instrument_type, option_type, strike, expiration, source, broker_fill_id, broker_order_id)
     VALUES (?, ${PORTFOLIO_USER_SQL}, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'broker', ?, ?)
     ON CONFLICT (portfolio_id, broker_fill_id) WHERE broker_fill_id IS NOT NULL DO NOTHING`
  );
  const instrumentsInOrder = db.prepare(
    `SELECT COUNT(DISTINCT instrument_type || '|' || symbol || '|' || IFNULL(option_type, '') || '|' || IFNULL(strike, '') || '|' || IFNULL(expiration, '')) AS n
     FROM transactions WHERE portfolio_id = ? AND broker_order_id = ?`
  );
  const groupLegs = db.prepare("UPDATE transactions SET spread_id = ? WHERE portfolio_id = ? AND broker_order_id = ? AND spread_id IS NULL");
  return db.transaction(() => {
    if (!getPortfolioLink(portfolioId)) return 0;
    let imported = 0;
    const orders = new Set<string>();
    for (const f of usable) {
      const { changes } = insert.run(
        portfolioId,
        portfolioId,
        f.symbol,
        f.side,
        f.quantity,
        f.price,
        f.executedAt,
        f.instrumentType,
        f.optionType,
        f.strike,
        f.expiration,
        f.id,
        f.orderId
      );
      imported += changes;
      if (changes > 0 && f.orderId) orders.add(f.orderId);
      // A fill of an order the core placed is an order event, audited with its cause (eodgooch/OpenTerminal#199).
      if (f.orderId) followApproval(portfolioId, f.approvalId, f.orderId);
      if (changes > 0) auditImportedFill(portfolioId, f.id);
    }
    for (const orderId of orders) {
      const { n } = instrumentsInOrder.get(portfolioId, orderId) as { n: number };
      if (n > 1) groupLegs.run(spreadIdOf(orderId), portfolioId, orderId);
    }
    return imported;
  })();
}

export type FillImportResult =
  | { ok: true; imported: number; fillsFrom: string }
  | { ok: false; status: 404 | 409 | 502; error: string };

/** The Linked Portfolio's link and its switched-on Broker, or why there's none. */
function brokerFor(registry: BrokerRegistry, portfolioId: number) {
  const link = getPortfolioLink(portfolioId);
  if (!link) return { ok: false as const, status: 404 as const, error: "a manual Portfolio has no Broker" };
  const broker = registry.get(link.brokerId, portfolioUser(portfolioId));
  if (!broker) return { ok: false as const, status: 409 as const, error: `the Broker "${link.brokerId}" is switched off` };
  return { ok: true as const, link, broker };
}

async function fetchFills(broker: Broker, accountId: string, request: { since?: string; until?: string }, timeoutMs: number) {
  const raw = await withTimeout(Promise.resolve().then(() => broker.fills(accountId, request)), timeoutMs);
  if (!Array.isArray(raw)) throw new Error("the Broker's fills weren't a list");
  return raw as unknown[];
}

const failed = (err: unknown): FillImportResult => ({
  ok: false,
  status: 502,
  error: `the Broker's fills couldn't be read: ${err instanceof Error ? err.message : String(err)}`,
});

type ImportOptions = { now?: Date; timeoutMs?: number };

/**
 * Imports the fills a Linked Portfolio is missing up to now: from a little before its last
 * fetch, or, the first time, the last FILL_HISTORY_DAYS days. What linking and the start-up
 * catch-up call, and what polling a Broker with no update stream repeats.
 */
export async function catchUpFills(
  registry: BrokerRegistry,
  portfolioId: number,
  { now = new Date(), timeoutMs = FILL_IMPORT_TIMEOUT_MS }: ImportOptions = {}
): Promise<FillImportResult> {
  const found = brokerFor(registry, portfolioId);
  if (!found.ok) return found;
  const { link, broker } = found;
  const since = link.fillsThrough
    ? new Date(Date.parse(link.fillsThrough) - FILL_CATCH_UP_OVERLAP_MS).toISOString()
    : historyStartBefore(now);
  let raw: unknown[];
  try {
    raw = await fetchFills(broker, link.accountId, { since }, timeoutMs);
  } catch (err) {
    return failed(err);
  }
  const imported = importFills(portfolioId, raw);
  db.prepare(
    "UPDATE portfolio_links SET fills_from = COALESCE(fills_from, ?), fills_through = MAX(COALESCE(fills_through, ''), ?) WHERE portfolio_id = ?"
  ).run(since, now.toISOString(), portfolioId);
  return { ok: true, imported, fillsFrom: getPortfolioLink(portfolioId)?.fillsFrom ?? since };
}

/**
 * Imports the FILL_HISTORY_DAYS days of fills before a Linked Portfolio's history starts, so
 * each call goes that much further back. The "import older history" action. A Linked Portfolio
 * whose recent fills were never imported (its first import failed) gets those first.
 */
export async function importOlderFills(
  registry: BrokerRegistry,
  portfolioId: number,
  { now = new Date(), timeoutMs = FILL_IMPORT_TIMEOUT_MS }: ImportOptions = {}
): Promise<FillImportResult> {
  const found = brokerFor(registry, portfolioId);
  if (!found.ok) return found;
  const { link, broker } = found;
  if (!link.fillsFrom) return catchUpFills(registry, portfolioId, { now, timeoutMs });
  const until = link.fillsFrom;
  const since = historyStartBefore(new Date(until));
  let raw: unknown[];
  try {
    raw = await fetchFills(broker, link.accountId, { since, until }, timeoutMs);
  } catch (err) {
    return failed(err);
  }
  const imported = importFills(portfolioId, raw);
  db.prepare("UPDATE portfolio_links SET fills_from = MIN(fills_from, ?) WHERE portfolio_id = ?").run(since, portfolioId);
  return { ok: true, imported, fillsFrom: since };
}

export interface FillImports {
  /** Settles once the start-up catch-up is done. */
  ready: Promise<void>;
  /** One round: (re)subscribes or polls each Linked Portfolio as its Broker allows. */
  tick(): Promise<void>;
  /** Stops polling and every live subscription. */
  stop(): void;
}

/**
 * Keeps every Linked Portfolio's Transactions up to date with its Broker while the server runs.
 * The first round, at start-up, catches up on the fills made while the server was down. Each
 * round after that, every `pollMs`, a Linked Portfolio whose Broker has an update stream is
 * subscribed to it (catching up again on subscribing, for the fills made while it wasn't, and
 * then every `streamCatchUpMs`, or on the next round after a catch-up failed), and one whose
 * Broker has none is polled. A Broker that is switched off is unsubscribed and left alone, so
 * its Linked Portfolio stays frozen, until it is switched on again. Never throws.
 */
export function startFillImports(
  registry: BrokerRegistry,
  { pollMs = FILL_POLL_MS, streamCatchUpMs = FILL_STREAM_CATCH_UP_MS }: { pollMs?: number; streamCatchUpMs?: number } = {}
): FillImports {
  /** Each subscribed Linked Portfolio's stream, and when it was last caught up successfully (epoch ms; 0 for never). */
  const subscriptions = new Map<number, { broker: Broker; stop: BrokerUnsubscribe; caughtUpAt: number }>();
  let stopped = false;

  const unsubscribe = (portfolioId: number) => {
    const sub = subscriptions.get(portfolioId);
    if (!sub) return;
    subscriptions.delete(portfolioId);
    try {
      sub.stop();
    } catch {
      // The Broker's stream is gone either way.
    }
  };

  async function round(portfolioId: number) {
    const link = getPortfolioLink(portfolioId);
    const broker = link ? registry.get(link.brokerId, portfolioUser(portfolioId)) : undefined;
    const sub = subscriptions.get(portfolioId);
    if (sub && sub.broker !== broker) unsubscribe(portfolioId);
    if (!link || !broker || stopped) return;
    const streaming = subscriptions.get(portfolioId);
    if (streaming) {
      if (Date.now() - streaming.caughtUpAt < streamCatchUpMs) return;
      if ((await catchUpFills(registry, portfolioId)).ok) streaming.caughtUpAt = Date.now();
      return;
    }
    if (typeof broker.subscribeFills === "function") {
      try {
        const stop = broker.subscribeFills(link.accountId, (fill) => {
          try {
            importFills(portfolioId, [fill]);
          } catch (err) {
            console.warn(`[fills] Couldn't import a live fill into Portfolio ${portfolioId}: ${err instanceof Error ? err.message : String(err)}`);
          }
        });
        subscriptions.set(portfolioId, { broker, stop, caughtUpAt: 0 });
      } catch {
        // Its stream couldn't be opened: poll this round, and try the stream again next round.
      }
    }
    const caughtUp = (await catchUpFills(registry, portfolioId)).ok;
    const opened = subscriptions.get(portfolioId);
    if (opened && caughtUp) opened.caughtUpAt = Date.now();
  }

  let running: Promise<void> | null = null;
  function tick(): Promise<void> {
    if (running) return running;
    running = (async () => {
      const ids = [...allPortfolioLinks().keys()];
      for (const gone of [...subscriptions.keys()].filter((id) => !ids.includes(id))) unsubscribe(gone);
      for (const id of ids) {
        try {
          await round(id);
        } catch (err) {
          console.warn(`[fills] Couldn't import fills into Portfolio ${id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    })().finally(() => {
      running = null;
    });
    return running;
  }

  const ready = tick();
  const timer = setInterval(() => void tick(), pollMs);
  timer.unref();
  return {
    ready,
    tick,
    stop() {
      stopped = true;
      clearInterval(timer);
      for (const id of [...subscriptions.keys()]) unsubscribe(id);
    },
  };
}
