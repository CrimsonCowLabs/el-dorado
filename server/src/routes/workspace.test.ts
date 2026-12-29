import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";
import { openWorkspaceStore, type WorkspaceStore } from "../workspace.js";

// The Workspace HTTP API (ADR-0017, #43), exercised over real HTTP with the real requireApiKey.
// auth.ts resolves the API key at import time (and db.ts, which it imports, opens DATA_DIR), so
// both are set before the routes are dynamically imported. The blanket express.json() the API
// mounts after it is mounted here too, to show the Workspace's own body limit comes first.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let mountWorkspaceRoutes: (typeof import("./workspace.js"))["mountWorkspaceRoutes"];
let sqlite: Database.Database;
let store: WorkspaceStore;
let app: express.Express;

const workspace = {
  activeSymbol: "NVDA",
  widgets: [
    { id: "w-chart", type: "chart", linked: true },
    // A Plugin's widget whose Plugin is gone: kept, as the web app shows a placeholder for it.
    { id: "w-gone-1", type: "removed-plugin-widget", linked: false, symbol: "MSFT" },
  ],
  layout: [
    { i: "w-chart", x: 0, y: 0, w: 7, h: 12 },
    { i: "w-gone-1", x: 7, y: 0, w: 5, h: 6 },
  ],
  watchlist: ["NVDA", "SPY"],
};

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-workspace-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  // As the first Admin, through a Web Session as the web proxy sends one: API_KEY alone names no User (#72).
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
  ({ mountWorkspaceRoutes } = await import("./workspace.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  store = openWorkspaceStore(sqlite);
  app = express();
  mountWorkspaceRoutes(app, store);
  app.use(express.json());
});

afterEach(() => sqlite.close());

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = firstAdminHeaders(API_KEY)
) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

describe("who can read and save the Workspace", () => {
  it("answers 401 without the API key, and saves nothing", async () => {
    expect((await call("GET", "/api/workspace", undefined, {})).status).toBe(401);
    expect((await call("PUT", "/api/workspace", { workspace }, {})).status).toBe(401);
    expect(store.get(1).workspace).toBeNull();
  });
});

