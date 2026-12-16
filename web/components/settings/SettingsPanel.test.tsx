import { describe, expect, it } from "vitest";
import { settingsPanelOf } from "./SettingsPanel";
import { PERSONAL_ITEMS, SERVER_ITEMS } from "../../lib/settingsBoard";

// Which panel each item has (#85): its own Settings with one Save, a Broker's own, an instant
// item with no Save, or, until #86, the Plugins page or Users at that item.

describe("settingsPanelOf", () => {
  it("gives every fixed item a panel", () => {
    for (const id of [...PERSONAL_ITEMS, ...SERVER_ITEMS]) expect(settingsPanelOf(id), id).toBeDefined();
  });

  it("gives each item with Settings saved by PUT /api/settings a panel of its own with a Save", () => {
    for (const id of ["llm-provider", "llm-advanced", "trading-switch", "finnhub", "shared-ai", "bargo"]) {
      expect(settingsPanelOf(id), id).toEqual({ kind: "draft" });
    }
  });

  it("gives each Broker its own panel", () => {
    expect(settingsPanelOf("brokers/tastytrade")).toEqual({ kind: "broker", pluginId: "tastytrade" });
  });

  it("keeps the items that act straight away, with no Save", () => {
    for (const id of ["passkeys", "password", "sessions", "api-tokens"]) {
      expect(settingsPanelOf(id)).toEqual({ kind: "instant", item: id });
    }
  });

  it("opens the Plugins page's items at that item, and Users for Sign-up and Users, until #86", () => {
    expect(settingsPanelOf("plugins/tastytrade")).toEqual({ kind: "plugins", pluginsItem: "tastytrade" });
    expect(settingsPanelOf("market-data-order")).toEqual({ kind: "plugins", pluginsItem: "market-data" });
    expect(settingsPanelOf("license-key")).toEqual({ kind: "plugins", pluginsItem: "license-key" });
    expect(settingsPanelOf("sign-up")).toEqual({ kind: "users" });
    expect(settingsPanelOf("users")).toEqual({ kind: "users" });
  });

  it("has none for an id that is no item", () => {
    expect(settingsPanelOf("nope")).toBeUndefined();
  });
});
