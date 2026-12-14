import { describe, expect, it } from "vitest";
import {
  confirmLeaving,
  pluginSetupGuide,
  pluginStatusDot,
  pluginSettingRequiredTag,
  pluginsPageHref,
  pluginsPageItemId,
  pluginsPageItemIdOf,
  pluginsPageList,
  pluginSwitchUpdate,
  resolvePluginsPageItem,
  tradeGrantUpdate,
  UNSAVED_EDITS_QUESTION,
} from "./pluginsPage";
import type { PluginSettingView, PluginView } from "./pluginSettings";
import { LICENSE_KEY_SETTING, type SettingView } from "./settingsForm";

// The Plugins page (eodgooch/OpenTerminal#252): which item a URL opens, what its list shows, and the requests its
// switches send, kept free of React like pluginSettings.ts.

const plugin = (id: string, enabled = true, extra: Partial<PluginView> = {}): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  description: "",
  enabled,
  source: "default",
  editable: true,
  settings: [],
  needsSetup: false,
  ...extra,
});

const licenseKey = (set: boolean): SettingView => ({
  name: LICENSE_KEY_SETTING,
  tier: "plugins",
  source: set ? "stored" : "default",
  editable: true,
  secret: true,
  set,
  last4: set ? "K9pQ" : null,
});

describe("pluginsPageHref", () => {
  it("links to the page, or to one item on it", () => {
    expect(pluginsPageHref()).toBe("/settings/plugins");
    expect(pluginsPageHref("tastytrade")).toBe("/settings/plugins/tastytrade");
    expect(pluginsPageHref("license-key")).toBe("/settings/plugins/license-key");
    expect(pluginsPageHref("a b")).toBe("/settings/plugins/a%20b");
  });
});

describe("pluginsPageItemId", () => {
  it("reads the item from the URL's segments: none for /settings/plugins", () => {
    expect(pluginsPageItemId(undefined)).toBeUndefined();
    expect(pluginsPageItemId([])).toBeUndefined();
    expect(pluginsPageItemId(["tastytrade"])).toBe("tastytrade");
    expect(pluginsPageItemId(["a%20b"])).toBe("a b");
  });

  it("names an item no Plugin can be for a deeper path, so it shows as no such plugin", () => {
    expect(pluginsPageItemId(["tastytrade", "x"])).toBe("tastytrade/x");
  });
});

describe("resolvePluginsPageItem", () => {
  const plugins = [plugin("example"), plugin("tastytrade")];

  it("opens on the first Plugin, in plugins config order, when no item is named", () => {
    expect(resolvePluginsPageItem(undefined, plugins, licenseKey(false))).toEqual({ kind: "plugin", plugin: plugins[0] });
  });

  it("opens the Plugin a URL names", () => {
    expect(resolvePluginsPageItem("tastytrade", plugins, undefined)).toEqual({ kind: "plugin", plugin: plugins[1] });
  });

  it("opens the License Key and the Market Data Sources by their own ids", () => {
    expect(resolvePluginsPageItem("license-key", plugins, licenseKey(false))).toEqual({ kind: "license-key" });
    expect(resolvePluginsPageItem("market-data", plugins, undefined)).toEqual({ kind: "market-data" });
  });

  it("says there's no such plugin for an id it doesn't know", () => {
    expect(resolvePluginsPageItem("nope", plugins, undefined)).toEqual({ kind: "unknown", id: "nope" });
  });

  it("has no License Key to open when the list leaves it out", () => {
    expect(resolvePluginsPageItem("license-key", [], licenseKey(false))).toEqual({ kind: "unknown", id: "license-key" });
  });

  it("opens on nothing with no Plugins installed", () => {
    expect(resolvePluginsPageItem(undefined, [], undefined)).toEqual({ kind: "none" });
  });
});

describe("pluginsPageItemIdOf", () => {
  it("names the item shown, for the list to mark, and none for no item or an unknown one", () => {
    expect(pluginsPageItemIdOf({ kind: "plugin", plugin: plugin("tastytrade") })).toBe("tastytrade");
    expect(pluginsPageItemIdOf({ kind: "license-key" })).toBe("license-key");
    expect(pluginsPageItemIdOf({ kind: "market-data" })).toBe("market-data");
    expect(pluginsPageItemIdOf({ kind: "unknown", id: "nope" })).toBeUndefined();
    expect(pluginsPageItemIdOf({ kind: "none" })).toBeUndefined();
    expect(pluginsPageItemIdOf(undefined)).toBeUndefined();
  });
});

