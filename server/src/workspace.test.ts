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
    expect(store.get()).toEqual({ workspace: null, version: 0, updatedAt: null });
  });

  it("stores a Workspace at version 1, and every later read sees it", () => {
    expect(store.put(workspace)).toEqual({ workspace, version: 1, updatedAt: "2026-12-14T12:00:00.000Z" });
    expect(store.get()).toEqual({ workspace, version: 1, updatedAt: "2026-12-14T12:00:00.000Z" });
  });

  it("replaces the one Workspace on each save and bumps its version: the latest save wins", () => {
    store.put(workspace);
    now += 1000;
    const next = { ...workspace, watchlist: ["TSLA"] };
    expect(store.put(next)).toEqual({ workspace: next, version: 2, updatedAt: "2026-12-14T12:00:01.000Z" });
    expect(store.get().workspace).toEqual(next);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM workspace").get()).toEqual({ n: 1 });
  });

  it("keeps the Workspace across a reopen of terminal.db", () => {
    store.put(workspace);
    expect(openWorkspaceStore(sqlite).get()).toMatchObject({ workspace, version: 1 });
  });
});
