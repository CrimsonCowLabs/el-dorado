// Ingest pipeline for Congress Trades (issue eodgooch/OpenTerminal#111): accepts the normalized trade shape
// produced by providers/houseClerk.ts's houseTrades() and providers/senateefd.ts's
// fetchRecentSenatePtrTrades()/fetchSenatePtrTradesSince(), dedups against what's
// already stored, and persists it to the congress_trades table (see db.ts). No HTTP
// route/UI exposure (eodgooch/OpenTerminal#113) and no automatic scheduling (eodgooch/OpenTerminal#112) -- backfillCongressTrades
// below is a plain callable function, meant to be invoked directly from a script or test.
//
// Type reconciliation: houseClerk.ts's NormalizedCongressTrade has transactionType/
// transactionDate/amountRangeLow/amountRangeHigh as nullable, to honestly represent an
// older House PTR that's a scanned paper filing with no text layer (genuinely unknown
// transaction detail). senateefd.ts's copy has the same four fields as non-nullable,
// since in practice a Senate PTR detail page either parses cleanly or is itself flagged
// `parseable: false` with the whole row zeroed out (see that file's parsePtrDetailHtml) --
// it never has a *partially* unknown transaction the way a House paper filing does. This
// module adopts House's nullable shape as the one canonical contract (re-exported below)
// rather than forcing House's genuinely-unknown fields to lie with a fake 0/placeholder:
// a Senate trade's non-nullable fields still satisfy this nullable contract structurally
// (every Senate trade just happens to always provide a non-null value), so no change to
// either scanner file was needed to make both satisfy one shape.
import { db } from "./db.js";
import { houseTrades } from "./providers/houseClerk.js";
import type { NormalizedCongressTrade } from "./providers/houseClerk.js";
import { fetchRecentSenatePtrTrades, fetchSenatePtrTradesSince } from "./providers/senateefd.js";
import { fetchBargoTrades } from "./providers/bargo.js";
import { withFallback } from "./providers/registry.js";

export type { NormalizedCongressTrade };

/** How many previously-stored rows (same dedup key) a batch's ingest skipped vs how
 * many new rows it actually inserted. */
export type IngestResult = { inserted: number; skipped: number };

/**
 * Builds this trade row's composite natural key: a single filing/PTR can disclose
 * multiple individual trades, so `sourceUrl` alone doesn't identify one row -- `rowIndex`
 * (this trade's 0-based position among same-sourceUrl *and* same-content trades,
 * assigned by ingestCongressTrades below -- see that function's groupKey) disambiguates
 * those. ticker/transactionDate/ownerType are included too, purely as defense in depth:
 * if a future change to either scanner ever reordered a filing's own trades between two
 * fetches, including them keeps the same logical trade line matched to the same key
 * instead of silently drifting onto a different trade at the same index.
 */
function dedupKey(trade: NormalizedCongressTrade, rowIndex: number): string {
  return JSON.stringify([trade.sourceUrl, rowIndex, trade.ticker, trade.transactionDate, trade.ownerType]);
}

/**
 * Content fingerprint of a trade, deliberately excluding `sourceUrl` -- used by
 * ingestCongressTrades below to group same-sourceUrl trades by what they actually
 * *are*, not just by their raw position in the batch. houseClerk.ts's/senateefd.ts's
 * own direct scrapes give every filing a distinct, per-filing sourceUrl, so this
 * grouping is equivalent to plain per-sourceUrl position there. bargo.ts's trades are
 * different: Bargo's `filing_portal` is "always the same generic chamber-level URL ...
 * never a per-filing link" (see that file's mapBargoTrade comment), so every trade in a
 * fetchBargoTrades() batch shares one sourceUrl. Without this content fingerprint,
 * rowIndex would just be each trade's raw position among *all* same-chamber Bargo
 * trades in the batch -- and since dailyCongressTradesSync's daily
 * fetchSenateTradesForDailySync() re-fetches Bargo's sliding "most recent N" window
 * fresh every run, the same real trade silently shifts to a different position (and
 * therefore a different dedup_key) as newer trades push it down the list, producing a
 * duplicate row instead of being recognized as already-ingested.
 */
