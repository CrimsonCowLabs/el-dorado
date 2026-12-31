// The App Help catalogue (#221, PRD #218): short numbered steps, in the app's own labels, for the
// settings items and the main flows ("how do I link tastytrade?", "where do I import a
// statement?", "why does my Portfolio say BROKER UNAVAILABLE?"), each with a link to the place.
// The AI assistant's get_app_help tool (server/src/llm/helpTools.ts) answers with them, and they
// are the steps it gives for every change it may not make (ADR-0030). Types are in help.d.ts.
//
// The steps are never typed freehand. Each is built from parts: plain words, and references that
// are filled in when the steps are asked for, so a renamed label can't leave them out of date:
// - a settings item, by its id, named and linked as the settings catalogue has it;
// - a button or other label of the app, from APP_LABELS, which the web components render
//   themselves (web/lib/appHelpLabels.test.ts fails if one stops doing so);
// - a Broker's own Plugin Setting or one of its options, by key, with the label the Plugin
//   declared (tastytrade's Order Environment);
// - the Broker's Plugin Settings of each User's own that are required while one of its Settings
//   has a value (its credentials for an Order Environment), as the Plugin declared them with
//   `required: { when }`;
// - one of the app's pages (the Workspace, Accounts), by its TopBar tab.
// A non-Admin never gets steps on a Server item: they are told an Admin has to make the change.

import { BROKER_PREFIX, ORDER_ENVIRONMENT, PLUGIN_PREFIX, fixedSettingsItem, settingsItemNamed, isBrokerPlugin, pluginBoardName, settingsCatalogue, settingsItemHref } from "./index.js";

/**
 * Labels the app shows, which the steps name. Each is rendered from here by the component that
 * shows it, so the steps and the app can't disagree.
 */
export const APP_LABELS = Object.freeze({
  // The TopBar's tabs (web/lib/appPages.ts).
  WORKSPACE: "Workspace",
  ACCOUNTS: "Accounts",
  SETTINGS: "Settings",
  // The Workspace's sidebar (web/components/Sidebar.tsx) and the Portfolio widget (builtinWidgets.ts).
  ADD_WIDGET: "Add widget",
  PORTFOLIO_WIDGET: "Portfolio",
  PORTFOLIO_MENU: "PORTFOLIO",
  // The Portfolio widget (PortfolioWidget.tsx, LinkAccountForm.tsx).
  LINK_ACCOUNT: "LINK ACCOUNT",
  LINK: "LINK",
  ACCOUNT_TYPE: "Type",
  LINK_INTO: "Link into",
  LINK_INTO_NEW: "a new Portfolio",
  BROKER_UNAVAILABLE: "BROKER UNAVAILABLE",
  // The Accounts page (StatementImport.tsx, AccountsList.tsx, LinkAccountPanel.tsx, PositionsImportPanel.tsx).
  // The Accounts page's own Link account, not the Portfolio widget's LINK ACCOUNT (#227).
  ACCOUNTS_LINK_ACCOUNT: "Link account",
  IMPORT_A_STATEMENT: "Import a statement",
  IMPORT: "IMPORT",
  IMPORT_POSITIONS_CSV: "Import positions CSV",
  POSITIONS_FILE: "Positions file",
  APPLY: "Apply",
  // The Settings board's panels.
  SAVE: "Save",
  CHECK: "Check",
  // The LLM Provider's panels (settingsForm.ts, DraftPanel.tsx, TestConnection.tsx, ChatGptSignInView.tsx).
  LLM_PROVIDER: "LLM Provider",
  LLM_MODEL: "Model",
  FALLBACK_PROVIDER: "Fallback Provider",
  TEST_CONNECTION: "Test connection",
  SIGN_IN_WITH_CHATGPT: "Sign in with ChatGPT",
  PLUGIN_ON: "On",
  TRADE_GRANT: "Trade Grant",
  TRADING_SWITCH_ON: "On: orders can be placed",
  TRADING_SWITCH_OFF: "Off: every order is blocked",
  ADD_A_PASSKEY: "Add a passkey",
  CHANGE_PASSWORD: "Change password",
  SIGN_OUT_OTHER_SESSIONS: "Sign out other sessions",
  MAKE_API_TOKEN: "Make API Token",
  REVOKE: "Revoke",
  MAKE_AN_INVITE_LINK: "Make an invite link",
  RESET_PASSWORD: "Reset password",
  DELETE_USER: "Delete",
  MAKE_ADMIN: "Make Admin",
  REMOVE_ADMIN: "Remove Admin",
});