describe("pluginsPageList", () => {
  it("lists the License Key and Market Data Sources under General, then each Plugin in plugins config order", () => {
    const list = pluginsPageList([plugin("b"), plugin("a")], licenseKey(false));
    expect(list.general.map((i) => i.id)).toEqual(["license-key", "market-data"]);
    expect(list.plugins.map((p) => p.id)).toEqual(["b", "a"]);
  });

  it("shows the License Key only when a Plugin is installed or a key is set", () => {
    expect(pluginsPageList([], licenseKey(false)).general.map((i) => i.id)).toEqual(["market-data"]);
    expect(pluginsPageList([], licenseKey(true)).general.map((i) => i.id)).toEqual(["license-key", "market-data"]);
    expect(pluginsPageList([plugin("a")], undefined).general.map((i) => i.id)).toEqual(["market-data"]);
  });
});

describe("pluginStatusDot", () => {
  const AT = "2026-12-05T18:30:00.000Z";

  it("needs setup for a Plugin on that is missing a required Setting, over every other on-state (#40)", () => {
    expect(pluginStatusDot(plugin("a", true, { needsSetup: true }))).toBe("needs-setup");
    expect(pluginStatusDot(plugin("a", true, { needsSetup: true, connection: { state: "failed", message: "no", checkedAt: AT } }))).toBe("needs-setup");
    expect(pluginStatusDot(plugin("a", true, { needsSetup: true, connection: { state: "ok", message: "ok", checkedAt: AT } }))).toBe("needs-setup");
    expect(pluginStatusDot(plugin("a", true, { needsSetup: true, status: "not-checked" }))).toBe("needs-setup");
  });

  it("is off, not needs setup, for a Plugin switched off", () => {
    expect(pluginStatusDot(plugin("a", false, { needsSetup: true }))).toBe("off");
  });

  it("is off for a Plugin switched off, whatever its checks said", () => {
    expect(pluginStatusDot(plugin("a", false, { connection: { state: "failed", message: "no", checkedAt: AT } }))).toBe("off");
  });

  it("has nothing to check for a Plugin on with no connection check and no status", () => {
    expect(pluginStatusDot(plugin("a"))).toBe("nothing-to-check");
  });

  it("is not checked until its connection check or hosted-API status has answered", () => {
    expect(pluginStatusDot(plugin("a", true, { connection: { state: "not-checked" } }))).toBe("not-checked");
    expect(pluginStatusDot(plugin("a", true, { status: "not-checked" }))).toBe("not-checked");
  });

  it("is connected when its connection check passed or its hosted API says active", () => {
    expect(pluginStatusDot(plugin("a", true, { connection: { state: "ok", message: "ok", checkedAt: AT } }))).toBe("connected");
    expect(pluginStatusDot(plugin("a", true, { status: "active" }))).toBe("connected");
  });

  it("failed when the connection check failed or the hosted API refused or can't be reached", () => {
    expect(pluginStatusDot(plugin("a", true, { connection: { state: "failed", message: "no", checkedAt: AT } }))).toBe("failed");
    for (const status of ["not-included", "unreachable", "rate-limited", "missing-key"] as const) {
      expect(pluginStatusDot(plugin("a", true, { status }))).toBe("failed");
    }
  });

  it("failed when either answer failed, even if the other passed", () => {
    expect(
      pluginStatusDot(plugin("a", true, { status: "active", connection: { state: "failed", message: "no", checkedAt: AT } }))
    ).toBe("failed");
    expect(pluginStatusDot(plugin("a", true, { status: "active", connection: { state: "not-checked" } }))).toBe("not-checked");
  });
});

describe("pluginSwitchUpdate", () => {
  it("sends only the Plugin's own switch, at once", () => {
    expect(pluginSwitchUpdate(plugin("a", false), true)).toEqual({ a: { enabled: true } });
    expect(pluginSwitchUpdate(plugin("a", true), false)).toEqual({ a: { enabled: false } });
  });

  it("sends nothing for no change, or a switch set by environment", () => {
    expect(pluginSwitchUpdate(plugin("a", true), true)).toBeNull();
    expect(pluginSwitchUpdate(plugin("a", true, { source: "env", editable: false }), false)).toBeNull();
  });
});

