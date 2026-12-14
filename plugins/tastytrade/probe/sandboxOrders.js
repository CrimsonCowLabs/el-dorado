// @ts-check
// The check script's sandbox-orders mode (#35): steps 1–5 of #5 against tastytrade's sandbox,
// with `Accept-Version: 20261012`. Each run also re-reads the orders earlier runs placed, so a
// night of runs shows what each time-in-force does as the sessions change.
//
// It refuses to start unless the base URL is the sandbox host written in guard.js, and its
// fetch refuses any other host. There is no production order mode, and nothing here can make one.
import { BASE_URLS, createTastytradeApi } from "../tastytradeApi.js";
import { assertSandboxBaseUrl, guardSandboxFetch } from "./guard.js";
import { createSecretKeeper, recordingFetch } from "./secrets.js";

/** The order API version #5 asks for, sent on every sandbox call. */
const ACCEPT_VERSION = { "Accept-Version": "20261012" };
/** #5 step 1's time-in-force values. */
const STEP_1_TIFS = ["Day", "Ext", "Ext Overnight", "GTC Ext", "GTC Ext Overnight"];
/** #5 step 2's order types and time-in-force values. */
const STEP_2_TYPES = ["Market", "Stop", "Stop Limit"];
const STEP_2_TIFS = ["Ext", "Ext Overnight"];
const SYMBOL = "SPY";
/** A buy limit far under SPY's price, so a placed order rests rather than fills. */
const RESTING_LIMIT = "100.00";
/** A buy stop far over SPY's price, so it never triggers. */
const FAR_STOP = "1000.00";
/** #5 step 4: a stock in neither the S&P 500 nor the Nasdaq-100. */
const OUTSIDE_INDEXES = "GME";
/** The sandbox ticker whose orders rest forever (tastytrade's sandbox docs), for replacing. */
const RESTS_FOREVER = "TK";

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * One call's outcome for the run's JSON: its answer's `data`, or the error.
 * @param {() => Promise<any>} call
 * @returns {Promise<{ data: any } | { error: string }>}
 */
async function attempt(call) {
  try {
    return { data: await call() };
  } catch (err) {
    return { error: errorText(err) };
  }
}

/**
 * An order body: one leg, a whole-number quantity, the identifier the run gives it.
 * @param {{ type: string; tif: string; symbol: string; instrumentType?: string; price?: string; stopTrigger?: string; externalId: string }} o
 */
function orderBody({ type, tif, symbol, instrumentType = "Equity", price, stopTrigger, externalId }) {
  return {
    "time-in-force": tif,
    "order-type": type,
    ...(price !== undefined ? { price, "price-effect": "Debit" } : {}),
    ...(stopTrigger !== undefined ? { "stop-trigger": stopTrigger } : {}),
    "external-identifier": externalId,
    legs: [{ "instrument-type": instrumentType, symbol, quantity: 1, action: "Buy to Open" }],
  };
}

/** The first call symbol of a nested option chain's first expiration with strikes. @param {any} chain */
function firstCall(chain) {
  for (const root of chain?.items ?? []) {
    for (const expiration of root?.expirations ?? []) {
      const strikes = expiration?.strikes ?? [];
      const strike = strikes[Math.floor(strikes.length / 2)];
      if (typeof strike?.call === "string") return strike.call;
    }
  }
  return null;
}

/**
 * Runs sandbox-orders mode once. Throws only when it refuses to start; every call's failure
 * after that is recorded, and the run goes on.
 * @param {{
 *   fetch: import("../tastytradeApi.js").FetchLike;
 *   credentials: import("../tastytradeApi.js").TastytradeCredentials;
 *   secrets?: import("./secrets.js").SecretKeeper;
 *   now?: () => Date;
 *   previousOrderIds?: string[];
 *   baseUrl?: string;
 * }} options `previousOrderIds` are the orders earlier runs placed. `baseUrl` is the plugin's
 *   sandbox host; it is a parameter only so a test can show a wrong one is refused.
 */