function contentFingerprint(trade: NormalizedCongressTrade): string {
  return JSON.stringify([
    trade.chamber,
    trade.memberName,
    trade.ownerType,
    trade.ticker,
    trade.assetDescription,
    trade.transactionType,
    trade.transactionDate,
    trade.amountRangeLow,
    trade.amountRangeHigh,
    trade.amountRangeLabel,
  ]);
}

const insertStmt = db.prepare(`
  INSERT OR IGNORE INTO congress_trades (
    dedup_key, chamber, member_name, owner_type, ticker, asset_description,
    transaction_type, transaction_date, disclosure_date,
    amount_range_low, amount_range_high, amount_range_label,
    source_url, parseable
  ) VALUES (
    @dedupKey, @chamber, @memberName, @ownerType, @ticker, @assetDescription,
    @transactionType, @transactionDate, @disclosureDate,
    @amountRangeLow, @amountRangeHigh, @amountRangeLabel,
    @sourceUrl, @parseable
  )
`);

/**
 * Persists a batch of normalized congress trades, deduping against rows already stored
 * (see dedupKey). Safe to call repeatedly with overlapping or identical batches -- a
 * filing already ingested is skipped, not re-inserted.
 *
 * Trades sharing the same (sourceUrl, content fingerprint) group must appear in a
 * stable relative order across calls -- true today: each scanner's output is a pure
 * parse of one fetched document per filing, with trades emitted in document order, and
 * `trades.flat()` never reorders across filings. Grouping by content fingerprint (not
 * just raw position within a sourceUrl) is what keeps `rowIndex` a stable per-filing
 * disambiguator even when many trades share one non-per-filing sourceUrl (Bargo's
 * `filing_portal` -- see contentFingerprint's comment): a given real trade's own
 * position within its (sourceUrl, identical-content) group doesn't shift just because
 * unrelated trades elsewhere in the batch did. The order of *different* filings (or
 * different-content trades) within or across batches doesn't matter.
 */
export function ingestCongressTrades(trades: NormalizedCongressTrade[]): IngestResult {
  const rowIndexByGroup = new Map<string, number>();
  let inserted = 0;
  let skipped = 0;

  const run = db.transaction((batch: NormalizedCongressTrade[]) => {
    for (const trade of batch) {
      const groupKey = `${trade.sourceUrl}\u0000${contentFingerprint(trade)}`;
      const rowIndex = rowIndexByGroup.get(groupKey) ?? 0;
      rowIndexByGroup.set(groupKey, rowIndex + 1);

      const info = insertStmt.run({
        dedupKey: dedupKey(trade, rowIndex),
        chamber: trade.chamber,
        memberName: trade.memberName,
        ownerType: trade.ownerType,
        ticker: trade.ticker,
        assetDescription: trade.assetDescription,
        transactionType: trade.transactionType,
        transactionDate: trade.transactionDate,
        disclosureDate: trade.disclosureDate,
        amountRangeLow: trade.amountRangeLow,
        amountRangeHigh: trade.amountRangeHigh,
        amountRangeLabel: trade.amountRangeLabel,
        sourceUrl: trade.sourceUrl,
        parseable: trade.parseable ? 1 : 0,
      });
      if (info.changes > 0) inserted++;
      else skipped++;
    }
  });
  run(trades);

  return { inserted, skipped };
}

/**
 * House Clerk scan (houseClerk.ts's houseTrades) with Bargo's keyless House-filtered
 * trades wired in as a fallback tier (eodgooch/OpenTerminal#132, see ADR-0007), via the same withFallback/
 * tracked registry pattern `routes/market.ts` already uses to compose its own provider
 * chains. houseClerk.ts/bargo.ts stay unaware of each other -- this composition lives
 * here, at the one call site, the same way market.ts (not yahoo.ts/stooq.ts themselves)
 * owns its own fallback chains.
 *
 * Unlike finnhub.ts's FINNHUB_API_KEY-gated tier, this fallback needs no key or signup
 * to be in the chain: Bargo's keyless access (see bargo.ts's authHeaders()) always
 * works, just at a lower rate limit than with the optional BARGO_API_KEY Setting.
 *
 * Bargo's free tier only covers the trailing ~3 months of disclosed trades (ADR-0007),
 * so a from/to window for an old backfill year comes back as a clean 200 with zero rows,
 * not a thrown error. That "nothing in range" case is treated as this fallback attempt
 * failing too (rather than letting an old year silently look like "zero trades were
 * disclosed that year") -- an accepted limitation (Bargo can't backfill), not a bug to
 * work around further. When both the House Clerk scan and this fallback come up empty,
 * withFallback's own aggregate error (naming both failures) propagates to the caller as
 * a clean, logged failure instead of a crash or silently-wrong data.
 */
