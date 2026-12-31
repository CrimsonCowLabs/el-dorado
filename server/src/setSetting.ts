// SET_SETTING (#222, PRD #218): a Pending Action that changes one of the User's own Settings, or for
// an Admin one of the server's (#223), which the AI assistant proposes and the User confirms,
// perhaps edited, or rejects, like every other AI write (ADR-0002). It is no Portfolio's, so it is
// held with the User's other Pending Actions but with no portfolio_id. Nothing changes until it is confirmed, and each step is an Audit Log Entry.
//
// The safety core is ADR-0030 (docs/adr/0030-the-ai-assistant-may-make-trading-safer-but-never-more-powerful-and-never-sees-a-secret.md),
// enforced here on the server and not only in the prompt: checkSetSetting runs when a SET_SETTING
// is proposed and again, on the value the User confirms, when it is confirmed, so neither a model's
// output nor an edited Pending Action gets past it. It refuses:
// - the changes ADR-0030 lists, from the settings catalogue's refusals (refusedChange): turning
//   the Trading Switch on, an Order Environment to production, giving a Trade Grant, and anything
//   about passkeys, passwords, sessions, API Tokens, Users or Admin roles; the safer direction
//   (off, the sandbox, revoking) is allowed. A refusal comes with App Help's steps for the User;
// - a secret, which can't be a target, and a Setting that says where a secret is sent;
// - a Setting set by env, naming its env var, since the app can't change it;
// - a Server item for a non-Admin, who is told an Admin has to make the change. An Admin's role is
//   read from the users table at propose and again at confirm, so one demoted in between can't
//   confirm. For an Admin, a Server Setting the catalogue marks `proposable` (Shared AI, each data
//   kind's Market data order) may be proposed, and is saved as the server's, every User's, as the
//   board's Server items are; any other (Sign-up, a Plugin's own server Settings) is refused, and
//   switching a Plugin on or off waits for #225;
// - the LLM Provider, its models and the Fallback Provider, until #224 checks the new one works;
// - a Broker's own Plugin Setting the catalogue gives no safe direction for, since the core can't
//   tell what it does: only its Order Environment, back to the sandbox.
//
// The old value is read with get_settings' reader (readSettings), and the change is checked and
// saved through the Settings board's own save path (parseSettingChanges and saveSettingChanges,
// parsePluginSettingChanges and savePluginSettingChanges), so validation, env-set values and side
// effects (an LLM check forgotten, a Trade Grant's own Audit Log Entry) match the board's.
import {
  settingsCatalogue,
  settingsItemNamed,
  TRADE_GRANT_GIVEN,
  TRADE_GRANT_NOT_GIVEN,
  type CatalogueSetting,
  type SettingsCatalogueItem,
} from "@crimsoncowlabs/el-dorado-settings-catalogue";
import { appHelp, refusedChange, type AppHelp, type RefusedChange } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { writeAuditLog } from "./audit.js";
import type { CurrentUser } from "./auth.js";
import { db } from "./db.js";
import { readSettings } from "./llm/settingsTools.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import type { MarketDataKind } from "@crimsoncowlabs/el-dorado-plugin-api";
import { marketDataSourceRegistry } from "./plugins/marketDataSources.js";
import {
  parseMarketDataOrderChanges,
  parsePluginSettingChanges,
  saveMarketDataOrderChanges,
  savePluginSettingChanges,
} from "./routes/pluginSettings.js";
import { parseSettingChanges, saveSettingChanges } from "./routes/settings.js";
import { cataloguePlugin } from "./settingsCatalogue.js";

/** What a SET_SETTING changes: a settings item (its id, link or name), one of its Settings (by
 * name, key or label; may be left out when the item holds one), and the value it is to have. */
export type SetSettingRequest = { item: string; setting?: string; value: string };

/** A SET_SETTING's payload: the item and Setting, the value when it was proposed and the one proposed. */
export type SetSettingPayload = {
  item: string;
  itemName: string;
  link: string;
  /** As get_settings names it: a core Setting's name, a Plugin Setting's key, or `tradeGrant`. */
  setting: string;
  label: string;
  from: string | null;
  to: string;
  /** The values it may be confirmed with, when only some may (ADR-0030's safer direction). */
  choices?: string[];
  /** A Server Setting (#223): the server's, every User's, not the Admin's own. */
  server?: true;
};

