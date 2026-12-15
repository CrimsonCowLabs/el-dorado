import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// requireApiKey and the current User (ADR-0021, #60): a route behind the API key acts for the
// User of the Web Session the web proxy forwards, or, with API_KEY alone, for the first Admin,
// which logs a deprecation warning. auth.ts resolves the API key at import time (and db.ts opens
// DATA_DIR), so both are set before it is dynamically imported.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let auth: typeof import("./auth.js");
let app: express.Express;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-auth-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  auth = await import("./auth.js");
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  auth.resetApiKeyAloneWarning();
  auth.setSessionUserLookup((sessionId) => (sessionId === "bea-session" ? { id: 2, role: "user" } : null));
  app = express();
  app.get("/owned", auth.requireApiKey, (req, res) => res.json(auth.currentUser(req)));
  app.get("/owner-account", auth.requireApiKeyOnly, (_req, res) => res.json({ ok: true }));
});

afterEach(() => {
  auth.setSessionUserLookup(null);
  vi.restoreAllMocks();
});

async function call(path: string, headers: Record<string, string> = {}) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers });
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

describe("requireApiKey", () => {
  it("refuses a call without the API key, whatever session it names", async () => {
    expect((await call("/owned")).status).toBe(401);
    expect((await call("/owned", { "x-api-key": "wrong", "x-session-id": "bea-session" })).status).toBe(401);
  });

  it("acts for the User of the Web Session the web proxy forwards", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await call("/owned", { "x-api-key": API_KEY, "x-session-id": "bea-session" });
    expect(res).toEqual({ status: 200, body: { id: 2, role: "user" } });
    expect(warn).not.toHaveBeenCalled();
  });

  it("refuses a Web Session that has ended or never was, rather than falling back to the first Admin", async () => {
    const res = await call("/owned", { "x-api-key": API_KEY, "x-session-id": "ended-session" });
    expect(res).toEqual({ status: 401, body: { error: "Not signed in." } });
  });

  it("refuses a Web Session when there is no way to check it", async () => {
    auth.setSessionUserLookup(null);
    expect((await call("/owned", { "x-api-key": API_KEY, "x-session-id": "bea-session" })).status).toBe(401);
  });

  it("acts for the first Admin with API_KEY alone, and logs a deprecation warning once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await call("/owned", { "x-api-key": API_KEY })).toEqual({ status: 200, body: { id: 1, role: "admin" } });
    expect(await call("/owned", { "x-api-key": API_KEY })).toEqual({ status: 200, body: { id: 1, role: "admin" } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/API_KEY.*deprecated/s);
  });
});

describe("requireApiKeyOnly", () => {
  it("needs only the API key, and logs no warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await call("/owner-account")).status).toBe(401);
    expect((await call("/owner-account", { "x-api-key": API_KEY, "x-session-id": "ended-session" })).status).toBe(200);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("currentUser", () => {
  it("throws for a route not behind requireApiKey", () => {
    expect(() => auth.currentUser({} as express.Request)).toThrow(/requireApiKey/);
  });
});
