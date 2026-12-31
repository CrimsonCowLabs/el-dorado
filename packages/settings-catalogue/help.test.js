import { describe, expect, it } from "vitest";
import { APP_LABELS, HELP_TOPICS, REFUSED_CHANGES, appHelp, helpTopic } from "./help.js";
import { FIXED_SETTINGS_ITEMS } from "./index.js";

// The App Help catalogue (#221): steps in the app's own labels, from the settings catalogue, with a link.

/** @param {Partial<import("./index.js").CataloguePlugin> & { id: string }} p */
const plugin = (p) => ({ name: `@crimsoncowlabs/el-dorado-plugin-${p.id}`, enabled: true, trades: false, settings: [], ...p });

const tastytrade = plugin({
  id: "tastytrade",
  trades: true,
  settings: [
    {
      key: "order_environment",
      label: "Order Environment",
      type: "select",
      perUser: true,
      options: [
        { value: "sandbox", label: "Sandbox (paper trading)" },
        { value: "production", label: "Production (real money)" },
      ],
    },
    ...["production", "sandbox"].flatMap((env) => [
      { key: `${env}_client_secret`, label: `${env[0].toUpperCase()}${env.slice(1)} client secret`, type: "secret", perUser: true },
      { key: `${env}_refresh_token`, label: `${env[0].toUpperCase()}${env.slice(1)} refresh token`, type: "secret", perUser: true },
    ]),
  ],
});
const paper = plugin({ id: "paper-broker", trades: true });
const PLUGINS = [tastytrade, paper];

/** @param {Omit<import("./help.js").AppHelpRequest, "plugins"> & { plugins?: import("./index.js").CataloguePlugin[] }} request */
const help = (request) => {
  const result = appHelp({ plugins: PLUGINS, ...request });
  if (!result.ok) throw new Error(result.error);
  return result.help;
};

/** Every reference a topic's steps, note and link make. @param {import("./help.js").HelpTopic} topic */
const refsOf = (topic) => [topic.link, ...topic.steps.flatMap((s) => s.parts), ...(topic.note ?? [])].filter((p) => typeof p !== "string");

