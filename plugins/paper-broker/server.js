// @ts-check
// The paper-broker plugin's server entry (ADR-0011, eodgooch/OpenTerminal#196). Plain JavaScript (type-checked
// through JSDoc), like the example plugin, so the API server imports it with no build step.
//
// Registers one Broker, "Paper broker" (Plugin API 1.2.0): a login with two simulated sandbox
// accounts, a margin account and an IRA, with seeded positions and fills (see paperBroker.js).
// Link one in the Portfolio widget to make a Linked Portfolio. It ships switched off in the
// batteries-included image; switch it on from the Plugins page.
//
// Each User has their own simulated login (Plugin API 2.6.0, ADR-0021, #65): the core calls the
// Broker for one User at a time (`actingUserId`), and each User's accounts are made the first time
// they are asked for, with ids no other User's have. User 1, the first Admin, keeps the plain ids
// from before there were Users ("PAPER-MARGIN"), so Linked Portfolios made then stay linked; any
// other User's start with their id ("U2-PAPER-MARGIN"). On a core before 2.6.0 there is one login.
//
// It also registers a connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204), which always connects since
// there is nothing to reach, and a router whose POST /api/plugins/paper-broker/connection hands
// its JSON body, as it is, to reportConnectionStatus (Plugin API 2.2.0, #33). That lets the
// Plugins page's reported connection be tried with no broker credentials, for instance with a
// Full API Token (API_KEY alone reaches no Plugin route, #72):
//   curl -X POST -H 'content-type: application/json' -H "Authorization: Bearer $TOKEN" \
//     -d '{"ok":false,"message":"Simulated lost connection."}' \
//     http://localhost:4000/api/plugins/paper-broker/connection
// The body isn't checked here, so a malformed one shows the core ignoring it.
import express from "express";
import { createPaperBroker, PAPER_BROKER_LIMITS } from "./paperBroker.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").Broker} Broker */

/** The first Admin's id: their paper accounts keep the ids from before there were Users. */
const FIRST_ADMIN_ID = 1;

/**
 * The account-id prefix of a User's paper accounts: none for the first Admin and on a core
 * without Users, `U<id>-` for anyone else.
 * @param {number | undefined} userId
 */
export function accountPrefixOf(userId) {
  return userId === undefined || userId === FIRST_ADMIN_ID ? "" : `U${userId}-`;
}

/**
 * One Broker in front of each User's own paper broker, made on first use.
 * @param {() => number | undefined} actingUserId
 * @param {(userId: number | undefined) => Broker} create
 * @returns {Broker}
 */
export function perUserPaperBroker(actingUserId, create) {
  /** @type {Map<number | undefined, Broker>} */
  const byUser = new Map();
  const own = () => {
    const userId = actingUserId();
    let broker = byUser.get(userId);
    if (!broker) byUser.set(userId, (broker = create(userId)));
    return broker;
  };
  return {
    name: "Paper broker",
    limits: PAPER_BROKER_LIMITS,
    accounts: () => own().accounts(),
    balances: (accountId) => own().balances(accountId),
    positions: (accountId) => own().positions(accountId),
    fills: (accountId, request) => own().fills(accountId, request),
    orders: (accountId) => own().orders(accountId),
    previewOrder: (accountId, order) => own().previewOrder(accountId, order),
    placeOrder: (accountId, order) => own().placeOrder(accountId, order),
    replaceOrder: (accountId, orderId, order) => own().replaceOrder(accountId, orderId, order),
    cancelOrder: (accountId, orderId) => own().cancelOrder(accountId, orderId),
    subscribeFills: (accountId, onFill) => /** @type {NonNullable<Broker["subscribeFills"]>} */ (own().subscribeFills)(accountId, onFill),
  };
}

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry} */
export default function registerPaperBroker(api) {
  api.registerBroker(
    perUserPaperBroker(
      () => api.actingUserId?.(),
      (userId) => createPaperBroker({ accountPrefix: accountPrefixOf(userId) })
    )
  );
  api.registerConnectionCheck(async () => ({ ok: true, message: "The paper broker is simulated: there is nothing to reach." }));

  const router = express.Router();
  router.post("/connection", express.json(), (req, res) => {
    api.reportConnectionStatus(req.body);
    // Accepted, not applied: the core ignores a report while the plugin is off or when it is malformed.
    res.status(202).end();
  });
  api.registerRouter(router);
}
