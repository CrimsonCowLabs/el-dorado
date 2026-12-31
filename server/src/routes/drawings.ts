// The Drawings HTTP API (#160): the current User's Drawings on a symbol, behind the X-Api-Key
// check like every other route of a User's own data. Each User has their own (ADR-0021): no
// answer ever holds another User's, and an id names a Drawing only among the current User's.
//
//   GET    /api/drawings?symbol=AAPL  -> { drawings: [...] }, oldest first
//   PUT    /api/drawings/:id          { drawing } -> { drawing }, after placing or replacing it;
//                                        409 for a move to another symbol (#181), or to a tool
//                                        that isn't a line an alert can watch (#182), while it
//                                        has Price Alerts, which are on its symbol's price and
//                                        need a line's level
//   DELETE /api/drawings/:id          -> 204, or 404 when the User has none by that id. Its Price
//                                        Alerts (#166) go with it, or with ?alerts=keep become
//                                        alerts on the price where the line is now
//
// A Drawing's symbol may be a Spread's normalized expression (#211), as `?symbol=` may; one
// written any other way is refused (400), never normalized on write.
//
// A PUT whose drawing isn't the shape (drawings.ts) or whose id isn't the path's answers 400,
// and one more than DRAWINGS_PER_SYMBOL on a symbol 409; neither changes what is stored.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { drawingProblem, DRAWINGS_PER_SYMBOL, isDrawingSymbol, type Drawing, type DrawingStore } from "../drawings.js";
import { ALERT_LINE_TOOLS, canCarryAlert, lineName } from "../priceAlerts/lines.js";
import type { PriceAlertStore } from "../priceAlerts/store.js";

/** What a Drawing's Price Alerts need. When it is deleted they go with it or are kept on the
 * price; while they name it, it stays a line (#182) on their symbol (#181). */
export type DrawingAlerts = Pick<PriceAlertStore, "drawingDeleted" | "onDrawing">;

function drawingsRouter(store: DrawingStore, alerts: DrawingAlerts | undefined, now: () => number) {
  const router = Router();

  router.get("/", (req, res) => {
    const { symbol } = req.query;
    if (!isDrawingSymbol(symbol)) return res.status(400).json({ error: "Name the symbol, upper-case: ?symbol=AAPL." });
    res.json({ drawings: store.list(currentUser(req).id, symbol) });
  });

  router.put("/:id", (req, res) => {
    const problem = drawingProblem(req.body?.drawing);
    if (problem) return res.status(400).json({ error: problem });
    const drawing = req.body.drawing as Drawing;
    if (drawing.id !== req.params.id) return res.status(400).json({ error: "The Drawing's id isn't the one in the path." });
    const userId = currentUser(req).id;
    // An alert is on its symbol's price, so a Drawing it names stays on that symbol (#181):
    // carried to another, the alert would watch a price its User never asked about. And it is
    // checked against the line's level, so the Drawing stays a line with a level (#182): made into a rectangle
    // the alert would sit idle on a Drawing that has none. Another line tool has a level, which
    // the alert follows as it follows a moved line.
    const was = store.get(userId, req.params.id);
    const moved = was && was.symbol !== drawing.symbol;
    const losesLevel = was && !canCarryAlert(drawing.tool);
    if ((moved || losesLevel) && alerts && alerts.onDrawing(userId, was.id).length > 0) {
      const error = moved
        ? `The Drawing has Price Alerts on ${was.symbol}: delete them, or the Drawing, before moving it to another symbol.`
        : `The Drawing has Price Alerts on its line: delete them before making it anything but a line they can watch (${ALERT_LINE_TOOLS.map(lineName).join(", ")}).`;
      return res.status(409).json({ error });
    }
    if (!store.put(userId, drawing)) {
      return res.status(409).json({ error: `A symbol keeps at most ${DRAWINGS_PER_SYMBOL} Drawings.` });
    }
    res.json({ drawing });
  });

  router.delete("/:id", (req, res) => {
    const keep = req.query.alerts;
    if (keep !== undefined && keep !== "keep") return res.status(400).json({ error: "?alerts=keep keeps its Price Alerts on the price; leave it out to delete them." });
    const userId = currentUser(req).id;
    const drawing = store.get(userId, req.params.id);
    if (!drawing) return res.status(404).json({ error: "There's no such Drawing." });
    // Its alerts first: should that fail, the Drawing stays, and none is left on a Drawing that's gone.
    alerts?.drawingDeleted(userId, drawing, keep === "keep", now());
    store.remove(userId, drawing.id);
    res.status(204).end();
  });

  return router;
}

/** Mounts the Drawings API at /api/drawings behind the X-Api-Key check. It reads the API's
 * blanket express.json() body, so it is mounted after it; a Drawing is well under its 100 KB. */
export function mountDrawingRoutes(app: Express, store: DrawingStore, alerts?: DrawingAlerts, now: () => number = Date.now): void {
  app.use("/api/drawings", requireApiKey, drawingsRouter(store, alerts, now));
}
