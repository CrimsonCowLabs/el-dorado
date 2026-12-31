// The Watchlists HTTP API (#196): the current User's Watchlists, behind the X-Api-Key check like
// every other route of a User's own data. Each User has their own (ADR-0021): no answer ever
// holds another User's, and an id names a Watchlist only among the current User's.
//
//   GET    /api/watchlists             -> { watchlists: [{ id, name, symbols }] }, in the User's
//                                         order; their first, "Watchlist", is made when they have none
//   POST   /api/watchlists             { name, symbols? } -> 201 { watchlist }, after the others
//   PATCH  /api/watchlists/:id         { name?, symbols? } -> { watchlist }; symbols replace the
//                                         list's, the latest change winning
//   PUT    /api/watchlists/order       { ids } -> { watchlists }, ids naming each of the User's once
//   DELETE /api/watchlists/:id         -> 204; 409 for the User's last, which is never deleted.
//                                         Its Watchlist alerts (#201) are deleted with it
//
// A name is 1 to WATCHLIST_NAME_MAX_LENGTH characters, unlike any other of the User's (whatever
// the case); symbols are upper-cased and kept once each. Anything else answers 400, a name taken
// or one list too many 409, and an id the User has none by 404; none of them changes what is stored.
import { Router, type Express, type Response } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import {
  SYMBOLS_PER_WATCHLIST,
  WATCHLIST_NAME_MAX_LENGTH,
  WATCHLISTS_PER_USER,
  type Watchlist,
  type WatchlistRefusal,
  type WatchlistStore,
} from "../watchlists.js";
import type { PriceAlertStore } from "../priceAlerts/store.js";

const REFUSALS: Record<WatchlistRefusal, [number, string]> = {
  invalid: [
    400,
    `A Watchlist's name is 1 to ${WATCHLIST_NAME_MAX_LENGTH} characters, and its symbols at most ${SYMBOLS_PER_WATCHLIST} ticker symbols.`,
  ],
  taken: [409, "Another of your Watchlists has that name."],
  missing: [404, "There's no such Watchlist."],
  full: [409, `You keep at most ${WATCHLISTS_PER_USER} Watchlists.`],
  last: [409, "This is your last Watchlist, which is never deleted: make another first."],
};

function answer(res: Response, result: Watchlist | WatchlistRefusal, status = 200) {
  if (typeof result === "string") {
    const [code, error] = REFUSALS[result];
    return res.status(code).json({ error });
  }
  res.status(status).json({ watchlist: result });
}

/** A path's id as a number, or null when it isn't one. */
const idOf = (raw: string) => (/^\d{1,15}$/.test(raw) ? Number(raw) : null);

function watchlistsRouter(store: WatchlistStore, alerts?: Pick<PriceAlertStore, "watchlistDeleted">) {
  const router = Router();

  router.get("/", (req, res) => {
    res.json({ watchlists: store.list(currentUser(req).id) });
  });

  router.post("/", (req, res) => {
    const { name, symbols } = req.body ?? {};
    answer(res, store.create(currentUser(req).id, name, symbols ?? []), 201);
  });

  router.put("/order", (req, res) => {
    const ids: unknown = req.body?.ids;
    const userId = currentUser(req).id;
    if (!Array.isArray(ids) || !ids.every((id) => Number.isInteger(id)) || !store.reorder(userId, ids)) {
      return res.status(400).json({ error: "Name each of your Watchlists' ids once, in the order you want them: { ids: [...] }." });
    }
    res.json({ watchlists: store.list(userId) });
  });

  router.patch("/:id", (req, res) => {
    const id = idOf(req.params.id);
    if (id === null) return answer(res, "missing");
    const { name, symbols } = req.body ?? {};
    if (name === undefined && symbols === undefined) return res.status(400).json({ error: "Send a new name, symbols, or both." });
    answer(res, store.update(currentUser(req).id, id, { name, symbols }));
  });

  router.delete("/:id", (req, res) => {
    const id = idOf(req.params.id);
    if (id === null) return answer(res, "missing");
    const result = store.remove(currentUser(req).id, id);
    if (result !== "removed") return answer(res, result);
    alerts?.watchlistDeleted(currentUser(req).id, id);
    res.status(204).end();
  });

  return router;
}

/** Mounts the Watchlists API at /api/watchlists behind the X-Api-Key check. It reads the API's
 * blanket express.json() body, so it is mounted after it; a Watchlist is well under its 100 KB. */
export function mountWatchlistRoutes(app: Express, store: WatchlistStore, alerts?: Pick<PriceAlertStore, "watchlistDeleted">): void {
  app.use("/api/watchlists", requireApiKey, watchlistsRouter(store, alerts));
}
