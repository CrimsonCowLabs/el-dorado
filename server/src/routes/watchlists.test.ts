import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_WATCHLIST_SYMBOLS, openWatchlistStore, type WatchlistStore } from "../watchlists.js";
import { openPriceAlertStore, type PriceAlertStore } from "../priceAlerts/store.js";

// The Watchlists HTTP API (#196), over real HTTP behind the real requireApiKey. Ann and Bea are
// two Users of the same server, told apart by the Web Session the web proxy forwards: each sees
// and changes only their own Watchlists. auth.ts reads the API key at import time, so the routes
// are imported after the env is set.

const API_KEY = "watchlists-test-key";
const ORIGINAL_ENV = { ...process.env };
const ANN = 1;
const BEA = 2;
let tmpDir: string;
let mountWatchlistRoutes: (typeof import("./watchlists.js"))["mountWatchlistRoutes"];
let sqlite: Database.Database;
let store: WatchlistStore;
let alerts: PriceAlertStore;
let app: express.Express;

const as = (session: string) => ({ "x-api-key": API_KEY, "x-session-id": session });
const ann = as("ann-session");
const bea = as("bea-session");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-watchlists-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  (await import("../auth.js")).setSessionUserLookup((id) =>
    id === "ann-session" ? { id: ANN, role: "admin" } : id === "bea-session" ? { id: BEA, role: "user" } : null
  );
  ({ mountWatchlistRoutes } = await import("./watchlists.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  store = openWatchlistStore(sqlite);
  alerts = openPriceAlertStore(sqlite);
  app = express();
  app.use(express.json());
  mountWatchlistRoutes(app, store, alerts);
});

afterEach(() => sqlite.close());

async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

const listed = async (headers: Record<string, string>) =>
  (await call("GET", "/api/watchlists", headers)).body.watchlists as { id: number; name: string; symbols: string[] }[];

describe("the Watchlists API", () => {
  it("answers 401 without the API key", async () => {
    expect((await call("GET", "/api/watchlists", {})).status).toBe(401);
    expect((await call("POST", "/api/watchlists", {}, { name: "Tech" })).status).toBe(401);
  });

  it("lists a User's first Watchlist before they made any", async () => {
    expect(await listed(ann)).toEqual([{ id: expect.any(Number), name: "Watchlist", symbols: DEFAULT_WATCHLIST_SYMBOLS }]);
  });

  it("makes, renames, fills, reorders and deletes Watchlists", async () => {
    const [first] = await listed(ann);
    const made = await call("POST", "/api/watchlists", ann, { name: "Tech", symbols: ["nvda"] });
    expect(made).toEqual({ status: 201, body: { watchlist: { id: expect.any(Number), name: "Tech", symbols: ["NVDA"] } } });
    const tech = made.body.watchlist.id as number;

    expect((await call("PATCH", `/api/watchlists/${tech}`, ann, { name: "Chips", symbols: ["NVDA", "AMD"] })).body).toEqual({
      watchlist: { id: tech, name: "Chips", symbols: ["NVDA", "AMD"] },
    });
    const reordered = await call("PUT", "/api/watchlists/order", ann, { ids: [tech, first.id] });
    expect(reordered.status).toBe(200);
    expect(reordered.body.watchlists.map((w: { name: string }) => w.name)).toEqual(["Chips", "Watchlist"]);

    expect((await call("DELETE", `/api/watchlists/${first.id}`, ann)).status).toBe(204);
    expect((await listed(ann)).map((w) => w.name)).toEqual(["Chips"]);
  });

  it("refuses to delete a User's last Watchlist", async () => {
    const [first] = await listed(ann);
    const res = await call("DELETE", `/api/watchlists/${first.id}`, ann);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/last/);
    expect(await listed(ann)).toHaveLength(1);
  });

  it("answers 400 for a name or symbols that aren't, 409 for a name taken, and changes nothing", async () => {
    const [first] = await listed(ann);
    expect((await call("POST", "/api/watchlists", ann, { name: "" })).status).toBe(400);
    expect((await call("POST", "/api/watchlists", ann, { name: "Tech", symbols: ["a b"] })).status).toBe(400);
    expect((await call("POST", "/api/watchlists", ann, { name: "watchlist" })).status).toBe(409);
    expect((await call("PATCH", `/api/watchlists/${first.id}`, ann, { symbols: "AAPL" })).status).toBe(400);
    expect((await call("PATCH", `/api/watchlists/${first.id}`, ann, {})).status).toBe(400);
    expect((await call("PUT", "/api/watchlists/order", ann, { ids: [first.id, first.id] })).status).toBe(400);
    expect((await call("PATCH", "/api/watchlists/abc", ann, { name: "X" })).status).toBe(404);
    expect(await listed(ann)).toEqual([first]);
  });

  it("keeps each User's Watchlists their own", async () => {
    const [anns] = await listed(ann);
    await call("PATCH", `/api/watchlists/${anns.id}`, ann, { symbols: ["NVDA"] });
    const [beas] = await listed(bea);
    expect(beas.id).not.toBe(anns.id);
    expect(beas.symbols).toEqual(DEFAULT_WATCHLIST_SYMBOLS);
    expect((await call("PATCH", `/api/watchlists/${anns.id}`, bea, { name: "Mine" })).status).toBe(404);
    expect((await call("DELETE", `/api/watchlists/${anns.id}`, bea)).status).toBe(404);
    expect((await call("PUT", "/api/watchlists/order", bea, { ids: [anns.id, beas.id] })).status).toBe(400);
    expect(await listed(ann)).toEqual([{ ...anns, symbols: ["NVDA"] }]);
  });

  it("deletes a Watchlist's alerts with it (#201), and no other's", async () => {
    const [first] = await listed(ann);
    const tech = (await call("POST", "/api/watchlists", ann, { name: "Tech", symbols: ["AAPL"] })).body.watchlist;
    const alert = (watchlistId: number) => ({
      watchlistId,
      conditions: [{ condition: "crossing" as const, price: 100 }],
      firing: "once" as const,
      interval: "1D" as const,
      sessions: ["core" as const],
      note: "",
      status: "active" as const,
    });
    alerts.create(ANN, alert(tech.id));
    alerts.create(ANN, alert(first.id));
    alerts.create(BEA, alert(tech.id));
    expect((await call("DELETE", `/api/watchlists/${tech.id}`, bea)).status).toBe(404);
    expect(alerts.list(BEA)).toHaveLength(1);
    expect((await call("DELETE", `/api/watchlists/${tech.id}`, ann)).status).toBe(204);
    expect(alerts.list(ANN).map((a) => a.watchlistId)).toEqual([first.id]);
    expect(alerts.list(BEA)).toHaveLength(1);
  });
});