/** The paths of the app's pages the steps link to, which the web app's pages are at (web/lib/appPages.ts). */
export const APP_PATHS = Object.freeze({ WORKSPACE: "/", ACCOUNTS: "/accounts" });

/** @typedef {import("./help.js").HelpPart} HelpPart */
/** @typedef {import("./help.js").HelpStep} HelpStep */
/** @typedef {import("./help.js").HelpTopic} HelpTopic */
/** @typedef {keyof typeof APP_LABELS} AppLabelId */

/** @param {AppLabelId} label @returns {HelpPart} */
const L = (label) => ({ label });
/** @param {string} item @returns {HelpPart} */
const I = (item) => ({ item });
const BROKER_ITEM = /** @type {HelpPart} */ ({ broker: "item" });
const BROKER_PLUGIN_ITEM = /** @type {HelpPart} */ ({ broker: "plugin" });
const BROKER_NAME = /** @type {HelpPart} */ ({ broker: "name" });
/** @param {"workspace" | "accounts"} page @returns {HelpPart} */
const P = (page) => ({ page });

/** The step that opens a settings item, and the one that saves it. */
/** @param {HelpPart} item @returns {HelpStep} */
const open = (item) => ({ parts: ["Open ", item, "."] });
const SAVE_STEP = /** @type {HelpStep} */ ({ parts: ["Press ", L("SAVE"), "."] });

