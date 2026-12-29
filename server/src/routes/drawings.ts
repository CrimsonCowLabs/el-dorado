// The Drawings HTTP API (#160): the current User's Drawings on a symbol, behind the X-Api-Key
// check like every other route of a User's own data. Each User has their own (ADR-0021): no
// answer ever holds another User's, and an id names a Drawing only among the current User's.
//
//   GET    /api/drawings?symbol=AAPL  -> { drawings: [...] }, oldest first
//   PUT    /api/drawings/:id          { drawing } -> { drawing }, after placing or replacing it
//   DELETE /api/drawings/:id          -> 204, or 404 when the User has none by that id
//
// A PUT whose drawing isn't the shape (drawings.ts) or whose id isn't the path's answers 400,
// and one more than DRAWINGS_PER_SYMBOL on a symbol 409; neither changes what is stored.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { drawingProblem, DRAWINGS_PER_SYMBOL, isDrawingSymbol, type Drawing, type DrawingStore } from "../drawings.js";

function drawingsRouter(store: DrawingStore) {
  const router = Router();

  router.get("/", (req, res) => {
    const { symbol } = req.query;
    if (!isDrawingSymbol(symbol)) return res.status(400).json({ error: "Name the symbol, upper-case: ?symbol=AAPL." });
    res.json({ drawings: store.list(currentUser(req).id, symbol) });
  });

  router.put("/:id", (req, res) => {
    const drawing: unknown = req.body?.drawing;
    const problem = drawingProblem(drawing);
    if (problem) return res.status(400).json({ error: problem });
    if ((drawing as Drawing).id !== req.params.id) return res.status(400).json({ error: "The Drawing's id isn't the one in the path." });
    if (!store.put(currentUser(req).id, drawing as Drawing)) {
      return res.status(409).json({ error: `A symbol keeps at most ${DRAWINGS_PER_SYMBOL} Drawings.` });
    }
    res.json({ drawing });
  });

  router.delete("/:id", (req, res) => {
    if (!store.remove(currentUser(req).id, req.params.id)) return res.status(404).json({ error: "There's no such Drawing." });
    res.status(204).end();
  });

  return router;
}

/** Mounts the Drawings API at /api/drawings behind the X-Api-Key check. It reads the API's
 * blanket express.json() body, so it is mounted after it; a Drawing is well under its 100 KB. */
export function mountDrawingRoutes(app: Express, store: DrawingStore): void {
  app.use("/api/drawings", requireApiKey, drawingsRouter(store));
}
