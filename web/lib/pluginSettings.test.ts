import { describe, expect, it } from "vitest";
import {
  brokerNeedsOnLoadCheck,
  buildPluginsUpdate,
  describePluginSource,
  disabledPluginIds,
  pluginsNeedRefresh,
  isPluginOnInForm,
  isTradeGrantedInForm,
  pluginCheckOnLoadPath,
  pluginCheckPath,
  pluginSettingAsSettingView,
  pluginSettingFieldMeta,
  type PluginSettingView,
  type PluginView,
} from "./pluginSettings";

const plugin = (id: string, enabled: boolean, source: PluginView["source"] = "default"): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  description: "",
  enabled,
  source,
  editable: source !== "env",
  settings: [],
  needsSetup: false,
});

const base = { label: "Field", description: "", source: "default" as const, editable: true, required: false, missing: false };
const FIELDS: PluginSettingView[] = [
  { ...base, key: "name", type: "text", value: "anon" },
  { ...base, key: "token", type: "secret", set: true, last4: "1234", source: "stored" },
  { ...base, key: "topic", type: "select", options: [{ value: "any", label: "Any" }, { value: "risk", label: "Risk" }], value: "any" },
  { ...base, key: "loud", type: "boolean", value: false },
];
const withFields = (settings: PluginSettingView[] = FIELDS): PluginView => ({ ...plugin("a", true), settings });

describe("brokerNeedsOnLoadCheck (#88)", () => {
  const NOW = Date.parse("2026-12-15T12:00:00Z");
  const token: PluginSettingView = { ...base, key: "token", type: "secret", set: true, last4: "1234", perUser: true, required: true };
  const broker = (over: Partial<PluginView> = {}): PluginView => ({
    ...plugin("tasty", true),
    settings: [token],
    connection: { state: "not-checked" },
    ...over,
  });
  const checkedAgo = (ms: number) => ({ state: "ok" as const, message: "", checkedAt: new Date(NOW - ms).toISOString() });

  it("is due when not checked yet, or last checked 5 minutes ago or more", () => {
    expect(brokerNeedsOnLoadCheck(broker(), NOW)).toBe(true);
    expect(brokerNeedsOnLoadCheck(broker({ connection: checkedAgo(4 * 60_000) }), NOW)).toBe(false);
    expect(brokerNeedsOnLoadCheck(broker({ connection: checkedAgo(5 * 60_000) }), NOW)).toBe(true);
  });

  it("isn't due while off, missing the User's credentials, without a check, or with no per-user Settings", () => {
    expect(brokerNeedsOnLoadCheck(broker({ enabled: false }), NOW)).toBe(false);
    expect(brokerNeedsOnLoadCheck(broker({ settings: [{ ...token, set: false, missing: true }] }), NOW)).toBe(false);
    expect(brokerNeedsOnLoadCheck(broker({ connection: undefined }), NOW)).toBe(false);
    expect(brokerNeedsOnLoadCheck(broker({ settings: [{ ...token, perUser: false }] }), NOW)).toBe(false);
  });

  it("is asked for at the Plugin's own check-on-load path", () => {
    expect(pluginCheckOnLoadPath("a/b")).toBe("/api/settings/plugins/a%2Fb/check-on-load");
  });
});

describe("isPluginOnInForm", () => {
  it("shows the draft's choice, else what the server says", () => {
    expect(isPluginOnInForm(plugin("a", true), {})).toBe(true);
    expect(isPluginOnInForm(plugin("a", true), { a: false })).toBe(false);
  });
});

describe("buildPluginsUpdate", () => {
  it("sends nothing with no edits", () => {
    expect(buildPluginsUpdate([plugin("a", true)], {})).toEqual({});
  });

  it("sends each plugin switched away from what the server has, keyed by id", () => {
    const plugins = [plugin("a", true), plugin("b", false, "stored"), plugin("c", true)];
    expect(buildPluginsUpdate(plugins, { a: false, b: true, c: true })).toEqual({ a: { enabled: false }, b: { enabled: true } });
  });

  it("never sends a plugin switched by environment, or one the server didn't list", () => {
    expect(buildPluginsUpdate([plugin("a", true, "env")], { a: false, gone: false })).toEqual({});
  });
});

