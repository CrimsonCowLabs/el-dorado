import { afterEach, describe, expect, it } from "vitest";
import { BASE_URLS } from "../tastytradeApi.js";
import { accountsResponse, fakeFetch, json, order, placedOrderResponse, tokenResponse } from "../testing/fakeTastytrade.js";
import { runSandboxOrders } from "./sandboxOrders.js";

const CREDENTIALS = { clientSecret: "fake-sandbox-secret-123", refreshToken: "fake-sandbox-refresh-456" };
const NOW = new Date("2026-12-15T03:00:00Z");

function sandbox() {
  let nextId = 900;
  return fakeFetch({
    "POST /oauth/token": () => tokenResponse("fake-sandbox-access-789"),
    "GET /customers/me/accounts": () => accountsResponse([{ number: "5WT0001" }]),
    "GET /accounts/5WT0001/orders/live": () => json(200, { data: { items: [] } }),
    "GET /accounts/5WT0001/orders/500": () => json(200, { data: order({ id: 500, status: "Expired", "time-in-force": "Ext" }) }),
    "POST /accounts/5WT0001/orders/dry-run": ({ body }) => json(201, { data: placedOrderResponse({ order: { ...body, status: "Received" } }) }),
    "POST /accounts/5WT0001/orders": ({ body }) => json(201, { data: placedOrderResponse({ order: { ...body, id: nextId++, status: "Routed" } }) }),
    "PUT /accounts/5WT0001/orders/905": ({ body }) => json(200, { data: { ...body, id: 950, status: "Contingent" } }),
    "PUT /accounts/5WT0001/orders/906": ({ body }) => json(200, { data: { ...body, id: 951, status: "Contingent" } }),
    "GET /accounts/5WT0001/orders/950": () => json(200, { data: order({ id: 950, "time-in-force": "Day" }) }),
    "GET /accounts/5WT0001/orders/951": () => json(200, { data: order({ id: 951, "time-in-force": "Ext Overnight" }) }),
    "GET /option-chains/SPY/nested": () =>
      json(200, {
        data: {
          items: [
            {
              "root-symbol": "SPY",
              "option-chain-type": "Standard",
              expirations: [{ "expiration-date": "2026-12-18", strikes: [{ "strike-price": "600.0", call: "SPY   261218C00600000", put: "SPY   261218P00600000" }] }],
            },
          ],
        },
      }),
  });
}

const run = (fetch, over = {}) => runSandboxOrders({ fetch, credentials: CREDENTIALS, now: () => NOW, previousOrderIds: ["500"], ...over });

describe("sandbox-orders mode", () => {
  const original = BASE_URLS.sandbox;
  afterEach(() => {
    BASE_URLS.sandbox = original;
  });

  it("refuses to start against any base URL but the hard-coded sandbox host, sending nothing", async () => {
    const fetch = sandbox();
    BASE_URLS.sandbox = /** @type {any} */ ("https://api.tastyworks.com");
    await expect(run(fetch)).rejects.toThrow(/runs only against https:\/\/api.cert.tastyworks.com; refused to start/);
    expect(fetch.calls).toEqual([]);
  });

  it("reads a replacement back whether tastytrade answers it bare or wrapped in `order`", async () => {
    const fetch = sandbox();
    const wrapped = fakeFetch({
      "PUT /accounts/5WT0001/orders/905": ({ body }) => json(200, { data: { order: { ...body, id: 950, status: "Contingent" } } }),
    });
    const both = async (url, init) => (new URL(url).pathname === "/accounts/5WT0001/orders/905" && init.method === "PUT" ? wrapped(url, init) : fetch(url, init));
    const result = await run(both);
    expect(result.steps.replace[0].readBack.data["time-in-force"]).toBe("Day");
  });

  it("talks only to the sandbox, with Accept-Version 20261012 on every order call", async () => {
    const fetch = sandbox();
    await run(fetch);
    expect(fetch.calls.length).toBeGreaterThan(10);
    for (const call of fetch.calls) expect(call.url.startsWith("https://api.cert.tastyworks.com/")).toBe(true);
    for (const call of fetch.calls.filter((c) => c.url.includes("/orders"))) expect(call.headers["accept-version"]).toBe("20261012");
  });

  it("dry-runs and places a limit order for each extended time-in-force (step 1)", async () => {
    const fetch = sandbox();
    const result = await run(fetch);
    const tifs = ["Day", "Ext", "Ext Overnight", "GTC Ext", "GTC Ext Overnight"];
    const sent = (path) => fetch.calls.filter((c) => c.method === "POST" && new URL(c.url).pathname === path).map((c) => [c.body["time-in-force"], c.body["order-type"], c.body.legs[0].symbol]);
    expect(sent("/accounts/5WT0001/orders")).toEqual(expect.arrayContaining(tifs.map((tif) => [tif, "Limit", "SPY"])));
    expect(sent("/accounts/5WT0001/orders/dry-run")).toEqual(expect.arrayContaining(tifs.map((tif) => [tif, "Limit", "SPY"])));
    expect(result.steps.timeInForce.map((r) => r.timeInForce)).toEqual(tifs);
    expect(result.steps.timeInForce[0].place.data.order.status).toBe("Routed");
  });

  it("dry-runs market, stop and stop-limit with Ext and Ext Overnight, an option Leg with Ext, and a symbol outside the indexes (steps 2–4)", async () => {
    const fetch = sandbox();
    await run(fetch);
    const dryRuns = fetch.calls.filter((c) => new URL(c.url).pathname === "/accounts/5WT0001/orders/dry-run").map((c) => `${c.body["order-type"]} ${c.body["time-in-force"]} ${c.body.legs[0].symbol}`);
    expect(dryRuns).toEqual(
      expect.arrayContaining([
        "Market Ext SPY",
        "Stop Ext SPY",
        "Stop Limit Ext SPY",
        "Market Ext Overnight SPY",
        "Stop Ext Overnight SPY",
        "Stop Limit Ext Overnight SPY",
        "Limit Ext SPY   261218C00600000",
        "Limit Ext Overnight GME",
      ])
    );
  });

  it("places Ext Overnight on TK and replaces it with Day, and the reverse, reading each replacement back (step 5)", async () => {
    const fetch = sandbox();
    const result = await run(fetch);
    const puts = fetch.calls.filter((c) => c.method === "PUT").map((c) => [new URL(c.url).pathname, c.body["time-in-force"], c.body.legs[0].symbol]);
    expect(puts).toEqual([
      ["/accounts/5WT0001/orders/905", "Day", "TK"],
      ["/accounts/5WT0001/orders/906", "Ext Overnight", "TK"],
    ]);
    expect(result.steps.replace.map((r) => r.readBack.data["time-in-force"])).toEqual(["Day", "Ext Overnight"]);
  });

  it("re-reads the orders earlier runs placed, and lists the ones it placed for the next run", async () => {
    const result = await run(sandbox());
    expect(result.earlierOrders).toEqual([expect.objectContaining({ id: "500", data: expect.objectContaining({ status: "Expired" }) })]);
    expect(result.placedOrderIds).toEqual(["900", "901", "902", "903", "904", "905", "950", "906", "951"]);
  });
});
