// Bargo Congress Trades API -- a free, unofficial, normalized House+Senate STOCK Act
// trades feed. Unlike houseClerk.ts/senateefd.ts (which scrape a government portal's own
// filings), Bargo already hands back structured JSON for each disclosed transaction, so
// this module is a thin fetch+map, not a scraper/parser.
//
// Base URL, endpoint shape, and all facts cited below were verified live on 2026-12-02
// against https://www.bargo.ai/free-apis/congress/v1 and its published OpenAPI spec at
// https://www.bargo.ai/free-apis/congress/openapi.json -- not taken secondhand.
import { getSetting } from "../config.js";
import type { NormalizedCongressTrade, TransactionType } from "./houseClerk.js";

const BASE_URL = "https://www.bargo.ai/free-apis/congress/v1";
const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;

/** Bargo's own shape for one trade in a GET /trades response (every field nullable per
 * its OpenAPI schema, even though all are marked "required" -- OpenAPI's "required"
 * only means "present in the object," not "non-null"). Confirmed live against real
 * sampled trades (both chambers) on 2026-12-02: no self/spouse/dependent-child owner
 * field exists anywhere on this object -- see mapBargoTrade's ownerType comment. */
export type BargoTrade = {
  member: string | null;
  member_slug: string | null;
  chamber: "house" | "senate" | null;
  state: string | null;
  ticker: string | null;
  asset: string | null;
  type: "purchase" | "sale" | "exchange" | null;
  amount_low: number | null;
  amount_high: number | null;
  amount_range: string | null;
  transaction_date: string | null;
  disclosure_date: string | null;
  est_price: number | null;
  recent_price: number | null;
  recent_price_date: string | null;
  perf_pct: number | null;
  realized_return_pct: number | null;
  outcome: string | null;
  filing_portal: string | null;
};

/** Maps Bargo's `type` ("purchase" | "sale" | "exchange" -- the full enum, confirmed via
 * the live OpenAPI spec's TransactionTypeQuery/Trade schema on 2026-12-02, not guessed
 * from the single "purchase" example on Bargo's doc page) to the shared contract's enum.
 * Returns null for anything unrecognized (including a null `type`) rather than guessing. */
function mapTransactionType(type: BargoTrade["type"]): TransactionType | null {
  if (type === "purchase") return "buy";
  if (type === "sale") return "sell";
  if (type === "exchange") return "exchange";
  return null;
}

/** Maps one Bargo trade object into this project's shared NormalizedCongressTrade shape.
 * Pure/offline -- no network access -- so it's testable directly against captured
 * real-sample fixtures. Returns null for a trade with no chamber (the one field the
 * shared contract requires non-null that Bargo's own schema allows to be absent) rather
 * than fabricating one. */
export function mapBargoTrade(raw: BargoTrade): NormalizedCongressTrade | null {
  if (raw.chamber !== "house" && raw.chamber !== "senate") return null;

  const transactionType = mapTransactionType(raw.type);

  return {
    chamber: raw.chamber,
    memberName: raw.member ?? "",
    // Bargo's trade object has no self/spouse/dependent-child distinction (confirmed
    // live on 2026-12-02: absent from both the published OpenAPI schema and every real
    // sampled trade across both chambers) -- "self" is a documented approximation, not
    // a verified fact about any given trade's actual owner.
    ownerType: "self",
    ticker: raw.ticker,
    assetDescription: raw.asset ?? "",
    transactionType,
    transactionDate: raw.transaction_date,
    disclosureDate: raw.disclosure_date ?? "",
    amountRangeLow: raw.amount_low,
    amountRangeHigh: raw.amount_high,
    amountRangeLabel: raw.amount_range ?? "",
    // Confirmed live on 2026-12-02 (sampled both chambers): `filing_portal` is always the
    // same generic chamber-level URL (the House Clerk's or Senate eFD's landing page),
    // never a per-filing link -- unlike houseClerk.ts/senateefd.ts's own sourceUrl, which
    // points at the exact filing. Bargo-sourced rows' sourceUrl is lower-fidelity: a
    // reader can't click through to the specific disclosure, only to the portal to search
    // for it themselves.
    // "" rather than raw.filing_portal verbatim: congress_trades.source_url is NOT NULL
    // (db.ts), and this module's own premise (every Trade field is nullable per the live
    // OpenAPI schema, despite filing_portal's declared type) means a null here, however
    // unobserved so far, can't be allowed to reach the ingest insert and roll back a
    // whole batch over one row.
    sourceUrl: raw.filing_portal ?? "",
    // The canonical contract's four-field discriminant (see houseClerk.ts's
    // NormalizedCongressTrade comment): "always populated when [parseable is] true, and
    // null when it's false." All four -- not just type/date -- must be present.
    parseable:
      transactionType !== null &&
      raw.transaction_date !== null &&
      raw.amount_low !== null &&
      raw.amount_high !== null,
  };
}