/** The topics, in the order the tool lists them. */
/** @type {readonly HelpTopic[]} */
export const HELP_TOPICS = Object.freeze(
  /** @type {HelpTopic[]} */ ([
    {
      id: "link-account",
      title: "Link a Broker account",
      broker: "any",
      brokerOptional: true,
      link: P("accounts"),
      steps: [
        { when: "broker-settings", parts: ["If ", BROKER_NAME, " isn't offered or lists no account, open ", BROKER_ITEM, ", fill in its Settings and press ", L("SAVE"), " (", L("CHECK"), " tests them)."] },
        { parts: ["Open ", P("accounts"), " and press ", L("ACCOUNTS_LINK_ACCOUNT"), ", or press ", L("LINK_ACCOUNT"), " in a ", L("PORTFOLIO_WIDGET"), " widget on the ", P("workspace"), "."] },
        { parts: ["Pick ", BROKER_NAME, " and the account."] },
        { parts: ["Under ", L("LINK_INTO"), ", keep ", L("LINK_INTO_NEW"), " and check its ", L("ACCOUNT_TYPE"), ", or pick the Portfolio you kept by hand for the account, then press ", L("LINK"), "."] },
      ],
      note: [
        "Linking makes a new Linked Portfolio for the account, or links it into the manual Portfolio picked, which keeps its name, ",
        L("ACCOUNT_TYPE"),
        ", valuation history and Transactions, so its holdings aren't counted twice; confirm or reject its Pending Actions first. Its orders can then be proposed and placed in El Dorado. With no ",
        L("PORTFOLIO_WIDGET"),
        " widget on the ",
        P("workspace"),
        ", ",
        L("PORTFOLIO_MENU"),
        " under ",
        L("ADD_WIDGET"),
        " adds one.",
      ],
    },
    {
      id: "import-statement",
      title: "Import a statement into a manual Portfolio",
      link: P("accounts"),
      steps: [
        { parts: ["Open ", P("accounts"), "."] },
        { parts: ["Open ", L("IMPORT_A_STATEMENT"), ", above the AI chat."] },
        { parts: ["Pick the Portfolio it goes into, load the statement's screenshot or paste its text, and press ", L("IMPORT"), "."] },
        { parts: ["Confirm or reject each holding and the cash the assistant proposes, on the Portfolio's row."] },
      ],
      note: ["Nothing is written until each one is confirmed. A Linked Portfolio's holdings and cash come from its Broker, so a statement goes into a manual Portfolio."],
    },
    {
      id: "import-positions-csv",
      title: "Import a positions CSV",
      link: P("accounts"),
      steps: [
        { parts: ["Open ", P("accounts"), "."] },
        { parts: ["Press ", L("IMPORT_POSITIONS_CSV"), "."] },
        { parts: ["Choose the broker's positions file (Fidelity's Portfolio Positions CSV) under ", L("POSITIONS_FILE"), "."] },
        { parts: ["Check which Portfolio each account goes into, and press ", L("APPLY"), "."] },
      ],
      note: ["Each account in the file makes its manual Portfolio match it; an import can be undone from the same panel."],
    },
    {
      id: "broker-unavailable",
      title: "A Linked Portfolio says BROKER UNAVAILABLE",
      broker: "any",
      // Its own steps say what to do while the Plugin is off.
      pluginOffStep: true,
      link: BROKER_ITEM,
      steps: [
        {
          when: "plugin-off",
          admin: true,
          parts: ["Its Plugin is switched off: open ", BROKER_PLUGIN_ITEM, ", tick ", L("PLUGIN_ON"), " and press ", L("SAVE"), "."],
        },
        { when: "plugin-on", parts: ["Open ", BROKER_ITEM, " and press ", L("CHECK"), " to see why the Broker can't be reached."] },
        { when: "plugin-on", parts: ["Fix what the check says (often a credential that expired), and press ", L("SAVE"), "."] },
      ],
      note: [
        L("BROKER_UNAVAILABLE"),
        " means the Linked Portfolio is frozen at its last sync, because its Broker's Plugin is switched off or the Broker can't be reached. Nothing is lost: syncing resumes once it's back, and until then no orders can be placed there.",
      ],
    },
    {
      // The assistant switches its own LLM Provider only to one that already works (#224); these are
      // the steps when it doesn't yet.
      id: "llm-provider-setup",
      title: "Set up an LLM Provider and switch to it",
      link: I("llm-provider"),
      steps: [
        open(I("llm-provider")),
        { parts: ["Pick the provider under ", L("LLM_PROVIDER"), " and fill in its API key (its base URL for self-hosted Ollama), or for OpenAI Codex press ", L("SIGN_IN_WITH_CHATGPT"), "."] },
        { parts: ["Set ", L("LLM_MODEL"), ", or leave it blank for the provider's default model."] },
        { parts: ["Press ", L("TEST_CONNECTION"), ", then ", L("SAVE"), "."] },
      ],
      note: ["The assistant can switch to a provider only once its key works, so a switch never leaves you without one. It answers with the new one from your next message."],
    },
    {
      id: "llm-fallback-setup",
      title: "Set up a Fallback Provider",
      link: I("llm-advanced"),
      steps: [
        open(I("llm-provider")),
        { parts: ["Pick the provider to fall back to under ", L("LLM_PROVIDER"), ", fill in its API key, press ", L("TEST_CONNECTION"), ", then ", L("SAVE"), "."] },
        { parts: ["Pick your own provider again under ", L("LLM_PROVIDER"), " and press ", L("SAVE"), "."] },
        { parts: ["Open ", I("llm-advanced"), ", set ", L("FALLBACK_PROVIDER"), " and press ", L("SAVE"), "."] },
      ],
      note: ["The Fallback Provider answers when your own provider is rate-limited, with the key entered on the LLM Provider item."],
    },
    {
      id: "trading-switch-on",
      title: "Turn the Trading Switch on",
      refused: "turning the Trading Switch on",
      link: I("trading-switch"),
      steps: [open(I("trading-switch")), { parts: ["Pick ", L("TRADING_SWITCH_ON"), "."] }, SAVE_STEP],
    },
    {
      id: "trading-switch-off",
      title: "Turn the Trading Switch off",
      link: I("trading-switch"),
      steps: [open(I("trading-switch")), { parts: ["Pick ", L("TRADING_SWITCH_OFF"), "."] }, SAVE_STEP],
      note: ["Off blocks every order to every Broker; market data and accounts still load."],
    },
    {
      id: "order-environment-production",
      title: "Switch a Broker's Order Environment to production",
      refused: "switching a Broker's Order Environment to production",
      broker: "order-environment",
      link: BROKER_ITEM,
      steps: [
        open(BROKER_ITEM),
        { parts: ["Set ", { pluginSetting: ORDER_ENVIRONMENT }, " to ", { pluginOption: [ORDER_ENVIRONMENT, "production"] }, "."] },
        { parts: ["Fill in ", { requiredFor: [ORDER_ENVIRONMENT, "production"] }, "."] },
        { parts: ["Press ", L("SAVE"), ", then ", L("CHECK"), "."] },
        { parts: ["Link a production account with ", L("LINK_ACCOUNT"), " in a ", L("PORTFOLIO_WIDGET"), " widget on the ", P("workspace"), "."] },
      ],
      note: ["A Linked Portfolio stays in the environment it was linked in, so a sandbox one keeps going to the sandbox."],
    },
    {
      id: "order-environment-sandbox",
      title: "Switch a Broker's Order Environment back to the sandbox",
      broker: "order-environment",
      link: BROKER_ITEM,
      steps: [
        open(BROKER_ITEM),
        { parts: ["Set ", { pluginSetting: ORDER_ENVIRONMENT }, " to ", { pluginOption: [ORDER_ENVIRONMENT, "sandbox"] }, "."] },
        { parts: ["Fill in ", { requiredFor: [ORDER_ENVIRONMENT, "sandbox"] }, "."] },
        SAVE_STEP,
      ],
      note: ["A Linked Portfolio stays in the environment it was linked in."],
    },
    {
      id: "trade-grant-give",
      title: "Give a Plugin a Trade Grant",
      refused: "giving a Trade Grant",
      broker: "trades",
      link: BROKER_ITEM,
      steps: [open(BROKER_ITEM), { parts: ["Tick ", L("TRADE_GRANT"), " and confirm it. It applies at once."] }],
      note: ["With it the Plugin can place, replace and cancel orders in your Linked Portfolios, through the same checks as your own; the Trading Switch still stops every order."],
    },
    {
      id: "trade-grant-revoke",
      title: "Revoke a Plugin's Trade Grant",
      broker: "trades",
      link: BROKER_ITEM,
      steps: [open(BROKER_ITEM), { parts: ["Untick ", L("TRADE_GRANT"), ". It applies at once."] }],
    },
    {
      id: "passkeys",
      title: "Add, rename or remove a passkey",
      refused: "anything about passkeys",
      link: I("passkeys"),
      steps: [open(I("passkeys")), { parts: ["Press ", L("ADD_A_PASSKEY"), ", or rename or remove one in the list."] }],
    },
    {
      id: "password",
      title: "Change your password",
      refused: "anything about passwords",
      link: I("password"),
      steps: [open(I("password")), { parts: ["Enter your current and new password, and press ", L("CHANGE_PASSWORD"), "."] }],
    },
    {
      id: "sessions",
      title: "Sign out your other sessions",
      refused: "anything about sessions",
      link: I("sessions"),
      steps: [open(I("sessions")), { parts: ["Press ", L("SIGN_OUT_OTHER_SESSIONS"), "."] }],
    },
    {
      id: "api-tokens",
      title: "Make or revoke an API Token",
      refused: "anything about API Tokens",
      link: I("api-tokens"),
      steps: [open(I("api-tokens")), { parts: ["Press ", L("MAKE_API_TOKEN"), " to make one, or ", L("REVOKE"), " by one and confirm it."] }],
    },
    {
      id: "users",
      title: "Invite, reset or delete a User",
      refused: "anything about Users",
      link: I("users"),
      steps: [
        { admin: true, parts: ["Open ", I("users"), "."] },
        { admin: true, parts: ["Press ", L("MAKE_AN_INVITE_LINK"), " to invite one (while Sign-up is by invite), or ", L("RESET_PASSWORD"), " or ", L("DELETE_USER"), " by the User."] },
      ],
    },
    {
      id: "admin-role",
      title: "Make a User an Admin, or remove their Admin role",
      refused: "anything about Admin roles",
      link: I("users"),
      steps: [{ admin: true, parts: ["Open ", I("users"), ", and press ", L("MAKE_ADMIN"), " or ", L("REMOVE_ADMIN"), " by the User."] }],
    },
  ]).map((t) => Object.freeze(t))
);