export type SetSettingRefused = {
  ok: false;
  error: string;
  /** ADR-0030 refuses the assistant this change: the User makes it with `help`'s steps. */
  refused?: true;
  /** Only an Admin can make this change. */
  adminOnly?: true;
  /** App Help's steps for the User to make the change themselves. */
  help?: AppHelp[];
  /** Why, in words for the User rather than the assistant, when a confirm is refused. */
  forUser?: string;
  /** The Setting already has the value: nothing to change. */
  unchanged?: true;
};

export type SetSettingCheck = { ok: true; payload: SetSettingPayload; save: () => void } | SetSettingRefused;

/** The LLM Provider, its models and the Fallback Provider: proposed once #224 checks the new one works. */
const AWAITING_LLM_CHECK = new Set(["LLM_PROVIDER", "LLM_MODEL", "FALLBACK_LLM_PROVIDER", "OLLAMA_MODEL", "OLLAMA_VISION_MODEL", "GROQ_VISION_MODEL"]);

/** A Setting's name as get_settings gives it. */
function settingName(setting: CatalogueSetting): string {
  switch (setting.kind) {
    case "core":
      return setting.name;
    case "plugin":
      return setting.key;
    case "plugin-enabled":
      return "enabled";
    case "trade-grant":
      return "tradeGrant";
    case "market-data-order":
      return setting.dataKind;
  }
}

function settingLabel(setting: CatalogueSetting): string {
  switch (setting.kind) {
    case "core":
      return setting.name;
    case "plugin":
      return setting.label;
    case "plugin-enabled":
      return "Switched on";
    case "trade-grant":
      return "Trade Grant";
    case "market-data-order":
      return setting.label;
  }
}

const pluginIdOf = (item: SettingsCatalogueItem) => item.settings.find((s) => "pluginId" in s)?.pluginId;

/** A Market data order as proposed: Plugin ids, first choice first, comma-separated; none for the
 * plugins config order. */
const marketDataOrderIds = (value: string) =>
  value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");

/**
 * Whether `user` may have a SET_SETTING of `request`, and if so its payload and how to save it.
 * Pure of writes: the one check run at propose and again at confirm (ADR-0030).
 */