export async function houseTradesWithBargoFallback(year: number): Promise<NormalizedCongressTrade[]> {
  try {
    return await withFallback<NormalizedCongressTrade[]>([
      ["house-clerk", () => houseTrades(year)],
      [
        "bargo-house",
        async () => {
          const trades = await fetchBargoTrades({
            chamber: "house",
            from: `${year}-01-01`,
            to: `${year}-12-31`,
          });
          if (trades.length === 0) {
            throw new Error(
              `bargo-house: no house trades for ${year} (outside its ~3-month coverage window, or a genuinely quiet year)`
            );
          }
          return trades;
        },
      ],
    ]);
  } catch (err) {
    console.error(`[congressTradesIngest] house trades unavailable for ${year} from any provider:`, err);
    throw err;
  }
}

export type ChamberYearResult = { year: number; fetched: number } & IngestResult;
export type BackfillResult = {
  house: ChamberYearResult[];
  senate: { fetched: number } & IngestResult;
};

// How many filings fetchBargoTrades()/fetchRecentSenatePtrTrades() are each asked for by
// the daily sync's Senate strategy below -- mirrors fetchRecentSenatePtrTrades's own
// default (see senateefd.ts), kept explicit here so this module's daily-sync strategy
// doesn't silently drift if that default is ever changed independently.
const SENATE_DAILY_SYNC_RECENT_LIMIT = 50;

/**
 * Senate fetch strategy for the *daily sync* job (eodgooch/OpenTerminal#131, per ADR-0007
 * docs/adr/0007-bargo-is-senate-daily-sync-primary-and-house-fallback-not-a-full-replacement.md):
 * Bargo first -- the daily sync only ever needs "what's new since yesterday," comfortably
 * inside Bargo's ~3-month free-tier ceiling -- falling back to the direct senateefd.ts
 * scraper's own "most recent filings" cursor (fetchRecentSenatePtrTrades) on failure or
 * rate-limit (BargoRateLimitError needs no special-casing here: withFallback already
 * treats any thrown error from an attempt the same way -- log it, try the next one).
 *
 * Deliberately NOT fetchSenatePtrTradesSince's backfill-window pager: that function's
 * whole job is "walk back to a historical cutoff," which the daily sync has no business
 * doing every run -- see backfillCongressTrades below for the function that does.
 *
 * Reuses this project's existing providers/registry.ts withFallback()/tracked() pattern
 * (see routes/market.ts for other examples) rather than a bespoke try/catch, so Bargo's
 * health is tracked and visible via GET /api/status like every other provider.
 */
function fetchSenateTradesForDailySync(): Promise<NormalizedCongressTrade[]> {
  return withFallback<NormalizedCongressTrade[]>([
    ["bargo", () => fetchBargoTrades({ chamber: "senate", limit: SENATE_DAILY_SYNC_RECENT_LIMIT })],
    ["senateefd", () => fetchRecentSenatePtrTrades(SENATE_DAILY_SYNC_RECENT_LIMIT)],
  ]);
}

/**
 * Shared ingest core for both the historical backfill (backfillCongressTrades) and the
 * daily sync (dailyCongressTradesSync) below: fetches the House current+prior-year
 * window -- identical for both call sites, since this ticket (eodgooch/OpenTerminal#131) only changes the
 * *Senate* fetch strategy, not House's (House's own Bargo fallback tier is eodgooch/OpenTerminal#132, not
 * this one) -- concurrently with whichever `senateFetch` strategy the caller supplies,
 * then persists both through the same ingestCongressTrades/dedup path.
 *
 * The House-year fetches and the Senate fetch are independent network I/O with no data
 * dependency on one another, so they run concurrently via Promise.all rather than
 * sequentially -- ingestCongressTrades's own DB writes (synchronous, better-sqlite3)
 * still happen one at a time, after every fetch has settled, so there's no concurrent-
 * write concern on the SQLite side.
 */
