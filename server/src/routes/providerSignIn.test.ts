import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";
import { openSettingsStore, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
import { createDeviceCodeSignIn } from "../llm/openaiCodexAuth.js";
import { FIRST_ADMIN_ID } from "../users.js";

// The Provider Sign-in API (ADR-0014, eodgooch/OpenTerminal#237) over real HTTP, with OpenAI's endpoints mocked.
// auth.ts resolves the API key at import time (and db.ts opens DATA_DIR), so both are set
// before the route is dynamically imported.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
const PATH = "/api/provider-sign-in/openai-codex";
let tmpDir: string;
let mountProviderSignInRoutes: (typeof import("./providerSignIn.js"))["mountProviderSignInRoutes"];
let auditLogCount: () => number;
let sqlite: Database.Database;

const ID_TOKEN = `h.${Buffer.from(
  JSON.stringify({
    email: "trader@example.com",
    "https://api.openai.com/auth": { chatgpt_account_id: "acct-123", chatgpt_plan_type: "pro" },
  })
).toString("base64url")}.s`;
const SECRETS = ["access-secret", "refresh-secret", ID_TOKEN, "dev-auth-secret", "auth-code-secret", "verifier-secret"];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** OpenAI's side: a code, `pending` polls that aren't approved yet, then approval. */
function openAi(opts: { pending: number; userCode?: number }) {
  let polls = 0;
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/deviceauth/usercode")) {
      return opts.userCode === 404
        ? json(404, {})
        : json(200, { device_auth_id: "dev-auth-secret", user_code: "WXYZ-9876", interval: "5" });
    }
    if (url.endsWith("/deviceauth/token")) {
      return polls++ < opts.pending
        ? json(403, {})
        : json(200, { authorization_code: "auth-code-secret", code_verifier: "verifier-secret", code_challenge: "c" });
    }
    if (url.endsWith("/oauth/token")) {
      return json(200, { id_token: ID_TOKEN, access_token: "access-secret", refresh_token: "refresh-secret" });
    }
    throw new Error(`unexpected ${url}`);
  };
}

/** A flow whose polling waits for `tick()`, so a test can look at it while it's pending. */
function steppedFlow(fetchImpl: (input: RequestInfo | URL) => Promise<Response>) {
  let clock = 0;
  let wake: (() => void) | null = null;
  const flow = createDeviceCodeSignIn(FIRST_ADMIN_ID, {
    fetch: fetchImpl as typeof fetch,
    now: () => clock,
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        wake = () => {
          clock += ms;
          resolve();
        };
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
  });
  /** Lets one poll happen and waits for it to be answered. */
  const tick = async () => {
    const w = wake;
    wake = null;
    w?.();
    await new Promise((r) => setTimeout(r, 5));
  };
  return { flow, tick };
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-provider-sign-in-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  // As the first Admin, through a Web Session as the web proxy sends one: API_KEY alone names no User (#72).
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
  ({ mountProviderSignInRoutes } = await import("./providerSignIn.js"));
  const { db } = await import("../db.js");
  auditLogCount = () => (db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as { n: number }).n;
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
});

function appWith(flow: ReturnType<typeof createDeviceCodeSignIn>) {
  const app = express();
  mountProviderSignInRoutes(app, () => flow);
  return app;
}

async function call(app: express.Express, method: string, path = PATH, apiKey: string | null = API_KEY) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: apiKey ? firstAdminHeaders(apiKey) : {},
    });
    const text = await res.text();
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

describe("Provider Sign-in API", () => {
  it("needs the API key", async () => {
    const { flow } = steppedFlow(openAi({ pending: 0 }));
    expect((await call(appWith(flow), "GET", PATH, null)).status).toBe(401);
  });

  it("reports not signed in, with no code under way, at first", async () => {
    const { flow } = steppedFlow(openAi({ pending: 0 }));
    expect((await call(appWith(flow), "GET")).body).toEqual({ signIn: { state: "not-signed-in" }, deviceCode: { state: "idle" } });
  });

  it("signs in with a device code: code and link while pending, then signed in on its own", async () => {
    const audits = auditLogCount();
    const { flow, tick } = steppedFlow(openAi({ pending: 1 }));
    const app = appWith(flow);

    const started = await call(app, "POST", `${PATH}/device-code`);
    expect(started.status).toBe(200);
    expect(started.body).toEqual({
      signIn: { state: "not-signed-in" },
      deviceCode: {
        state: "pending",
        userCode: "WXYZ-9876",
        verificationUrl: "https://auth.openai.com/codex/device",
        expiresInSeconds: 900,
      },
    });

    await tick(); // still pending (403)
    expect((await call(app, "GET")).body.deviceCode.state).toBe("pending");

    await tick(); // approved, exchanged, saved
    expect((await call(app, "GET")).body).toEqual({
      signIn: { state: "signed-in", email: "trader@example.com", plan: "pro" },
      deviceCode: { state: "idle" },
    });
    expect(auditLogCount()).toBe(audits);
  });

  it("cancels a code under way", async () => {
    const { flow, tick } = steppedFlow(openAi({ pending: 0 }));
    const app = appWith(flow);
    await call(app, "POST", `${PATH}/device-code`);
    const cancelled = await call(app, "DELETE", `${PATH}/device-code`);
    expect(cancelled.body).toEqual({ signIn: { state: "not-signed-in" }, deviceCode: { state: "idle" } });
    await tick();
    expect((await call(app, "GET")).body.signIn).toEqual({ state: "not-signed-in" });
  });

  it("says how to enable device-code login when it isn't", async () => {
    const { flow } = steppedFlow(openAi({ pending: 0, userCode: 404 }));
    const res = await call(appWith(flow), "POST", `${PATH}/device-code`);
    expect(res.body.deviceCode).toMatchObject({ state: "not-enabled", settingsUrl: "https://chatgpt.com/#settings/Security" });
  });

  it("signs out by deleting the sign-in", async () => {
    const { flow, tick } = steppedFlow(openAi({ pending: 0 }));
    const app = appWith(flow);
    await call(app, "POST", `${PATH}/device-code`);
    await tick();
    expect((await call(app, "GET")).body.signIn.state).toBe("signed-in");

    const out = await call(app, "DELETE");
    expect(out.body).toEqual({ signIn: { state: "not-signed-in" }, deviceCode: { state: "idle" } });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM user_settings").get()).toEqual({ n: 0 });
  });
});
