// The AI assistant's App Help (#221, PRD #218): get_app_help, read-only like get_settings, answers
// "how do I link tastytrade?", "where do I import a statement?" or "why does my Portfolio say
// BROKER UNAVAILABLE?" with short numbered steps in the app's own labels and a link to the place.
// The steps come from the App Help catalogue (packages/settings-catalogue/help.js), built on the
// settings catalogue the board renders from, never typed by the model, so they can't drift from
// the app. They are also the steps for every change the assistant may not make (ADR-0030).
//
// A non-Admin, by the role the users table gives them, gets no steps on a Server item: they are
// told an Admin has to make the change.
import { appHelp, HELP_TOPIC_IDS, HELP_TOPICS, type AppHelpResult } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import type { CurrentUser } from "../auth.js";
import { db } from "../db.js";
import { cataloguePlugin, installedPlugins } from "../settingsCatalogue.js";
import type { AiToolContext } from "./toolRegistry.js";
import type { ToolDef } from "./types.js";

export const GET_APP_HELP_TOOL: ToolDef = {
  name: "get_app_help",
  description:
    "How to do something in El Dorado: short numbered steps in the app's own labels, and a link to the place. Use " +
    'it whenever the User asks how or where to do something in the app ("how do I link tastytrade?", "where do I ' +
    'import a statement?", "why does my Portfolio say BROKER UNAVAILABLE?"), and for every change you may not make ' +
    "yourself (turning the Trading Switch on, switching an Order Environment to production, giving a Trade Grant, " +
    "and anything about passkeys, passwords, sessions, API Tokens, Users or Admin roles): give these steps instead. " +
    "Pass topic for a flow, or item for any settings item (its id, link or name). The topics: " +
    HELP_TOPICS.map((t) => `${t.id} (${t.title})`).join("; ") +
    ". Give the steps as they come, numbered and in order, keeping their bold labels and Markdown links, and never " +
    "write steps of your own. When adminOnly is set, say only an Admin can make the change. An item's help may list topics: ask for the one that fits.",
  parameters: {
    type: "object",
    properties: {
      topic: { type: "string", enum: [...HELP_TOPIC_IDS], description: "The flow to explain." },
      item: { type: "string", description: 'Or a settings item: its id ("trading-switch"), link or name.' },
      broker: { type: "string", description: 'For a topic about a Broker: its id or name ("tastytrade"). Optional when only one fits.' },
    },
    required: [],
  },
};

/** Executes the get_app_help Tool Call for the User whose chat turn made it, with their role as
 * the users table has it. */
export async function runGetAppHelpTool(args: Record<string, unknown>, context: AiToolContext): Promise<AppHelpResult> {
  const row = db.prepare("SELECT role FROM users WHERE id = ?").get(context.userId) as { role: CurrentUser["role"] } | undefined;
  if (!row) return { ok: false, error: "no such User" };
  const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : undefined);
  const topic = text(args.topic);
  const item = text(args.item);
  if (!topic && !item) return { ok: false, error: `pass topic or item; the topics are: ${HELP_TOPIC_IDS.join(", ")}` };
  return appHelp({
    topic,
    item,
    broker: text(args.broker),
    admin: row.role === "admin",
    plugins: installedPlugins().map(cataloguePlugin),
  });
}
