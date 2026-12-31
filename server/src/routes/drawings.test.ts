import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DRAWINGS_PER_SYMBOL, openDrawingStore, type DrawingStore } from "../drawings.js";
import { listed, type OneConditionAlert } from "../priceAlerts/alerts.testSupport.js";
import { openPriceAlertStore, type PriceAlertStore } from "../priceAlerts/store.js";

// The Drawings HTTP API (#160), over real HTTP behind the real requireApiKey. Ann and Bea are two
// Users of the same server, told apart by the Web Session the web proxy forwards: each sees only
// their own Drawings. auth.ts reads the API key at import time, so the routes are imported after
// the env is set.

const API_KEY = "drawings-test-key";
const ORIGINAL_ENV = { ...process.env };
const ANN = 1;
const BEA = 2;
// An alert of one condition, written with its fields on the alert itself; kept as a condition
// list of that one (alerts.testSupport.ts).
let tmpDir: string;
let mountDrawingRoutes: (typeof import("./drawings.js"))["mountDrawingRoutes"];
let sqlite: Database.Database;
let store: DrawingStore;
let alerts: PriceAlertStore;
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
// #161's tools: two of them carry options of their own, a Fib's levels and a text's words and size.
const fib = {
  ...trend,
  id: "d-fib-1",
  tool: "fib",
  options: { levels: [{ ratio: 0, on: true }, { ratio: 0.618, on: true }, { ratio: 1.618, on: false }] },
};
const text = { ...hline, id: "d-text-1", tool: "text", options: { text: "Earnings gap\nfilled", size: 16 } };
const channel = { ...trend, id: "d-channel-1", tool: "channel", points: [...trend.points, { time: 1_765_418_400, price: 199 }] };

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
  alerts = openPriceAlertStore(sqlite);
  app = express();
  app.use(express.json());
  // Two hours after the trend line's first point, where it has risen to 190.5 + 2 × 5.75/24.
  mountDrawingRoutes(app, store, alerts, () => (trend.points[0].time + 7200) * 1000);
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

  it.each([
    ["a rectangle", { ...trend, id: "d-rect-1", tool: "rect" }],
    ["a Fib retracement with its levels", fib],
    ["a parallel channel's three points", channel],
    ["a text with its words and size", text],
    ["a measure", { ...trend, id: "d-measure-1", tool: "measure" }],
  ])("keeps %s", async (_, drawing) => {
    expect((await call("PUT", `/api/drawings/${drawing.id}`, ann, { drawing })).status).toBe(200);
    expect(store.list(ANN, "AAPL")).toEqual([drawing]);
  });

  it("keeps a Fib's edited levels", async () => {
    await call("PUT", `/api/drawings/${fib.id}`, ann, { drawing: fib });
    const edited = { ...fib, options: { levels: [{ ratio: 0.5, on: false }, { ratio: 0.705, on: true }] } };
    await call("PUT", `/api/drawings/${fib.id}`, ann, { drawing: edited });
    expect(store.list(ANN, "AAPL")).toEqual([edited]);
  });

  it("keeps no options on a tool that has none", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, options: { text: "x", size: 12 } } });
    expect(store.list(ANN, "AAPL")).toEqual([trend]);
  });

  it("stores only a Drawing's own fields", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, extra: "x", style: { ...trend.style, glow: true } } });
    expect(store.list(ANN, "AAPL")).toEqual([trend]);
    await call("PUT", `/api/drawings/${text.id}`, ann, { drawing: { ...text, options: { ...text.options, font: "serif" } } });
    await call("PUT", `/api/drawings/${fib.id}`, ann, { drawing: { ...fib, options: { levels: [{ ratio: 0.5, on: true, label: "x" }] } } });
    expect(store.list(ANN, "AAPL")).toEqual([trend, text, { ...fib, options: { levels: [{ ratio: 0.5, on: true }] } }]);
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
    ["a channel with two points", { drawing: { ...channel, id: trend.id, points: trend.points } }],
    ["a Fib with no levels", { drawing: { ...fib, id: trend.id, options: {} } }],
    ["a Fib level with no ratio", { drawing: { ...fib, id: trend.id, options: { levels: [{ on: true }] } } }],
    ["a Fib level that isn't on or off", { drawing: { ...fib, id: trend.id, options: { levels: [{ ratio: 0.5, on: 1 }] } } }],
    ["a Fib with too many levels", { drawing: { ...fib, id: trend.id, options: { levels: Array.from({ length: 25 }, (_, i) => ({ ratio: i, on: true })) } } }],
    ["a text with no words", { drawing: { ...text, id: trend.id, options: { text: "", size: 16 } } }],
    ["a text too long", { drawing: { ...text, id: trend.id, options: { text: "x".repeat(1001), size: 16 } } }],
    ["a text size out of range", { drawing: { ...text, id: trend.id, options: { text: "x", size: 200 } } }],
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

