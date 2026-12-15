import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openWorkspaceStore, type WorkspaceStore } from "./workspace.js";

// The Workspace (ADR-0017, #43): a User's widgets, grid layout, watchlist and active symbol, kept
// in terminal.db so every browser and address shows the same one. Each User has their own (#63).

let sqlite: Database.Database;
let now: number;
let store: WorkspaceStore;

const workspace = {
  activeSymbol: "NVDA",
  widgets: [{ id: "w-chart", type: "chart", linked: true }],
  layout: [{ i: "w-chart", x: 0, y: 0, w: 7, h: 12 }],
  watchlist: ["NVDA", "SPY"],
};

beforeEach(() => {
  sqlite = new Database(":memory:");
  now = Date.parse("2026-12-14T12:00:00Z");
  store = openWorkspaceStore(sqlite, { now: () => now });
});

afterEach(() => sqlite.close());

describe("Workspace store", () => {
  it("has no Workspace on a fresh database, at version 0", () => {
    expect(store.get(1)).toEqual({ workspace: null, version: 0, updatedAt: null, identity: null });
  });

  it("stores a Workspace at version 1, and every later read sees it", () => {
    const identity = expect.any(String);
    expect(store.put(1, workspace)).toEqual({ workspace, version: 1, updatedAt: "2026-12-14T12:00:00.000Z", identity });
    expect(store.get(1)).toEqual({ workspace, version: 1, updatedAt: "2026-12-14T12:00:00.000Z", identity });
  });

  it("replaces the one Workspace on each save and bumps its version: the latest save wins", () => {
    store.put(1, workspace);
    now += 1000;
    const next = { ...workspace, watchlist: ["TSLA"] };
    expect(store.put(1, next)).toMatchObject({ workspace: next, version: 2, updatedAt: "2026-12-14T12:00:01.000Z" });
    expect(store.get(1).workspace).toEqual(next);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM workspace").get()).toEqual({ n: 1 });
  });

  it("keeps the Workspace across a reopen of terminal.db", () => {
    store.put(1, workspace);
    expect(openWorkspaceStore(sqlite).get(1)).toMatchObject({ workspace, version: 1 });
  });
});

