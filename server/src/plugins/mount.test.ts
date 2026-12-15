import express, { Router } from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";

// auth.ts resolves the API key at import time (and db.ts, which it imports, opens DATA_DIR),
// so set both before dynamically importing mount.js, like the other route tests do.
let tmpDir: string;
let mountPluginRoutes: (typeof import("./mount.js"))["mountPluginRoutes"];
const ORIGINAL_API_KEY = process.env.API_KEY;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-plugin-mount-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = "test-api-key";
  ({ mountPluginRoutes } = await import("./mount.js"));
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  if (ORIGINAL_API_KEY === undefined) delete process.env.API_KEY;
  else process.env.API_KEY = ORIGINAL_API_KEY;
});

async function request(app: express.Express, path: string, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers });
    return { status: res.status, body: await res.text() };
  } finally {
    server.close();
  }
}

function pluginRouter() {
  const example = Router();
  example.get("/ping", (_req, res) => {
    res.json({ pong: true });
  });
  const parent = Router();
  parent.use("/example", example);
  return parent;
}

describe("mountPluginRoutes", () => {
  it("rejects a request without the API key, like other non-public routes", async () => {
    const app = express();
    mountPluginRoutes(app, pluginRouter());
    const res = await request(app, "/api/plugins/example/ping");
    expect(res.status).toBe(401);
    expect(res.body).toMatch(/X-Api-Key/);
  });

  it("rejects a request with the wrong API key", async () => {
    const app = express();
    mountPluginRoutes(app, pluginRouter());
    expect((await request(app, "/api/plugins/example/ping", { "x-api-key": "nope" })).status).toBe(401);
  });

  it("serves the plugin route under /api/plugins/<id> with the right API key and a User", async () => {
    const app = express();
    mountPluginRoutes(app, pluginRouter());
    const res = await request(app, "/api/plugins/example/ping", firstAdminHeaders("test-api-key"));
    expect(res).toEqual({ status: 200, body: JSON.stringify({ pong: true }) });
  });

  it("refuses the API key alone, as a plugin route runs as a User (#72)", async () => {
    const app = express();
    mountPluginRoutes(app, pluginRouter());
    const res = await request(app, "/api/plugins/example/ping", { "x-api-key": "test-api-key" });
    expect(res.status).toBe(401);
    expect(res.body).toMatch(/API Token/);
  });

  // No plugin routers means nothing is mounted, so /api/plugins/* stays the plain 404 it is today.
  it("mounts nothing when no plugin registered a router", async () => {
    const app = express();
    mountPluginRoutes(app, null);
    expect(app._router).toBeUndefined();
    expect((await request(app, "/api/plugins/example/ping")).status).toBe(404);
  });
});