/** The topics' ids, in order. */
export const HELP_TOPIC_IDS = Object.freeze(HELP_TOPICS.map((t) => t.id));

/** The topic with this id, if there is one. */
/** @param {string} id */
export function helpTopic(id) {
  return HELP_TOPICS.find((t) => t.id === id);
}

/**
 * Each change ADR-0030 refuses, with the topic whose steps the User follows to make it
 * themselves; the assistant gives these steps instead of proposing the change (#222).
 */
export const REFUSED_CHANGES = Object.freeze(
  HELP_TOPICS.flatMap((t) => (t.refused ? [Object.freeze({ change: t.refused, topic: t.id })] : []))
);

/**
 * Whether ADR-0030 refuses the AI assistant a change (#222): to `setting`, one of `item`'s, making
 * it `to`, or to the item itself when no Setting is named. Refused are an item that is about
 * signing in (its `refusedTopics`), whatever the change, and a Setting with a `refused` direction
 * set to anything but one of its `onlyTo` values. The answer names the change in the assistant's
 * words and the topics whose steps the User follows to make it themselves; null when it isn't
 * refused. Pure, so the server checks it when a SET_SETTING is proposed and again when it is
 * confirmed, whatever value it was edited to.
 * @param {import("./index.js").SettingsCatalogueItem} item
 * @param {import("./index.js").CatalogueSetting | undefined} setting
 * @param {string | undefined} to
 * @returns {import("./help.js").RefusedChange | null}
 */
