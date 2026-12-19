// What the Robinhood Broker's order tests share (#130, #131): a User signed in to the fake Robinhood,
// and hooks around each call. The fetch here can reach nothing else.
import { vi } from "vitest";
import { createRobinhoodBroker } from "../broker.js";
import { createRobinhoodClient } from "../client.js";
import { MCP_URL, authorizeUrl, discover, exchangeCode, pkce, register } from "../oauth.js";
import { account, answersFrom, book } from "./fakeAccounts.js";
import { createOrderDesk } from "./fakeOrders.js";
import { createFakeRobinhood } from "./fakeRobinhood.js";

const REDIRECT = "http://localhost:3000/callback";
export const MARGIN = "5RH98765432";
export const MCP = "5RH12340987";

/**
 * The Broker over a fake Robinhood, with one User signed in, an MCP account and one that can only be viewed.
 * @param {Partial<import("./fakeOrders.js").DeskOptions>} [desk] @param {Partial<import("./fakeAccounts.js").Book>} [over] @param {Record<string, unknown>} [fakeOptions]
 */
export async function brokerSignedIn(desk = {}, over = {}, fakeOptions = {}) {
  const theDesk = createOrderDesk(desk);
  const held = book({
    accounts: [account({ account_number: MARGIN, is_default: true }), account({ account_number: MCP, type: "limited_margin", agentic_allowed: true })],
    desk: theDesk,
    ...over,
  });
  const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held), ...fakeOptions });
  let saved;
  const hooks = { before: async (_tool) => {}, answer: (_tool) => undefined, after: async (_tool) => {} };
  /** Every place that left, answered or not. */
  const sentRefIds = [];
  const fetch = async (input, init) => {
    const params = String(input) === MCP_URL ? JSON.parse(init.body).params : undefined;
    const tool = params?.name;
    if (/^place_/.test(tool)) sentRefIds.push(params.arguments.ref_id);
    await hooks.before(tool);
    const answer = hooks.answer(tool) ?? (await fake.fetch(input, init));
    await hooks.after(tool);
    return answer;
  };
  const client = createRobinhoodClient({ fetch, oauthServer: () => discover(fetch), store: { read: () => saved, save: (_who, value) => void (saved = value) } });
  const server = await discover(fake.fetch);
  const clientId = await register(fake.fetch, server, REDIRECT);
  const { verifier, challenge } = pkce();
  const back = await fake.allow(authorizeUrl(server, { clientId, redirectUri: REDIRECT, state: "s", challenge }));
  client.signIn(1, clientId, await exchangeCode(fake.fetch, server, { clientId, code: back.searchParams.get("code"), verifier, redirectUri: REDIRECT }));
  const log = vi.fn();
  const create = () => createRobinhoodBroker({ client, actingUserId: () => 1, log, sleep: async () => {} }).broker;
  const calls = (name) => fake.log.toolCalls.filter((c) => c.name === name).map((c) => c.arguments);
  return { held, desk: theDesk, fake, hooks, log, broker: create(), restarted: create, calls, sentRefIds };
}
