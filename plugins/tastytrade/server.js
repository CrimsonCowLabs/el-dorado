// @ts-check
// The tastytrade plugin's server entry (ADR-0011, eodgooch/OpenTerminal#204). Plain JavaScript (type-checked through
// JSDoc), like the other first-party plugins, so the API server imports it with no build step,
// and with no npm dependencies: it uses Node's own fetch and WebSocket (Node 22).
//
// Registers:
//   - four secret Plugin Settings: the OAuth client secret and refresh token of the user's own
//     tastytrade OAuth app, for production and for the sandbox. They, and the 15-minute access
//     tokens minted from them, stay on the API server. The chosen Order Environment's pair is
//     `required` (Plugin API 2.4.0, #40), so the Plugins page says the plugin needs setup until
//     it is saved. An older core ignores that and loads the plugin all the same. Each links
//     tastytrade's page on where it comes from as its `helpUrl` (Plugin API 2.4.0, #41), and
//     the package `homepage` is this plugin's section of the README, the pane's Docs link.
//   - a connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204), shown on the Plugins page. Between Checks,
//     the plugin reports its connection itself (Plugin API 2.2.0, #33; #34) whenever either
//     environment's token lock is taken or lifted, so the page never says "connected" while
//     orders, account data, quotes or Price Bars are locked out.
//   - five setup steps (Plugin API 2.4.0, #42), the Plugins page's guide to a sandbox setup,
//     from the sandbox user to Check. An older core has no registerSetupSteps; the plugin still
//     loads there, without the guide.
//   - a Market Data Source for quotes, Price Bars and option chains, backed by one DXLink
//     session from production, because the sandbox has no usable market data: quotes from
//     Quote/Trade/Summary events (quotes.js), Price Bars from Candle events (candles.js, eodgooch/OpenTerminal#205)
//     and option chains from the nested option-chain endpoint with Quote and Greeks events
//     (options.js, eodgooch/OpenTerminal#205). Each subscribes only to what the core has asked for, and drops it
//     once nobody asks.
//   - an Order Environment Plugin Setting (`sandbox` by default, or `production`) and a Broker
//     (eodgooch/OpenTerminal#206) for the accounts of that environment: balances, positions with marks, and fills
//     from tastytrade's transactions, kept live by its account streamer (broker.js), and orders
//     (#1): the dry-run Order Preview, place, replace and cancel (broker.js, orderData.js).
//
// It logs which hosts orders and quotes go to at start, and again when the Order Environment
// changes (#28).
import { createAccountStreamer } from "./accountStreamer.js";
import { createTastytradeBroker } from "./broker.js";
import { createPriceBarSource } from "./candles.js";
import { checkConnection } from "./connectionCheck.js";
import { createDxLinkStream, shareDxLinkStream } from "./dxlink.js";
import { createOptionChainSource } from "./options.js";
import { fetchQuoteToken } from "./quoteToken.js";
import { createQuoteSource } from "./quotes.js";
import { BASE_URLS, createTastytradeApi } from "./tastytradeApi.js";

/** @typedef {import("./tastytradeApi.js").TastytradeEnvironment} TastytradeEnvironment */

/**
 * Each environment's secret pair. `helpUrl` (Plugin API 2.4.0, #41) is tastytrade's own page on
 * where that environment's OAuth app and Create Grant come from: its OAuth2 guide for
 * production, its sandbox guide for the sandbox (docs/research/tastytrade-api.md cites both).
 * @type {Array<{ environment: TastytradeEnvironment; label: string; secretHelp: string; helpUrl: string }>}
 */
const ENVIRONMENTS = [
  {
    environment: "production",
    label: "Production",
    secretHelp: "Your tastytrade OAuth app's client secret. Quotes always come from production.",
    helpUrl: "https://developer.tastytrade.com/docs/authentication/oauth2",
  },
  {
    environment: "sandbox",
    label: "Sandbox",
    secretHelp: "The client secret of your OAuth app on the sandbox (api.cert.tastyworks.com), a separate app from production's.",
    helpUrl: "https://developer.tastytrade.com/docs/sandbox",
  },
];

/**
 * The Plugins page's setup guide (Plugin API 2.4.0, #42), for a sandbox setup: the first three
 * steps are tastytrade's and never tick; the fourth ticks once the Order Environment's pair is
 * saved (it names all four secrets, and only the chosen environment's are required right now),
 * the fifth while the connection is connected. The URL is tastytrade's sandbox guide, which
 * docs/research/tastytrade-api.md cites.
 * @type {import("@crimsoncowlabs/el-dorado-plugin-api").PluginSetupStep[]}
 */
