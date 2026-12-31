// The Backtest's HTTP API (#204): runs a Backtest for the current User, behind the X-Api-Key check
// like every route of a User's own work (ADR-0021).
//
//   POST /api/backtests/run  { backtest: { symbol, side, entry, exit, from?, to?, quantity?,
//                                          commission?, slippagePercent?, capital? } } -> {
//     symbol, side, quantity, commission, slippagePercent, capital,   as run, defaults filled in
//     entry, exit,                       the rules as kept, each condition on an Indicator answered
//                                        with its lines' names (`indicator`)
//     interval: "1D", ranAt,
//     range: { from, to, bars },         its first and last bars (Unix seconds) and how many
//     warmup: { bars, short },           the warmup its Indicators ask for, and whether the history
//                                        before the range had fewer bars
//     trades: [{ id, side, quantity, entryTime, entryPrice, exitTime, exitPrice, open, pnl, returnPercent }],
//     summary: { startingCapital, endingEquity, netPnl, closedTrades, wins, losses, winRate,
//                maxDrawdown, maxDrawdownPercent, openTrade },
//     equity: [{ time, value }],         at each bar's close
//   }
//
// `side` is "long" or "short"; `entry` and `exit` are condition lists in the Price Alerts' model
// (one to five joined with AND, on the price and on Indicators, never a line Drawing, naming no
// symbol); `from` and `to` are YYYY-MM-DD, included, the whole stored history when left out. The
// settings default to 100 shares, no commission, no slippage and $10,000 (backtest/run.ts); the
// rules of a run are backtest/engine.ts's.
//
// A Backtest that isn't the shape or names an Indicator that isn't registered answers 400; one on a
// switched-off Plugin's Indicator 409; a symbol with no Price Bars 404; a range with fewer than two
// bars 422; every source failing with nothing stored, or an Indicator's calculation failing, 502; and a run while another of the User's is
// running 409.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { BacktestRangeError, backtestInputOf, backtestInputProblem, backtestSymbol, type BacktestDeps, type BacktestInput } from "../backtest/run.js";
import type { IndicatorRegistry } from "../indicators/registry.js";
import { priceHistory, NoPriceDataError } from "../priceHistory.js";
import { conditionViews, isScreenRefusal, resolveConditions } from "../screener/resolve.js";

export interface BacktestRoutesDeps {
  /** The Indicators a condition may name. */
  indicators: IndicatorRegistry;
  /** A symbol's whole stored 1D history; the chart's price history by default. */
  readDaily?: BacktestDeps["readDaily"];
  now?: () => number;
}

function backtestsRouter({ indicators, readDaily = (symbol) => priceHistory.getFullDailyHistory(symbol), now = Date.now }: BacktestRoutesDeps) {
  const router = Router();
  /** The Users with a run going now. */
  const running = new Set<number>();

  router.post("/run", async (req, res) => {
    const userId = currentUser(req).id;
    const sent: unknown = (req.body as { backtest?: unknown } | undefined)?.backtest;
    const problem = backtestInputProblem(sent);
    if (problem) return res.status(400).json({ error: problem });
    const input = backtestInputOf(sent as BacktestInput);
    const entry = resolveConditions(indicators, input.entry);
    if (isScreenRefusal(entry)) return res.status(entry.status).json({ error: `Entry: ${entry.error}` });
    const exit = resolveConditions(indicators, input.exit);
    if (isScreenRefusal(exit)) return res.status(exit.status).json({ error: `Exit: ${exit.error}` });

    if (running.has(userId)) return res.status(409).json({ error: "A Backtest of yours is still running: wait for it to finish." });
    running.add(userId);
    try {
      const ranAt = now();
      const resolved = { ...input, entry, exit };
      const run = await backtestSymbol({ registry: indicators, readDaily, now }, resolved);
      const { entry: _entry, exit: _exit, from: _from, to: _to, ...settings } = resolved;
      res.json({
        ...settings,
        entry: conditionViews(indicators, entry),
        exit: conditionViews(indicators, exit),
        interval: "1D",
        ranAt: new Date(ranAt).toISOString(),
        ...run,
      });
    } catch (err) {
      if (err instanceof NoPriceDataError) return res.status(404).json({ error: `No Price Bars for ${input.symbol}.` });
      if (err instanceof BacktestRangeError) return res.status(422).json({ error: err.message });
      // Every source failing with nothing stored, or an Indicator whose calculation failed.
      const message = err instanceof Error ? err.message : String(err);
      console.error("[backtests]", message);
      res.status(502).json({ error: `Couldn't run the Backtest: ${message}` });
    } finally {
      running.delete(userId);
    }
  });

  return router;
}

/** Mounts the Backtest API at /api/backtests behind the X-Api-Key check. It reads the API's blanket
 * express.json() body, so it is mounted after it. */
export function mountBacktestRoutes(app: Express, deps: BacktestRoutesDeps): void {
  app.use("/api/backtests", requireApiKey, backtestsRouter(deps));
}