export function refusedChange(item, setting, to) {
  const topics = item.refusedTopics
    ? [...item.refusedTopics]
    : setting?.refused && (to === undefined || !setting.refused.onlyTo.includes(to))
      ? [setting.refused.topic]
      : [];
  if (topics.length === 0) return null;
  const change = topics.map((id) => {
    const topic = helpTopic(id);
    if (!topic?.refused) throw new Error(`the settings catalogue refuses a change by a topic that isn't a refused one: ${id}`);
    return topic.refused;
  });
  return { change: change.join(", and "), topics };
}

const ADMIN_NOTE = "Only an Admin can make this change: ask an Admin to do it.";

/** @param {import("./index.js").CataloguePlugin} plugin */
const brokerItemId = (plugin) => `${BROKER_PREFIX}${plugin.id}`;
/** @param {import("./index.js").CataloguePlugin} plugin */
const pluginItemId = (plugin) => `${PLUGIN_PREFIX}${plugin.id}`;

/** Which Plugins a topic's Broker can be. @param {HelpTopic} topic @param {readonly import("./index.js").CataloguePlugin[]} plugins */
function brokersFor(topic, plugins) {
  switch (topic.broker) {
    case "any":
      return plugins.filter((p) => p.trades || isBrokerPlugin(p));
    case "trades":
      return plugins.filter((p) => p.trades);
    case "order-environment":
      return plugins.filter((p) => p.settings.some((s) => s.key === ORDER_ENVIRONMENT));
    default:
      return [];
  }
}

/**
 * The steps and the link for a topic or a settings item, as a User sees them.
 * @param {import("./help.js").AppHelpRequest} request
 * @returns {import("./help.js").AppHelpResult}
 */
