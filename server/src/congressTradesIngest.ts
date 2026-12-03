// Ingest pipeline for Congress Trades (issue #111): accepts the normalized trade shape
// produced by providers/houseClerk.ts's houseTrades() and providers/senateefd.ts's
// fetchRecentSenatePtrTrades()/fetchSenatePtrTradesSince(), dedups against what's
// already stored, and persists it to the congress_trades table (see db.ts). No HTTP
// route/UI exposure (#113) and no automatic scheduling (#112) -- backfillCongressTrades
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
import { fetchSenatePtrTradesSince } from "./providers/senateefd.js";
import { fetchBargoTrades } from "./providers/bargo.js";
import { withFallback } from "./providers/registry.js";

export type { NormalizedCongressTrade };

/** How many previously-stored rows (same dedup key) a batch's ingest skipped vs how
 * many new rows it actually inserted. */
export type IngestResult = { inserted: number; skipped: number };

/**
 * Builds this trade row's composite natural key: a single filing/PTR can disclose
 * multiple individual trades, so `sourceUrl` alone doesn't identify one row -- `rowIndex`
 * (this trade's 0-based position among all trades sharing its sourceUrl, assigned by
 * ingestCongressTrades below in the order its caller supplies them) disambiguates those.
 * ticker/transactionDate/ownerType are included too, purely as defense in depth: if a
 * future change to either scanner ever reordered a filing's own trades between two
 * fetches, including them keeps the same logical trade line matched to the same key
 * instead of silently drifting onto a different trade at the same index.
 */
function dedupKey(trade: NormalizedCongressTrade, rowIndex: number): string {
  return JSON.stringify([trade.sourceUrl, rowIndex, trade.ticker, trade.transactionDate, trade.ownerType]);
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
 * Trades sharing the same sourceUrl must appear in a stable relative order across calls
 * (true today: each scanner's output is a pure parse of one fetched document per filing,
 * with trades emitted in document order, and `trades.flat()` never reorders across
 * filings) -- this is what lets `rowIndex` serve as a stable per-filing disambiguator in
 * the dedup key. The order of *different* filings within or across batches doesn't matter.
 */
export function ingestCongressTrades(trades: NormalizedCongressTrade[]): IngestResult {
  const rowIndexBySourceUrl = new Map<string, number>();
  let inserted = 0;
  let skipped = 0;

  const run = db.transaction((batch: NormalizedCongressTrade[]) => {
    for (const trade of batch) {
      const rowIndex = rowIndexBySourceUrl.get(trade.sourceUrl) ?? 0;
      rowIndexBySourceUrl.set(trade.sourceUrl, rowIndex + 1);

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
 * trades wired in as a fallback tier (#132, see ADR-0007), via the same withFallback/
 * tracked registry pattern `routes/market.ts` already uses to compose its own provider
 * chains. houseClerk.ts/bargo.ts stay unaware of each other -- this composition lives
 * here, at the one call site, the same way market.ts (not yahoo.ts/stooq.ts themselves)
 * owns its own fallback chains.
 *
 * Unlike finnhub.ts's FINNHUB_API_KEY-gated tier, this fallback needs no env var/signup
 * to be in the chain: Bargo's keyless access (see bargo.ts's authHeaders()) always
 * works, just at a lower rate limit than with a free BARGO_API_KEY.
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

/**
 * Backfills the current calendar year plus the prior full year, across both the House
 * and Senate, persisting every normalized trade into congress_trades (deduped against
 * whatever's already stored). This is the initial data load the rest of #107 depends
 * on -- a plain callable function with no HTTP route (#113) and no scheduling (#112),
 * meant to be invoked directly (a script, a one-off REPL call, or a test).
 *
 * House: houseClerk.ts's houseTrades(year) maps directly onto "one calendar year," so
 * this calls it once per year in the backfill window, via houseTradesWithBargoFallback
 * (#132) rather than houseTrades directly -- backfill years are mostly outside Bargo's
 * ~3-month coverage anyway, but on the current/prior year a House Clerk outage can still
 * be masked by Bargo's fallback tier.
 *
 * Senate: senateefd.ts had no date-range query -- just fetchRecentSenatePtrTrades(limit),
 * a "most recent N filings" cursor with no way to ask for "everything since Jan 1 of
 * last year." fetchSenatePtrTradesSince (added alongside this ticket, see that file) is
 * the minimal extension that pages through the same listing endpoint until its
 * disclosure dates fall before the window's start, rather than this module trying to
 * reimplement that paging/session logic itself.
 *
 * The two House-year fetches and the Senate fetch are independent network I/O with no
 * data dependency on one another, so they run concurrently via Promise.all rather than
 * sequentially -- ingestCongressTrades's own DB writes (synchronous, better-sqlite3)
 * still happen one at a time, after every fetch has settled, so there's no concurrent-
 * write concern on the SQLite side.
 */
export async function backfillCongressTrades(now: Date = new Date()): Promise<BackfillResult> {
  const currentYear = now.getUTCFullYear();
  const years = [currentYear - 1, currentYear];
  const cutoffDate = `${currentYear - 1}-01-01`;

  const [houseYearTrades, senateTrades] = await Promise.all([
    Promise.all(years.map((year) => houseTradesWithBargoFallback(year))),
    fetchSenatePtrTradesSince(cutoffDate),
  ]);

  const house: ChamberYearResult[] = years.map((year, i) => {
    const trades = houseYearTrades[i];
    const { inserted, skipped } = ingestCongressTrades(trades);
    return { year, fetched: trades.length, inserted, skipped };
  });

  const { inserted, skipped } = ingestCongressTrades(senateTrades);

  return { house, senate: { fetched: senateTrades.length, inserted, skipped } };
}
