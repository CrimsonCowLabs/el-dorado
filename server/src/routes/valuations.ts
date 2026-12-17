// Valuation history (ADR-0020, #56), behind the X-Api-Key check like the rest of /api/portfolios:
//
//   GET /api/portfolios/valuations?range=1M|3M|YTD|1Y|ALL   (default 1Y)
//     -> { range, from, total, groups: [{ id, points }], portfolios: [{ id, points }], marks: [{ portfolioId, date, label }] }
//
// Each series is a list of { date, value, backfilled } from the stored Daily Valuations: the
// balance, each Account Type group (taxable, retirement, other) and each Portfolio, counting only
// the User's own Portfolios (ADR-0021, #61). A day on which a Portfolio was left without a Daily
// Valuation is missing from its series and from the sums it counts in, so a chart draws straight
// across it. Ledger changes dated on or before a stored day are settled into it first (`settle`,
// dailyValuationRevalue.ts), so a back-dated Spread Close or Transaction shows. `marks` are days the chart marks, whatever the range: the day a Portfolio's first
// Positions Import landed ("Fidelity Rollover IRA added", ADR-0024, #103), where its series starts
// with no history before it. 400 for a range it doesn't know.
//
//   POST /api/portfolios/valuations/:id/rebuild
//     -> { stored: [date], skipped: [{ date, problem }] }
//
// Rebuild history (#57): backfills a manual Portfolio's every trading day from its first
// Transaction to yesterday, replacing backfilled Daily Valuations and never a live one (see
// dailyValuationBackfill.ts). 404 for no such Portfolio of the User's, 409 for a Linked Portfolio
// or one already rebuilding.
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { Router } from "express";
import { currentUser } from "../auth.js";
import type { rebuildHistory } from "../dailyValuationBackfill.js";
import type { DailyValuationStore } from "../dailyValuationStore.js";
import { isValuationRange, valuationHistory, VALUATION_RANGES } from "../valuationHistory.js";

export function valuationsRouter({
  store,
  portfolios,
  rebuild,
  marks = () => [],
  settle = async () => {},
  now = () => new Date(),
}: {
  store: DailyValuationStore;
  /** The User's Portfolios, with their Account Types (ADR-0021, #61): only these are charted or rebuilt. */
  portfolios: (userId: number) => Array<{ id: number; accountType: string }>;
  /** Rebuilds one Portfolio's history up to the day before `today`: rebuildHistory with its deps. */
  rebuild: (portfolioId: number, today: string) => ReturnType<typeof rebuildHistory>;
  /** The User's chart marks: each Portfolio's first Positions Import's day. */
  marks?: (userId: number) => Array<{ portfolioId: number; date: string; label: string }>;
  /** Re-values stored days reached by later ledger changes, before they are read: settleLedgerChanges with its deps. */
  settle?: () => Promise<void>;
  now?: () => Date;
}): Router {
  const router = Router();
  const rebuilding = new Set<number>();
  router.get("/", async (req, res) => {
    const range = req.query.range ?? "1Y";
    if (!isValuationRange(range)) return res.status(400).json({ error: `range is one of ${VALUATION_RANGES.join(", ")}` });
    await settle();
    const list = portfolios(currentUser(req).id);
    // Every Daily Valuation, not just the range's: whether a Portfolio counts on a day depends on its first one.
    const points = store.list({ portfolioIds: list.map((p) => p.id) });
    res.json({ ...valuationHistory(points, list, range, etClock(now()).date), marks: marks(currentUser(req).id) });
  });
  router.post("/:id/rebuild", async (req, res) => {
    const id = Number(req.params.id);
    if (!portfolios(currentUser(req).id).some((p) => p.id === id)) return res.status(404).json({ error: "no such Portfolio" });
    if (rebuilding.has(id)) return res.status(409).json({ error: "this Portfolio's history is already being rebuilt" });
    rebuilding.add(id);
    try {
      const result = await rebuild(id, etClock(now()).date);
      if (result === "not found") return res.status(404).json({ error: "no such Portfolio" });
      if (result === "linked") return res.status(409).json({ error: "a Linked Portfolio can't be backfilled: its past exists only at its Broker" });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "rebuilding history failed" });
    } finally {
      rebuilding.delete(id);
    }
  });
  return router;
}
