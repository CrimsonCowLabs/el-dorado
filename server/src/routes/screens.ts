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
//
// Saved screens (#203): a User's screens kept by name, each set to run after each close or not
// (savedScreenJob.ts delivers each run's new matches as a notice):
//
//   GET    /api/screens/saved              -> { screens: [savedScreen] }, oldest first
//   POST   /api/screens/saved              { name, screen, runAfterClose? } -> 201 { screen: savedScreen }
//   PUT    /api/screens/saved/:id          { name, screen, runAfterClose? } -> { screen: savedScreen }
//   DELETE /api/screens/saved/:id          -> 204, with its results
//   GET    /api/screens/saved/:id/results  -> { result }: its latest run after the close, a run's
//                                             answer as above with `date`, `newMatches` and
//                                             `matching`; null before its first
//
// where savedScreen is { id, name, screen: { universe, conditions }, runAfterClose, createdAt,
// updatedAt, lastRun: { date, ranAt, matched, newMatches } | null }. A saved screen is checked as
// a run's is (400 for one that isn't a screen or names what isn't the User's or isn't registered;
// a switched-off Plugin's Indicator is kept, its runs waiting); a name is 1 to 64 characters; a
// User saves up to 50 (409 past that). An edit that changes its universe or conditions forgets
// its results (saved.ts). runAfterClose is true unless sent false.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import type { ReadHistory } from "../indicators/forSymbol.js";
import type { IndicatorRegistry } from "../indicators/registry.js";
import { bulkPriceHistory } from "../priceHistory.js";
import { isScreenRefusal, resolveScreen, screenAnswer, type ResolveScreenDeps } from "../screener/resolve.js";
import { SAVED_SCREEN_NAME_MAX_LENGTH, type SavedScreen, type SavedScreenInput, type SavedScreenStore } from "../screener/saved.js";
import { runScreen, SCREEN_TIME_BOUND_MS, screenInputOf, screenInputProblem, type ScreenDeps, type ScreenInput } from "../screener/screen.js";

export { SP500_NAME } from "../screener/resolve.js";

export interface ScreenRoutesDeps {
  /** One of a User's Watchlists, or null: what a screen on a Watchlist runs over. */
  watchlist: ResolveScreenDeps["watchlist"];
  /** The Indicators a condition may name. */
  indicators: IndicatorRegistry;
  /** The User's saved screens and their results (#203). */
  saved: SavedScreenStore;
  /** The bars a run reads; bulk history, from the store and the built-in providers, by default. */
  readHistory?: ReadHistory;
  /** The S&P 500 list's symbols; the server's list by default. */
  sp500?: readonly string[];
  timeBoundMs?: number;
  concurrency?: ScreenDeps["concurrency"];
  now?: () => number;
}

/** The history a run reads: bulk, never a plugin's Price Bar source. */
export const bulkHistory: ReadHistory = (symbol, window, sessions, warmup) => bulkPriceHistory.getHistoryWithFreshness(symbol, window, sessions, warmup);

/** Why a value isn't a saved screen as the API takes it, or null. */
function savedInputProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return "Send { name, screen, runAfterClose? }.";
  const { name, screen, runAfterClose } = value as Record<string, unknown>;
  if (typeof name !== "string" || name.trim().length === 0 || name.trim().length > SAVED_SCREEN_NAME_MAX_LENGTH) {
    return `A saved screen's name is 1 to ${SAVED_SCREEN_NAME_MAX_LENGTH} characters.`;
  }
  if (runAfterClose !== undefined && typeof runAfterClose !== "boolean") return "runAfterClose is true or false.";
  return screenInputProblem(screen);
}