export const SETUP_STEPS = [
  {
    text: "Create a sandbox user with tastytrade's sandbox account tool.",
    url: "https://developer.tastytrade.com/docs/sandbox",
  },
  { text: "Create an OAuth app with the read, trade and openid scopes, and keep its client secret: it's shown once." },
  { text: "Click Manage next to the app, then Create Grant, and copy the refresh token." },
  {
    text: "Paste the client secret and refresh token here, under your Order Environment, and save.",
    settings: ["sandbox_client_secret", "sandbox_refresh_token", "production_client_secret", "production_refresh_token"],
  },
  { text: "Press Check.", connected: true },
];

/**
 * How often the Order Environment Setting is read to log a change (#28). Each read is one
 * Settings lookup; the timer never calls tastytrade, so it can't trip the token lock (#20).
 */
const ORDER_ENVIRONMENT_POLL_MS = 5_000;

/**
 * The line naming the hosts orders and market data go to (#28), e.g. "[tastytrade] Orders and
 * account data: sandbox (https://api.cert.tastyworks.com). Quotes and Price Bars: production
 * (https://api.tastyworks.com)." It says whether each has credentials set, never what they are.
 *
 * @param {import("./tastytradeApi.js").TastytradeApi} orders The Order Environment's client.
 * @param {import("./tastytradeApi.js").TastytradeApi} quotes Production's client: market data always comes from there.
 */
function environmentsLine(orders, quotes) {
  /** @param {import("./tastytradeApi.js").TastytradeApi} api */
  const host = (api) => `${api.environment} (${BASE_URLS[api.environment]})${api.configured() ? "" : ", not set up"}`;
  return `[tastytrade] Orders and account data: ${host(orders)}. Quotes and Price Bars: ${host(quotes)}.`;
}

/**
 * The connection report for the environments' token locks (#34): failed, naming each locked
 * environment with the text its callers get, or ok once none is locked. Lock texts never hold a
 * secret or token (tastytradeApi.js cuts them out).
 *
 * @param {Array<{ label: string; api: import("./tastytradeApi.js").TastytradeApi }>} environments
 * @returns {import("@crimsoncowlabs/el-dorado-plugin-api").PluginConnectionCheckResult}
 */
export function lockReport(environments) {
  const locked = environments.flatMap(({ label, api }) => {
    const message = api.lockMessage();
    return message ? [`${label}: ${message}`] : [];
  });
  if (locked.length > 0) return { ok: false, message: locked.join(" ") };
  return { ok: true, message: "tastytrade answered again: no environment is locked any more." };
}

/** Stands in for a missing global WebSocket (Node before 22), failing each connect with a reason. */
class NoWebSocket {
  constructor() {
    throw new Error("tastytrade quotes need Node 22 or later, which has a built-in WebSocket.");
  }
}

/**
 * Builds the plugin's entry around the fetch and WebSocket it uses, so tests can pass fakes.
 *
 * @param {{
 *   fetch: import("./tastytradeApi.js").FetchLike;
 *   WebSocket: import("./dxlink.js").SocketClass;
 *   log?: (line: string) => void;
 * }} deps
 * @returns {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry}
 */