type TradesResponse = { trades: BargoTrade[]; page: number; limit: number; count: number };

export type BargoTradesFilters = {
  ticker?: string;
  member?: string;
  chamber?: "house" | "senate";
  type?: "purchase" | "sale" | "exchange";
  /** YYYY-MM-DD, inclusive lower bound on transaction_date. */
  from?: string;
  /** YYYY-MM-DD, inclusive upper bound on transaction_date. */
  to?: string;
  /** Rows per page: up to 100 keyless, up to 250 with BARGO_API_KEY set. */
  limit?: number;
  page?: number;
};

/** Thrown specifically for a 429 response, so callers (and eodgooch/OpenTerminal#131/eodgooch/OpenTerminal#132's eventual
 * withFallback wiring) can distinguish "we're rate-limited, back off" from a generic
 * fetch/network failure rather than having both look identical. */
export class BargoRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BargoRateLimitError";
  }
}

function buildTradesUrl(filters: BargoTradesFilters): string {
  const url = new URL(`${BASE_URL}/trades`);
  const params: Record<string, string | number | undefined> = {
    ticker: filters.ticker,
    member: filters.member,
    chamber: filters.chamber,
    type: filters.type,
    from: filters.from,
    to: filters.to,
    limit: filters.limit,
    page: filters.page,
  };
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/** Bargo accepts an optional free API key via three equally-valid mechanisms per its
 * live OpenAPI spec's `securitySchemes` (confirmed 2026-12-02, not assumed from the
 * Bearer-only example shown for Bargo's separate MCP config): an `X-Api-Key` header,
 * an `Authorization: Bearer` header, or a `?token=` query param -- `security: [{}, ...]`
 * on every operation means no auth is also always valid (keyless mode). This module
 * uses the `X-Api-Key` header, the most explicit of the three, and only sends it when
 * BARGO_API_KEY is actually set -- unlike finnhub.ts's requireApiKey(), a missing key
 * here is never an error, just the (rate-limited) keyless tier. The key is a secret
 * Setting under Settings › Advanced (ADR-0010), resolved on every request, so one saved
 * in the UI applies to the next request with no restart. */
function authHeaders(): Record<string, string> {
  const key = getSetting("BARGO_API_KEY");
  return key ? { "X-Api-Key": key } : {};
}

/** Best-effort extraction of Bargo's `{"error": "..."}` body shape (confirmed via the
 * live OpenAPI spec's Error schema, shared by its 400/401/429 responses) -- falls back
 * to undefined if the body isn't JSON or doesn't have that shape, so a malformed error
 * body never itself crashes error handling. */
async function readErrorMessage(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : undefined;
  } catch {
    return undefined;
  }
}

/** Fetches congressional trades from Bargo's /trades endpoint and maps them into the
 * shared NormalizedCongressTrade contract. A plain async function, no key required --
 * safe to call as-is and to later wrap in registry.ts's withFallback()/tracked() (not
 * done in this ticket; see eodgooch/OpenTerminal#131/eodgooch/OpenTerminal#132). Throws a descriptive Error on any non-2xx
 * response; specifically a BargoRateLimitError on 429 so callers can tell "back off,
 * try again later" apart from every other failure. */
export async function fetchBargoTrades(filters: BargoTradesFilters = {}): Promise<NormalizedCongressTrade[]> {
  const url = buildTradesUrl(filters);
  const res = await fetch(url, {
    headers: authHeaders(),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (res.status === 429) {
    const message = await readErrorMessage(res);
    throw new BargoRateLimitError(`bargo: rate limited (429) for /trades${message ? `: ${message}` : ""}`);
  }
  if (!res.ok) {
    const message = await readErrorMessage(res);
    throw new Error(`bargo ${res.status} for /trades${message ? `: ${message}` : ""}`);
  }

  const data = (await res.json()) as TradesResponse;
  const mapped: NormalizedCongressTrade[] = [];
  for (const raw of data.trades) {
    const trade = mapBargoTrade(raw);
    if (trade) mapped.push(trade);
  }
  return mapped;
}