// #47: the version counts up in whichever terminal.db the server has, so it carries that
// database's identity, and a browser can tell a replaced or fresh database from the one it synced.
describe("the Workspace's identity", () => {
  it("is made when the first Workspace is saved, and stays the same across saves and reopens", () => {
    const { identity } = store.put(1, workspace);
    expect(identity).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.put(1, { ...workspace, watchlist: ["TSLA"] }).identity).toBe(identity);
    expect(openWorkspaceStore(sqlite).get(1).identity).toBe(identity);
  });

  it("is given to a row saved without one on the next start", () => {
    openWorkspaceStore(sqlite);
    // A save that names no identity, as the upsert from before #47 did.
    sqlite
      .prepare("INSERT INTO workspace (id, user_id, data, version, updated_at) VALUES (1, 1, ?, 1, ?)")
      .run(JSON.stringify(workspace), "2026-12-14T12:00:00.000Z");
    expect(openWorkspaceStore(sqlite).get(1)).toMatchObject({ workspace, version: 1, identity: expect.any(String) });
  });

  it("differs in another terminal.db, even at the same version", () => {
    const other = new Database(":memory:");
    try {
      const mine = store.put(1, workspace);
      const theirs = openWorkspaceStore(other).put(1, workspace);
      expect(theirs.version).toBe(mine.version);
      expect(theirs.identity).not.toBe(mine.identity);
    } finally {
      other.close();
    }
  });

  it("is given to a Workspace saved before identities existed, once, and kept after", () => {
    const old = new Database(":memory:");
    try {
      old.exec(
        "CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL)"
      );
      old.prepare("INSERT INTO workspace VALUES (1, ?, 7, '2026-12-01T00:00:00.000Z')").run(JSON.stringify(workspace));
      const migrated = openWorkspaceStore(old).get(1);
      expect(migrated).toEqual({
        workspace,
        version: 7,
        updatedAt: "2026-12-01T00:00:00.000Z",
        identity: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      expect(openWorkspaceStore(old).get(1).identity).toBe(migrated.identity);
      expect(openWorkspaceStore(old).put(1, workspace)).toMatchObject({ version: 8, identity: migrated.identity });
    } finally {
      old.close();
    }
  });
});

// ADR-0021, #63: each User has their own Workspace, with its own version and identity.
describe("each User's Workspace", () => {
  const theirs = { ...workspace, activeSymbol: "TSLA", watchlist: ["TSLA", "NVDA"] };

  it("is apart from every other User's, with its own version and identity", () => {
    const ann = store.put(1, workspace);
    store.put(1, workspace);
    expect(store.get(2)).toEqual({ workspace: null, version: 0, updatedAt: null, identity: null });
    const bea = store.put(2, theirs);
    expect(bea).toMatchObject({ workspace: theirs, version: 1 });
    expect(bea.identity).not.toBe(ann.identity);
    expect(store.get(1)).toMatchObject({ workspace, version: 2, identity: ann.identity });
    expect(sqlite.prepare("SELECT id, user_id FROM workspace ORDER BY id").all()).toEqual([
      { id: 1, user_id: 1 },
      { id: 2, user_id: 2 },
    ]);
  });

  it("lists every User's watchlist symbols together, each once, for the server's own work", () => {
    expect(store.watchlistSymbols()).toEqual([]);
    store.put(1, workspace);
    store.put(2, theirs);
    expect(store.watchlistSymbols()).toEqual(["NVDA", "SPY", "TSLA"]);
  });

  it("is the first Admin's when it was the one Workspace before #63, kept as it was", () => {
    const old = new Database(":memory:");
    try {
      old.exec(
        `CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, version INTEGER NOT NULL,
         updated_at TEXT NOT NULL, identity TEXT, user_id INTEGER NOT NULL DEFAULT 1)`
      );
      old.prepare("INSERT INTO workspace VALUES (1, ?, 5, '2026-12-01T00:00:00.000Z', 'an-identity', 1)").run(JSON.stringify(workspace));
      const upgraded = openWorkspaceStore(old);
      expect(upgraded.get(1)).toEqual({ workspace, version: 5, updatedAt: "2026-12-01T00:00:00.000Z", identity: "an-identity" });
      expect(upgraded.get(2).workspace).toBeNull();
      expect(upgraded.put(2, theirs)).toMatchObject({ version: 1 });
      expect(openWorkspaceStore(old).get(1)).toMatchObject({ version: 5, identity: "an-identity" });
    } finally {
      old.close();
    }
  });

  it("refuses a save that names no User (#66), as a server from before #63 made", () => {
    store.put(1, workspace);
    // #60's server knew one Workspace, at id 1, and its upsert left user_id to the default, which
    // is gone: user_id is required.
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO workspace (id, data, version, updated_at, identity) VALUES (1, ?, 1, ?, ?)
           ON CONFLICT (id) DO UPDATE SET data = excluded.data, version = workspace.version + 1, updated_at = excluded.updated_at`
        )
        .run(JSON.stringify(theirs), "2026-12-14T13:00:00.000Z", "unused")
    ).toThrow(/NOT NULL constraint failed: workspace.user_id/);
    expect(store.get(1)).toMatchObject({ workspace, version: 1 });
  });

  it("drops the default from user_id on a table from #63 to #66, keeping every row (#66)", () => {
    const old = new Database(":memory:");
    try {
      old.exec(
        `CREATE TABLE workspace (id INTEGER PRIMARY KEY, data TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL,
         identity TEXT, user_id INTEGER NOT NULL DEFAULT 1 CHECK (user_id = id))`
      );
      old.prepare("INSERT INTO workspace VALUES (2, ?, 4, '2026-12-01T00:00:00.000Z', 'theirs', 2)").run(JSON.stringify(theirs));
      const upgraded = openWorkspaceStore(old);
      expect(upgraded.get(2)).toEqual({ workspace: theirs, version: 4, updatedAt: "2026-12-01T00:00:00.000Z", identity: "theirs" });
      expect(() => old.prepare("INSERT INTO workspace (id, data, version, updated_at) VALUES (1, '{}', 1, 'now')").run()).toThrow(
        /NOT NULL constraint failed: workspace.user_id/
      );
      expect(() =>
        old.prepare("INSERT INTO workspace (id, user_id, data, version, updated_at) VALUES (1, 2, '{}', 1, 'now')").run()
      ).toThrow(/CHECK/);
    } finally {
      old.close();
    }
  });
});
