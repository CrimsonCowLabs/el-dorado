// The real reads and writes behind the Options Levels snapshot job (#195, snapshotJob.ts): every
// User and the symbols on their Watchlists, the levels worked out from the live Market Data
// Source order, and the history store the chart reads. Kept apart from the job so its tests never
// open a database or the market.
import { optionsLevelsValues } from "../chartOverlays/builtins.js";
import { liveOverlaySources, optionsLevelsHistoryStore } from "../chartOverlays/overlays.js";
import { db } from "../db.js";
import type { WatchlistStore } from "../watchlists.js";
import type { SnapshotDeps } from "./snapshotJob.js";

/**
 * The job's reads and writes against the running server. A User's symbols are read as the
 * Watchlist widget shows them (`symbols`), so a User who has no Watchlist yet gets their first,
 * as they would on signing in.
 */
export function liveSnapshotDeps(watchlists: WatchlistStore): SnapshotDeps {
  return {
    store: optionsLevelsHistoryStore,
    users: () => (db.prepare("SELECT id FROM users ORDER BY id").all() as Array<{ id: number }>).map(({ id }) => ({ userId: id, symbols: watchlists.symbols(id) })),
    levels: (symbol) => optionsLevelsValues(liveOverlaySources, symbol),
  };
}