function screensRouter({ watchlist, indicators, saved, readHistory = bulkHistory, sp500, timeBoundMs = SCREEN_TIME_BOUND_MS, concurrency, now = Date.now }: ScreenRoutesDeps) {
  const router = Router();
  /** The Users with a run going now. */
  const running = new Set<number>();
  const resolveDeps: ResolveScreenDeps = { watchlist, indicators, sp500 };

  router.post("/run", async (req, res, next) => {
    const userId = currentUser(req).id;
    const sent: unknown = (req.body as { screen?: unknown } | undefined)?.screen;
    const problem = screenInputProblem(sent);
    if (problem) return res.status(400).json({ error: problem });
    const screen = screenInputOf(sent as ScreenInput);
    const resolved = resolveScreen(resolveDeps, userId, screen);
    if (isScreenRefusal(resolved)) return res.status(resolved.status).json({ error: resolved.error });

    if (running.has(userId)) return res.status(409).json({ error: "A screen of yours is still running or reading its bars: wait for it to finish." });
    running.add(userId);
    // Held until every read of the run is done, those that outlast its time bound too, so a User's
    // runs never read more than one run's symbols at once.
    let settled: Promise<void> = Promise.resolve();
    try {
      const ranAt = now();
      const run = await runScreen({ registry: indicators, readHistory, timeBoundMs, concurrency, now }, resolved.conditions, resolved.symbols);
      settled = run.settled;
      res.json(screenAnswer(indicators, screen, resolved, { ranAt, rows: run.rows, timedOut: run.timedOut, timeBoundMs }));
    } catch (err) {
      next(err);
    } finally {
      void settled.finally(() => running.delete(userId));
    }
  });

  /** A saved screen as the API answers it, with its latest run's outline. */
  const savedView = (userId: number, screen: SavedScreen) => {
    const last = saved.lastResult(userId, screen.id);
    return {
      ...screen,
      lastRun: last ? { date: last.date, ranAt: last.ranAt, matched: last.counts.matched, newMatches: last.newMatches.length } : null,
    };
  };

  /** The saved screen sent, checked as a run's is; a switched-off Plugin's Indicator is kept. */
  const sentSaved = (userId: number, body: unknown): SavedScreenInput | { status: number; error: string } => {
    const problem = savedInputProblem(body);
    if (problem) return { status: 400, error: problem };
    const { name, screen, runAfterClose } = body as { name: string; screen: ScreenInput; runAfterClose?: boolean };
    const kept = screenInputOf(screen);
    const resolved = resolveScreen(resolveDeps, userId, kept);
    if (isScreenRefusal(resolved) && resolved.status === 400) return resolved;
    return { name, screen: kept, runAfterClose: runAfterClose ?? true };
  };

  router.get("/saved", (req, res) => {
    const userId = currentUser(req).id;
    res.json({ screens: saved.list(userId).map((s) => savedView(userId, s)) });
  });

  router.post("/saved", (req, res) => {
    const userId = currentUser(req).id;
    const input = sentSaved(userId, req.body);
    if ("error" in input) return res.status(input.status).json({ error: input.error });
    const created = saved.create(userId, input);
    if (created === "full") return res.status(409).json({ error: "You've saved as many screens as you can: delete one first." });
    res.status(201).json({ screen: savedView(userId, created) });
  });

  router.put("/saved/:id", (req, res) => {
    const userId = currentUser(req).id;
    const input = sentSaved(userId, req.body);
    if ("error" in input) return res.status(input.status).json({ error: input.error });
    const updated = saved.update(userId, req.params.id, input);
    if (!updated) return res.status(404).json({ error: "There's no such saved screen of yours." });
    res.json({ screen: savedView(userId, updated) });
  });

  router.delete("/saved/:id", (req, res) => {
    if (!saved.remove(currentUser(req).id, req.params.id)) return res.status(404).json({ error: "There's no such saved screen of yours." });
    res.status(204).end();
  });

  router.get("/saved/:id/results", (req, res) => {
    const userId = currentUser(req).id;
    if (!saved.get(userId, req.params.id)) return res.status(404).json({ error: "There's no such saved screen of yours." });
    res.json({ result: saved.lastResult(userId, req.params.id) });
  });

  return router;
}

/** Mounts the Screener API at /api/screens behind the X-Api-Key check. It reads the API's blanket
 * express.json() body, so it is mounted after it. */
export function mountScreenRoutes(app: Express, deps: ScreenRoutesDeps): void {
  app.use("/api/screens", requireApiKey, screensRouter(deps));
}
