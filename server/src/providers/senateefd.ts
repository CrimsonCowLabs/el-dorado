// Senate eFD (electronic financial disclosure) — Periodic Transaction Reports (PTRs),
// the STOCK Act filings members use to disclose individual stock trades.
//
// Unlike SEC EDGAR (secedgar.ts) or the House's bulk-ZIP disclosures, the Senate side
// (https://efdsearch.senate.gov/) is a search-only portal with no documented public API.
// Verified by hand against the live site on 2026-12-02:
//   1. GET /search/home/ serves a disclaimer page with a per-session CSRF token.
//   2. POST-ing that token + prohibition_agreement=1 back to /search/home/ sets a
//      signed `sessionid` cookie (Django's session middleware) that unlocks search.
//   3. The search results grid is a DataTables "serverSide" table: POSTing to
//      /search/report/data/ with report_types=[11] (11 = "Periodic Transactions")
//      returns JSON rows, each linking to a detail page.
//   4. Most individual PTR pages (/search/view/ptr/<uuid>/) are server-rendered HTML
//      tables (parsed below). BUT the site's own copy says reports "display in the
//      format they were filed: either electronically (text) or on paper (images)" —
//      confirmed live: older/paper filings live at a *different* URL shape
//      (/search/view/paper/<uuid>/) and render as a scanned-image carousel with no
//      table and no text layer at all. Those are surfaced as a single
//      `parseable: false` placeholder trade, per the same policy as the House
//      scanner's unparseable scanned filings.
//
// Fragility: none of this is a documented, versioned API — it's screen-scraping a
// server-rendered Django app. The session handshake, the DataTables param shape, and
// the detail-page table markup can all change without notice and would silently break
// this module. There is no public JSON API confirmed to exist (a secondhand claim about
// `efts.senate.gov` and a community-maintained GitHub mirror were both considered and
// deliberately NOT relied on here, since neither could be independently verified).
import { mapWithConcurrency } from "../concurrency.js";
import { envString } from "../env.js";

const BASE = "https://efdsearch.senate.gov";

// efdsearch.senate.gov asks nothing of callers the way SEC EDGAR does (no mandated
// User-Agent shape), but identifying ourselves is good citizenship on a government
// portal we're hitting programmatically — same spirit as secedgar.ts's SEC_UA.
export const SENATE_UA = `ElDorado ${envString("SENATE_EFD_CONTACT") ?? envString("SEC_EDGAR_CONTACT") ?? "admin@example.com"}`;

const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;

// Bounds how many PTR detail pages a single fetchRecentSenatePtrTrades() call fetches
// concurrently, so one call can't burst a pile of simultaneous requests at the portal.
const SENATE_FETCH_CONCURRENCY = 5;

export type OwnerType = "self" | "spouse" | "dependent-child";
export type TransactionType = "buy" | "sell" | "exchange";

export type NormalizedCongressTrade = {
  chamber: "house" | "senate";
  memberName: string;
  ownerType: OwnerType;
  ticker: string | null;
  assetDescription: string;
  transactionType: TransactionType;
  transactionDate: string;
  disclosureDate: string;
  amountRangeLow: number;
  amountRangeHigh: number;
  amountRangeLabel: string;
  sourceUrl: string;
  parseable: boolean;
};

type PtrMeta = {
  memberName: string;
  sourceUrl: string;
  disclosureDate: string;
};

/** Converts a Senate eFD "MM/DD/YYYY" date cell to ISO "YYYY-MM-DD", zero-padding
 * single-digit month/day so the result stays lexicographically sortable. Throws on
 * anything that doesn't parse as a 3-part date, rather than silently baking an
 * "undefined-undefined-undefined" string into a NormalizedCongressTrade — callers
 * catch this per-row and mark that row `parseable: false` instead. */
function mmddyyyyToIso(mmddyyyy: string): string {
  const parts = mmddyyyy.trim().split("/");
  if (parts.length !== 3 || parts.some((p) => p === "" || !/^\d+$/.test(p))) {
    throw new Error(`senate efd: unparseable date "${mmddyyyy}"`);
  }
  const [mm, dd, yyyy] = parts;
  return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
}