async function runCongressTradesIngest(
  now: Date,
  senateFetch: () => Promise<NormalizedCongressTrade[]>
): Promise<BackfillResult> {
  const currentYear = now.getUTCFullYear();
  const years = [currentYear - 1, currentYear];

  const [houseYearTrades, senateTrades] = await Promise.all([
    Promise.all(years.map((year) => houseTradesWithBargoFallback(year))),
    senateFetch(),
  ]);

  const house: ChamberYearResult[] = years.map((year, i) => {
    const trades = houseYearTrades[i];
    const { inserted, skipped } = ingestCongressTrades(trades);
    return { year, fetched: trades.length, inserted, skipped };
  });

  const { inserted, skipped } = ingestCongressTrades(senateTrades);

  return { house, senate: { fetched: senateTrades.length, inserted, skipped } };
}

/**
 * Backfills the current calendar year plus the prior full year, across both the House
 * and Senate, persisting every normalized trade into congress_trades (deduped against
 * whatever's already stored). This is the *historical backfill* path -- the initial
 * data load the rest of eodgooch/OpenTerminal#107 depends on, and the one entry point meant to be invoked
 * directly (a script, a one-off REPL call, or a test) for "everything in the backfill
 * window," as opposed to dailyCongressTradesSync below, which is what the scheduler
 * (eodgooch/OpenTerminal#112) actually calls on a recurring basis.
 *
 * House: houseClerk.ts's houseTrades(year) maps directly onto "one calendar year," so
 * this calls it once per year in the backfill window, via houseTradesWithBargoFallback
 * (eodgooch/OpenTerminal#132) rather than houseTrades directly -- backfill years are mostly outside Bargo's
 * ~3-month coverage anyway, but on the current/prior year a House Clerk outage can still
 * be masked by Bargo's fallback tier.
 *
 * Senate: always goes straight to senateefd.ts's fetchSenatePtrTradesSince, paging back
 * to `cutoffDate` -- never Bargo (ADR-0007: Bargo's free tier cannot serve anything past
 * its ~3-month ceiling, so it has no role in this window at all, regardless of how far
 * back `cutoffDate` reaches). fetchSenatePtrTradesSince exists because senateefd.ts had
 * no date-range query of its own -- just fetchRecentSenatePtrTrades(limit), a "most
 * recent N filings" cursor with no way to ask for "everything since Jan 1 of last
 * year" -- so it pages through the same listing endpoint until disclosure dates fall
 * before the window's start, rather than this module reimplementing that paging/session
 * logic itself.
 */
export async function backfillCongressTrades(now: Date = new Date()): Promise<BackfillResult> {
  const currentYear = now.getUTCFullYear();
  const cutoffDate = `${currentYear - 1}-01-01`;
  return runCongressTradesIngest(now, () => fetchSenatePtrTradesSince(cutoffDate));
}

/**
 * Daily-sync counterpart to backfillCongressTrades above (eodgooch/OpenTerminal#131): identical House fetch
 * (current + prior year, via houseTradesWithBargoFallback -- unchanged by this ticket,
 * its own Bargo fallback tier is eodgooch/OpenTerminal#132), but Senate goes
 * through fetchSenateTradesForDailySync's Bargo-primary/senateefd.ts-fallback strategy
 * instead of the direct scraper exclusively. This is what scheduler.ts's
 * runCongressTradesSync calls for the recurring daily run (eodgooch/OpenTerminal#112); backfillCongressTrades
 * remains the one historical-backfill entry point, and is never called by the scheduler.
 */
export async function dailyCongressTradesSync(now: Date = new Date()): Promise<BackfillResult> {
  return runCongressTradesIngest(now, fetchSenateTradesForDailySync);
}