export function appHelp({ topic: topicId, item, broker, admin, plugins }) {
  // Every item, a Server one included, so a non-Admin asking about one is told an Admin makes it.
  const allItems = settingsCatalogue({ admin: true, plugins });
  if (item !== undefined && item.trim() !== "") return itemHelp(item.trim().toLowerCase(), allItems, admin === true);
  const topic = topicId === undefined ? undefined : helpTopic(topicId);
  if (!topic) return { ok: false, error: `no such topic; the topics are: ${HELP_TOPIC_IDS.join(", ")}` };

  /** @type {import("./index.js").CataloguePlugin | undefined} */
  let plugin;
  if (topic.broker) {
    const candidates = brokersFor(topic, plugins);
    const wanted = broker?.trim().toLowerCase();
    const named = wanted ? candidates.filter((p) => p.id.toLowerCase() === wanted || pluginBoardName(p.name).toLowerCase() === wanted) : candidates;
    if (candidates.length === 0) return { ok: false, error: `no installed Broker Plugin fits "${topic.title}"` };
    if (named.length !== 1 && !(topic.brokerOptional && !wanted)) {
      const ids = candidates.map((p) => p.id).join(", ");
      return { ok: false, error: wanted ? `no such Broker for this topic; the Brokers are: ${ids}` : `name the Broker: one of ${ids}` };
    }
    if (named.length === 1) plugin = named[0];
  }
  const isAdmin = admin === true;
  const ctx = { plugin, allItems, admin: isAdmin };
  const pluginOn = plugin?.enabled ?? true;

  /** @type {string[]} */
  const steps = [];
  let adminOnly = false;
  for (const step of topic.steps) {
    if (step.when === "plugin-off" && pluginOn) continue;
    if (step.when === "plugin-on" && !pluginOn) continue;
    if (step.when === "broker-settings" && !(plugin && pluginOn && plugin.settings.some((s) => s.perUser))) continue;
    // A Broker that declares nothing required for that value has nothing to fill in.
    if (step.parts.some((p) => typeof p !== "string" && "requiredFor" in p && requiredFor(ctx, p.requiredFor).length === 0)) continue;
    if (step.admin && !isAdmin) {
      adminOnly = true;
      continue;
    }
    steps.push(render(step.parts, ctx));
  }
  // A Broker item exists only while its Plugin is on: until then, it is switched on first.
  if (plugin && !pluginOn && !topic.pluginOffStep) {
    if (isAdmin) steps.unshift(render(["Switch its Plugin on: open ", BROKER_PLUGIN_ITEM, ", tick ", L("PLUGIN_ON"), " and press ", L("SAVE"), "."], ctx));
    else adminOnly = true;
  }
  const blocked = adminOnly && (steps.length === 0 || !pluginOn);
  /** @type {import("./help.js").AppHelp} */
  const help = {
    id: topic.id,
    title: topic.title,
    steps: blocked ? [] : steps,
    // While its Plugin is off there is no Broker item yet: the link is to the Plugin, an Admin's.
    link: blocked ? null : plugin && !pluginOn && "broker" in topic.link ? linkOf(BROKER_PLUGIN_ITEM, ctx) : linkOf(topic.link, ctx),
  };
  if (topic.refused) help.refused = true;
  if (blocked) help.adminOnly = plugin && !pluginOn
    ? render([BROKER_NAME, "'s Plugin is switched off, and only an Admin can switch it on: ask an Admin to."], ctx)
    : ADMIN_NOTE;
  if (topic.note) help.note = render(topic.note, ctx);
  return { ok: true, help };
}

/** A settings item named in bold, not linked, for a User who can't open it. @param {{ name: string }} item */
const itemNamed = (item) => `**${APP_LABELS.SETTINGS} › ${item.name}**`;

/** Steps for one settings item, by its id, link or name, or a Plugin's id alone. */
/** @param {string} wanted @param {import("./index.js").SettingsCatalogueItem[]} allItems @param {boolean} admin @returns {import("./help.js").AppHelpResult} */
function itemHelp(wanted, allItems, admin) {
  const found = allItems.find((i) => settingsItemNamed(i, wanted));
  const visible = allItems.filter((i) => admin || i.group === "personal");
  if (!found) return { ok: false, error: `no such settings item; the items are: ${visible.map((i) => i.id).join(", ")}` };
  /** @type {import("./help.js").AppHelp} */
  const help = { id: found.id, title: `Change ${found.name}`, steps: [], link: null };
  if (found.group === "server" && !admin) {
    help.adminOnly = `${found.name} is the server's: only an Admin can change it, so ask an Admin to.`;
    return { ok: true, help };
  }
  help.link = found.href;
  // A flow for this item has its own steps: the Trading Switch's, a passkey's, a Broker's Trade Grant.
  const topics = HELP_TOPICS.filter((t) => ("item" in t.link && t.link.item === found.id) || (found.id.startsWith(BROKER_PREFIX) && t.broker && "broker" in t.link)).map((t) => t.id);
  if (topics.length > 0) help.topics = topics;
  help.steps = [
    `Open ${itemLink(found)}.`,
    found.settings.length > 0 ? `Make the change there, and press **${APP_LABELS.SAVE}**.` : "Make the change there.",
  ];
  return { ok: true, help };
}

/** @param {{ name: string, href: string }} item */
const itemLink = (item) => `[${APP_LABELS.SETTINGS} › ${item.name}](${item.href})`;

/** @typedef {{ plugin: import("./index.js").CataloguePlugin | undefined, allItems: import("./index.js").SettingsCatalogueItem[], admin: boolean }} Ctx */

/** @param {Ctx} ctx @param {string} id */
function itemOf(ctx, id) {
  const item = ctx.allItems.find((i) => i.id === id) ?? fixedSettingsItem(id);
  if (!item) throw new Error(`App Help names a settings item the app doesn't have: ${id}`);
  return item;
}

