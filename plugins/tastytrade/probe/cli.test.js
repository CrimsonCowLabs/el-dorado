import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openSettingsStore, pluginSettingEnvVar, pluginSettingName, SETTINGS_TABLE_SQL } from "../../../server/src/config.ts";
import { FIRST_ADMIN_ID } from "../../../server/src/users.ts";
import { accountsResponse, fakeFetch, fakeWebSocketClass, json, placedOrderResponse, quoteTokenResponse, tokenResponse } from "../testing/fakeTastytrade.js";
import { main } from "./cli.js";

const SECRETS = {
  productionSecret: "fake-prod-client-secret-AAAA",
  productionRefresh: "fake-prod-refresh-token-BBBB",
  sandboxSecret: "fake-sandbox-client-secret-CCCC",
  sandboxRefresh: "fake-sandbox-refresh-token-DDDD",
  productionAccess: "fake-prod-access-token-EEEE",
  sandboxAccess: "fake-sandbox-access-token-FFFF",
  quoteToken: "fake-dxlink-quote-token-GGGG",
};
const NOW = new Date("2026-12-15T03:00:00Z");

/** Every temporary directory a test made, removed after it. */
/** @type {string[]} */
const tempDirs = [];
/** A new empty directory under the OS temp directory, removed after the test. @param {string} prefix */
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** A credential's env var, named as the server names it. */
const ENV = (/** @type {string} */ key) => pluginSettingEnvVar("tastytrade", key);

/** The first Admin's tastytrade credentials, as Settings › tastytrade stores them. */
const FIRST_ADMIN_CREDENTIALS = {
  production_client_secret: SECRETS.productionSecret,
  production_refresh_token: SECRETS.productionRefresh,
  sandbox_client_secret: SECRETS.sandboxSecret,
  sandbox_refresh_token: SECRETS.sandboxRefresh,
};

/**
 * A checkout whose `data/terminal.db` holds each User's tastytrade Plugin Settings, by User id,
 * written with the server's own schema and store, so the script reads what the server writes.
 * @param {{ stored?: Record<number, Record<string, string>>; dataDir?: string }} [options]
 */
function repo({ stored = { [FIRST_ADMIN_ID]: FIRST_ADMIN_CREDENTIALS }, dataDir } = {}) {
  const root = tempDir("probe-");
  const dir = dataDir ?? join(root, "data");
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, "terminal.db"));
  db.pragma("journal_mode = WAL"); // as server/src/db.ts opens it
  db.exec(SETTINGS_TABLE_SQL);
  const store = openSettingsStore(db);
  for (const [userId, values] of Object.entries(stored)) {
    for (const [key, value] of Object.entries(values)) store.setForUser(Number(userId), pluginSettingName("tastytrade", key), value);
  }
  db.close();
  return root;
}

/**
 * A tastytrade that echoes secrets wherever it can, in answers and in error text: every
 * credential in the env file, and the tokens it handed this environment.
 */
function echoingFetch() {
  const credentials = [SECRETS.productionSecret, SECRETS.productionRefresh, SECRETS.sandboxSecret, SECRETS.sandboxRefresh];
  const echoes = { production: [...credentials, SECRETS.productionAccess, SECRETS.quoteToken].join(" "), sandbox: [...credentials, SECRETS.sandboxAccess].join(" ") };
  return fakeFetch({
    "POST /oauth/token": ({ url }) => tokenResponse(url.includes("cert") ? SECRETS.sandboxAccess : SECRETS.productionAccess),
    "GET /api-quote-tokens": () => quoteTokenResponse(SECRETS.quoteToken),
    "GET /market-data/by-type": () => json(400, { error: { code: "bad", message: `Echo ${echoes.production}` } }),
    "GET /market-time/equities/sessions/current": ({ headers }) => json(200, { data: { state: "Closed", note: headers.authorization } }),
    "GET /customers/me/accounts": () => accountsResponse([{ number: "5WT0001" }]),
    "POST /accounts/5WT0001/orders/dry-run": ({ body }) => json(422, { error: { code: "preflight_check_failure", message: `Echo ${echoes.sandbox}` }, body }),
    "POST /accounts/5WT0001/orders": ({ body, headers }) => json(201, { data: placedOrderResponse({ order: { ...body, id: 900, note: headers.authorization } }) }),
  });
}

/** A DXLink that accepts at once and sends a TradeETH event. */
function autoSocket() {
  const { WebSocket: Base } = fakeWebSocketClass();
  return class extends Base {
    constructor(url) {
      super(url);
      queueMicrotask(() => {
        this.handshake();
        this.server({ type: "FEED_DATA", channel: 1, data: ["TradeETH", ["TradeETH", "SPY", 1, 1, "Q", 600, 0, 1, 1, 1, "UP", true]] });
      });
    }
  };
}