describe("App Help", () => {
  it("names only items the catalogue has and labels the app renders", () => {
    const itemIds = new Set(FIXED_SETTINGS_ITEMS.map((i) => i.id));
    for (const topic of HELP_TOPICS) {
      for (const ref of refsOf(topic)) {
        if ("item" in ref) expect(itemIds, `${topic.id} names ${ref.item}`).toContain(ref.item);
        if ("label" in ref) expect(Object.keys(APP_LABELS), `${topic.id} names ${ref.label}`).toContain(ref.label);
      }
    }
  });

  it("answers every topic, for an Admin and not, its Broker's Plugin on and off, in steps with no reference left unfilled", () => {
    for (const topic of HELP_TOPICS) {
      for (const admin of [true, false]) {
        for (const enabled of [true, false]) {
          const plugins = [{ ...tastytrade, enabled }];
          const h = help({ topic: topic.id, admin, plugins });
          expect(h.steps.length > 0 || h.adminOnly !== undefined, topic.id).toBe(true);
          for (const step of h.steps) expect(step).not.toMatch(/undefined|\[object/);
        }
      }
    }
  });

  it("covers the flows the PRD names", () => {
    for (const id of [
      "link-account",
      "import-statement",
      "import-positions-csv",
      "broker-unavailable",
      "trading-switch-on",
      "order-environment-production",
      "trade-grant-give",
    ]) {
      expect(helpTopic(id), id).toBeDefined();
    }
  });

  it("has steps for each change ADR-0030 refuses the assistant", () => {
    expect(REFUSED_CHANGES.map((r) => r.change)).toEqual([
      "turning the Trading Switch on",
      "switching a Broker's Order Environment to production",
      "giving a Trade Grant",
      "anything about passkeys",
      "anything about passwords",
      "anything about sessions",
      "anything about API Tokens",
      "anything about Users",
      "anything about Admin roles",
    ]);
    for (const { topic } of REFUSED_CHANGES) expect(help({ topic, admin: true, plugins: [tastytrade] }).refused).toBe(true);
    // The safer direction is a topic too, and not refused.
    for (const topic of ["trading-switch-off", "order-environment-sandbox", "trade-grant-revoke"]) {
      expect(help({ topic, admin: true, plugins: [tastytrade] }).refused).toBeUndefined();
    }
  });

  it("gives the Trading Switch's steps in its own labels, with its link", () => {
    expect(help({ topic: "trading-switch-on", admin: false })).toEqual({
      id: "trading-switch-on",
      title: "Turn the Trading Switch on",
      steps: ["Open [Settings › Trading Switch](/settings/trading-switch).", "Pick **On: orders can be placed**.", "Press **Save**."],
      link: "/settings/trading-switch",
      refused: true,
    });
  });

  it("links an account with LINK ACCOUNT, setting up the Broker first", () => {
    const h = help({ topic: "link-account", broker: "tastytrade", admin: false });
    expect(h.link).toBe("/");
    expect(h.steps).toEqual([
      "If tastytrade isn't offered or lists no account, open [Settings › tastytrade](/settings/brokers/tastytrade), fill in its Settings and press **Save** (**Check** tests them).",
      "Open the [Workspace](/) and find a **Portfolio** widget; if there is none, press **PORTFOLIO** under **Add widget**.",
      "Press **LINK ACCOUNT**.",
      "Pick tastytrade and the account, check its **Type**, and press **LINK**.",
    ]);
    // With no Broker named, the steps say "the Broker".
    expect(help({ topic: "link-account", admin: false }).steps.at(-1)).toBe("Pick the Broker and the account, check its **Type**, and press **LINK**.");
  });

  it("names a Broker's Order Environment and its options as the Plugin declared them", () => {
    // tastytrade is the only installed Broker with one, so it needn't be named.
    const h = help({ topic: "order-environment-production", admin: false });
    expect(h.steps.slice(1, 3)).toEqual([
      "Set **Order Environment** to **Production (real money)**.",
      "Fill in **Production client secret** and **Production refresh token** if they aren't set.",
    ]);
    expect(h.link).toBe("/settings/brokers/tastytrade");
    // Only a Broker that has one.
    expect(appHelp({ topic: "order-environment-production", broker: "paper-broker", admin: true, plugins: PLUGINS })).toEqual({
      ok: false,
      error: "no such Broker for this topic; the Brokers are: tastytrade",
    });
  });

  it("asks which Broker when it matters, and knows one by its board name", () => {
    expect(appHelp({ topic: "broker-unavailable", admin: true, plugins: PLUGINS })).toEqual({
      ok: false,
      error: "name the Broker: one of tastytrade, paper-broker",
    });
    expect(help({ topic: "broker-unavailable", broker: "Paper-Broker", admin: true }).link).toBe("/settings/brokers/paper-broker");
  });

  it("for BROKER UNAVAILABLE, has an Admin switch a Plugin on, and tells anyone else an Admin has to", () => {
    const off = [{ ...tastytrade, enabled: false }];
    expect(help({ topic: "broker-unavailable", admin: true, plugins: off })).toMatchObject({
      steps: ["Its Plugin is switched off: open [Settings › tastytrade Plugin](/settings/plugins/tastytrade), tick **On** and press **Save**."],
      link: "/settings/plugins/tastytrade",
    });
    expect(help({ topic: "broker-unavailable", admin: false, plugins: off })).toMatchObject({
      steps: [],
      link: null,
      adminOnly: "tastytrade's Plugin is switched off, and only an Admin can switch it on: ask an Admin to.",
    });
    expect(help({ topic: "broker-unavailable", broker: "tastytrade", admin: false }).steps[0]).toBe(
      "Open [Settings › tastytrade](/settings/brokers/tastytrade) and press **Check** to see why the Broker can't be reached."
    );
  });

  it("tells a non-Admin that only an Admin changes Users, Admin roles or a Server item", () => {
    expect(help({ topic: "admin-role", admin: false })).toMatchObject({ steps: [], link: null, adminOnly: expect.stringContaining("Admin") });
    expect(help({ topic: "admin-role", admin: true }).steps).toEqual([
      "Open [Settings › Users](/settings/users), and press **Make Admin** or **Remove Admin** by the User.",
    ]);
    expect(help({ item: "finnhub", admin: false })).toEqual({
      id: "finnhub",
      title: "Change Finnhub key",
      steps: [],
      link: null,
      adminOnly: "Finnhub key is the server's: only an Admin can change it, so ask an Admin to.",
    });
    expect(help({ item: "Finnhub key", admin: true })).toMatchObject({
      steps: ["Open [Settings › Finnhub key](/settings/finnhub).", "Make the change there, and press **Save**."],
      link: "/settings/finnhub",
    });
  });

  it("gives steps for any settings item by its id, link or name", () => {
    for (const item of ["alert-delivery", "/settings/alert-delivery", "Alert delivery"]) {
      expect(help({ item, admin: false }).link).toBe("/settings/alert-delivery");
    }
    expect(help({ item: "passkeys", admin: false }).steps[1]).toBe("Make the change there.");
    // And names the flows for it, whose steps are its own.
    expect(help({ item: "trading-switch", admin: false }).topics).toEqual(["trading-switch-on", "trading-switch-off"]);
    expect(help({ item: "passkeys", admin: false }).topics).toEqual(["passkeys"]);
    expect(help({ item: "alert-delivery", admin: false }).topics).toBeUndefined();
    expect(appHelp({ item: "nope", admin: false, plugins: [] })).toMatchObject({ ok: false, error: expect.stringMatching(/^no such settings item; the items are: llm-provider,/) });
    expect(appHelp({ topic: "nope", admin: false, plugins: [] })).toMatchObject({ ok: false, error: expect.stringMatching(/^no such topic/) });
  });
});
