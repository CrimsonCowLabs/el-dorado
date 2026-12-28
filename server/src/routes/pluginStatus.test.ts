import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";
import type { ServerPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api";
import { openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
// The example plugin's own fake hosted API. Its /status route answers 200 to DEMO_HOSTED_TOKEN,
// and setStatus() switches it to 403 ("not included") or to never answering (a timeout).
import { DEMO_HOSTED_TOKEN, startHostedApiStub } from "../../../plugins/example/hostedApiStub.js";
import { createMarketDataSourceRegistry } from "../plugins/marketDataSources.js";
import { createBrokerRegistry } from "../plugins/brokers.js";
import { tempDataDir } from "../plugins/dataDir.testSupport.js";

// The acceptance tests for eodgooch/OpenTerminal#180 (ADR-0010, Plugin API 1.1.0, "Status path"): the real example
// plugin declares a statusPath on its hosted-API client, and the Plugins page reports what the
// hosted API said, from proxied calls as they happen and from the Check button.
//
// auth.ts, db.ts and the example plugin read their env at import time, and the hosted-API
// client reads its timeout at import time, so all of it is set before anything is imported.

type StatusStub = {
  baseUrl: string;
  close: () => Promise<void>;
  setStatus: (mode: "ok" | "not-included" | "timeout") => void;
};

const API_KEY = "test-api-key";
const OTHER_KEY = "ot_live_not-the-demo-token-Q7rZ";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let stub: StatusStub;
let app: express.Express;
let sqlite: Database.Database;
let db: (typeof import("../db.js"))["db"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-plugin-status-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  // As the first Admin, through a Web Session as the web proxy sends one: API_KEY alone names no User (#72).
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
  process.env.PROVIDER_FETCH_TIMEOUT_MS = "300";
  stub = (await startHostedApiStub()) as StatusStub;
  process.env.EXAMPLE_PLUGIN_HOSTED_BASE_URL = stub.baseUrl;

  ({ db } = await import("../db.js"));
  const { mountSettingsRoutes } = await import("./settings.js");
  const { mountPluginSettingsRoutes } = await import("./pluginSettings.js");
  const { mountPluginRoutes } = await import("../plugins/mount.js");
  const { loadServerPlugins } = await import("../plugins/loader.js");
  const { aiToolRegistry } = await import("../llm/aiTools.js");
  const { router, loaded } = await loadServerPlugins({
    plugins: [
      { name: "@crimsoncowlabs/el-dorado-plugin-example", enabled: true },
      // A plugin that calls a hosted API but declares no statusPath: no status row.
      { name: "plugin-no-status", enabled: true },
      // A plugin with two hosted-API clients, only one of which declares the statusPath.
      { name: "plugin-two-clients", enabled: true },
    ],
    readPackageJson: (name) => {
      const id = { "plugin-no-status": "nostatus", "plugin-two-clients": "two" }[name] ?? "example";
      return { eldorado: { id, pluginApi: 2 }, exports: { "./server": "./server.js" } };
    },
    importServerEntry: async (name) => {
      if (name === "plugin-no-status") return { default: (api: ServerPluginApi) => void api.hostedApiClient(stub.baseUrl) };
      if (name !== "plugin-two-clients") return import(`${name}/server`);
      return {
        default: (api: ServerPluginApi) => {
          api.hostedApiClient(stub.baseUrl, { statusPath: "/status" });
          const other = api.hostedApiClient(stub.baseUrl);
          api.registerRouter(express.Router().get("/other", async (_req, res) => res.json(await other.get("/status?from=other"))));
        },
      };
    },
    toolRegistry: aiToolRegistry,
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    dataDir: tempDataDir(),
    log: (line) => {
      throw new Error(line);
    },
  });
  app = express();
  mountSettingsRoutes(app);
  mountPluginSettingsRoutes(app, loaded);
  mountPluginRoutes(app, router);
});

afterAll(async () => {
  await stub.close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
  stub.setStatus("ok");
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
});

async function call(path: string, method = "GET", body?: unknown) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...firstAdminHeaders(API_KEY), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

const saveLicenseKey = (value: string | null) => call("/api/settings", "PUT", { ELDORADO_LICENSE_KEY: value });
type Listed = { id: string; status?: string };
const pluginIn = (body: { plugins: Listed[] }, id: string) => body.plugins.find((p) => p.id === id);
const statusOf = async (id = "example") => pluginIn((await call("/api/settings/plugins")).body, id)?.status;
const check = async (id = "example") => {
  const res = await call(`/api/settings/plugins/${id}/check`, "POST");
  return { ...res, pluginStatus: res.body?.plugins ? pluginIn(res.body, id)?.status : undefined };
};

describe("a paid plugin's status on the Plugins page", () => {
  it("is not checked yet until a call reaches its hosted API", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect(await statusOf()).toBe("not-checked");
  });

  it("Check shows active for a 200, not included for a 403 and unreachable for a timeout", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);

    const active = await check();
    expect(active.status).toBe(200);
    expect(active.pluginStatus).toBe("active");

    stub.setStatus("not-included");
    expect((await check()).pluginStatus).toBe("not-included");

    stub.setStatus("timeout");
    expect((await check()).pluginStatus).toBe("unreachable");
    expect(await statusOf()).toBe("unreachable");
  });

  it("after a 403, shows active on the next Check once the hosted API answers 200 (no stale cache)", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    stub.setStatus("not-included");
    expect((await check()).pluginStatus).toBe("not-included");

    stub.setStatus("ok");
    expect((await check()).pluginStatus).toBe("active");
  });

  it("Check asks the hosted API again rather than answering from the cache", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect((await check()).pluginStatus).toBe("active"); // a 2xx, now cached for this key

    stub.setStatus("not-included");
    expect((await check()).pluginStatus).toBe("not-included");
  });

  it("updates from the plugin's own proxied calls, without Check being pressed", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect((await call("/api/plugins/example/proverb?topic=risk")).body).toMatchObject({ status: "ok" });
    expect(await statusOf()).toBe("active");

    await saveLicenseKey(OTHER_KEY); // the stub answers 401 to any other key
    expect((await call("/api/plugins/example/proverb?topic=risk")).body).toMatchObject({ status: "invalid-key" });
    expect(await statusOf()).toBe("not-included");
  });

  it("isn't changed by an answer from the cache, only by the hosted API's own", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect((await call("/api/plugins/example/proverb?topic=patience")).body).toMatchObject({ status: "ok" }); // cached
    stub.setStatus("timeout");
    expect((await check()).pluginStatus).toBe("unreachable");

    expect((await call("/api/plugins/example/proverb?topic=patience")).body).toMatchObject({ status: "ok" }); // a cache hit
    expect(await statusOf()).toBe("unreachable");
  });

  it("comes only from the client that declared the statusPath, not from the plugin's other clients", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect((await check("two")).pluginStatus).toBe("active");
    stub.setStatus("not-included");
    expect((await call("/api/plugins/two/other")).body).toMatchObject({ ok: false, reason: "invalid-key" });
    expect(await statusOf("two")).toBe("active");
  });

  it("shows no License Key when none is set, without calling the hosted API", async () => {
    expect(await statusOf()).toBe("missing-key");
    expect((await check()).pluginStatus).toBe("missing-key");
  });

  it("starts again from not checked yet when the License Key is replaced", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect((await check()).pluginStatus).toBe("active");
    await saveLicenseKey(OTHER_KEY);
    expect(await statusOf()).toBe("not-checked");
  });

  it("is not reported for a plugin without a statusPath, which can't be checked", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    const listed = pluginIn((await call("/api/settings/plugins")).body, "nostatus");
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty("status");
    expect((await check("nostatus")).status).toBe(404);
    expect((await check("nope")).status).toBe(404);
  });

  it("never carries the raw License Key", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    const texts = [(await check()).text, (await call("/api/settings/plugins")).text];
    for (const text of texts) expect(text).not.toContain(DEMO_HOSTED_TOKEN);
  });
});
