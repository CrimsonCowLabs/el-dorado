// The AI assistant's propose_setting_change (#222, PRD #218): a SET_SETTING Pending Action for one
// of the User's own Settings, or for an Admin one of the server's (#223), which they confirm,
// perhaps edited, or reject in Pending Actions, as with every other AI write (ADR-0002). Nothing
// changes until then. What it may not propose, ADR-0030
// refuses on the server (server/src/setSetting.ts), with App Help's steps for the User instead.
import { db } from "../db.js";
import type { CurrentUser } from "../auth.js";
import { proposeSetSetting } from "../setSetting.js";
import { installedPlugins } from "../settingsCatalogue.js";
import type { AiToolContext } from "./toolRegistry.js";
import type { ToolDef } from "./types.js";

export const PROPOSE_SETTING_CHANGE_TOOL: ToolDef = {
  name: "propose_setting_change",
  description:
    "Propose changing one of the User's own settings, such as turning the Trading Switch off (TRADING_ENABLED " +
    '"false"), switching a Broker\'s Order Environment back to "sandbox", or revoking a Trade Grant ("not given"). ' +
    "This does NOT change it: it creates a SET_SETTING Pending Action, showing the old value and the new one, " +
    "which the User confirms (or edits, or rejects) in the Pending Actions widget. Read the setting with " +
    "get_settings first, and give values as get_settings shows them. You may make trading safer, never more " +
    "powerful (ADR-0030): turning the Trading Switch on, switching an Order Environment to production, giving a " +
    "Trade Grant, and anything about passkeys, passwords, sessions, API Tokens, Users or Admin roles are refused, " +
    "and so is any secret (an API key, a credential, where one is sent): when the result is refused, give the User " +
    "the steps it returns, numbered and as they come, so they make the change themselves. A Server item is an " +
    "Admin's to change: for an Admin you may propose Shared AI (SHARED_AI \"true\" or \"false\") and the Market " +
    "data order (setting quotes, priceBars or optionChains; value every Plugin id that serves it, first choice first, comma-separated, " +
    "or \"\" for the plugins config order) and switching a Plugin on or off (item plugins/<id>, setting enabled, " +
    '"on" or "off"), which change it for every User on the server; for anyone else, tell ' +
    "them an Admin has to make the change. Switching a Plugin on gives it no Trade Grant and no trading power by itself: an " +
    "order still needs a Linked Portfolio, the Trading Switch and the User's confirmation. When the proposal of switching a " +
    "Broker Plugin off lists freezes, tell the User those Linked Portfolios of theirs freeze at their last sync and take no " +
    "orders while it is off, and that any other User's at that Broker freeze too. You may switch your own LLM Provider (LLM_PROVIDER on llm-provider), its " +
    "model (LLM_MODEL, or OLLAMA_MODEL on llm-advanced) or the Fallback Provider (FALLBACK_LLM_PROVIDER on llm-advanced, " +
    "\"\" for none) only to one that already works with the User's saved key: the server tests it first, and again at " +
    "confirm, and the change applies from the User's next message. When it doesn't work, the result says why and " +
    "gives the steps to set it up: give them, and never ask for the key in chat. " +
    "A value set by env can't be changed in the app: name its env var.",
  parameters: {
    type: "object",
    properties: {
      item: { type: "string", description: 'The settings item: its id ("trading-switch", "brokers/tastytrade"), link or name.' },
      setting: {
        type: "string",
        description: 'The Setting of the item, as get_settings names it ("TRADING_ENABLED", "order_environment", "tradeGrant", "quotes"). Optional when the item holds one.',
      },
      value: { type: "string", description: "The new value, as get_settings shows values." },
    },
    required: ["item", "value"],
  },
};

/** Executes the propose_setting_change Tool Call for the User whose chat turn made it, with their
 * role as the users table has it. */
export async function runProposeSettingChangeTool(args: Record<string, unknown>, context: AiToolContext) {
  const row = db.prepare("SELECT role FROM users WHERE id = ?").get(context.userId) as { role: CurrentUser["role"] } | undefined;
  if (!row) return { ok: false as const, error: "no such User" };
  if (typeof args.item !== "string" || args.item.trim() === "") return { ok: false as const, error: "item (a settings item's id, link or name) is required" };
  const value = typeof args.value === "boolean" || typeof args.value === "number" ? String(args.value) : args.value;
  if (typeof value !== "string") return { ok: false as const, error: "value (a string) is required" };
  const setting = typeof args.setting === "string" ? args.setting : undefined;
  return proposeSetSetting({ id: context.userId, role: row.role }, installedPlugins(), { item: args.item, setting, value });
}