describe("a deleted Drawing's Price Alerts (#166)", () => {
  const onTrend: OneConditionAlert = {
    symbol: "AAPL",
    condition: "crossing",
    price: 195,
    firing: "once",
    interval: "1D",
    sessions: ["core"],
    note: "",
    status: "active",
    target: { kind: "drawing", drawingId: trend.id },
  };

  it("go with it, so none is left on a Drawing no one can see", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    alerts.create(ANN, listed({ ...onTrend, condition: "crossing" }));
    alerts.create(ANN, listed({ ...onTrend, target: undefined }));
    alerts.create(BEA, listed(onTrend));
    expect((await call("DELETE", `/api/drawings/${trend.id}`, ann)).status).toBe(204);
    expect(alerts.list(ANN).map((a) => a.conditions[0].target)).toEqual([undefined]);
    expect(alerts.list(BEA)).toHaveLength(1);
  });

  it("are kept on the price where the line is now when the delete says ?alerts=keep", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    const a = alerts.create(ANN, listed(onTrend))!;
    expect((await call("DELETE", `/api/drawings/${trend.id}?alerts=keep`, ann)).status).toBe(204);
    const kept = alerts.get(ANN, a.id)!;
    expect(kept.conditions[0].target).toBeUndefined();
    expect(kept.conditions[0].price).toBe(Math.round((190.5 + (2 * 5.75) / 24) * 100) / 100);
    expect((await call("DELETE", `/api/drawings/${trend.id}?alerts=maybe`, ann)).status).toBe(400);
  });
});

describe("a Drawing with Price Alerts moved to another symbol (#181)", () => {
  const onTrend: OneConditionAlert = {
    symbol: "AAPL",
    condition: "crossing",
    price: 195,
    firing: "once",
    interval: "1D",
    sessions: ["core"],
    note: "",
    status: "active",
    target: { kind: "drawing", drawingId: trend.id },
  };

  it("is refused while it has alerts, so none is left on a Drawing that isn't on its symbol", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    const a = alerts.create(ANN, listed(onTrend))!;
    const moved = await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, symbol: "MSFT" } });
    expect(moved.status).toBe(409);
    expect(moved.body.error).toMatch(/Price Alert/);
    expect(store.get(ANN, trend.id)?.symbol).toBe("AAPL");
    expect(alerts.get(ANN, a.id)?.conditions[0].target).toEqual({ kind: "drawing", drawingId: trend.id });
  });

  it("is refused while its only alert is paused, which still names it", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    alerts.create(ANN, listed({ ...onTrend, status: "paused" }));
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, symbol: "MSFT" } })).status).toBe(409);
  });

  it("still moves, restyles or replaces it on its own symbol", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    alerts.create(ANN, listed(onTrend));
    const points = [trend.points[0], { time: trend.points[1].time, price: 199 }];
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, points } })).status).toBe(200);
    expect(store.get(ANN, trend.id)?.points).toEqual(points);
  });

  it("moves one with no alerts, as before, and another User's alerts don't hold it back", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    alerts.create(BEA, listed(onTrend));
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, symbol: "MSFT" } })).status).toBe(200);
    expect(store.get(ANN, trend.id)?.symbol).toBe("MSFT");
  });

  it("moves it once its alerts are deleted", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    const a = alerts.create(ANN, listed(onTrend))!;
    alerts.remove(ANN, a.id);
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, symbol: "MSFT" } })).status).toBe(200);
  });
});

