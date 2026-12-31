import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerCoreIndicators } from "../indicators/builtins.js";
import { createIndicatorRegistry, defineIndicator, type IndicatorRegistry } from "../indicators/registry.js";
import { openIndicatorTemplateStore } from "../indicatorTemplates.js";

// The Indicator templates HTTP API (#208), over real HTTP behind the real requireApiKey. Ann and
// Bea are two Users of the same server, told apart by the Web Session the web proxy forwards.

const API_KEY = "indicator-templates-test-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let mountIndicatorTemplateRoutes: (typeof import("./indicatorTemplates.js"))["mountIndicatorTemplateRoutes"];
let sqlite: Database.Database;
let registry: IndicatorRegistry;
let congressOn: boolean;
let app: express.Express;

const as = (session: string) => ({ "x-api-key": API_KEY, "x-session-id": session });
const ann = as("ann-session");
const bea = as("bea-session");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-indicator-templates-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  (await import("../auth.js")).setSessionUserLookup((id) =>
    id === "ann-session" ? { id: 1, role: "admin" } : id === "bea-session" ? { id: 2, role: "user" } : null
  );
  ({ mountIndicatorTemplateRoutes } = await import("./indicatorTemplates.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  registry = createIndicatorRegistry();
  registerCoreIndicators(registry);
  congressOn = false;
  registry.register({
    key: "cp:trades",
    pluginId: "cp",
    pluginName: "congress-pro",
    enabled: () => congressOn,
    definition: defineIndicator({
      id: "trades",
      name: "Congress Trades",
      placement: "pane",
      parameters: [],
      outputs: [{ key: "value", label: "Trades", color: "#ffffff" }],
      lookback: () => 0,
      calculate: ({ bars }) => ({ value: bars.map(() => 0) }),
    }),
  });
  app = express();
  app.use(express.json());
  mountIndicatorTemplateRoutes(app, openIndicatorTemplateStore(sqlite), registry);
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

const PATH = "/api/indicator-templates";
const sma = { id: "sma-1", indicator: "sma", params: { length: 50 }, styles: {} };
const trades = { id: "cp-trades-1", indicator: "cp:trades", params: {}, styles: {} };
const gone = { id: "gone-1", indicator: "gone:thing", params: {}, styles: {} };

describe("the Indicator templates API", () => {
  it("answers 401 without the API key", async () => {
    expect((await call("GET", PATH, {})).status).toBe(401);
    expect((await call("POST", PATH, {}, { name: "Trend", indicators: [sma] })).status).toBe(401);
  });

  it("keeps each User's templates their own", async () => {
    const created = await call("POST", PATH, ann, { name: "Trend", indicators: [sma], paneSizes: { price: 2 } });
    expect(created.status).toBe(201);
    expect(created.body.template).toMatchObject({ name: "Trend", indicators: [sma], paneSizes: { price: 2 }, unavailable: [] });
    expect((await call("GET", PATH, ann)).body.templates.map((t: { name: string }) => t.name)).toEqual(["Trend"]);
    expect((await call("GET", PATH, bea)).body.templates).toEqual([]);
    const id = created.body.template.id;
    expect((await call("PATCH", `${PATH}/${id}`, bea, { name: "Mine" })).status).toBe(404);
    expect((await call("DELETE", `${PATH}/${id}`, bea)).status).toBe(404);
    expect((await call("DELETE", `${PATH}/${id}`, ann)).status).toBe(204);
    expect((await call("GET", PATH, ann)).body.templates).toEqual([]);
  });

  it("refuses what isn't a template, a name taken and an id it has none by, storing nothing", async () => {
    expect((await call("POST", PATH, ann, { name: "", indicators: [sma] })).status).toBe(400);
    expect((await call("POST", PATH, ann, { name: "Trend", indicators: [] })).status).toBe(400);
    expect((await call("POST", PATH, ann, { name: "Trend", indicators: [{ ...sma, params: { length: "x" } }] })).status).toBe(400);
    expect((await call("POST", PATH, ann, { name: "Trend", indicators: [sma] })).status).toBe(201);
    const taken = await call("POST", PATH, ann, { name: "TREND", indicators: [sma] });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toMatch(/has that name/);
    expect((await call("PATCH", `${PATH}/abc`, ann, { name: "X" })).status).toBe(404);
    expect((await call("PATCH", `${PATH}/999`, ann, { name: "X" })).status).toBe(404);
    expect((await call("GET", PATH, ann)).body.templates).toHaveLength(1);
  });

  it("renames a template, or replaces its Indicators with their pane sizes", async () => {
    const { id } = (await call("POST", PATH, ann, { name: "Trend", indicators: [sma], paneSizes: { price: 2 } })).body.template;
    expect((await call("PATCH", `${PATH}/${id}`, ann, {})).status).toBe(400);
    const renamed = await call("PATCH", `${PATH}/${id}`, ann, { name: "Trend 2" });
    expect(renamed.body.template).toMatchObject({ name: "Trend 2", indicators: [sma], paneSizes: { price: 2 } });
    const replaced = await call("PATCH", `${PATH}/${id}`, ann, { indicators: [trades], paneSizes: { "cp-trades-1": 1 } });
    expect(replaced.body.template).toMatchObject({ name: "Trend 2", indicators: [trades], paneSizes: { "cp-trades-1": 1 } });
  });

  it("keeps a switched-off Plugin's Indicator and one not registered, saying why each can't be applied now", async () => {
    const created = await call("POST", PATH, ann, { name: "Mixed", indicators: [sma, trades, gone] });
    expect(created.status).toBe(201);
    expect(created.body.template.unavailable).toEqual([
      { id: "cp-trades-1", indicator: "cp:trades", name: "Congress Trades", reason: "the congress-pro Plugin is switched off" },
      { id: "gone-1", indicator: "gone:thing", name: "gone:thing", reason: "the gone Plugin isn't loaded" },
    ]);
    congressOn = true;
    expect((await call("GET", PATH, ann)).body.templates[0].unavailable.map((u: { id: string }) => u.id)).toEqual(["gone-1"]);
  });
});