export function checkSetSetting(user: CurrentUser, plugins: readonly LoadedPlugin[], request: SetSettingRequest): SetSettingCheck {
  const admin = user.role === "admin";
  const catalogued = plugins.map(cataloguePlugin);
  const helpFor = (asked: { topic?: string; item?: string; broker?: string }): AppHelp[] => {
    const result = appHelp({ ...asked, admin, plugins: catalogued });
    return result.ok ? [result.help] : [];
  };
  // Every item, a Server one included, so a non-Admin asking for one is told an Admin makes it.
  const all = settingsCatalogue({ admin: true, plugins: catalogued });
  const wanted = request.item.trim().toLowerCase();
  const item = all.find((i) => settingsItemNamed(i, wanted));
  if (!item) {
    const visible = all.filter((i) => admin || i.group === "personal");
    return { ok: false, error: `no such settings item; the items are: ${visible.map((i) => i.id).join(", ")}` };
  }
  const itemHelp = () => helpFor({ item: item.id });
  const yourself = `Make it yourself on Settings › ${item.name} (${item.href}).`;
  const refuse = (refusal: RefusedChange): SetSettingRefused => ({
    ok: false,
    refused: true,
    error: `You may not propose ${refusal.change} (ADR-0030): give the User these steps to make the change themselves.`,
    forUser: `The assistant can't make this change (${refusal.change}). ${yourself}`,
    help: refusal.topics.flatMap((topic) => helpFor({ topic, broker: pluginIdOf(item) })),
  });

  // An item about signing in, whatever is asked of it.
  const signIn = refusedChange(item, undefined, undefined);
  if (signIn) return refuse(signIn);
  const server = item.group === "server";
  if (server && !admin) {
    const forUser = `${item.name} is the server's: only an Admin can change it.`;
    return { ok: false, adminOnly: true, error: `${forUser} Tell the User to ask an Admin.`, forUser, help: itemHelp() };
  }

  const names = item.settings.map(settingName);
  if (item.settings.length === 0) return { ok: false, error: `${item.name} holds no Setting to change.`, help: itemHelp() };
  let setting: CatalogueSetting | undefined;
  if (request.setting === undefined || request.setting.trim() === "") {
    if (item.settings.length > 1) return { ok: false, error: `name the Setting of ${item.name}: one of ${names.join(", ")}` };
    setting = item.settings[0];
  } else {
    const asked = request.setting.trim().toLowerCase();
    setting = item.settings.find((s) => [settingName(s), settingLabel(s)].some((n) => n.toLowerCase() === asked));
    if (!setting) return { ok: false, error: `${item.name} has no Setting ${JSON.stringify(request.setting)}; its Settings are: ${names.join(", ")}` };
  }
  const name = settingName(setting);
  const label = settingLabel(setting);

  // A secret is never a target, nor where one is sent (ADR-0030).
  if (setting.secret) {
    return { ok: false, refused: true, error: `${label} is a secret: you never see or set it. The User enters it on ${item.name} themselves; never ask for it in chat.`, forUser: `${label} is a secret. ${yourself}`, help: itemHelp() };
  }
  if (setting.kind === "core" && setting.sendsSecret) {
    return { ok: false, refused: true, error: `${label} says where a secret is sent, so you may not change it: the User changes it on ${item.name} themselves.`, forUser: `${label} says where a secret is sent. ${yourself}`, help: itemHelp() };
  }
  if (setting.kind === "core" && AWAITING_LLM_CHECK.has(setting.name)) {
    return { ok: false, error: `Switching the LLM Provider or its models can't be proposed yet: give the steps for ${item.name} instead.`, forUser: `The LLM Provider can't be changed from a proposal yet. ${yourself}`, help: itemHelp() };
  }
  if (setting.kind === "plugin-enabled") {
    return { ok: false, error: `Switching a Plugin on or off can't be proposed yet: give the steps for ${item.name} instead.`, forUser: `A Plugin can't be switched on or off from a proposal yet. ${yourself}`, help: itemHelp() };
  }
  if (setting.kind === "plugin" && !setting.refused) {
    return { ok: false, error: `${label} is ${item.name}'s own Setting, which you can't propose a change to: give the steps for ${item.name} instead.`, forUser: `${label} can't be changed from a proposal. ${yourself}`, help: itemHelp() };
  }

  // A Server Setting only where the catalogue says an Admin's assistant may propose it (#223).
  if (server && !("proposable" in setting && setting.proposable)) {
    return { ok: false, error: `${label} of ${item.name} isn't a Server Setting you may propose a change to: give the steps for ${item.name} instead.`, forUser: `${label} can't be changed from a proposal. ${yourself}`, help: itemHelp() };
  }

  const asked = request.value.trim();
  const to = setting.kind === "market-data-order" ? marketDataOrderIds(asked).join(", ") : asked;
  if (setting.kind === "trade-grant" && to !== TRADE_GRANT_GIVEN && to !== TRADE_GRANT_NOT_GIVEN) {
    return { ok: false, error: `A Trade Grant is "${TRADE_GRANT_GIVEN}" or "${TRADE_GRANT_NOT_GIVEN}".` };
  }
  const refusal = refusedChange(item, setting, to);
  if (refusal) return refuse(refusal);

  // The value now, as get_settings reads it; one set by env can't be changed in the app.
  const read = readSettings(user, plugins, item.id);
  const current = read.ok ? read.items[0]?.settings.find((s) => s.name === name) : undefined;
  if (!current) {
    if (setting.kind === "market-data-order") return { ok: false, error: `No installed Plugin serves ${label}, so ${item.name} has no order for it.` };
    return { ok: false, error: `${label} of ${item.name} can't be read right now.` };
  }
  if (current.envVar) {
    return { ok: false, error: `${label} is set by the env var ${current.envVar}, so it can't be changed in the app; whoever runs the server changes it there.` };
  }
  const from = "value" in current ? current.value : null;
  // Back to the plugins config order when it is what applies already changes nothing either.
  const unchanged = to === (from ?? "") || (setting.kind === "market-data-order" && to === "" && current.isDefault === true);
  if (unchanged) return { ok: false, unchanged: true, error: `${label} of ${item.name} is already ${JSON.stringify(to)}.` };

  // Checked, and later saved, as the Settings board saves it.
  const actor = { id: user.id, admin };
  let save: () => void;
  if (setting.kind === "core") {
    const parsed = parseSettingChanges({ [setting.name]: to }, actor);
    if ("error" in parsed) return { ok: false, error: parsed.error };
    save = () => saveSettingChanges(parsed.changes, user.id);
  } else if (setting.kind === "market-data-order") {
    const ids = marketDataOrderIds(to);
    const parsed = parseMarketDataOrderChanges(marketDataSourceRegistry, { [setting.dataKind as MarketDataKind]: ids.length > 0 ? ids : null });
    if ("error" in parsed) return { ok: false, error: parsed.error };
    // Every Plugin that serves the kind, so the order proposed is the order that applies.
    const left = (from ?? "").split(", ").filter((id) => id !== "" && !ids.includes(id));
    if (ids.length > 0 && left.length > 0) return { ok: false, error: `Name every Plugin that serves ${label}, first choice first: ${left.join(", ")} ${left.length === 1 ? "is" : "are"} left out.` };
    save = () => saveMarketDataOrderChanges(parsed.orders);
  } else {
    const fields = setting.kind === "trade-grant" ? { tradeGrant: to === TRADE_GRANT_GIVEN } : { [name]: to };
    const parsed = parsePluginSettingChanges(plugins, { [setting.pluginId]: fields }, actor);
    if ("error" in parsed) return { ok: false, error: parsed.error };
    save = () => savePluginSettingChanges(parsed.changes, user.id);
  }

  const payload: SetSettingPayload = { item: item.id, itemName: item.name, link: item.href, setting: name, label, from, to };
  if ("refused" in setting && setting.refused) payload.choices = [...setting.refused.onlyTo];
  if (server) payload.server = true;
  return { ok: true, payload, save };
}