/** Parses a STOCK Act amount-range label (e.g. "$1,001 - $15,000" or
 * "Over $50,000,000") into numeric bounds. `recognized: false` for any label in a
 * shape this parser doesn't know, so callers can fold that into `parseable` instead
 * of silently reporting a confident-looking $0 trade. */
function parseAmountRange(label: string): { low: number; high: number; recognized: boolean } {
  const range = label.match(/\$([\d,]+)\s*-\s*\$([\d,]+)/);
  if (range) {
    return { low: Number(range[1].replace(/,/g, "")), high: Number(range[2].replace(/,/g, "")), recognized: true };
  }
  // "Over $X,XXX,XXX" — the top STOCK Act bracket has no upper bound. There's no honest
  // finite number for "high" here; clamping it to the same value as "low" avoids
  // smuggling Infinity into a numeric field (which silently becomes `null` through
  // JSON). amountRangeLabel carries the real, unbounded text verbatim.
  const over = label.match(/Over\s*\$([\d,]+)/i);
  if (over) {
    const low = Number(over[1].replace(/,/g, ""));
    return { low, high: low, recognized: true };
  }
  return { low: 0, high: 0, recognized: false };
}

function mapOwnerType(raw: string): OwnerType {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "spouse") return "spouse";
  if (normalized === "dependent child") return "dependent-child";
  // Senate eFD's "Joint" and "Self" both get attributed to the filer themselves;
  // the shared NormalizedCongressTrade contract has no "joint" owner type, so this
  // is a deliberate, lossy collapse rather than an oversight.
  return "self";
}

function mapTransactionType(raw: string): TransactionType | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized.includes("purchase")) return "buy";
  if (normalized.includes("sale")) return "sell";
  if (normalized.includes("exchange")) return "exchange";
  return null;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&") // decoded last so a literal "&amp;amp;" doesn't become "&" twice
    .replace(/\s+/g, " ")
    .trim();
}

function extractTicker(cellHtml: string): string | null {
  const link = cellHtml.match(/<a[^>]*>([^<]*)<\/a>/);
  const text = stripTags(link ? link[1] : cellHtml);
  return text === "" || text === "--" ? null : text;
}

function extractAssetDescription(cellHtml: string): string {
  // The asset name cell sometimes carries a trailing `<div class="text-muted">...</div>`
  // with bond coupon/maturity details appended after the name — cut those off rather
  // than folding them into assetDescription.
  const beforeMutedDiv = cellHtml.split(/<div/)[0];
  return stripTags(beforeMutedDiv);
}

