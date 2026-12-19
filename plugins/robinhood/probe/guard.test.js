import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALLOWLIST, createFakeRobinhood, TOOLS } from "../testing/fakeRobinhood.js";
import { createGuard, isOrderTool, MCP_URL, ProbeGuardError, toolVerdict } from "./guard.js";
import { authorize, createTokenStore, refreshOnlyProvider } from "./oauth.js";

/** @type {string[]} */
const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A client signed in to the fake, whose fetch goes through a guard with `allowlist`. */
async function connected(allowlist) {
  const now = () => new Date("2026-12-15T15:00:00Z");
  const fake = createFakeRobinhood({ now });
  const dir = mkdtempSync(join(tmpdir(), "robinhood-guard-"));
  tempDirs.push(dir);
  const store = createTokenStore(join(dir, "oauth.json"), now);
  await authorize({ store, fetch: fake.fetch, port: 0, openBrowser: fake.browser, log: () => {} });
  const guard = createGuard(allowlist);
  const client = new Client({ name: "El Dorado", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: refreshOnlyProvider(store), fetch: guard.guardFetch(fake.fetch) }));
  return { fake, guard, client };
}

describe("the guard, between a real MCP client and the fake server", () => {
  it("refuses any tool call before tools/list has been read", async () => {
    const { fake, client } = await connected(ALLOWLIST);
    await expect(client.callTool({ name: "get_quotes", arguments: { symbols: ["SPY"] } })).rejects.toThrow(ProbeGuardError);
    expect(fake.log.toolCalls).toEqual([]);
    await client.close();
  });

  it.each([
    ["an unlisted tool", "get_news", /allowlist/],
    ["a listed tool not annotated read-only", "get_watchlist", /read-only/],
    ["an order tool, though listed", "place_order", /order/],
    ["an order tool annotated read-only, though listed", "cancel_order", /order/],
    ["a tool whose description says it submits an order, though listed", "review_ticket", /order/],
    ["a tool the server doesn't offer", "buy_stock", /order/],
    ["an unknown tool", "get_secret_sauce", /doesn't offer/],
  ])("refuses %s, sending nothing", async (_, name, reason) => {
    const { fake, client } = await connected([...ALLOWLIST, "get_watchlist", "place_order", "cancel_order", "review_ticket", "buy_stock", "get_secret_sauce"]);
    await client.listTools();
    await expect(client.callTool({ name, arguments: {} })).rejects.toThrow(reason);
    expect(fake.log.toolCalls).toEqual([]);
    await client.close();
  });

  it("lets an allowlisted, read-only tool through", async () => {
    const { fake, client } = await connected(ALLOWLIST);
    await client.listTools();
    await client.callTool({ name: "get_quotes", arguments: { symbols: ["SPY"] } });
    expect(fake.log.toolCalls.map((c) => c.name)).toEqual(["get_quotes"]);
    await client.close();
  });

  it("refuses JSON-RPC methods other than listing and calling tools", async () => {
    const { fake, client } = await connected(ALLOWLIST);
    await expect(client.listResources()).rejects.toThrow(ProbeGuardError);
    await expect(client.request({ method: "orders/place", params: {} }, /** @type {any} */ ({ parse: (x) => x }))).rejects.toThrow(ProbeGuardError);
    expect(fake.log.rpc).not.toContain("resources/list");
    await client.close();
  });
});

describe("the guard's fetch", () => {
  const ok = () => vi.fn(async () => new Response("{}", { status: 200 }));
  const rpc = (method, params = {}) => ({ method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });

  it.each(["http://agent.robinhood.com/mcp/trading", "https://evil.example.com/mcp/trading", "https://agent.robinhood.com.evil.test/x", "https://api.robinhood.com/orders/", "https://api.robinhood.com/accounts/"])(
    "refuses %s",
    async (url) => {
      const fetch = ok();
      await expect(createGuard(ALLOWLIST).guardFetch(fetch)(url, { method: "GET" })).rejects.toThrow(ProbeGuardError);
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it("refuses a batch holding one refused call, and a body it can't read", async () => {
    const fetch = ok();
    const guarded = createGuard(ALLOWLIST).guardFetch(fetch);
    const batch = JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "place_order" } },
    ]);
    await expect(guarded(MCP_URL, { method: "POST", body: batch })).rejects.toThrow(ProbeGuardError);
    await expect(guarded(MCP_URL, { method: "POST", body: new Blob(["{}"]) })).rejects.toThrow(ProbeGuardError);
    await expect(guarded(MCP_URL, { method: "POST", body: "not json" })).rejects.toThrow(ProbeGuardError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses JSON-RPC sent anywhere but the MCP server", async () => {
    const fetch = ok();
    await expect(createGuard(ALLOWLIST).guardFetch(fetch)("https://agent.robinhood.com/mcp/other", rpc("tools/call", { name: "get_quotes" }))).rejects.toThrow(ProbeGuardError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("has no way to be turned off: options a caller might pass are ignored", async () => {
    const fetch = ok();
    const guard = /** @type {any} */ (createGuard)(["place_order"], { enabled: false, allowOrders: true, unsafe: true });
    await expect(guard.guardFetch(fetch)(MCP_URL, rpc("tools/call", { name: "place_order" }))).rejects.toThrow(ProbeGuardError);
    expect(Object.keys(guard).sort()).toEqual(["allowlist", "guardFetch", "resetTools", "tools", "verdict"]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("reading the catalogue", () => {
  it("reads tools/list from an event stream the server keeps open, without waiting for it to end", async () => {
    const event = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 7, result: { tools: [{ name: "get_quotes", annotations: { readOnlyHint: true } }] } })}\n\n`;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(event)); // and never closes
      },
    });
    const fetch = vi.fn(async () => new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
    const guard = createGuard(["get_quotes"]);
    await guard.guardFetch(fetch)(MCP_URL, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) });
    expect(guard.verdict("get_quotes")).toEqual({ allowed: true });
  });
});

describe("order tools", () => {
  it.each(["trading_get_quote", "getTradingHours", "marketplace_listing", "get_quotes"])("%s isn't an order tool by its name", (name) => {
    expect(isOrderTool({ name })).toBe(false);
  });

  it.each(TOOLS.map((t) => [t.name, ["place_order", "cancel_order", "review_ticket"].includes(t.name)]))("%s is an order tool: %s", (name, expected) => {
    expect(isOrderTool(/** @type {any} */ (TOOLS.find((t) => t.name === name)))).toBe(expected);
  });

  it.each(["place_equity_order", "replace_order", "cancel_option_order", "get_orders", "submit_trade", "BuyStock", "sell", "execute", "withdraw_funds"])(
    "%s is refused whatever the allowlist and annotations say",
    (name) => {
      const tools = [{ name, annotations: { readOnlyHint: true } }];
      expect(toolVerdict(name, { tools, allowlist: new Set([name]) })).toMatchObject({ allowed: false });
    }
  );
});