/** A SET_SETTING Pending Action's row. */
export type SettingPendingActionRow = {
  id: number;
  user_id: number;
  operation: "SET_SETTING";
  status: "pending" | "confirmed" | "rejected";
  payload: string;
  created_at: string;
  resolved_at: string | null;
};

/** How each of a SET_SETTING's Audit Log Entries says whose Setting it is (#223): a Server item's,
 * which is every User's, or the User's own. `step` is the summary, "SET_SETTING" in it named. */
function audited(payload: Partial<Pick<SetSettingPayload, "server">>, step: string, pendingActionId: number) {
  const what = payload.server ? "SET_SETTING of a Server item" : "SET_SETTING";
  return {
    summary: `${step.replace("SET_SETTING", what)} (pending action #${pendingActionId})`,
    scope: payload.server ? ("server" as const) : ("own" as const),
  };
}

/**
 * `user` with their role as the users table has it now, as get_settings reads it: a role changed
 * since they signed in, or since a SET_SETTING was proposed, is the one checked. Null for a User
 * who is gone.
 */
function withRoleNow(user: CurrentUser): CurrentUser | null {
  const row = db.prepare("SELECT role FROM users WHERE id = ?").get(user.id) as { role: CurrentUser["role"] } | undefined;
  return row ? { ...user, role: row.role } : null;
}

/** Proposes a SET_SETTING for `user`: checked, then held as a Pending Action, with nothing changed. */
export function proposeSetSetting(
  user: CurrentUser,
  plugins: readonly LoadedPlugin[],
  request: SetSettingRequest
): { ok: true; pendingActionId: number; proposal: SetSettingPayload } | SetSettingRefused {
  const check = checkSetSetting(user, plugins, request);
  if (!check.ok) return check;
  const info = db
    .prepare("INSERT INTO pending_actions (portfolio_id, user_id, operation, transaction_id, payload) VALUES (NULL, ?, 'SET_SETTING', NULL, ?)")
    .run(user.id, JSON.stringify(check.payload));
  const pendingActionId = Number(info.lastInsertRowid);
  const audit = audited(check.payload, "proposed SET_SETTING", pendingActionId);
  writeAuditLog({
    userId: user.id,
    eventType: "pending_action",
    summary: audit.summary,
    detail: { action: "proposed", operation: "SET_SETTING", pendingActionId, transactionId: null, payload: check.payload, scope: audit.scope },
  });
  return { ok: true, pendingActionId, proposal: check.payload };
}

/** The User's SET_SETTING Pending Actions with `status` ("all" for every one), newest first. */
export function settingPendingActions(userId: number, status: string): SettingPendingActionRow[] {
  const all = status === "all";
  return db
    .prepare(
      `SELECT * FROM pending_actions WHERE user_id = ? AND operation = 'SET_SETTING'${all ? "" : " AND status = ?"} ORDER BY created_at DESC, id DESC`
    )
    .all(...(all ? [userId] : [userId, status])) as SettingPendingActionRow[];
}

