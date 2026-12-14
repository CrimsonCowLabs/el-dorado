import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

function repo({ env = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "probe-"));
  if (env) {
    writeFileSync(
      join(root, ".env.tastytrade-probe"),
      [
        `TASTYTRADE_PRODUCTION_CLIENT_SECRET=${SECRETS.productionSecret}`,
        `TASTYTRADE_PRODUCTION_REFRESH_TOKEN=${SECRETS.productionRefresh}`,
        `TASTYTRADE_SANDBOX_CLIENT_SECRET=${SECRETS.sandboxSecret}`,
        `TASTYTRADE_SANDBOX_REFRESH_TOKEN=${SECRETS.sandboxRefresh}`,
      ].join("\n")
    );
  }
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

async function cli(args, root, fetch = echoingFetch()) {
  const out = [];
  const err = [];
  const code = await main(args, {
    root,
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

  it("says what to do when the env file is missing", async () => {
    const { code, err, fetch } = await cli(["market-data"], repo({ env: false }));
    expect(code).toBe(1);
    expect(err).toMatch(/\.env\.tastytrade-probe/);
    expect(fetch.calls).toEqual([]);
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