async function cli(args, root, fetch = echoingFetch(), env = {}) {
  const out = [];
  const err = [];
  const code = await main(args, {
    root,
    env,
    fetch,
    WebSocket: autoSocket(),
    now: () => NOW,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    tradeWaitMs: 20,
    candleWaitMs: 20,
  });
  return { code, out: out.join("\n"), err: err.join("\n"), fetch };
}

function records(root, mode) {
  const dir = join(root, "data", "probe", mode);
  return readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8"));
}

function expectNoSecret(text) {
  for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
}

describe("the check script's command line", () => {
  it.each([[[]], [["production-orders"]], [["market-data", "--base-url=https://api.tastyworks.com"]], [["sandbox-orders", "--production"]], [["--help"]]])(
    "refuses %j, sending nothing",
    async (args) => {
      const root = repo();
      const { code, err, fetch } = await cli(args, root);
      expect(code).toBe(2);
      expect(err).toMatch(/Usage/);
      expect(fetch.calls).toEqual([]);
    }
  );

  it.each([
    ["market-data", "api.tastyworks.com", SECRETS.productionSecret, SECRETS.productionRefresh],
    ["sandbox-orders", "api.cert.tastyworks.com", SECRETS.sandboxSecret, SECRETS.sandboxRefresh],
  ])("%s signs in to %s with the first Admin's stored credentials from terminal.db", async (mode, host, clientSecret, refreshToken) => {
    const { fetch } = await cli([mode], repo());
    const token = fetch.calls.find((c) => c.method === "POST" && c.url.endsWith("/oauth/token"));
    expect(new URL(token.url).host).toBe(host);
    expect(token.body).toMatchObject({ client_secret: clientSecret, refresh_token: refreshToken });
  });

  it("takes a credential's env var over the stored value, as the server does for the first Admin", async () => {
    const fromEnv = "env-prod-refresh-token-HHHH";
    const root = repo();
    // A refused token call that echoes the credentials it was sent.
    const fetch = fakeFetch({ "POST /oauth/token": ({ body }) => json(400, { error: "invalid_grant", error_description: `bad ${body.client_secret} ${body.refresh_token}` }) });
    const { out, err } = await cli(["market-data"], root, fetch, { [ENV("production_refresh_token")]: fromEnv });
    expect(fetch.calls[0].body).toMatchObject({ client_secret: SECRETS.productionSecret, refresh_token: fromEnv });
    const written = records(root, "market-data").join("");
    expect(written).toMatch(/invalid_grant/);
    for (const text of [written, out, err]) {
      expect(text).not.toContain(fromEnv);
      expectNoSecret(text);
    }
  });

  it("reads an empty env var as unset, and needs no terminal.db when the env vars hold the pair", async () => {
    const env = { [ENV("sandbox_client_secret")]: "", [ENV("sandbox_refresh_token")]: "env-sandbox-refresh-IIII" };
    const stored = await cli(["sandbox-orders"], repo(), echoingFetch(), env);
    expect(stored.fetch.calls.find((c) => c.url.endsWith("/oauth/token")).body).toMatchObject({ client_secret: SECRETS.sandboxSecret });

    const root = tempDir("probe-");
    const onlyEnv = await cli(["sandbox-orders"], root, echoingFetch(), { ...env, [ENV("sandbox_client_secret")]: "env-sandbox-secret-JJJJ" });
    expect(onlyEnv.code).toBe(0);
    expect(existsSync(join(root, "data", "terminal.db"))).toBe(false);
  });

  it("ignores every other User's credentials, Admin or not", async () => {
    const { code, err, fetch } = await cli(["market-data"], repo({ stored: { 2: FIRST_ADMIN_CREDENTIALS, 3: FIRST_ADMIN_CREDENTIALS } }));
    expect(code).toBe(1);
    expect(fetch.calls).toEqual([]);
    expect(err).toMatch(/first Admin's Production client secret \(production_client_secret\) and Production refresh token/);
  });

  it.each([
    ["market-data", "production_refresh_token", "Production refresh token"],
    ["sandbox-orders", "sandbox_client_secret", "Sandbox client secret"],
  ])("%s without %s fails in one line saying where to set it, and calls nothing", async (mode, key, label) => {
    const { [key]: _, ...rest } = FIRST_ADMIN_CREDENTIALS;
    const { code, err, fetch } = await cli([mode], repo({ stored: { [FIRST_ADMIN_ID]: rest } }));
    expect(code).toBe(1);
    expect(fetch.calls).toEqual([]);
    expect(err.split("\n")).toHaveLength(1);
    expect(err).toBe(`tastytrade check script (${mode}) failed: ${mode} needs the first Admin's ${label} (${key}): save it in Settings › tastytrade.`);
  });

  it("finds terminal.db in DATA_DIR, from the shell or the repo root's .env, and never writes to it", async () => {
    const dataDir = tempDir("probe-data-");
    const root = repo({ dataDir });
    const before = readFileSync(join(dataDir, "terminal.db"));
    expect((await cli(["market-data"], root, echoingFetch(), { DATA_DIR: dataDir })).code).toBe(0);

    writeFileSync(join(root, ".env"), `DATA_DIR=${dataDir}\n`);
    expect((await cli(["market-data"], root)).code).toBe(0);
    expect(readFileSync(join(dataDir, "terminal.db")).equals(before)).toBe(true);
    // A reader of a WAL database keeps SQLite's shared-memory index beside it, as the running
    // server does; the log itself stays empty, so nothing was written.
    expect(readdirSync(dataDir).filter((name) => !["terminal.db", "terminal.db-shm", "terminal.db-wal"].includes(name))).toEqual([]);
    if (existsSync(join(dataDir, "terminal.db-wal"))) expect(readFileSync(join(dataDir, "terminal.db-wal"))).toHaveLength(0);
  });

  it("says where it looked when there is no terminal.db, and calls nothing", async () => {
    const root = tempDir("probe-");
    const { code, err, fetch } = await cli(["market-data"], root);
    expect(code).toBe(1);
    expect(fetch.calls).toEqual([]);
    expect(err).toContain(join(root, "data", "terminal.db"));
    expect(err).toContain("Settings › tastytrade");
    expect(existsSync(join(root, "data"))).toBe(false);
  });

  it("takes a relative DATA_DIR from server/, where npm start runs the server", async () => {
    const root = tempDir("probe-");
    repo({ dataDir: join(root, "server", "my-data") });
    const { code, err } = await cli(["market-data"], root, echoingFetch(), { DATA_DIR: "./my-data" });
    expect(err).toBe("");
    expect(code).toBe(0);
  });

  it("says to start El Dorado when terminal.db has no Plugin Settings yet", async () => {
    const root = tempDir("probe-");
    mkdirSync(join(root, "data"));
    new Database(join(root, "data", "terminal.db")).close();
    const { code, err, fetch } = await cli(["market-data"], root);
    expect(code).toBe(1);
    expect(fetch.calls).toEqual([]);
    expect(err).toMatch(/Couldn't read Plugin Settings from .*terminal\.db \(no such table: user_settings\): start El Dorado once/);
  });

  it("market-data writes one timestamped record with the time, the Market Session and no secret anywhere", async () => {
    const root = repo();
    const { code, out, err } = await cli(["market-data"], root);
    expect(code).toBe(0);
    const [text] = records(root, "market-data");
    const record = JSON.parse(text);
    expect(record.mode).toBe("market-data");
    expect(record.ranAt).toEqual({ utc: "2026-12-15T03:00:00.000Z", et: "2026-12-14 22:00", marketSession: { equity: "overnight", optionsOpen: false } });
    expect(record.trades.TradeETH).toHaveLength(1);
    expect(record.marketDataByType.error).toMatch(/Echo/);
    expect(out).toMatch(/data\/probe\/market-data\/20261215T030000Z\.json/);
    expectNoSecret(text);
    expectNoSecret(out);
    expectNoSecret(err);
  });

  it("sandbox-orders writes its record with no secret anywhere, and the next run re-reads its orders", async () => {
    const root = repo();
    const first = await cli(["sandbox-orders"], root);
    expect(first.code).toBe(0);
    const [text] = records(root, "sandbox-orders");
    expectNoSecret(text);
    expectNoSecret(first.out);
    expectNoSecret(first.err);
    expect(JSON.parse(text).placedOrderIds).toContain("900");

    const second = await cli(["sandbox-orders"], root, echoingFetch());
    expect(second.fetch.calls.map((c) => new URL(c.url).pathname)).toContain("/accounts/5WT0001/orders/900");
  });

  it("prints a refused token call without the secrets tastytrade echoed", async () => {
    const root = repo();
    const echo = [SECRETS.productionSecret, SECRETS.productionRefresh, SECRETS.sandboxSecret, SECRETS.sandboxRefresh].join(" ");
    const fetch = fakeFetch({ "POST /oauth/token": () => json(400, { error: "invalid_grant", error_description: `bad ${echo}` }) });
    const { out, err } = await cli(["sandbox-orders"], root, fetch);
    expectNoSecret(out + err);
    expectNoSecret(records(root, "sandbox-orders").join(""));
  });

  it("never overwrites a record: a second run in the same second writes beside it", async () => {
    const root = repo();
    mkdirSync(join(root, "data", "probe", "market-data"), { recursive: true });
    writeFileSync(join(root, "data", "probe", "market-data", "20261215T030000Z.json"), "{}");
    const { code, out } = await cli(["market-data"], root);
    expect(code).toBe(0);
    expect(out).toMatch(/20261215T030000Z-2\.json/);
    expect(readFileSync(join(root, "data", "probe", "market-data", "20261215T030000Z.json"), "utf8")).toBe("{}");
  });
});
