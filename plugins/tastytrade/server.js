// @ts-check
// The tastytrade plugin's server entry (ADR-0011, #204). Plain JavaScript (type-checked through
// JSDoc), like the other first-party plugins, so the API server imports it with no build step,
// and with no npm dependencies: it uses Node's own fetch and WebSocket (Node 22).
//
// Registers:
//   - four secret Plugin Settings: the OAuth client secret and refresh token of the user's own
//     tastytrade OAuth app, for production and for the sandbox. They, and the 15-minute access
//     tokens minted from them, stay on the API server.
//   - a connection check (Plugin API 1.2.0, #204), shown in Settings › Plugins.
//   - a quote Market Data Source backed by tastytrade's DXLink stream, always from production,
//     because the sandbox has no usable market data. It subscribes only to symbols the core has
//     asked for, and drops them once nobody asks (see quotes.js).
//
// Price Bars and option chains (#205) and the Broker (#206, #207) come later.
import { checkConnection } from "./connectionCheck.js";
import { createDxLinkStream } from "./dxlink.js";
import { fetchQuoteToken } from "./quoteToken.js";
import { createQuoteSource } from "./quotes.js";
import { createTastytradeApi } from "./tastytradeApi.js";

/** @typedef {import("./tastytradeApi.js").TastytradeEnvironment} TastytradeEnvironment */

/** @type {Array<{ environment: TastytradeEnvironment; label: string; secretHelp: string }>} */
const ENVIRONMENTS = [
  {
    environment: "production",
    label: "Production",
    secretHelp: "Your tastytrade OAuth app's client secret. Quotes always come from production.",
  },
  {
    environment: "sandbox",
    label: "Sandbox",
    secretHelp: "The client secret of your OAuth app on the sandbox (api.cert.tastyworks.com), a separate app from production's.",
  },
];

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
 * @returns {import("@openterminal/plugin-api").ServerPluginEntry}
 */
export function createTastytradePlugin({ fetch, WebSocket, log = (line) => console.warn(line) }) {
  return (api) => {
    for (const { environment, label, secretHelp } of ENVIRONMENTS) {
      api.registerSetting({
        key: `${environment}_client_secret`,
        label: `${label} client secret`,
        description: secretHelp,
        type: "secret",
      });
      api.registerSetting({
        key: `${environment}_refresh_token`,
        label: `${label} refresh token`,
        description: "From Create Grant on that OAuth app (my.tastytrade.com › Manage › My Profile › API). It doesn't expire.",
        type: "secret",
      });
    }

    /** @param {TastytradeEnvironment} environment */
    const restApi = (environment) =>
      createTastytradeApi({
        environment,
        fetch,
        credentials: () => ({
          clientSecret: api.getSetting(`${environment}_client_secret`),
          refreshToken: api.getSetting(`${environment}_refresh_token`),
        }),
      });
    const production = restApi("production");
    const sandbox = restApi("sandbox");

    api.registerConnectionCheck(() => checkConnection({ production, sandbox }));

    const quotes = createQuoteSource({
      createStream: (onEvent) => createDxLinkStream({ quoteToken: () => fetchQuoteToken(production), WebSocket, onEvent, log }),
    });
    api.registerMarketDataSource({ quotes: (symbols) => quotes.quotes(symbols) });
  };
}

/** @type {import("@openterminal/plugin-api").ServerPluginEntry} */
export default function registerTastytrade(api) {
  const WebSocketClass = /** @type {any} */ (globalThis).WebSocket ?? NoWebSocket;
  return createTastytradePlugin({ fetch: (url, init) => globalThis.fetch(url, init), WebSocket: WebSocketClass })(api);
}