describe("GET /api/workspace", () => {
  it("answers no Workspace at version 0 before any browser saved one", async () => {
    const res = await call("GET", "/api/workspace");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workspace: null, version: 0, updatedAt: null, identity: null, user: 1 });
  });

  it("answers the saved Workspace with its version", async () => {
    await call("PUT", "/api/workspace", { workspace });
    const res = await call("GET", "/api/workspace");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workspace, version: 1, updatedAt: expect.any(String), identity: expect.any(String), user: 1 });
  });

  it("answers the Workspace's identity with its version, the same after every save", async () => {
    const first = await call("PUT", "/api/workspace", { workspace });
    expect(first.body.identity).toEqual(expect.any(String));
    expect((await call("PUT", "/api/workspace", { workspace })).body.identity).toBe(first.body.identity);
    expect((await call("GET", "/api/workspace")).body).toMatchObject({ version: 2, identity: first.body.identity });
  });

  it("answers 204 with nothing when the page already has the stored version of this database (?known=)", async () => {
    await call("PUT", "/api/workspace", { workspace });
    const { identity } = (await call("PUT", "/api/workspace", { workspace })).body;
    const res = await call("GET", `/api/workspace?known=2&identity=${identity}`);
    expect(res.status).toBe(204);
    expect(res.body).toBeUndefined();
  });

  it.each([
    ["an older version", "1", true],
    ["a newer version, as after the database was replaced", "9", true],
    ["something that isn't a version", "two", true],
    ["an empty value", "", true],
    // #47: the same number in another terminal.db is a different Workspace.
    ["the stored version, but of another database", "2", "another-identity"],
    ["the stored version, but no identity, as a page from before #47 asks", "2", false],
  ])("answers the whole Workspace when the page knows %s", async (_, known, identity) => {
    await call("PUT", "/api/workspace", { workspace });
    const stored = (await call("PUT", "/api/workspace", { workspace })).body.identity;
    const query = identity === false ? "" : `&identity=${identity === true ? stored : identity}`;
    const res = await call("GET", `/api/workspace?known=${known}${query}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ workspace, version: 2, identity: stored });
  });

  it("answers in full to ?known=0 before any save, when there is no identity yet", async () => {
    const res = await call("GET", "/api/workspace?known=0&identity=");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workspace: null, version: 0, updatedAt: null, identity: null, user: 1 });
  });

  it("answers 401 to ?known= without the API key, saying nothing about the version", async () => {
    const res = await call("GET", "/api/workspace?known=0", undefined, {});
    expect(res.status).toBe(401);
  });
});

describe("PUT /api/workspace", () => {
  it("stores the Workspace and bumps its version on every save", async () => {
    const first = await call("PUT", "/api/workspace", { workspace });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ workspace, version: 1 });

    const next = { ...workspace, watchlist: ["TSLA"] };
    const second = await call("PUT", "/api/workspace", { workspace: next });
    expect(second.body).toMatchObject({ workspace: next, version: 2 });
    expect((await call("GET", "/api/workspace")).body).toMatchObject({ workspace: next, version: 2 });
  });

  it("keeps the link groups (#167) as they are sent, and stores none for a Workspace without", async () => {
    const linkGroups = { blue: { symbol: "NVDA", interval: "1h", sync: { interval: true, crosshair: true, time: false } } };
    const res = await call("PUT", "/api/workspace", { workspace: { ...workspace, linkGroups } });
    expect(res.status).toBe(200);
    expect((await call("GET", "/api/workspace")).body.workspace).toEqual({ ...workspace, linkGroups });

    await call("PUT", "/api/workspace", { workspace });
    expect((await call("GET", "/api/workspace")).body.workspace).toEqual(workspace);
  });

  it.each([
    ["no workspace at all", {}],
    ["a workspace that isn't an object", { workspace: [] }],
    ["no activeSymbol", { workspace: { ...workspace, activeSymbol: undefined } }],
    ["widgets that aren't an array", { workspace: { ...workspace, widgets: {} } }],
    ["a layout item that isn't an object", { workspace: { ...workspace, layout: [1] } }],
    ["a watchlist entry that isn't a symbol", { workspace: { ...workspace, watchlist: [{}] } }],
    ["link groups that aren't an object (#167)", { workspace: { ...workspace, linkGroups: [] } }],
  ])("refuses %s with 400, and keeps the stored Workspace", async (_, body) => {
    await call("PUT", "/api/workspace", { workspace });
    const res = await call("PUT", "/api/workspace", body);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    expect(store.get(1)).toMatchObject({ workspace, version: 1 });
  });

  it("refuses a body that isn't JSON with 400", async () => {
    const res = await call("PUT", "/api/workspace", "{not json");
    expect(res.status).toBe(400);
    expect(store.get(1).workspace).toBeNull();
  });

  // #47: a save made from another terminal.db's Workspace, say one retried across a swap of
  // DATA_DIR, would replace this database's with a layout built on the other.
  it("refuses with 409 a save that names another database's identity, and keeps the stored Workspace", async () => {
    const { identity } = (await call("PUT", "/api/workspace", { workspace })).body;
    const res = await call("PUT", "/api/workspace", { workspace: { ...workspace, watchlist: ["TSLA"] }, identity: "another-identity" });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual(expect.any(String));
    expect(store.get(1)).toMatchObject({ workspace, version: 1, identity });
  });

  it.each([
    ["names this database's identity", (identity: string) => identity],
    ["names none, as a browser that never synced", () => undefined],
  ])("takes a save that %s", async (_, named) => {
    const { identity } = (await call("PUT", "/api/workspace", { workspace })).body;
    const next = { ...workspace, watchlist: ["TSLA"] };
    const res = await call("PUT", "/api/workspace", { workspace: next, identity: named(identity) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ workspace: next, version: 2, identity });
  });

  // #63: a browser another User signed in to while a save waited must not save it as theirs.
  it("refuses with 409 a save that names another User, even when nothing is stored yet", async () => {
    const res = await call("PUT", "/api/workspace", { workspace, user: 2 });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/another User/);
    expect(store.get(1).workspace).toBeNull();
    expect((await call("PUT", "/api/workspace", { workspace, user: 1 })).body).toMatchObject({ workspace, version: 1, user: 1 });
  });

  it("takes a save naming another database's identity when nothing is stored yet: it seeds this one", async () => {
    const res = await call("PUT", "/api/workspace", { workspace, identity: "another-identity" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ workspace, version: 1, identity: expect.any(String) });
    expect(res.body.identity).not.toBe("another-identity");
  });

  it("takes a Workspace larger than the API's usual 100 KB body", async () => {
    const big = { ...workspace, watchlist: Array.from({ length: 20_000 }, (_, n) => `S${n}`) };
    expect(JSON.stringify({ workspace: big }).length).toBeGreaterThan(150 * 1024);
    const res = await call("PUT", "/api/workspace", { workspace: big });
    expect(res.status).toBe(200);
    expect(store.get(1).workspace?.watchlist).toHaveLength(20_000);
  });

  it("refuses a Workspace over the 256 KB cap with 413, and keeps the stored one", async () => {
    await call("PUT", "/api/workspace", { workspace });
    const huge = { ...workspace, watchlist: Array.from({ length: 40_000 }, (_, n) => `SYMBOL${n}`) };
    expect(JSON.stringify({ workspace: huge }).length).toBeGreaterThan(256 * 1024);
    const res = await call("PUT", "/api/workspace", { workspace: huge });
    expect(res.status).toBe(413);
    expect(res.body.error).toEqual(expect.any(String));
    expect(store.get(1)).toMatchObject({ workspace, version: 1 });
  });
});