export async function runSandboxOrders({ fetch, credentials, secrets = createSecretKeeper(credentials), now = () => new Date(), previousOrderIds = [], baseUrl = BASE_URLS.sandbox }) {
  assertSandboxBaseUrl(baseUrl);
  // The client builds its URLs from the plugin's sandbox host: that must be the sandbox too.
  assertSandboxBaseUrl(BASE_URLS.sandbox);

  /** @type {import("./secrets.js").Exchange[]} */
  const exchanges = [];
  const api = createTastytradeApi({
    environment: "sandbox",
    credentials: () => credentials,
    fetch: guardSandboxFetch(recordingFetch(fetch, exchanges, secrets)),
  });
  const runId = now().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
  let sequence = 0;
  const externalId = (/** @type {string} */ label) => `probe-${runId}-${++sequence}-${label}`.slice(0, 64);
  /** @type {string[]} */
  const placedOrderIds = [];
  /** @param {{ data: any } | { error: string }} outcome @param {(data: any) => unknown} idOf */
  const remember = (outcome, idOf) => {
    const id = "data" in outcome ? idOf(outcome.data) : undefined;
    if (id !== undefined && id !== null) placedOrderIds.push(String(id));
  };

  const finish = (/** @type {Record<string, unknown>} */ rest) =>
    secrets.value({ requests: exchanges.map(({ method, path }) => ({ method, path })), ...rest, placedOrderIds, http: exchanges });

  const accounts = await attempt(() => api.get("/customers/me/accounts", { headers: ACCEPT_VERSION }));
  const account = "data" in accounts ? accounts.data?.items?.find((/** @type {any} */ i) => !i?.account?.["is-closed"])?.account?.["account-number"] : undefined;
  if (typeof account !== "string") {
    return finish({ accounts, error: "No open sandbox account to run against." });
  }
  const orders = `/accounts/${encodeURIComponent(account)}/orders`;
  const get = (/** @type {string} */ path) => attempt(() => api.get(path, { headers: ACCEPT_VERSION }));
  const dryRun = (/** @type {object} */ body) => attempt(() => api.send("POST", `${orders}/dry-run`, { headers: ACCEPT_VERSION, body }));
  const place = (/** @type {object} */ body) => attempt(() => api.send("POST", orders, { headers: ACCEPT_VERSION, body }));

  // The orders earlier runs placed, as they stand now, and today's orders.
  const earlierOrders = [];
  for (const id of previousOrderIds) earlierOrders.push({ id, ...(await get(`${orders}/${encodeURIComponent(id)}`)) });
  const liveOrders = await get(`${orders}/live`);

  // Step 1: each time-in-force, dry-run and placed, a resting limit buy.
  const timeInForce = [];
  for (const tif of STEP_1_TIFS) {
    const body = orderBody({ type: "Limit", tif, symbol: SYMBOL, price: RESTING_LIMIT, externalId: externalId("step1") });
    const dry = await dryRun(body);
    const placed = await place(body);
    remember(placed, (data) => data?.order?.id);
    timeInForce.push({ timeInForce: tif, request: body, dryRun: dry, place: placed });
  }

  // Step 2: market, stop and stop-limit with Ext and Ext Overnight, dry-run only.
  const orderTypes = [];
  for (const tif of STEP_2_TIFS) {
    for (const type of STEP_2_TYPES) {
      const body = orderBody({
        type,
        tif,
        symbol: SYMBOL,
        price: type === "Stop Limit" ? FAR_STOP : undefined,
        stopTrigger: type === "Market" ? undefined : FAR_STOP,
        externalId: externalId("step2"),
      });
      orderTypes.push({ orderType: type, timeInForce: tif, request: body, dryRun: await dryRun(body) });
    }
  }

  // Step 3: one equity-option Leg with Ext, dry-run only.
  const chain = await get(`/option-chains/${SYMBOL}/nested`);
  const optionSymbol = "data" in chain ? firstCall(chain.data) : null;
  const option = optionSymbol
    ? await (async () => {
        const body = orderBody({ type: "Limit", tif: "Ext", symbol: optionSymbol, instrumentType: "Equity Option", price: "0.05", externalId: externalId("step3") });
        return { request: body, dryRun: await dryRun(body) };
      })()
    : { error: "error" in chain ? chain.error : "The sandbox's SPY option chain listed no call." };

  // Step 4: Ext Overnight on a symbol outside the S&P 500 and Nasdaq-100, dry-run only.
  const outsideBody = orderBody({ type: "Limit", tif: "Ext Overnight", symbol: OUTSIDE_INDEXES, price: "1.00", externalId: externalId("step4") });
  const outsideIndexes = { request: outsideBody, dryRun: await dryRun(outsideBody) };

  // Step 5: Ext Overnight on TK replaced by Day, and Day replaced by Ext Overnight.
  const replace = [];
  for (const [from, to] of [
    ["Ext Overnight", "Day"],
    ["Day", "Ext Overnight"],
  ]) {
    const body = orderBody({ type: "Limit", tif: from, symbol: RESTS_FOREVER, price: "1.00", externalId: externalId("step5") });
    const placed = await place(body);
    remember(placed, (data) => data?.order?.id);
    const original = "data" in placed ? placed.data?.order : undefined;
    if (original?.id === undefined) {
      replace.push({ from, to, place: placed, error: "The order wasn't placed, so there is nothing to replace." });
      continue;
    }
    const legs = (Array.isArray(original.legs) && original.legs.length > 0 ? original.legs : body.legs).map((/** @type {any} */ leg) => ({
      "instrument-type": leg["instrument-type"],
      symbol: leg.symbol,
      quantity: leg.quantity,
      action: leg.action,
    }));
    const replacementBody = { ...body, "time-in-force": to, "external-identifier": externalId("step5r"), legs };
    const replaced = await attempt(() => api.send("PUT", `${orders}/${encodeURIComponent(String(original.id))}`, { headers: ACCEPT_VERSION, body: replacementBody }));
    remember(replaced, (data) => data?.id);
    const replacementId = "data" in replaced ? replaced.data?.id : undefined;
    const readBack = replacementId === undefined ? { error: "The replace answered no order id." } : await get(`${orders}/${encodeURIComponent(String(replacementId))}`);
    replace.push({ from, to, place: placed, request: replacementBody, replace: replaced, readBack });
  }

  return finish({
    account,
    earlierOrders,
    liveOrders,
    steps: { timeInForce, orderTypes, option, outsideIndexes, replace },
  });
}
