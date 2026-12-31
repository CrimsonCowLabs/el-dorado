// The Screener's HTTP API (#202): runs a screen on demand for the current User, behind the
// X-Api-Key check like every route of a User's own data (ADR-0021).
//
//   POST /api/screens/run  { screen: { universe, conditions } } -> {
//     universe: { kind, watchlistId?, name, symbols },   what it ran over, and how many symbols
//     conditions,                                        as kept, each on an Indicator answered
//                                                        with its lines' names (`indicator`)
//     interval: "1D", ranAt, timedOut, timeBoundMs,
//     matches: [{ symbol, barTime, values: [{ value, level, met }] }],  in the universe's order
//     missing: [{ symbol, reason }],                     history it couldn't read, or too little
//     counts: { symbols, matched, notMatched, missing },
//   }
//
// `universe` is `{ kind: "watchlist", watchlistId }`, one of the User's Watchlists as it is now,
// or `{ kind: "sp500" }`, the S&P 500 list the server keeps (data/sp500-nasdaq100.json, which the
// credit-spread universe scan reads too). `conditions` are a Price Alert's (#199, #200): one to
// five, joined with AND, on the price and on Indicators, never a line Drawing, naming no symbol.
// Each condition is read at the last 1D bar of every symbol (screener/screen.ts).
//
// A screen that isn't the shape, names a Watchlist that isn't the User's or an Indicator that
// isn't registered answers 400; one on a switched-off Plugin's Indicator 409, saying why; and a
// run while another of the User's is running 409 (its reads past the time bound included), so one
// User runs one screen at a time.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import type { ReadHistory } from "../indicators/forSymbol.js";
import type { IndicatorRegistry } from "../indicators/registry.js";
import { conditionProblemOf, isIndicatorTarget } from "../priceAlerts/alerts.js";
import type { Condition } from "../priceAlerts/conditions.js";
import { indicatorConditionInfo, resolveIndicatorCondition } from "../priceAlerts/indicatorAlerts.js";
import { bulkPriceHistory } from "../priceHistory.js";
import sp500 from "../data/sp500-nasdaq100.json" with { type: "json" };
import { runScreen, SCREEN_INTERVAL, SCREEN_TIME_BOUND_MS, screenInputOf, screenInputProblem, type ScreenDeps, type ScreenInput } from "../screener/screen.js";

/** The S&P 500 list's name, as the Screener names it. */
export const SP500_NAME = "S&P 500";

export interface ScreenRoutesDeps {
  /** One of a User's Watchlists, or null: what a screen on a Watchlist runs over. */
  watchlist: (userId: number, id: number) => { id: number; name: string; symbols: string[] } | null;
  /** The Indicators a condition may name. */
  indicators: IndicatorRegistry;
  /** The bars a run reads; bulk history, from the store and the built-in providers, by default. */
  readHistory?: ReadHistory;
  /** The S&P 500 list's symbols; the server's list by default. */
  sp500?: readonly string[];
  timeBoundMs?: number;
  concurrency?: ScreenDeps["concurrency"];
  now?: () => number;
}

/** The history a run reads: bulk, never a plugin's Price Bar source. */
const bulkHistory: ReadHistory = (symbol, window, sessions, warmup) => bulkPriceHistory.getHistoryWithFreshness(symbol, window, sessions, warmup);

function screensRouter({ watchlist: watchlistOf, indicators, readHistory = bulkHistory, sp500: sp500Symbols = sp500.tickers, timeBoundMs = SCREEN_TIME_BOUND_MS, concurrency, now = Date.now }: ScreenRoutesDeps) {
  const router = Router();
  /** The Users with a run going now. */
  const running = new Set<number>();

  /** A condition as the API answers it: on an Indicator, its lines' names. */
  const conditionView = (condition: Condition) =>
    isIndicatorTarget(condition.target) ? { ...condition, indicator: indicatorConditionInfo(indicators, condition.target) } : condition;

  router.post("/run", async (req, res, next) => {
    const userId = currentUser(req).id;
    const sent: unknown = (req.body as { screen?: unknown } | undefined)?.screen;
    const problem = screenInputProblem(sent);
    if (problem) return res.status(400).json({ error: problem });
    const screen = screenInputOf(sent as ScreenInput);

    let name = SP500_NAME;
    let symbols: readonly string[] = sp500Symbols;
    if (screen.universe.kind === "watchlist") {
      const list = watchlistOf(userId, screen.universe.watchlistId);
      if (!list) return res.status(400).json({ error: "There's no such Watchlist of yours." });
      name = list.name;
      symbols = list.symbols;
    }

    const conditions: Condition[] = [];
    for (const [i, condition] of screen.conditions.entries()) {
      if (!isIndicatorTarget(condition.target)) {
        conditions.push(condition);
        continue;
      }
      const resolved = resolveIndicatorCondition(indicators, { ...condition, target: condition.target });
      if ("error" in resolved) return res.status(400).json({ error: conditionProblemOf(resolved.error, i, screen.conditions.length) });
      const { paused } = indicatorConditionInfo(indicators, condition.target);
      if (paused) return res.status(409).json({ error: conditionProblemOf(`It can't run now: ${paused.replace(/^paused: /, "")}.`, i, screen.conditions.length) });
      conditions.push(resolved.condition);
    }

    if (running.has(userId)) return res.status(409).json({ error: "A screen of yours is still running or reading its bars: wait for it to finish." });
    running.add(userId);
    // Held until every read of the run is done, those that outlast its time bound too, so a User's
    // runs never read more than one run's symbols at once.
    let settled: Promise<void> = Promise.resolve();
    try {
      const ranAt = now();
      const { rows, timedOut, settled: reads } = await runScreen({ registry: indicators, readHistory, timeBoundMs, concurrency, now }, conditions, symbols);
      settled = reads;
      const matches = rows.flatMap((r) => (r.outcome === "match" ? [{ symbol: r.symbol, barTime: r.barTime, values: r.values }] : []));
      const missing = rows.flatMap((r) => (r.outcome === "missing" ? [{ symbol: r.symbol, reason: r.reason }] : []));
      res.json({
        universe: { ...screen.universe, name, symbols: symbols.length },
        conditions: conditions.map(conditionView),
        interval: SCREEN_INTERVAL,
        ranAt: new Date(ranAt).toISOString(),
        timedOut,
        timeBoundMs,
        matches,
        missing,
        counts: { symbols: rows.length, matched: matches.length, notMatched: rows.length - matches.length - missing.length, missing: missing.length },
      });
    } catch (err) {
      next(err);
    } finally {
      void settled.finally(() => running.delete(userId));
    }
  });

  return router;
}

/** Mounts the Screener API at /api/screens behind the X-Api-Key check. It reads the API's blanket
 * express.json() body, so it is mounted after it. */
export function mountScreenRoutes(app: Express, deps: ScreenRoutesDeps): void {
  app.use("/api/screens", requireApiKey, screensRouter(deps));
}