export function createTastytradePlugin({ fetch, WebSocket, log = (line) => console.warn(line) }) {
  return (api) => {
    api.registerSetting({
      key: "order_environment",
      label: "Order Environment",
      description:
        "Where account data and orders go: the sandbox (paper trading) or production (real money). It decides which accounts can be linked; a Linked Portfolio stays in the environment it was linked in.",
      type: "select",
      options: [
        { value: "sandbox", label: "Sandbox (paper trading)" },
        { value: "production", label: "Production (real money)" },
      ],
      default: "sandbox",
    });
    for (const { environment, label, secretHelp, helpUrl } of ENVIRONMENTS) {
      api.registerSetting({
        key: `${environment}_client_secret`,
        label: `${label} client secret`,
        description: secretHelp,
        type: "secret",
        required: { when: { setting: "order_environment", is: environment } },
        helpUrl,
      });
      api.registerSetting({
        key: `${environment}_refresh_token`,
        label: `${label} refresh token`,
        description: "From Create Grant on that OAuth app (my.tastytrade.com › Manage › My Profile › API). It doesn't expire.",
        type: "secret",
        required: { when: { setting: "order_environment", is: environment } },
        helpUrl,
      });
    }
    api.registerSetupSteps?.(SETUP_STEPS);

    // Reports the token locks to the Plugins page whenever one is taken or lifted (#34), except
    // while a Check runs: the Check's own answer says the same, and a report made meanwhile
    // would replace it. A core older than Plugin API 2.2.0 has no reportConnectionStatus: the
    // plugin still loads there, and its locks show only in Broker errors and the Check.
    let checksRunning = 0;
    /** Whether a change came while a Check ran, so went unreported. */
    let heldBack = false;
    const locks = () =>
      lockReport([
        { label: "Production", api: production },
        { label: "Sandbox", api: sandbox },
      ]);
    const reportLocks = () => {
      if (checksRunning > 0) {
        heldBack = true;
        return;
      }
      api.reportConnectionStatus?.(locks());
    };

    /** @param {TastytradeEnvironment} environment */
    const restApi = (environment) =>
      createTastytradeApi({
        environment,
        fetch,
        credentials: () => ({
          clientSecret: api.getSetting(`${environment}_client_secret`),
          refreshToken: api.getSetting(`${environment}_refresh_token`),
        }),
        onLockChange: reportLocks,
      });
    const production = restApi("production");
    const sandbox = restApi("sandbox");
    const apis = { production, sandbox };

    api.registerConnectionCheck(async () => {
      if (checksRunning++ === 0) heldBack = false;
      try {
        const answer = await checkConnection({ production, sandbox });
        // A lock taken meanwhile by another caller (an order refused `invalid_credentials` after
        // the Check's own calls passed) isn't in a "connected" answer: report it, which the core
        // keeps over that answer, being made while the Check ran.
        if (--checksRunning === 0 && heldBack && answer.ok) {
          const now = locks();
          if (!now.ok) api.reportConnectionStatus?.(now);
        }
        return answer;
      } catch (err) {
        checksRunning--;
        throw err;
      }
    });

    // Which hosts the plugin talks to, logged at start and again when the Order Environment
    // changes (#28), so the server log always says whether orders go to the sandbox or real money.
    // Settings have no change hook: each read of the Order Environment compares it with the one
    // last logged, and a timer reads it every few seconds so a change shows without a Broker call.
    /** @type {TastytradeEnvironment | undefined} */
    let lastLoggedEnvironment;
    /** @returns {TastytradeEnvironment} */
    const orderEnvironment = () => {
      const environment = api.getSetting("order_environment") === "production" ? "production" : "sandbox";
      if (environment !== lastLoggedEnvironment) {
        lastLoggedEnvironment = environment;
        log(environmentsLine(apis[environment], production));
      }
      return environment;
    };
    orderEnvironment();
    setInterval(orderEnvironment, ORDER_ENVIRONMENT_POLL_MS).unref?.();

    api.registerBroker(
      createTastytradeBroker({
        apis,
        streamers: {
          production: createAccountStreamer({ environment: "production", api: production, WebSocket, log }),
          sandbox: createAccountStreamer({ environment: "sandbox", api: sandbox, WebSocket, log }),
        },
        orderEnvironment,
        log,
      })
    );

    // One DXLink session for every data kind: tastytrade allows 5 per set of credentials.
    const feed = shareDxLinkStream((onEvent) =>
      createDxLinkStream({ quoteToken: () => fetchQuoteToken(production), WebSocket, onEvent, log })
    );
    const quotes = createQuoteSource({ createStream: (onEvent) => feed.consumer(onEvent) });
    const bars = createPriceBarSource({ createStream: (onEvent) => feed.consumer(onEvent) });
    const chains = createOptionChainSource({
      api: production,
      createStream: (onEvent) => feed.consumer(onEvent),
      underlyingPrice: async (symbol) => (await quotes.quotes([symbol]))[0]?.price ?? null,
    });
    api.registerMarketDataSource({
      quotes: (symbols) => quotes.quotes(symbols),
      priceBars: (request) => bars.priceBars(request),
      optionChains: (request) => chains.optionChains(request),
    });
  };
}

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry} */
export default function registerTastytrade(api) {
  const WebSocketClass = /** @type {any} */ (globalThis).WebSocket ?? NoWebSocket;
  return createTastytradePlugin({ fetch: (url, init) => globalThis.fetch(url, init), WebSocket: WebSocketClass })(api);
}
