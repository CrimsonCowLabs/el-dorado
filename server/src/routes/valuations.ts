// Valuation history (ADR-0020, #56), behind the X-Api-Key check like the rest of /api/portfolios:
//
//   GET /api/portfolios/valuations?range=1M|3M|YTD|1Y|ALL   (default 1Y)
//     -> { range, from, total, groups: [{ id, points }], portfolios: [{ id, points }] }
//
// Each series is a list of { date, value, backfilled } from the stored Daily Valuations: the
// balance, each Account Type group (taxable, retirement, other) and each Portfolio. A day on which
// a Portfolio was left without a Daily Valuation is missing from its series and from the sums it
// counts in, so a chart draws straight across it. 400 for a range it doesn't know.
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { Router } from "express";
import type { DailyValuationStore } from "../dailyValuationStore.js";
import { isValuationRange, valuationHistory, VALUATION_RANGES } from "../valuationHistory.js";

export function valuationsRouter({
  store,
  portfolios,
  now = () => new Date(),
}: {
  store: DailyValuationStore;
  /** Every Portfolio, with its Account Type. */
  portfolios: () => Array<{ id: number; accountType: string }>;
  now?: () => Date;
}): Router {
  const router = Router();
  router.get("/", (req, res) => {
    const range = req.query.range ?? "1Y";
    if (!isValuationRange(range)) return res.status(400).json({ error: `range is one of ${VALUATION_RANGES.join(", ")}` });
    const list = portfolios();
    // Every Daily Valuation, not just the range's: whether a Portfolio counts on a day depends on its first one.
    const points = store.history({ portfolioIds: list.map((p) => p.id) });
    res.json(valuationHistory(points, list, range, etClock(now()).date));
  });
  return router;
}
