import { FIXED_SETTINGS_ITEMS, MARKET_DATA_ORDER_KINDS } from "@crimsoncowlabs/el-dorado-settings-catalogue";
import { MARKET_DATA_KINDS } from "@crimsoncowlabs/el-dorado-plugin-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memorySettingsStore, SETTINGS, setPluginEnabled, setSettingsStore, type SettingDefinition } from "./config.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import { definePluginSetting } from "./plugins/settings.js";
import { settingsItemsFor } from "./settingsCatalogue.js";

// The settings catalogue on the server (#219): the items a User sees, with each item's Settings
// and which of them are secret, from the catalogue the Settings board renders from.

const loaded = (over: Partial<LoadedPlugin> & { id: string }): LoadedPlugin => ({
  name: `@crimsoncowlabs/el-dorado-plugin-${over.id}`,
  description: "",
  enabledByDefault: true,
  settings: [],
  trades: false,
  ...over,
});

const tastytrade = loaded({
  id: "tastytrade",
  trades: true,
  settings: [
    definePluginSetting({ key: "username", label: "Username", type: "text", perUser: true }),
    definePluginSetting({ key: "password", label: "Password", type: "secret", perUser: true }),
    definePluginSetting({ key: "client_secret", label: "Client secret", type: "secret" }),
  ],
});
const news = loaded({ id: "news", settings: [definePluginSetting({ key: "feed", label: "Feed", type: "text" })] });

const admin = { id: 1, role: "admin" as const };
const user = { id: 2, role: "user" as const };

beforeEach(() => setSettingsStore(memorySettingsStore()));
afterEach(() => setSettingsStore(null));

describe("settingsItemsFor", () => {
  it("gives a User who isn't an Admin the Personal items alone, a Broker's among them", () => {
    const items = settingsItemsFor(user, [tastytrade, news]);
    expect(items.every((i) => i.group === "personal")).toBe(true);
    expect(items.map((i) => i.id)).toEqual([
      "llm-provider",
      "llm-advanced",
      "trading-switch",
      "brokers/tastytrade",
      "alert-delivery",
      "passkeys",
      "password",
      "sessions",
      "api-tokens",
    ]);
  });

  it("gives an Admin the Server items too, a Plugin item for each installed Plugin", () => {
    const ids = settingsItemsFor(admin, [tastytrade, news]).map((i) => i.id);
    expect(ids).toContain("plugins/tastytrade");
    expect(ids).toContain("plugins/news");
    expect(ids.slice(-5)).toEqual(["license-key", "sign-up", "users", "shared-ai", "bargo"]);
  });

  it("marks a Plugin Setting declared secret as secret, the User's own on the Broker item and the server's on the Plugin item", () => {
    const items = settingsItemsFor(admin, [tastytrade]);
    const broker = items.find((i) => i.id === "brokers/tastytrade");
    expect(broker?.settings.map((s) => (s.kind === "plugin" ? [s.key, s.secret] : [s.kind, s.secret]))).toEqual([
      ["username", false],
      ["password", true],
      ["trade-grant", false],
    ]);
    const plugin = items.find((i) => i.id === "plugins/tastytrade");
    expect(plugin?.name).toBe("tastytrade Plugin");
    expect(plugin?.href).toBe("/settings/plugins/tastytrade");
    expect(plugin?.settings.map((s) => (s.kind === "plugin" ? [s.key, s.secret] : [s.kind, s.secret]))).toEqual([
      ["plugin-enabled", false],
      ["client_secret", true],
    ]);
  });

  it("has no Broker item for a Broker Plugin switched off, as the board shows none", () => {
    setPluginEnabled("tastytrade", false);
    const ids = settingsItemsFor(admin, [tastytrade]).map((i) => i.id);
    expect(ids).not.toContain("brokers/tastytrade");
    expect(ids).toContain("plugins/tastytrade");
  });

  it("never carries a value", () => {
    const text = JSON.stringify(settingsItemsFor(admin, [tastytrade, news]));
    expect(text).not.toMatch(/"value"|"last4"|"set"/);
  });
});

describe("the catalogue's core Settings", () => {
  const held = FIXED_SETTINGS_ITEMS.flatMap((item) =>
    item.settings.flatMap((s) => (s.kind === "core" ? [{ item, name: s.name, secret: s.secret }] : []))
  );

  it("holds every Setting the UI can change, each in one item, and nothing else", () => {
    expect(held.map((h) => h.name).sort()).toEqual(Object.keys(SETTINGS).sort());
  });

  it("marks secret exactly the Settings that are secret", () => {
    const definitions: Record<string, SettingDefinition> = SETTINGS;
    for (const h of held) expect(h.secret, h.name).toBe(definitions[h.name].secret === true);
  });

  it("puts each User's own Settings in Personal items and the server's in Server items", () => {
    const definitions: Record<string, SettingDefinition> = SETTINGS;
    for (const h of held) expect(h.item.group, h.name).toBe(definitions[h.name].perUser ? "personal" : "server");
  });
});

describe("the Market data order's Settings", () => {
  it("are the Plugin API's data kinds", () => {
    expect(MARKET_DATA_ORDER_KINDS.map((k) => k.dataKind)).toEqual([...MARKET_DATA_KINDS]);
  });
});