function pendingSettingAction(userId: number, id: string): SettingPendingActionRow | null {
  const row = db.prepare("SELECT * FROM pending_actions WHERE id = ? AND user_id = ? AND operation = 'SET_SETTING'").get(id, userId) as
    | SettingPendingActionRow
    | undefined;
  return row && row.status === "pending" ? row : null;
}

function resolve(id: number, status: "confirmed" | "rejected"): void {
  db.prepare("UPDATE pending_actions SET status = ?, resolved_at = datetime('now') WHERE id = ?").run(status, id);
}

export type SettingActionResult = { status: number; body: unknown };

/**
 * Confirms `user`'s SET_SETTING `id` with `value`, the one proposed or as they edited it: checked
 * again as it is now (ADR-0030), then saved as the Settings board saves it, with the Pending Action
 * resolved in the same transaction. A refused one is left pending, so the User can still reject
 * it, and the refusal is in the Audit Log, without the value confirmed, which could be a secret
 * typed into the edit box. One whose Setting already has the value (the User changed it
 * themselves) is confirmed with nothing to save.
 */
export function confirmSetSetting(signedIn: CurrentUser, plugins: readonly LoadedPlugin[], id: string, value: unknown): SettingActionResult {
  const user = withRoleNow(signedIn);
  if (!user) return { status: 404, body: { error: "pending action not found" } };
  const pa = pendingSettingAction(user.id, id);
  if (!pa) return { status: 404, body: { error: "pending action not found" } };
  if (typeof value !== "string") return { status: 400, body: { error: "value (a string) is required" } };
  const proposed = JSON.parse(pa.payload) as SetSettingPayload;
  const audit = (step: string) => audited(proposed, step, pa.id);
  const check = checkSetSetting(user, plugins, { item: proposed.item, setting: proposed.setting, value });
  if (!check.ok && check.unchanged) {
    const after = { item: proposed.item, setting: proposed.setting, from: value.trim(), to: value.trim() };
    resolve(pa.id, "confirmed");
    writeAuditLog({
      userId: user.id,
      eventType: "pending_action",
      summary: audit("confirmed SET_SETTING, already set").summary,
      detail: { action: "confirmed", operation: "SET_SETTING", pendingActionId: pa.id, before: proposed, after, unchanged: true, scope: audit("confirmed SET_SETTING").scope },
    });
    return { status: 200, body: after };
  }
  if (!check.ok) {
    writeAuditLog({
      userId: user.id,
      eventType: "error",
      summary: audit("confirm SET_SETTING refused").summary,
      detail: { pendingActionId: pa.id, operation: "SET_SETTING", reason: check.error, scope: audit("confirm SET_SETTING refused").scope },
    });
    return { status: 409, body: { error: check.forUser ?? check.error, ...(check.help ? { help: check.help } : {}) } };
  }
  db.transaction(() => {
    check.save();
    resolve(pa.id, "confirmed");
  })();
  const after = { item: check.payload.item, setting: check.payload.setting, from: check.payload.from, to: check.payload.to };
  writeAuditLog({
    userId: user.id,
    eventType: "pending_action",
    summary: audit("confirmed SET_SETTING").summary,
    detail: { action: "confirmed", operation: "SET_SETTING", pendingActionId: pa.id, before: proposed, after, scope: audit("confirmed SET_SETTING").scope },
  });
  return { status: 200, body: after };
}

/** Rejects `user`'s SET_SETTING `id`, changing nothing. */
export function rejectSetSetting(user: CurrentUser, id: string): SettingActionResult {
  const pa = pendingSettingAction(user.id, id);
  if (!pa) return { status: 404, body: { error: "pending action not found" } };
  resolve(pa.id, "rejected");
  const before = JSON.parse(pa.payload) as SetSettingPayload;
  const audit = audited(before, "rejected SET_SETTING", pa.id);
  writeAuditLog({
    userId: user.id,
    eventType: "pending_action",
    summary: audit.summary,
    detail: { action: "rejected", operation: "SET_SETTING", pendingActionId: pa.id, before, after: null, scope: audit.scope },
  });
  return { status: 200, body: { ok: true } };
}
