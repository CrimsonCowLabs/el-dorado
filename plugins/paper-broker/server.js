// @ts-check
// The paper-broker plugin's server entry (ADR-0011, #196). Plain JavaScript (type-checked
// through JSDoc), like the example plugin, so the API server imports it with no build step.
//
// Registers one Broker, "Paper broker" (Plugin API 1.2.0): a login with two simulated sandbox
// accounts, a margin account and an IRA, with seeded positions and fills (see paperBroker.js).
// Link one in the Portfolio widget to make a Linked Portfolio. It ships switched off in the
// batteries-included image; switch it on from the Plugins page.
import { createPaperBroker } from "./paperBroker.js";

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").ServerPluginEntry} */
export default function registerPaperBroker(api) {
  api.registerBroker(createPaperBroker());
}