describe("buildPluginsUpdate with Plugin Settings (eodgooch/OpenTerminal#177)", () => {
  it("sends nothing for fields left alone or set back to what's saved", () => {
    expect(buildPluginsUpdate([withFields()], {}, { a: { name: "anon", topic: "any", loud: false, token: "" } })).toEqual({});
  });

  it("sends each changed field beside enabled, keyed by plugin id and Setting key", () => {
    const update = buildPluginsUpdate([withFields()], { a: false }, { a: { name: "  Ada ", token: " new-token ", topic: "risk", loud: true } });
    expect(update).toEqual({ a: { enabled: false, name: "Ada", token: "new-token", topic: "risk", loud: true } });
  });

  it("clears a text field emptied, and a secret marked to clear (only if one is set)", () => {
    expect(buildPluginsUpdate([withFields()], {}, { a: { name: "", token: null } })).toEqual({ a: { name: null, token: null } });
    const unset: PluginSettingView = { ...base, key: "token", type: "secret", set: false, last4: null };
    expect(buildPluginsUpdate([withFields([unset])], {}, { a: { token: null } })).toEqual({});
  });

  it("never sends a field set by environment, one the server didn't list, or another plugin's", () => {
    const locked: PluginSettingView = { ...base, key: "name", type: "text", value: "env", source: "env", editable: false };
    expect(buildPluginsUpdate([withFields([locked])], {}, { a: { name: "x", gone: "y" }, b: { name: "z" } })).toEqual({});
  });

  it("still sends a field when the plugin's switch is set by environment", () => {
    const envSwitched: PluginView = { ...withFields(), source: "env", editable: false };
    expect(buildPluginsUpdate([envSwitched], { a: false }, { a: { topic: "risk" } })).toEqual({ a: { topic: "risk" } });
  });
});

describe("pluginSettingAsSettingView and pluginSettingFieldMeta", () => {
  it("draw a text, select or secret field as a core Setting's field, named after its stored name", () => {
    expect(pluginSettingAsSettingView("a", FIELDS[0])).toEqual({
      name: "plugin.a.name",
      tier: "plugins",
      source: "default",
      editable: true,
      secret: false,
      value: "anon",
    });
    expect(pluginSettingAsSettingView("a", FIELDS[1])).toEqual({
      name: "plugin.a.token",
      tier: "plugins",
      source: "stored",
      editable: true,
      secret: true,
      set: true,
      last4: "1234",
    });
    expect(pluginSettingFieldMeta({ ...FIELDS[2], description: "Pick one." })).toEqual({
      label: "Field",
      hint: "Pick one.",
      choices: [{ id: "any", label: "Any" }, { id: "risk", label: "Risk" }],
    });
    expect(pluginSettingFieldMeta(FIELDS[0])).toEqual({ label: "Field" });
  });
});

describe("describePluginSource", () => {
  it("says where its on/off state comes from", () => {
    expect(describePluginSource(plugin("a", true, "env"))).toBe("set by environment");
    expect(describePluginSource(plugin("a", false, "stored"))).toBe("saved");
    expect(describePluginSource(plugin("a", true, "default"))).toBe("default");
  });
});

describe("disabledPluginIds", () => {
  it("is the ids of the plugins switched off", () => {
    expect(disabledPluginIds([plugin("a", true), plugin("b", false), plugin("c", false, "env")])).toEqual(new Set(["b", "c"]));
  });
});

describe("a paid plugin's status (eodgooch/OpenTerminal#180)", () => {
  it("is checked at /api/settings/plugins/<id>/check", () => {
    expect(pluginCheckPath("example")).toBe("/api/settings/plugins/example/check");
  });

  it("is kept fresh only while some plugin has one", () => {
    expect(pluginsNeedRefresh([plugin("a", true)])).toBe(false);
    expect(pluginsNeedRefresh([plugin("a", true), { ...plugin("b", true), status: "not-checked" }])).toBe(true);
  });

  it("is kept fresh too while some plugin shows a connection, which it may report by itself (#33)", () => {
    expect(pluginsNeedRefresh([plugin("a", true), { ...plugin("b", true), connection: { state: "not-checked" } }])).toBe(true);
    // A switched-off Plugin's reports are ignored, so its connection can't change by itself.
    expect(pluginsNeedRefresh([{ ...plugin("b", false), connection: { state: "not-checked" } }])).toBe(false);
  });
});

describe("a trading plugin's Trade Grant (eodgooch/OpenTerminal#203)", () => {
  const bot = (tradeGrant: boolean, enabled = true): PluginView => ({ ...plugin("bot", enabled), tradeGrant });

  it("shows the draft's choice, else what the server says", () => {
    expect(isTradeGrantedInForm(bot(false), {})).toBe(false);
    expect(isTradeGrantedInForm(bot(false), { bot: true })).toBe(true);
    expect(isTradeGrantedInForm(plugin("a", true), { a: true })).toBe(false);
  });

  it("sends a grant or revoke apart from switching the plugin, only when it changes", () => {
    expect(buildPluginsUpdate([bot(false)], {}, {}, { bot: false })).toEqual({});
    expect(buildPluginsUpdate([bot(false)], {}, {}, { bot: true })).toEqual({ bot: { tradeGrant: true } });
    expect(buildPluginsUpdate([bot(true)], { bot: false }, {}, { bot: false })).toEqual({ bot: { enabled: false, tradeGrant: false } });
  });

  it("never sends one for a plugin that doesn't trade", () => {
    expect(buildPluginsUpdate([plugin("a", true)], {}, {}, { a: true })).toEqual({});
  });
});
