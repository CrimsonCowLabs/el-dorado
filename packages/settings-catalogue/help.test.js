import { describe, expect, it } from "vitest";
import { APP_LABELS, HELP_TOPICS, REFUSED_CHANGES, appHelp, helpTopic, refusedChange } from "./help.js";
import { FIXED_SETTINGS_ITEMS, settingsCatalogue } from "./index.js";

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
      // Required while the Order Environment is this one, as the real Plugin declares them.
      ...["client_secret", "refresh_token"].map((what) => ({
        key: `${env}_${what}`,
        label: `${env[0].toUpperCase()}${env.slice(1)} ${what.replace("_", " ")}`,
        type: "secret",
        perUser: true,
        required: { when: { setting: "order_environment", is: [env] } },
      })),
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

  it("links an account with Link account on Accounts or LINK ACCOUNT in the Portfolio widget, setting up the Broker first (#227)", () => {
    const h = help({ topic: "link-account", broker: "tastytrade", admin: false });
    expect(h.link).toBe("/accounts");
    expect(h.steps).toEqual([
      "If tastytrade isn't offered or lists no account, open [Settings › tastytrade](/settings/brokers/tastytrade), fill in its Settings and press **Save** (**Check** tests them).",
      "Open [Accounts](/accounts) and press **Link account**, or press **LINK ACCOUNT** in a **Portfolio** widget on the [Workspace](/).",
      "Pick tastytrade and the account.",
      "Under **Link into**, keep **a new Portfolio** and check its **Type**, or pick the Portfolio you kept by hand for the account, then press **LINK**.",
    ]);
    expect(h.note).toBe(
      "Linking makes a new Linked Portfolio for the account, or links it into the manual Portfolio picked, which keeps its name, **Type**, valuation history and Transactions, so its holdings aren't counted twice; confirm or reject its Pending Actions first. Its orders can then be proposed and placed in El Dorado. With no **Portfolio** widget on the [Workspace](/), **PORTFOLIO** under **Add widget** adds one."
    );
    // With no Broker named, the steps say "the Broker".
    expect(help({ topic: "link-account", admin: false }).steps.at(-2)).toBe("Pick the Broker and the account.");
  });

  it("sets up an LLM Provider, or a Fallback Provider, in the LLM Provider panels' labels (#224)", () => {
    const h = help({ topic: "llm-provider-setup", admin: false });
    expect(h.link).toBe("/settings/llm-provider");
    expect(h.steps).toEqual([
      "Open [Settings › LLM Provider](/settings/llm-provider).",
      "Pick the provider under **LLM Provider** and fill in its API key (its base URL for self-hosted Ollama), or for OpenAI Codex press **Sign in with ChatGPT**.",
      "Set **Model**, or leave it blank for the provider's default model.",
      "Press **Test connection**, then **Save**.",
    ]);
    const f = help({ topic: "llm-fallback-setup", admin: false });
    expect(f.link).toBe("/settings/llm-advanced");
    expect(f.steps.at(-1)).toBe("Open [Settings › LLM Provider advanced](/settings/llm-advanced), set **Fallback Provider** and press **Save**.");
    expect(help({ item: "llm-provider", admin: false }).topics).toEqual(["llm-provider-setup"]);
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

  it("names only the credentials a Broker declares for that Order Environment, and none when it declares none", () => {
    const orderEnvironment = tastytrade.settings[0];
    // Credentials of its own, required while the Order Environment is one or the other.
    const acme = plugin({
      id: "acme",
      trades: true,
      settings: [
        orderEnvironment,
        { key: "live_api_key", label: "Live API key", type: "secret", perUser: true, required: { when: { setting: "order_environment", is: ["production"] } } },
        { key: "live_account", label: "Live account", type: "text", perUser: true, required: { when: { setting: "order_environment", is: ["production"] } } },
        { key: "paper_api_key", label: "Paper API key", type: "secret", perUser: true, required: { when: { setting: "order_environment", is: ["sandbox"] } } },
        { key: "nickname", label: "Nickname", type: "text", perUser: true, required: true },
        // The server's, on its Plugin's item rather than the Broker's: not one the User fills in there.
        { key: "partner_key", label: "Partner key", type: "secret", perUser: false, required: { when: { setting: "order_environment", is: ["production"] } } },
      ],
    });
    // An Order Environment and nothing it requires.
    const bare = plugin({ id: "bare", trades: true, settings: [orderEnvironment] });
    const plugins = [tastytrade, acme, bare];
    const steps = (topic, broker) => help({ topic, broker, admin: false, plugins }).steps;

    expect(steps("order-environment-production", "acme").slice(1, 3)).toEqual([
      "Set **Order Environment** to **Production (real money)**.",
      "Fill in **Live API key** and **Live account** if they aren't set.",
    ]);
    expect(steps("order-environment-sandbox", "acme").slice(1, 3)).toEqual([
      "Set **Order Environment** to **Sandbox (paper trading)**.",
      "Fill in **Paper API key** if it isn't set.",
    ]);
    expect(steps("order-environment-production", "bare")).toEqual([
      "Open [Settings › bare](/settings/brokers/bare).",
      "Set **Order Environment** to **Production (real money)**.",
      "Press **Save**, then **Check**.",
      "Link a production account with **LINK ACCOUNT** in a **Portfolio** widget on the [Workspace](/).",
    ]);
    expect(steps("order-environment-sandbox", "bare")).toEqual([
      "Open [Settings › bare](/settings/brokers/bare).",
      "Set **Order Environment** to **Sandbox (paper trading)**.",
      "Press **Save**.",
    ]);
    // Every label in bold is the app's or one the Broker declared (a Setting or an option), for an
    // Admin or not, its Plugin on or off.
    for (const broker of [acme, bare]) {
      const own = new Set([
        ...Object.values(APP_LABELS),
        ...broker.settings.flatMap((s) => [s.label, ...(s.options ?? []).map((o) => o.label)]),
      ]);
      for (const topic of ["order-environment-production", "order-environment-sandbox"]) {
        for (const admin of [true, false]) {
          for (const enabled of [true, false]) {
            const h = help({ topic, broker: broker.id, admin, plugins: [{ ...broker, enabled }] });
            for (const step of h.steps) {
              expect(step).not.toMatch(/client secret|refresh token|Partner key|Nickname/i);
              for (const [, label] of step.matchAll(/\*\*([^*]+)\*\*/g)) expect(own, `${topic}: ${step}`).toContain(label);
            }
          }
        }
      }
    }
    // The assistant is refused production for either with these steps, and allowed the sandbox.
    for (const broker of [acme, bare]) {
      const item = settingsCatalogue({ admin: false, plugins: [broker] }).find((i) => i.id === `brokers/${broker.id}`);
      const setting = item?.settings.find((s) => s.kind === "plugin" && s.key === "order_environment");
      expect(refusedChange(item, setting, "production")).toEqual({ change: "switching a Broker's Order Environment to production", topics: ["order-environment-production"] });
      expect(refusedChange(item, setting, "sandbox")).toBeNull();
    }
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

// ADR-0030's refused list, checked by the server at propose and at confirm of a SET_SETTING (#222).
describe("refusedChange", () => {
  const items = settingsCatalogue({ admin: true, plugins: [tastytrade] });
  const item = (/** @type {string} */ id) => {
    const found = items.find((i) => i.id === id);
    if (!found) throw new Error(id);
    return found;
  };
  const setting = (/** @type {string} */ id, /** @type {string} */ name) => {
    const found = item(id).settings.find((s) => (s.kind === "core" ? s.name : s.kind === "plugin" ? s.key : s.kind) === name);
    if (!found) throw new Error(name);
    return found;
  };
  const refused = (/** @type {string} */ id, /** @type {string | undefined} */ name, /** @type {string | undefined} */ to) =>
    refusedChange(item(id), name === undefined ? undefined : setting(id, name), to);

  it("refuses turning the Trading Switch on, or clearing it to its default, which is on, and allows turning it off", () => {
    expect(refused("trading-switch", "TRADING_ENABLED", "true")).toEqual({ change: "turning the Trading Switch on", topics: ["trading-switch-on"] });
    expect(refused("trading-switch", "TRADING_ENABLED", "")).toMatchObject({ topics: ["trading-switch-on"] });
    expect(refused("trading-switch", "TRADING_ENABLED", "false")).toBeNull();
  });

  it("refuses switching an Order Environment to production, or to anything but the sandbox, and allows switching back to the sandbox", () => {
    const production = { change: "switching a Broker's Order Environment to production", topics: ["order-environment-production"] };
    expect(refused("brokers/tastytrade", "order_environment", "production")).toEqual(production);
    expect(refused("brokers/tastytrade", "order_environment", "")).toEqual(production);
    expect(refused("brokers/tastytrade", "order_environment", "sandbox")).toBeNull();
  });

  it("refuses giving a Trade Grant, and allows revoking one", () => {
    expect(refused("brokers/tastytrade", "trade-grant", "given")).toEqual({ change: "giving a Trade Grant", topics: ["trade-grant-give"] });
    expect(refused("brokers/tastytrade", "trade-grant", "not given")).toBeNull();
  });

  it("refuses anything about passkeys, passwords, sessions, API Tokens, Users or Admin roles", () => {
    expect(refused("passkeys", undefined, undefined)).toEqual({ change: "anything about passkeys", topics: ["passkeys"] });
    expect(refused("password", undefined, undefined)).toEqual({ change: "anything about passwords", topics: ["password"] });
    expect(refused("sessions", undefined, "")).toEqual({ change: "anything about sessions", topics: ["sessions"] });
    expect(refused("api-tokens", undefined, "x")).toEqual({ change: "anything about API Tokens", topics: ["api-tokens"] });
    expect(refused("users", undefined, undefined)).toEqual({ change: "anything about Users, and anything about Admin roles", topics: ["users", "admin-role"] });
  });

  it("refuses nothing else: a Setting with no refused direction may be changed either way", () => {
    expect(refused("llm-advanced", "OLLAMA_VISION_MODEL", "x")).toBeNull();
    expect(refused("llm-advanced", "OLLAMA_MODEL", "")).toBeNull();
  });

  it("covers every change ADR-0030 refuses, each from the catalogue, so none is only in the prompt", () => {
    const used = new Set(
      items.flatMap((i) => [...(i.refusedTopics ?? []), ...i.settings.flatMap((s) => ("refused" in s && s.refused ? [s.refused.topic] : []))])
    );
    expect([...used].sort()).toEqual(REFUSED_CHANGES.map((r) => r.topic).sort());
    // And each refused direction's allowed one is its safer topic's.
    expect(setting("trading-switch", "TRADING_ENABLED")).toMatchObject({ refused: { onlyTo: ["false"] } });
  });

  it("marks the Settings that say where a secret is sent, which the assistant treats as secret", () => {
    const sending = items.flatMap((i) => i.settings.flatMap((s) => (s.kind === "core" && s.sendsSecret ? [s.name] : [])));
    expect(sending).toEqual(["OLLAMA_BASE_URL", "ANTHROPIC_BASE_URL", "NTFY_TOPIC_URL", "TELEGRAM_CHAT_ID"]);
  });
});
