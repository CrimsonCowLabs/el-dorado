import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";
import { getMarker, openSettingsStore, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";

// The Markers HTTP API (ADR-0010, eodgooch/OpenTerminal#174), exercised over real HTTP with the real
// requireApiKey. auth.ts resolves the API key at import time (and db.ts, which it imports,
// opens DATA_DIR), so both are set before the routes are dynamically imported.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let mountMarkerRoutes: (typeof import("./markers.js"))["mountMarkerRoutes"];
let mountSettingsRoutes: (typeof import("./settings.js"))["mountSettingsRoutes"];
let sqlite: Database.Database;
let app: express.Express;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-markers-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  // As the first Admin, through a Web Session as the web proxy sends one: API_KEY alone names no User (#72).
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
  ({ mountMarkerRoutes } = await import("./markers.js"));
  ({ mountSettingsRoutes } = await import("./settings.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
  app = express();
  mountMarkerRoutes(app);
  mountSettingsRoutes(app);
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
});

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
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

describe("who can read and set Markers", () => {
  it("answers 401 without the API key, and sets nothing", async () => {
    expect((await call("GET", "/api/markers", undefined, {})).status).toBe(401);
    expect((await call("PUT", "/api/markers/setup.completedAt", undefined, {})).status).toBe(401);
    expect(getMarker(1, "setup.completedAt")).toBeUndefined();
  });
});

describe("GET /api/markers", () => {
  it("reports an unset Marker as null on a fresh terminal.db, so the Setup Wizard shows", async () => {
    const res = await call("GET", "/api/markers");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ markers: { "setup.completedAt": null, "tour.completedAt": null } });
  });
});

describe("PUT /api/markers/:name", () => {
  it("sets the Marker to now, and every later read sees it", async () => {
    const before = Date.now();
    const res = await call("PUT", "/api/markers/setup.completedAt");
    expect(res.status).toBe(200);
    const at = res.body.markers["setup.completedAt"];
    expect(Date.parse(at)).toBeGreaterThanOrEqual(before - 1000);
    expect(getMarker(1, "setup.completedAt")).toBe(at);
    expect((await call("GET", "/api/markers")).body.markers["setup.completedAt"]).toBe(at);
  });

  it("keeps the first time when set again, so it records when setup was first done", async () => {
    const first = (await call("PUT", "/api/markers/setup.completedAt")).body.markers["setup.completedAt"];
    await new Promise((r) => setTimeout(r, 5));
    const second = (await call("PUT", "/api/markers/setup.completedAt")).body.markers["setup.completedAt"];
    expect(second).toBe(first);
  });

  it("keeps the Tour's marker separate from the Setup Wizard's", async () => {
    const res = await call("PUT", "/api/markers/tour.completedAt");
    expect(res.status).toBe(200);
    expect(res.body.markers["tour.completedAt"]).toEqual(expect.any(String));
    expect(res.body.markers["setup.completedAt"]).toBeNull();
    expect(getMarker(1, "tour.completedAt")).toBe(res.body.markers["tour.completedAt"]);
  });

  it("answers 404 for a name that isn't a Marker, such as a Setting", async () => {
    expect((await call("PUT", "/api/markers/LLM_PROVIDER")).status).toBe(404);
    expect((await call("PUT", "/api/markers/nope.completedAt")).status).toBe(404);
  });
});

describe("Markers and the Settings API", () => {
  it("never lists a Marker as a Setting, nor lets one be written as a Setting", async () => {
    await call("PUT", "/api/markers/setup.completedAt");
    const settings = await call("GET", "/api/settings");
    expect(settings.body.settings.map((s: { name: string }) => s.name)).not.toContain("setup.completedAt");
    const put = await call("PUT", "/api/settings", { "setup.completedAt": "" });
    expect(put.status).toBe(400);
    expect(getMarker(1, "setup.completedAt")).toBeDefined();
  });
});