describe("a Drawing with Price Alerts made into another tool (#182)", () => {
  const onTrend: OneConditionAlert = {
    symbol: "AAPL",
    condition: "crossing",
    price: 195,
    firing: "once",
    interval: "1D",
    sessions: ["core"],
    note: "",
    status: "active",
    target: { kind: "drawing", drawingId: trend.id },
  };
  // Each tool that isn't a line, as the PUT would carry it: its own points and options.
  const notLines = [
    { ...trend, tool: "rect" },
    { ...trend, tool: "fib", options: fib.options },
    { ...trend, tool: "channel", points: channel.points },
    { ...trend, tool: "text", points: text.points, options: text.options },
    { ...trend, tool: "measure" },
    { ...trend, tool: "vline", points: hline.points },
  ];

  it.each(notLines.map((d) => [d.tool, d]))("is refused as a %s while it has alerts, and nothing changes", async (_tool, made) => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    const a = alerts.create(ANN, listed(onTrend))!;
    const res = await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: made });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Price Alert/);
    expect(store.get(ANN, trend.id)).toEqual(trend);
    expect(alerts.get(ANN, a.id)).toEqual(a);
  });

  it.each(["paused", "triggered"] as const)("is refused while its only alert is %s, which still names it", async (status) => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    const a = alerts.create(ANN, listed({ ...onTrend, status }))!;
    const before = alerts.get(ANN, a.id);
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, tool: "rect" } })).status).toBe(409);
    expect(store.get(ANN, trend.id)?.tool).toBe("trend");
    expect(alerts.get(ANN, a.id)).toEqual(before);
  });

  it("allows another line tool, which its alerts follow", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    const a = alerts.create(ANN, listed(onTrend))!;
    const lines = [
      { ...trend, tool: "ray" },
      { ...trend, tool: "extended" },
      { ...trend, tool: "hline", points: hline.points },
      { ...trend, tool: "hray", points: hline.points },
    ];
    for (const made of lines) {
      expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: made })).status).toBe(200);
      expect(store.get(ANN, trend.id)?.tool).toBe(made.tool);
    }
    expect(alerts.get(ANN, a.id)?.conditions[0].target).toEqual({ kind: "drawing", drawingId: trend.id });
  });

  it("makes one with no alerts into any tool, as before, and another User's alerts don't hold it back", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    alerts.create(BEA, listed(onTrend));
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, tool: "rect" } })).status).toBe(200);
    expect(store.get(ANN, trend.id)?.tool).toBe("rect");
  });

  it("makes it into another tool once its alerts are deleted", async () => {
    await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: trend });
    const a = alerts.create(ANN, listed(onTrend))!;
    alerts.remove(ANN, a.id);
    expect((await call("PUT", `/api/drawings/${trend.id}`, ann, { drawing: { ...trend, tool: "rect" } })).status).toBe(200);
  });
});

// #211: a Spread's Drawings are kept under its normalized expression, as a symbol's are.
describe("Drawings on a Spread (#211)", () => {
  it("keeps one on a Spread's normalized expression and lists it on every chart of it", async () => {
    const onSpread = { ...hline, id: "d-spread", symbol: "AAPL / SPY", points: [{ time: 1_765_375_200, price: 0.42 }] };
    expect((await call("PUT", `/api/drawings/${onSpread.id}`, ann, { drawing: onSpread })).status).toBe(200);
    const res = await call("GET", `/api/drawings?symbol=${encodeURIComponent("AAPL / SPY")}`, ann);
    expect(res.body).toEqual({ drawings: [onSpread] });
    expect((await call("GET", "/api/drawings?symbol=AAPL", ann)).body.drawings).toEqual([]);
  });

  it("refuses an expression not as the server normalizes it, keeping nothing", async () => {
    for (const symbol of ["AAPL/SPY", "aapl / spy", "(AAPL) / SPY", "AAPL / (SPY)"]) {
      const res = await call("PUT", "/api/drawings/d-bad", ann, { drawing: { ...hline, id: "d-bad", symbol } });
      expect(res.status, symbol).toBe(400);
      expect((await call("GET", `/api/drawings?symbol=${encodeURIComponent(symbol)}`, ann)).status, symbol).toBe(400);
    }
    expect(store.get(ANN, "d-bad")).toBeNull();
  });
});