function extractRows(html: string): string[] {
  // Attribute-tolerant to match extractCells below — the live table carries
  // class="table table-striped" and a header `<tr class="header">`, so a strict
  // tagless match here would be inconsistent even though this particular table's
  // <tbody>/<tr> happen to be bare today.
  const tbody = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/);
  if (!tbody) return [];
  return [...tbody[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
}

function extractCells(rowHtml: string): string[] {
  return [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
}

/** Parses one Senate PTR detail page's transaction table into normalized trades.
 * Pure/offline — no network access — so it's testable directly against fixture HTML. */
export function parsePtrDetailHtml(html: string, meta: PtrMeta): NormalizedCongressTrade[] {
  const rows = extractRows(html);
  if (rows.length === 0) {
    // No transactions table at all — most likely a paper filing rendered as a scanned
    // PDF image with no text layer, per the site's own disclosure-format notice.
    return [
      {
        chamber: "senate",
        memberName: meta.memberName,
        ownerType: "self",
        ticker: null,
        assetDescription: "",
        transactionType: "sell",
        transactionDate: meta.disclosureDate,
        disclosureDate: meta.disclosureDate,
        amountRangeLow: 0,
        amountRangeHigh: 0,
        amountRangeLabel: "",
        sourceUrl: meta.sourceUrl,
        parseable: false,
      },
    ];
  }

  const trades: NormalizedCongressTrade[] = [];
  for (const rowHtml of rows) {
    const cells = extractCells(rowHtml);
    if (cells.length < 9) continue; // malformed row — skip rather than guess

    const [, transactionDateCell, ownerCell, tickerCell, assetNameCell, , typeCell, amountCell] = cells;
    const transactionType = mapTransactionType(typeCell);
    const amountLabel = stripTags(amountCell);
    const { low, high, recognized: amountRecognized } = parseAmountRange(amountLabel);

    // A row whose date cell doesn't parse (e.g. a markup change leaves it empty)
    // is reported as a single degraded, explicitly-unparseable row rather than
    // throwing and losing every other row on the same filing.
    let transactionDate: string;
    try {
      transactionDate = mmddyyyyToIso(stripTags(transactionDateCell));
    } catch {
      transactionDate = meta.disclosureDate;
      trades.push({
        chamber: "senate",
        memberName: meta.memberName,
        ownerType: mapOwnerType(stripTags(ownerCell)),
        ticker: extractTicker(tickerCell),
        assetDescription: extractAssetDescription(assetNameCell),
        transactionType: transactionType ?? "sell",
        transactionDate,
        disclosureDate: meta.disclosureDate,
        amountRangeLow: low,
        amountRangeHigh: high,
        amountRangeLabel: amountLabel,
        sourceUrl: meta.sourceUrl,
        parseable: false,
      });
      continue;
    }

    trades.push({
      chamber: "senate",
      memberName: meta.memberName,
      ownerType: mapOwnerType(stripTags(ownerCell)),
      ticker: extractTicker(tickerCell),
      assetDescription: extractAssetDescription(assetNameCell),
      // Falls back to "sell" when the filing uses a transaction-type label this parser
      // doesn't recognize (none seen in practice beyond Purchase/Sale/Exchange) — flagged
      // via `parseable: false` rather than silently asserting a confident type.
      transactionType: transactionType ?? "sell",
      transactionDate,
      disclosureDate: meta.disclosureDate,
      amountRangeLow: low,
      amountRangeHigh: high,
      amountRangeLabel: amountLabel,
      sourceUrl: meta.sourceUrl,
      // False whenever either the transaction type or the amount-range label was in a
      // shape this parser doesn't recognize — ticker/asset/owner/date are still the
      // real parsed values in that case, not placeholders (contrast with the
      // whole-page "no table at all" case above, which zeroes everything out).
      parseable: transactionType !== null && amountRecognized,
    });
  }
  return trades;
}

// --- Session + listing + fetch orchestration -------------------------------------
//
// This is the fragile part (see file header): a hand-verified screen-scrape of a
// Django app with no documented API. Every step below was confirmed by hand against
// the live site on 2026-12-02, but none of it is contractually stable.

type Session = { cookie: string; csrfToken: string; expires: number };

// Django's own signed `sessionid` cookie is long-lived, but re-deriving it isn't
// expensive and a conservative TTL keeps this module from silently using a session
// that the server has since invalidated. Mirrors secedgar.ts's module-level cache
// pattern (there: the ticker map; here: the disclaimer-agreement session).
const SESSION_TTL_MS = 20 * 60 * 1000;
let sessionCache: Session | null = null;
// Dedupes concurrent cache-miss callers onto one in-flight handshake instead of each
// independently POSTing the disclaimer agreement and clobbering each other's cached
// session (the last one to finish would otherwise silently win).
let sessionPromise: Promise<Session> | null = null;

function parseSetCookies(setCookies: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of setCookies) {
    const [pair] = raw.split(";");
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return out;
}

async function senateFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": SENATE_UA, ...init.headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  return res;
}

/** Accepts the eFD disclaimer (required before search results are available) and
 * returns the resulting session cookie + CSRF token, caching it for SESSION_TTL_MS.
 * Concurrent cache-miss callers share one in-flight handshake rather than each
 * running their own. Pass `force: true` to bypass a still-fresh cache entry — used
 * when the server itself has rejected a cached session as invalid (see
 * withSessionRetry below), since the TTL alone can't detect server-side revocation. */
function getSession(force = false): Promise<Session> {
  if (!force && sessionCache && Date.now() < sessionCache.expires) return Promise.resolve(sessionCache);
  if (!sessionPromise) {
    sessionPromise = establishSession().finally(() => {
      sessionPromise = null;
    });
  }
  return sessionPromise;
}

async function establishSession(): Promise<Session> {
  const homeRes = await senateFetch(`${BASE}/search/home/`);
  if (!homeRes.ok) throw new Error(`senate efd: GET /search/home/ ${homeRes.status}`);
  const homeHtml = await homeRes.text();
  const homeCookies = parseSetCookies(homeRes.headers.getSetCookie?.() ?? []);
  const csrfToken = homeCookies.csrftoken;
  const formTokenMatch = homeHtml.match(/name="csrfmiddlewaretoken" value="([^"]+)"/);
  if (!csrfToken || !formTokenMatch) {
    throw new Error("senate efd: could not locate a CSRF token on the disclaimer page (site markup may have changed)");
  }

  // redirect: "manual" is required here — with the default "follow", fetch would
  // transparently chase the 302 to /search/ and hand back only the *final*
  // response, discarding this response's Set-Cookie (the sessionid we need).
  const agreeRes = await senateFetch(`${BASE}/search/home/`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `csrftoken=${csrfToken}`,
      Referer: `${BASE}/search/home/`,
    },
    body: new URLSearchParams({ csrfmiddlewaretoken: formTokenMatch[1], prohibition_agreement: "1" }).toString(),
  });
  const agreeCookies = parseSetCookies(agreeRes.headers.getSetCookie?.() ?? []);
  const sessionId = agreeCookies.sessionid;
  if (!sessionId) {
    throw new Error("senate efd: disclaimer agreement did not return a session cookie (site flow may have changed)");
  }

  const session: Session = { cookie: `csrftoken=${csrfToken}; sessionid=${sessionId}`, csrfToken, expires: Date.now() + SESSION_TTL_MS };
  sessionCache = session;
  return session;
}

