import { describe, expect, it } from "vitest";
import { settingsPanelOf } from "./SettingsPanel";
import { PERSONAL_ITEMS, SERVER_ITEMS } from "../../lib/settingsBoard";

// Which panel each item has (#85): its own Settings with one Save, a Broker's own, an instant
// item with no Save, a Plugin's, the Market data order's, Sign-up's or Users' (#86).

describe("settingsPanelOf", () => {
  it("gives every fixed item a panel", () => {
    for (const id of [...PERSONAL_ITEMS, ...SERVER_ITEMS]) expect(settingsPanelOf(id), id).toBeDefined();
  });

  it("gives each item with Settings saved by PUT /api/settings a panel of its own with a Save", () => {
    for (const id of ["llm-provider", "llm-advanced", "trading-switch", "finnhub", "license-key", "shared-ai", "bargo"]) {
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

  it("gives each Plugin, the Market data order, Sign-up and Users a panel of its own (#86)", () => {
    expect(settingsPanelOf("plugins/tastytrade")).toEqual({ kind: "plugin", pluginId: "tastytrade" });
    expect(settingsPanelOf("market-data-order")).toEqual({ kind: "market-data" });
    expect(settingsPanelOf("sign-up")).toEqual({ kind: "sign-up" });
    expect(settingsPanelOf("users")).toEqual({ kind: "users" });
  });

  it("has none for an id that is no item", () => {
    expect(settingsPanelOf("nope")).toBeUndefined();
  });
});
