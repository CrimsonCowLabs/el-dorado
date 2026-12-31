import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_WATCHLIST_SYMBOLS, FIRST_WATCHLIST_NAME, openWatchlistStore, type WatchlistStore } from "./watchlists.js";
import { openWorkspaceStore } from "./workspace.js";

// Watchlists (#196): a User's named lists of symbols, kept in terminal.db. Each User has their
// own, in their own order; the first is "Watchlist", made from the list their Workspace held
// before #196, or the default symbols when they had none.

const ANN = 1;
const BEA = 2;
let db: Database.Database;
let store: WatchlistStore;

beforeEach(() => {
  db = new Database(":memory:");
  store = openWatchlistStore(db);
});

afterEach(() => db.close());

const names = (userId: number) => store.list(userId).map((w) => w.name);

describe("a User's Watchlists", () => {
  it("start as one named Watchlist with the default symbols", () => {
    const [first, ...rest] = store.list(ANN);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({ name: FIRST_WATCHLIST_NAME, symbols: DEFAULT_WATCHLIST_SYMBOLS });
    expect(FIRST_WATCHLIST_NAME).toBe("Watchlist");
    // Asking again doesn't make another.
    expect(store.list(ANN)).toEqual([first]);
  });

  it("are made, renamed and given symbols, each kept in its place", () => {
    store.list(ANN);
    const tech = store.create(ANN, "  Tech  ");
    expect(tech).toMatchObject({ name: "Tech", symbols: [] });
    if (typeof tech === "string") throw new Error(tech);
    expect(store.update(ANN, tech.id, { name: "Chips", symbols: ["nvda", "AMD", "NVDA"] })).toMatchObject({
      id: tech.id,
      name: "Chips",
      symbols: ["NVDA", "AMD"],
    });
    expect(names(ANN)).toEqual(["Watchlist", "Chips"]);
    expect(store.list(ANN)[1].symbols).toEqual(["NVDA", "AMD"]);
  });

  it("refuse a name another of the User's lists has, whatever its case, and an empty one", () => {
    store.list(ANN);
    const tech = store.create(ANN, "Tech");
    expect(store.create(ANN, "tech")).toBe("taken");
    expect(store.create(ANN, "   ")).toBe("invalid");
    if (typeof tech === "string") throw new Error(tech);
    expect(store.update(ANN, tech.id, { name: "WATCHLIST" })).toBe("taken");
    // Renaming a list to its own name, in another case, is fine.
    expect(store.update(ANN, tech.id, { name: "TECH" })).toMatchObject({ name: "TECH" });
    // Bea's names are her own.
    expect(store.create(BEA, "Tech")).toMatchObject({ name: "Tech" });
  });

  it("refuse a symbol that isn't one", () => {
    const [first] = store.list(ANN);
    expect(store.update(ANN, first.id, { symbols: ["AAPL", "not a symbol"] })).toBe("invalid");
    expect(store.list(ANN)[0].symbols).toEqual(DEFAULT_WATCHLIST_SYMBOLS);
  });

  it("are put in the order the User gives, which must name each of their lists once", () => {
    const [first] = store.list(ANN);
    const a = store.create(ANN, "A");
    const b = store.create(ANN, "B");
    if (typeof a === "string" || typeof b === "string") throw new Error("not made");
    expect(store.reorder(ANN, [b.id, first.id])).toBe(false);
    expect(store.reorder(ANN, [b.id, first.id, first.id])).toBe(false);
    expect(store.reorder(ANN, [b.id, first.id, a.id])).toBe(true);
    expect(names(ANN)).toEqual(["B", "Watchlist", "A"]);
    // A new one goes last.
    store.create(ANN, "C");
    expect(names(ANN)).toEqual(["B", "Watchlist", "A", "C"]);
  });

  it("can be deleted, except the User's last", () => {
    const [first] = store.list(ANN);
    const tech = store.create(ANN, "Tech");
    if (typeof tech === "string") throw new Error(tech);
    expect(store.remove(ANN, first.id)).toBe("removed");
    expect(names(ANN)).toEqual(["Tech"]);
    expect(store.remove(ANN, tech.id)).toBe("last");
    expect(names(ANN)).toEqual(["Tech"]);
    expect(store.remove(ANN, 9999)).toBe("missing");
  });

  it("are the User's own: no other User sees, changes, reorders or deletes them", () => {
    const [anns] = store.list(ANN);
    const beas = store.create(BEA, "Bea's");
    if (typeof beas === "string") throw new Error(beas);
    expect(store.list(BEA).map((w) => w.id)).not.toContain(anns.id);
    expect(store.update(BEA, anns.id, { name: "Mine now" })).toBe("missing");
    expect(store.remove(BEA, anns.id)).toBe("missing");
    expect(store.reorder(BEA, [anns.id, beas.id])).toBe(false);
    expect(store.list(ANN)).toEqual([anns]);
  });

  it("give the symbols on any of a User's lists, each once, in list order", () => {
    const [first] = store.list(ANN);
    store.update(ANN, first.id, { symbols: ["NVDA", "SPY"] });
    const b = store.create(ANN, "B", ["SPY", "TSLA"]);
    expect(b).toMatchObject({ symbols: ["SPY", "TSLA"] });
    expect(store.symbols(ANN)).toEqual(["NVDA", "SPY", "TSLA"]);
  });

  it("give every User's symbols together, each once, for the server's own work", () => {
    expect(store.everySymbol()).toEqual([]);
    store.update(ANN, store.list(ANN)[0].id, { symbols: ["NVDA", "SPY"] });
    store.update(BEA, store.list(BEA)[0].id, { symbols: ["TSLA", "NVDA"] });
    expect(store.everySymbol()).toEqual(["NVDA", "SPY", "TSLA"]);
  });

  it("go when the User does: a deleted User's rows have their user_id", () => {
    store.list(ANN);
    db.prepare("DELETE FROM watchlists WHERE user_id = ?").run(ANN);
    // A User left with none, as after that, starts again from the defaults.
    expect(names(ANN)).toEqual(["Watchlist"]);
  });
});

