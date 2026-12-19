// @ts-check
// The Robinhood Plugin's server entry (ADR-0026, #120, #124). Plain JavaScript, type-checked
// through JSDoc, like the other first-party plugins, and with no npm dependency of its own: it
// speaks to Robinhood's Agentic Trading MCP server with Node's fetch (mcp.js, oauth.js).
//
// Registers:
//   - one per-user Plugin Setting, `sign_in`: the User's own Robinhood sign-in (the refresh token,
//     and the client id it was made with). The Plugin saves it itself (`managed`, Plugin API 2.8.0)
//     and it stays on the API server, as do the access tokens made from it.
//   - a router that runs the OAuth sign-in and sign-out (signIn.js), which the setup steps' buttons
//     press.
//   - the setup steps (Plugin API 2.4.0), with what the User must know before they sign in.
//   - a Broker (broker.js, #125): each User's accounts, balances, positions and fills (#126), and
//     stock and single-leg option orders in their MCP account (orders.js, #130, #131).
//   - a Market Data Source for quotes (quotes.js, #127), Price Bars (priceBars.js, #128) and option
//     chains (optionChains.js, #129), from the first Admin's sign-in and at one pace (marketDataCalls.js).
//   - a connection check, read-only (connectionCheck.js). Between Checks the Plugin reports a
//     sign-in Robinhood refuses, and a sign-out, the moment it happens (Plugin API 2.2.0).
//
// Calls are made as a User, with their own sign-in, or as the first Admin for what every User
// shares (client.js): `client.asUser(userId)` for the Broker, `client.asFirstAdmin()` for the
// Market Data Source.
import { createRobinhoodBroker } from "./broker.js";
import { createRobinhoodClient } from "./client.js";
import { checkConnection } from "./connectionCheck.js";
import { createMarketDataCalls } from "./marketDataCalls.js";
import { discover } from "./oauth.js";
import { createOptionChainSource } from "./optionChains.js";
import { createPriceBarSource } from "./priceBars.js";
import { createQuoteSource } from "./quotes.js";
import { createSignIn } from "./signIn.js";

/** The per-user Setting the sign-in is kept in. */
const SIGN_IN = "sign_in";

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").PluginSetupStep[]} */
export const SETUP_STEPS = [
  {
    text: "Know what you're agreeing to: you connect under your own Robinhood Customer Agreement, and you bear the risk of every trade El Dorado places for you.",
    url: "https://cdn.robinhood.com/assets/robinhood/legal/Robinhood-Customer-Agreement.pdf",
  },
  {
    text: "While you sign in, Robinhood asks you to open an MCP account, also called an agentic account: El Dorado can only trade from that account, and can only view your others.",
    url: "https://robinhood.com/us/en/support/articles/agentic-trading-overview/#ConnectyourAIagent",
  },
  {
    text: "Robinhood may ask you to approve an order in its app before it is placed: until you do, El Dorado shows it as waiting for your approval.",
  },
  {
    text: "If El Dorado runs on another machine, run ssh -L 3000:localhost:3000 you@that-machine on the computer you're using, and leave it running while you sign in.",
  },
  {
    text: "Open El Dorado at http://localhost:3000 (or its own port), the only address Robinhood's sign-in comes back to.",
  },
  {
    text: "Sign in to Robinhood and allow El Dorado, which Robinhood may call Robinhood Trading. The first Admin's sign-in also gives every User Robinhood's quotes, Price Bars and option chains.",
    settings: [SIGN_IN],
    action: { label: "Sign in with Robinhood", path: "/sign-in" },
  },
  { text: "Press Check.", connected: true },
  {
    text: "To disconnect, sign out here, which forgets your sign-in on this server; to end it at Robinhood too, disconnect the agent there.",
    action: { label: "Sign out", path: "/sign-out" },
  },
];

/**
 * Builds the Plugin's entry around the fetch it uses, so tests can pass a fake Robinhood's.
 * @param {{ fetch: import("./http.js").Fetch; log?: (line: string) => void }} deps
 * @returns {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry}
 */
export function createRobinhoodPlugin({ fetch, log = (line) => console.warn(line) }) {
  return (api) => {
    if (typeof api.setSetting !== "function") throw new Error("it needs Plugin API 2.8.0 or later, to keep each User's Robinhood sign-in");
    api.registerSetting({
      key: SIGN_IN,
      label: "Robinhood sign-in",
      description: "Your own, kept on the server by Sign in with Robinhood in the Setup steps.",
      type: "secret",
      perUser: true,
      managed: true,
    });
    api.registerSetupSteps(SETUP_STEPS);

    /** Robinhood's OAuth server, read once; a failed read is tried again next time. @type {Promise<import("./oauth.js").OAuthServer> | null} */
    let server = null;
    const oauthServer = () => {
      if (!server) {
        const reading = discover(fetch);
        server = reading;
        reading.catch(() => {
          if (server === reading) server = null;
        });
      }
      return server;
    };

    /** @param {import("./client.js").Who} who @returns {import("@crimsoncowlabs/el-dorado-plugin-api").PluginSettingReadOptions} */
    const whose = (who) => (who === "server" ? { server: true } : { userId: who });
    /** Refusals the board was told of. @type {WeakSet<Error>} */
    const reported = new WeakSet();
    const client = createRobinhoodClient({
      fetch,
      oauthServer,
      store: {
        read: (who) => api.getSetting(SIGN_IN, whose(who)),
        save: (who, value) => api.setSetting(SIGN_IN, value, whose(who)),
      },
      // Reported as theirs whose sign-in it is: the first Admin's, for the server's market data
      // (Plugin API 2.10.0). That is asked for all day, so it reports a refusal once.
      onRefused: (who, error) => {
        if (who === "server" && reported.has(error)) return;
        reported.add(error);
        api.reportConnectionStatus({ ok: false, message: error.message }, whose(who));
      },
      log,
    });

    const { broker, forget } = createRobinhoodBroker({ client, actingUserId: () => api.actingUserId(), log });
    api.registerBroker(broker);

    const calls = createMarketDataCalls({ robinhood: client.asFirstAdmin() });
    const { quotes } = createQuoteSource({ calls });
    const { priceBars } = createPriceBarSource({ calls });
    const { optionChains } = createOptionChainSource({ calls, quotes });
    api.registerMarketDataSource({ quotes, priceBars, priceBarSessions: "all", optionChains });

    /** @param {number | undefined} userId */
    const check = (userId) => checkConnection(userId === undefined ? client.asFirstAdmin() : client.asUser(userId));
    api.registerConnectionCheck(() => check(api.actingUserId()));

    const signIn = createSignIn({
      fetch,
      oauthServer,
      client,
      pluginId: api.pluginId,
      actingUserId: () => api.actingUserId(),
      onSignedIn: async (userId) => {
        forget(userId);
        const answer = await check(userId);
        // Not if they signed out while it was checked.
        if (client.asUser(userId).signedIn()) api.reportConnectionStatus(answer);
      },
      onSignedOut: (userId) => {
        forget(userId);
        api.reportConnectionStatus({ ok: false, message: "Signed out of Robinhood." });
      },
    });
    api.registerRouter(signIn.router);

    api.onUserRemoved((userId) => {
      signIn.forget(userId);
      client.forget(userId);
      forget(userId);
    });
  };
}

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry} */
export default function registerRobinhood(api) {
  return createRobinhoodPlugin({ fetch: (input, init) => globalThis.fetch(input, init) })(api);
}
