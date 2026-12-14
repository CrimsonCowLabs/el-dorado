// @ts-check
// The paper-broker plugin's server entry (ADR-0011, eodgooch/OpenTerminal#196). Plain JavaScript (type-checked
// through JSDoc), like the example plugin, so the API server imports it with no build step.
//
// Registers one Broker, "Paper broker" (Plugin API 1.2.0): a login with two simulated sandbox
// accounts, a margin account and an IRA, with seeded positions and fills (see paperBroker.js).
// Link one in the Portfolio widget to make a Linked Portfolio. It ships switched off in the
// batteries-included image; switch it on from the Plugins page.
//
// It also registers a connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204), which always connects since
// there is nothing to reach, and a router whose POST /api/plugins/paper-broker/connection hands
// its JSON body, as it is, to reportConnectionStatus (Plugin API 2.2.0, #33). That lets the
// Plugins page's reported connection be tried with no broker credentials, for instance:
//   curl -X POST -H 'content-type: application/json' -H "x-api-key: $API_KEY" \
//     -d '{"ok":false,"message":"Simulated lost connection."}' \
//     http://localhost:4000/api/plugins/paper-broker/connection
// The body isn't checked here, so a malformed one shows the core ignoring it.
import express from "express";
import { createPaperBroker } from "./paperBroker.js";

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry} */
export default function registerPaperBroker(api) {
  api.registerBroker(createPaperBroker());
  api.registerConnectionCheck(async () => ({ ok: true, message: "The paper broker is simulated: there is nothing to reach." }));

  const router = express.Router();
  router.post("/connection", express.json(), (req, res) => {
    api.reportConnectionStatus(req.body);
    // Accepted, not applied: the core ignores a report while the plugin is off or when it is malformed.
    res.status(202).end();
  });
  api.registerRouter(router);
}