describe("the move from the Workspace's watchlist (#196)", () => {
  const saved = (watchlist: unknown) => ({ activeSymbol: "AAPL", widgets: [], layout: [], watchlist });

  /** A terminal.db from before #196: each User's watchlist in their Workspace's JSON. */
  function beforeWatchlists(rows: Record<number, unknown>) {
    const old = new Database(":memory:");
    const workspaces = openWorkspaceStore(old);
    const put = old.prepare("INSERT INTO workspace (id, user_id, data, version, updated_at, identity) VALUES (?, ?, ?, 1, 'then', ?)");
    for (const [id, data] of Object.entries(rows)) put.run(Number(id), Number(id), JSON.stringify(data), `identity-${id}`);
    return { old, workspaces };
  }

  it("makes each User's first Watchlist from it, in its order, once", () => {
    const { old } = beforeWatchlists({ [ANN]: saved(["TSLA", "aapl", "SPY", "TSLA"]), [BEA]: saved([]) });
    const moved = openWatchlistStore(old);
    expect(moved.list(ANN)).toMatchObject([{ name: "Watchlist", symbols: ["TSLA", "AAPL", "SPY"] }]);
    // An empty list moves over empty, not as the defaults.
    expect(moved.list(BEA)).toMatchObject([{ name: "Watchlist", symbols: [] }]);
    // Done at start, so the server's own work sees it before the User signs in.
    expect(moved.everySymbol()).toEqual(["TSLA", "AAPL", "SPY"]);

    // Opening again, as the next start does, moves nothing again.
    moved.update(ANN, moved.list(ANN)[0].id, { name: "Renamed", symbols: ["XOM"] });
    const again = openWatchlistStore(old);
    expect(again.list(ANN)).toMatchObject([{ name: "Renamed", symbols: ["XOM"] }]);
    old.close();
  });

  it("leaves out what isn't a symbol, and moves a Workspace with no list as the defaults", () => {
    const { old } = beforeWatchlists({ [ANN]: saved(["AAPL", 7, "no good", "MSFT"]), [BEA]: { activeSymbol: "AAPL", widgets: [], layout: [] } });
    const moved = openWatchlistStore(old);
    expect(moved.list(ANN)[0].symbols).toEqual(["AAPL", "MSFT"]);
    expect(moved.list(BEA)[0].symbols).toEqual(DEFAULT_WATCHLIST_SYMBOLS);
    old.close();
  });

  it("keeps the Workspace's saved JSON as it was, so a rolled-back server still reads it", () => {
    const { old, workspaces } = beforeWatchlists({ [ANN]: saved(["TSLA"]) });
    openWatchlistStore(old);
    expect(workspaces.get(ANN).workspace).toEqual(saved(["TSLA"]));
    old.close();
  });
});