describe("tradeGrantUpdate", () => {
  const bot = (tradeGrant: boolean) => plugin("bot", true, { tradeGrant });

  it("asks first, and grants only once the user confirms", () => {
    const asked: string[] = [];
    const update = tradeGrantUpdate(bot(false), true, (q) => (asked.push(q), true));
    expect(asked).toEqual(["Allow @acme/plugin-bot to place, replace and cancel orders?"]);
    expect(update).toEqual({ bot: { tradeGrant: true } });
  });

  it("leaves the grant unchanged when the user cancels", () => {
    expect(tradeGrantUpdate(bot(false), true, () => false)).toBeNull();
  });

  it("revokes at once without asking", () => {
    let asked = false;
    expect(tradeGrantUpdate(bot(true), false, () => (asked = true))).toEqual({ bot: { tradeGrant: false } });
    expect(asked).toBe(false);
  });

  it("sends nothing to a Plugin that doesn't trade, or for no change", () => {
    expect(tradeGrantUpdate(plugin("a"), true, () => true)).toBeNull();
    expect(tradeGrantUpdate(bot(true), true, () => true)).toBeNull();
  });
});

describe("confirmLeaving", () => {
  it("leaves without asking when nothing is unsaved", () => {
    let asked = false;
    expect(confirmLeaving(false, () => (asked = true))).toBe(true);
    expect(asked).toBe(false);
  });

  it("asks first with unsaved edits, and stays when the user cancels", () => {
    const asked: string[] = [];
    expect(confirmLeaving(true, (q) => (asked.push(q), false))).toBe(false);
    expect(asked).toEqual([UNSAVED_EDITS_QUESTION]);
    expect(confirmLeaving(true, () => true)).toBe(true);
  });
});

describe("pluginSettingRequiredTag (#40)", () => {
  const setting = (required: boolean, missing: boolean): PluginSettingView => ({
    key: "token",
    label: "Token",
    description: "",
    source: "default",
    editable: true,
    required,
    missing,
    type: "secret",
    set: !missing,
    last4: null,
  });

  it("has no tag for a Setting not required right now", () => {
    expect(pluginSettingRequiredTag(plugin("a"), setting(false, false))).toBeNull();
  });

  it("tags a required Setting, in the needs-setup colour while the Plugin is on and it is missing", () => {
    expect(pluginSettingRequiredTag(plugin("a"), setting(true, true))).toBe("needs-setup");
    expect(pluginSettingRequiredTag(plugin("a"), setting(true, false))).toBe("dim");
    expect(pluginSettingRequiredTag(plugin("a", false), setting(true, true))).toBe("dim");
  });
});

describe("pluginSetupGuide (Plugin API 2.4.0, #42)", () => {
  const info = { text: "Make an account.", url: "https://example.com/sign-up", kind: "info" as const, done: false };
  const paste = (done: boolean) => ({ text: "Paste your token.", kind: "settings" as const, done });
  const check = (done: boolean) => ({ text: "Press Check.", kind: "connected" as const, done });

  it("is null for a Plugin without steps, so its pane looks as it did", () => {
    expect(pluginSetupGuide(plugin("a"))).toBeNull();
    expect(pluginSetupGuide(plugin("a", true, { setupSteps: [] }))).toBeNull();
  });

  it("numbers the steps from 1, ticked, not yet, or informational, with their urls, switched on or off", () => {
    for (const enabled of [true, false]) {
      expect(pluginSetupGuide(plugin("a", enabled, { setupSteps: [info, paste(true), check(false)] }))).toEqual({
        steps: [
          { number: 1, text: "Make an account.", url: "https://example.com/sign-up", tick: "info" },
          { number: 2, text: "Paste your token.", tick: "done" },
          { number: 3, text: "Press Check.", tick: "todo" },
        ],
        complete: false,
      });
    }
  });

  it("is complete once every step that can tick has, whatever the informational ones", () => {
    expect(pluginSetupGuide(plugin("a", true, { setupSteps: [info, paste(true), check(true)] }))?.complete).toBe(true);
    expect(pluginSetupGuide(plugin("a", true, { setupSteps: [info, paste(false), check(true)] }))?.complete).toBe(false);
  });

  it("is never complete with only informational steps, so it never hides them", () => {
    expect(pluginSetupGuide(plugin("a", true, { setupSteps: [info] }))?.complete).toBe(false);
  });
});
