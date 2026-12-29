import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRAWINGS_PER_SYMBOL, openDrawingStore, type DrawingStore } from "../drawings.js";

// The Drawings HTTP API (#160), over real HTTP behind the real requireApiKey. Ann and Bea are two
// Users of the same server, told apart by the Web Session the web proxy forwards: each sees only
// their own Drawings. auth.ts reads the API key at import time, so the routes are imported after
// the env is set.

const API_KEY = "drawings-test-key";
const ORIGINAL_ENV = { ...process.env };
const ANN = 1;
const BEA = 2;
let tmpDir: string;
let mountDrawingRoutes: (typeof import("./drawings.js"))["mountDrawingRoutes"];
let sqlite: Database.Database;
let store: DrawingStore;
let app: express.Express;

const as = (session: string) => ({ "x-api-key": API_KEY, "x-session-id": session });
const ann = as("ann-session");
const bea = as("bea-session");

const trend = {
  id: "d-trend-1",
  symbol: "AAPL",
  tool: "trend",
  points: [
    { time: 1_765_375_200, price: 190.5 },
    { time: 1_765_461_600, price: 196.25 },
  ],
  style: { color: "#4fc3f7", width: 2, dash: "solid" },
  locked: false,
  hidden: false,
};
const hline = { ...trend, id: "d-hline-1", tool: "hline", points: [{ time: 1_765_375_200, price: 200 }] };

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-drawings-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  (await import("../auth.js")).setSessionUserLookup((id) =>
    id === "ann-session" ? { id: ANN, role: "admin" } : id === "bea-session" ? { id: BEA, role: "user" } : null
  );
  ({ mountDrawingRoutes } = await import("./drawings.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  store = openDrawingStore(sqlite);
  app = express();
  app.use(express.json());
  mountDrawingRoutes(app, store);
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

describe("the Drawings API", () => {
  it("answers 401 without the API key, and stores nothing", async () => {
    expect((await call("GET", "/api/drawings?symbol=AAPL", {})).status).toBe(401);
    expect((await call("PUT", `/api/drawings/${trend.id}`, {}, { drawing: trend })).status).toBe(401);
    expect(store.list(ANN, "AAPL")).toEqual([]);
  });

  it("keeps a placed Drawing for the symbol, oldest first, and only that symbol's", async () => {
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend })).body).toEqual({ drawing: trend });
    await call("PUT", `/api/drawings/${hline.id}`, ann, { drawing: hline });
    await call("PUT", "/api/drawings/d-msft", ann, { drawing: { ...trend, id: "d-msft", symbol: "MSFT" } });

    const res = await call("GET", "/api/drawings?symbol=AAPL", ann);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ drawings: [trend, hline] });
  });

  it("replaces a moved or restyled Drawing in its place", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    await call("PUT", `/api/drawings/${hline.id}`, ann, { drawing: hline });
    const moved = { ...trend, points: [trend.points[0], { time: 1_765_548_000, price: 180 }], style: { ...trend.style, dash: "dashed" }, locked: true };
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: moved });

    expect((await call("GET", "/api/drawings?symbol=AAPL", ann)).body.drawings).toEqual([moved, hline]);
  });

  it("deletes a Drawing, and answers 404 for one there isn't", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    expect((await call("DELETE", `/api/drawings/${trend.id}`, ann)).status).toBe(204);
    expect((await call("DELETE", `/api/drawings/${trend.id}`, ann)).status).toBe(404);
    expect((await call("GET", "/api/drawings?symbol=AAPL", ann)).body.drawings).toEqual([]);
  });

  it("stores only a Drawing's own fields", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, extra: "x", style: { ...trend.style, glow: true } } });
    expect(store.list(ANN, "AAPL")).toEqual([trend]);
  });

  it.each([
    ["no drawing", {}],
    ["an unknown tool", { drawing: { ...trend, tool: "pitchfork" } }],
    ["too few points for its tool", { drawing: { ...trend, points: [trend.points[0]] } }],
    ["a point with no price", { drawing: { ...trend, points: [trend.points[0], { time: 1 }] } }],
    ["a lower-case symbol", { drawing: { ...trend, symbol: "aapl" } }],
    ["a colour that isn't #rrggbb", { drawing: { ...trend, style: { ...trend.style, color: "red" } } }],
    ["a width out of range", { drawing: { ...trend, style: { ...trend.style, width: 7 } } }],
    ["an unknown dash", { drawing: { ...trend, style: { ...trend.style, dash: "wavy" } } }],
    ["locked that isn't a boolean", { drawing: { ...trend, locked: "yes" } }],
    ["another id than the path's", { drawing: { ...trend, id: "d-other" } }],
  ])("refuses %s with 400 and stores nothing", async (_, body) => {
    const res = await call("PUT", `/api/drawings/${trend.id}`, ann, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    expect(store.list(ANN, "AAPL")).toEqual([]);
  });

  it("asks for the symbol to list", async () => {
    expect((await call("GET", "/api/drawings", ann)).status).toBe(400);
  });

  it(`keeps at most ${DRAWINGS_PER_SYMBOL} Drawings on a symbol, while those can still change`, async () => {
    for (let i = 0; i < DRAWINGS_PER_SYMBOL; i++) store.put(ANN, { ...hline, id: `d-${i}` });
    expect((await call("PUT", "/api/drawings/d-one-more", ann, { drawing: { ...hline, id: "d-one-more" } })).status).toBe(409);
    expect((await call("PUT", "/api/drawings/d-0", ann, { drawing: { ...hline, id: "d-0", hidden: true } })).status).toBe(200);
    // Nor can one join them from another symbol.
    store.put(ANN, { ...hline, id: "d-elsewhere", symbol: "MSFT" });
    expect((await call("PUT", "/api/drawings/d-elsewhere", ann, { drawing: { ...hline, id: "d-elsewhere" } })).status).toBe(409);
    expect(store.list(ANN, "MSFT").map((d) => d.id)).toEqual(["d-elsewhere"]);
    // Another symbol has its own allowance.
    expect((await call("PUT", "/api/drawings/d-msft", ann, { drawing: { ...hline, id: "d-msft", symbol: "MSFT" } })).status).toBe(200);
  });
});

describe("each User's Drawings are their own (ADR-0021)", () => {
  it("never shows one User's Drawings to another", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    expect((await call("GET", "/api/drawings?symbol=AAPL", bea)).body).toEqual({ drawings: [] });
  });

  it("lets another User neither change nor delete them, even by the same id", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    expect((await call("DELETE", `/api/drawings/${trend.id}`, bea)).status).toBe(404);
    const beas = { ...trend, points: [trend.points[0], { time: 1, price: 1 }] };
    await call("PUT", `/api/drawings/${trend.id}`, bea, { drawing: beas });

    expect((await call("GET", "/api/drawings?symbol=AAPL", ann)).body.drawings).toEqual([trend]);
    expect((await call("GET", "/api/drawings?symbol=AAPL", bea)).body.drawings).toEqual([beas]);
  });
});