/** @param {Ctx} ctx @param {"item" | "plugin" | "name"} which */
function brokerRef(ctx, which) {
  const plugin = ctx.plugin;
  if (which === "name") return plugin ? pluginBoardName(plugin.name) : "the Broker";
  if (!plugin) throw new Error("App Help names a Broker's item in a topic that has none");
  const id = which === "item" ? brokerItemId(plugin) : pluginItemId(plugin);
  // A Broker's item while its Plugin is off isn't on the board: it is named as it will be.
  return ctx.allItems.find((i) => i.id === id) ?? { id, name: pluginBoardName(plugin.name), href: settingsItemHref(id) };
}

/** @param {HelpPart} ref @param {Ctx} ctx @returns {string | null} */
function linkOf(ref, ctx) {
  if (typeof ref === "string") return null;
  if ("page" in ref) return PAGES[ref.page].href;
  if ("item" in ref) return itemOf(ctx, ref.item).href;
  if ("broker" in ref && ref.broker !== "name") {
    const item = brokerRef(ctx, ref.broker);
    return typeof item === "string" ? null : item.href;
  }
  return null;
}

const PAGES = Object.freeze({
  workspace: Object.freeze({ label: APP_LABELS.WORKSPACE, href: APP_PATHS.WORKSPACE }),
  accounts: Object.freeze({ label: APP_LABELS.ACCOUNTS, href: APP_PATHS.ACCOUNTS }),
});

/** One step's words, its references filled in. @param {readonly HelpPart[]} parts @param {Ctx} ctx */
function render(parts, ctx) {
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      if ("label" in part) {
        const label = APP_LABELS[part.label];
        if (label === undefined) throw new Error(`App Help names a label the app doesn't have: ${part.label}`);
        return `**${label}**`;
      }
      if ("page" in part) return `[${PAGES[part.page].label}](${PAGES[part.page].href})`;
      if ("item" in part) {
        const item = itemOf(ctx, part.item);
        return item.group === "server" && !ctx.admin ? itemNamed(item) : itemLink(item);
      }
      if ("broker" in part) {
        const ref = brokerRef(ctx, part.broker);
        if (typeof ref === "string") return ref;
        return ref.id.startsWith(PLUGIN_PREFIX) && !ctx.admin ? itemNamed(ref) : itemLink(ref);
      }
      if ("pluginSetting" in part) return `**${pluginSettingOf(ctx, part.pluginSetting).label}**`;
      if ("requiredFor" in part) {
        const labels = requiredFor(ctx, part.requiredFor).map((s) => `**${s.label}**`);
        const list = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0];
        return `${list} ${labels.length > 1 ? "if they aren't set" : "if it isn't set"}`;
      }
      const [key, value] = part.pluginOption;
      const option = pluginSettingOf(ctx, key).options?.find((o) => o.value === value);
      if (!option) throw new Error(`App Help names an option ${key}=${value} its Plugin doesn't have`);
      return `**${option.label}**`;
    })
    .join("");
}

/** @param {Ctx} ctx @param {string} key */
function pluginSettingOf(ctx, key) {
  const setting = ctx.plugin?.settings.find((s) => s.key === key);
  if (!setting) throw new Error(`App Help names a Plugin Setting its Plugin doesn't have: ${key}`);
  return setting;
}

/**
 * The Broker's Plugin Settings required while its Setting `key` is `value`, in the order it
 * declared them: those whose `required.when` names that Setting and value (tastytrade's two
 * credentials for each Order Environment). Read from the Plugin's own declarations rather than
 * by key, so a Broker with other credentials gets its own, and one that declares none gets none.
 * Only each User's own (`perUser`) ones: the step is on the Broker's personal item, which shows
 * no server Setting.
 * @param {Ctx} ctx @param {readonly [key: string, value: string]} requirement
 */
function requiredFor(ctx, [key, value]) {
  // Throws, like any other reference, if the Broker has no Setting `key` (or there is no Broker).
  const plugin = /** @type {import("./index.js").CataloguePlugin} */ (ctx.plugin);
  pluginSettingOf(ctx, key);
  return plugin.settings.filter((s) => {
    const when = typeof s.required === "object" ? s.required.when : undefined;
    return s.perUser && when?.setting === key && when.is.includes(value);
  });
}
