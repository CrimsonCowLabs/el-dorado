import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openWorkspaceStore, type WorkspaceStore } from "./workspace.js";

// The Workspace (ADR-0017, #43): the Owner Account's one widgets, grid layout, watchlist and
// active symbol, kept in terminal.db so every browser and address shows the same one.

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
    expect(store.get()).toEqual({ workspace: null, version: 0, updatedAt: null, identity: null });
  });

  it("stores a Workspace at version 1, and every later read sees it", () => {
    const identity = expect.any(String);
    expect(store.put(workspace)).toEqual({ workspace, version: 1, updatedAt: "2026-12-14T12:00:00.000Z", identity });
    expect(store.get()).toEqual({ workspace, version: 1, updatedAt: "2026-12-14T12:00:00.000Z", identity });
  });

  it("replaces the one Workspace on each save and bumps its version: the latest save wins", () => {
    store.put(workspace);
    now += 1000;
    const next = { ...workspace, watchlist: ["TSLA"] };
    expect(store.put(next)).toMatchObject({ workspace: next, version: 2, updatedAt: "2026-12-14T12:00:01.000Z" });
    expect(store.get().workspace).toEqual(next);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM workspace").get()).toEqual({ n: 1 });
  });

  it("keeps the Workspace across a reopen of terminal.db", () => {
    store.put(workspace);
    expect(openWorkspaceStore(sqlite).get()).toMatchObject({ workspace, version: 1 });
  });
});

// #47: the version counts up in whichever terminal.db the server has, so it carries that
// database's identity, and a browser can tell a replaced or fresh database from the one it synced.
describe("the Workspace's identity", () => {
  it("is made when the first Workspace is saved, and stays the same across saves and reopens", () => {
    const { identity } = store.put(workspace);
    expect(identity).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.put({ ...workspace, watchlist: ["TSLA"] }).identity).toBe(identity);
    expect(openWorkspaceStore(sqlite).get().identity).toBe(identity);
  });

  it("lets a server rolled back to before #47 still save, and gives its row one on the next start", () => {
    openWorkspaceStore(sqlite);
    // The upsert from before #47, which names no identity.
    sqlite
      .prepare(
        `INSERT INTO workspace (id, data, version, updated_at) VALUES (1, ?, 1, ?)
         ON CONFLICT (id) DO UPDATE SET data = excluded.data, version = workspace.version + 1, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(workspace), "2026-12-14T12:00:00.000Z");
    expect(openWorkspaceStore(sqlite).get()).toMatchObject({ workspace, version: 1, identity: expect.any(String) });
  });

  it("differs in another terminal.db, even at the same version", () => {
    const other = new Database(":memory:");
    try {
      const mine = store.put(workspace);
      const theirs = openWorkspaceStore(other).put(workspace);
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
      const migrated = openWorkspaceStore(old).get();
      expect(migrated).toEqual({
        workspace,
        version: 7,
        updatedAt: "2026-12-01T00:00:00.000Z",
        identity: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      expect(openWorkspaceStore(old).get().identity).toBe(migrated.identity);
      expect(openWorkspaceStore(old).put(workspace)).toMatchObject({ version: 8, identity: migrated.identity });
    } finally {
      old.close();
    }
  });
});