// Electronic PTRs live at /search/view/ptr/<id>/; older/paper filings (confirmed
// live, see file header) link to a *different* path, /search/view/paper/<id>/.
// Both need to be followed — dropping "paper" links here would silently discard
// those filings from the output instead of surfacing them as `parseable: false`.
type FilingKind = "ptr" | "paper";
type PtrListingEntry = { kind: FilingKind; id: string; memberName: string; disclosureDate: string };

function parseListingLink(linkHtml: unknown): { kind: FilingKind; id: string } | null {
  if (typeof linkHtml !== "string") return null; // tolerate an unexpected row shape
  const match = linkHtml.match(/\/search\/view\/(ptr|paper)\/([0-9A-Za-z-]+)\//);
  if (!match) return null;
  return { kind: match[1] as FilingKind, id: match[2] };
}

/** Lists one page of Periodic Transaction Reports (report_type 11) via the search
 * grid's DataTables "serverSide" endpoint, `start`-offset and `length`-sized —
 * shared by listRecentPtrs (one page, from the top) and fetchSenatePtrTradesSince
 * below (paging through multiple pages until results fall outside a date window).
 *
 * Returns both the successfully-parsed `entries` (a malformed row — unparseable
 * disclosure date, unexpected shape — is dropped, see below) and `rawRowCount`, the
 * number of rows the server actually returned for this page *before* that filtering.
 * fetchSenatePtrTradesSince needs rawRowCount, not entries.length, to decide whether a
 * page was short because the listing is exhausted — using the filtered count there
 * would mistake "this page had one malformed row" for "this is the last page" and stop
 * paging early, silently dropping every older filing that was still in its window. */
async function listPtrsPage(
  session: Session,
  start: number,
  length: number
): Promise<{ entries: PtrListingEntry[]; rawRowCount: number }> {
  const res = await senateFetch(`${BASE}/search/report/data/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-CSRFToken": session.csrfToken,
      Cookie: session.cookie,
      Referer: `${BASE}/search/`,
    },
    body: new URLSearchParams({
      report_types: "[11]",
      filer_types: "[]",
      submitted_start_date: "",
      submitted_end_date: "",
      candidate_state: "",
      senator_state: "",
      office_id: "",
      first_name: "",
      last_name: "",
      draw: "1",
      start: String(start),
      length: String(length),
      // Explicit, rather than relying on the grid's undocumented default sort order
      // (column 4 is the disclosure-date column in this response shape — verified
      // live: requesting desc here matches the order already observed without any
      // order params, but pinning it down removes the guesswork). fetchSenatePtrTradesSince
      // below depends on this descending order to know when it's safe to stop paging.
      "order[0][column]": "4",
      "order[0][dir]": "desc",
    }).toString(),
  });
  if (res.status === 403) throw new SenateAuthError(`senate efd: POST /search/report/data/ ${res.status}`);
  if (!res.ok) throw new Error(`senate efd: POST /search/report/data/ ${res.status}`);
  const body = (await res.json()) as { data?: unknown[] };
  const rows = body.data ?? [];

  const entries: PtrListingEntry[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [firstName, lastName, , linkHtml, disclosureDateRaw] = row as unknown[];
    const link = parseListingLink(linkHtml);
    if (!link || typeof firstName !== "string" || typeof lastName !== "string" || typeof disclosureDateRaw !== "string") continue;
    try {
      entries.push({
        kind: link.kind,
        id: link.id,
        memberName: `${firstName} ${lastName}`.trim(),
        disclosureDate: mmddyyyyToIso(disclosureDateRaw),
      });
    } catch {
      // Unparseable disclosure date on this one listing row — skip it rather than
      // fail the whole listing fetch over a single malformed row.
    }
  }
  return { entries, rawRowCount: rows.length };
}

/** Lists the most recent Periodic Transaction Reports, newest-first, one page from
 * the top — the shape fetchRecentSenatePtrTrades below needs. */
async function listRecentPtrs(session: Session, limit: number): Promise<PtrListingEntry[]> {
  const { entries } = await listPtrsPage(session, 0, limit);
  return entries;
}

async function fetchPtrDetail(session: Session, entry: PtrListingEntry): Promise<NormalizedCongressTrade[]> {
  const sourceUrl = `${BASE}/search/view/${entry.kind}/${entry.id}/`;
  const res = await senateFetch(sourceUrl, { headers: { Cookie: session.cookie } });
  if (res.status === 403) throw new SenateAuthError(`senate efd: GET ${sourceUrl} ${res.status}`);
  if (!res.ok) throw new Error(`senate efd: GET ${sourceUrl} ${res.status}`);
  const html = await res.text();
  return parsePtrDetailHtml(html, { memberName: entry.memberName, sourceUrl, disclosureDate: entry.disclosureDate });
}

/** Thrown when the portal rejects a request with 403 — the one signal available
 * (there's no documented "session expired" response) that a cached session has
 * been invalidated server-side before its client-side TTL expired. */
class SenateAuthError extends Error {}

/** Runs `fn` against a session; if the portal responds 403 (suggesting the cached
 * session was revoked server-side), forces a fresh handshake and retries exactly
 * once rather than failing the whole call on a session the TTL hadn't caught yet. */
async function withSessionRetry<T>(fn: (session: Session) => Promise<T>): Promise<T> {
  const session = await getSession();
  try {
    return await fn(session);
  } catch (err) {
    if (!(err instanceof SenateAuthError)) throw err;
    const freshSession = await getSession(true);
    return fn(freshSession);
  }
}

/** Fetches and parses the most recent Senate Periodic Transaction Reports (PTRs),
 * newest-first. No persistence, no ticker resolution — just normalized trades for
 * a downstream ingest pipeline (see eodgooch/OpenTerminal#111) to consume.
 *
 * `limit` bounds how many *filings* are requested, not how many trades come back:
 * a filing can report multiple trades, and a filing whose own fetch fails
 * (timeout, transient 5xx) is silently skipped (see below) — so the result length
 * is a lower bound on real listed trades, not an exact count. */
export async function fetchRecentSenatePtrTrades(limit = 50): Promise<NormalizedCongressTrade[]> {
  const listing = await withSessionRetry((session) => listRecentPtrs(session, limit));
  // A single filing's own fetch failing (timeout, transient 5xx) shouldn't take down
  // the whole batch — skip it, same policy as secedgar.ts's per-filing `.catch(() => [])`.
  // This is distinct from a filing that *fetched fine but had no parseable table*
  // (e.g. a scanned paper filing), which parsePtrDetailHtml already reports explicitly
  // via `parseable: false` instead of being swallowed here.
  const parsed = await mapWithConcurrency(listing, SENATE_FETCH_CONCURRENCY, (entry) =>
    withSessionRetry((session) => fetchPtrDetail(session, entry)).catch(() => [] as NormalizedCongressTrade[])
  );
  return parsed.flat();
}

// Bounds how many filings one fetchSenatePtrTradesSince page request asks the listing
// endpoint for — smaller than, say, a single giant `length` so a backfill spanning a
// busy year doesn't risk one oversized DataTables response, while still keeping the
// page count (and therefore round trips) reasonable.
const SENATE_BACKFILL_PAGE_SIZE = 100;

// Safety cap on how many pages fetchSenatePtrTradesSince will request before giving up —
// guards against paging forever if the listing's sort order or disclosure-date shape
// ever changed server-side in a way that breaks the "stop once a page goes stale" check
// below (at SENATE_BACKFILL_PAGE_SIZE=100 this is 50,000 filings, far more than one
// chamber discloses in any realistic multi-year window).
const SENATE_BACKFILL_MAX_PAGES = 500;

/**
 * Fetches and parses every Senate PTR disclosed on or after `cutoffDate` (an ISO
 * "YYYY-MM-DD" string), for an ingest backfill (eodgooch/OpenTerminal#111) that needs "everything since
 * date X" rather than fetchRecentSenatePtrTrades's "most recent N filings" cursor.
 *
 * Senate eFD's listing endpoint has no date-range query parameter of its own (unlike
 * the House Clerk's per-year bulk index) — this pages through the same
 * report_types=[11] DataTables listing fetchRecentSenatePtrTrades uses, relying on its
 * explicit `order[0][column]=4,dir=desc` (newest-first) to know it can stop as soon as
 * a page's rows fall before the cutoff, rather than walking the entire listing.
 */
export async function fetchSenatePtrTradesSince(
  cutoffDate: string,
  pageSize = SENATE_BACKFILL_PAGE_SIZE
): Promise<NormalizedCongressTrade[]> {
  const matching: PtrListingEntry[] = [];
  let start = 0;
  for (let page = 0; page < SENATE_BACKFILL_MAX_PAGES; page++) {
    const { entries, rawRowCount } = await withSessionRetry((session) => listPtrsPage(session, start, pageSize));
    if (rawRowCount === 0) break; // exhausted the listing

    const inWindow = entries.filter((e) => e.disclosureDate >= cutoffDate);
    matching.push(...inWindow);

    // Newest-first order (see listPtrsPage) means once a page contains any row older
    // than the cutoff, every subsequent page is older still — safe to stop here.
    // Compared against entries.length (the successfully-parsed rows), not rawRowCount:
    // a page that's short only because one row was malformed (see listPtrsPage) must
    // not be mistaken for "every remaining row on this page is before the cutoff."
    if (inWindow.length < entries.length) break;
    // "Was this the last page?" must use rawRowCount, not entries.length -- a page
    // with e.g. one malformed row has entries.length < pageSize even though the
    // server still has a full page's worth (and more) of further rows to page through.
    if (rawRowCount < pageSize) break;
    start += pageSize;
  }

  // Same per-filing failure policy as fetchRecentSenatePtrTrades: one filing's fetch
  // failing shouldn't take down the whole backfill.
  const parsed = await mapWithConcurrency(matching, SENATE_FETCH_CONCURRENCY, (entry) =>
    withSessionRetry((session) => fetchPtrDetail(session, entry)).catch(() => [] as NormalizedCongressTrade[])
  );
  return parsed.flat();
}
