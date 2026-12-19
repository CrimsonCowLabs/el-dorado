// @ts-check
// What the Market Data Source's tests share (#127, #128, #129): the first Admin signed in to the fake
// Robinhood, the calls every kind of data makes through, and timers to run them by.
import { vi } from "vitest";
import { createRobinhoodClient } from "../client.js";
import { createMarketDataCalls } from "../marketDataCalls.js";
import { authorizeUrl, discover, exchangeCode, pkce, register } from "../oauth.js";
import { answersFrom, book } from "./fakeAccounts.js";
import { createFakeRobinhood } from "./fakeRobinhood.js";

const REDIRECT = "http://localhost:3000/callback";
export const ADMIN = 1;

/**
 * @param {{ held?: Partial<import("./fakeAccounts.js").Book>; signedIn?: boolean } & Partial<Parameters<typeof createFakeRobinhood>[0]>} options
 */
export async function marketData({ held: holding, signedIn = true, ...options }) {
  const held = book(holding);
  const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held), ...options });
  /** @type {Map<number, string>} */
  const saved = new Map();
  const rowOf = (/** @type {import("../client.js").Who} */ who) => (who === "server" ? ADMIN : who);
  /** @type {import("../client.js").SignInStore} */
  const store = { read: (who) => saved.get(rowOf(who)), save: (who, value) => void (value === "" ? saved.delete(rowOf(who)) : saved.set(rowOf(who), value)) };
  const hooks = { onCall: async () => {} };
  /** @type {import("../http.js").Fetch} */
  const fetch = async (input, init) => {
    if (init?.body && String(init.body).includes('"tools/call"')) await hooks.onCall();
    return fake.fetch(input, init);
  };
  const client = createRobinhoodClient({ fetch, oauthServer: () => discover(fetch), store });
  const signIn = async () => {
    const server = await discover(fake.fetch);
    const clientId = await register(fake.fetch, server, REDIRECT);
    const { verifier, challenge } = pkce();
    const back = await fake.allow(authorizeUrl(server, { clientId, redirectUri: REDIRECT, state: "s", challenge }));
    const tokens = await exchangeCode(fake.fetch, server, { clientId, code: back.searchParams.get("code") ?? "", verifier, redirectUri: REDIRECT });
    client.signIn(ADMIN, clientId, tokens);
  };
  if (signedIn) await signIn();
  const calls = createMarketDataCalls({ robinhood: client.asFirstAdmin() });
  /** The arguments of each call of a tool. @param {string} tool */
  const askedFor = (tool) => fake.log.toolCalls.filter((c) => c.name === tool).map((c) => c.arguments);
  return { fake, held, client, calls, hooks, signIn, askedFor };
}

/** Runs timers until a promise settles, and answers it. @template T @param {Promise<T>} promise @returns {Promise<T>} */
export async function settled(promise) {
  let done = false;
  const ended = promise.finally(() => (done = true));
  ended.catch(() => {});
  for (let i = 0; i < 2000 && !done; i++) {
    await vi.advanceTimersByTimeAsync(10);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return ended;
}

/** @param {number} ms */
export const later = (ms) => vi.advanceTimersByTimeAsync(ms);
