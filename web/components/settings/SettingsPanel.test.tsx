import { describe, expect, it } from "vitest";
import { settingsPanelOf } from "./SettingsPanel";
import { PERSONAL_ITEMS, SERVER_ITEMS } from "../../lib/settingsBoard";

// Until each item has a panel of its own (#85, #86), an item's panel is the section component
// that holds it (#84).

describe("settingsPanelOf", () => {
  it("gives every fixed item a section", () => {
    for (const id of [...PERSONAL_ITEMS, ...SERVER_ITEMS]) expect(settingsPanelOf(id), id).toBeDefined();
  });

  it("puts each item in the section that held it", () => {
    expect(settingsPanelOf("llm-provider")).toEqual({ section: "ai" });
    expect(settingsPanelOf("llm-advanced")).toEqual({ section: "ai" });
    expect(settingsPanelOf("trading-switch")).toEqual({ section: "brokers" });
    expect(settingsPanelOf("brokers/tastytrade")).toEqual({ section: "brokers" });
    for (const id of ["passkeys", "password", "sessions", "api-tokens"]) expect(settingsPanelOf(id)).toEqual({ section: "profile" });
    expect(settingsPanelOf("finnhub")).toEqual({ section: "market-data" });
    expect(settingsPanelOf("sign-up")).toEqual({ section: "users" });
    expect(settingsPanelOf("users")).toEqual({ section: "users" });
    expect(settingsPanelOf("shared-ai")).toEqual({ section: "advanced" });
    expect(settingsPanelOf("bargo")).toEqual({ section: "advanced" });
  });

  it("opens the Plugins page's items at that item", () => {
    expect(settingsPanelOf("plugins/tastytrade")).toEqual({ section: "plugins", pluginsItem: "tastytrade" });
    expect(settingsPanelOf("market-data-order")).toEqual({ section: "plugins", pluginsItem: "market-data" });
    expect(settingsPanelOf("license-key")).toEqual({ section: "plugins", pluginsItem: "license-key" });
  });

  it("has none for an id that is no item", () => {
    expect(settingsPanelOf("nope")).toBeUndefined();
  });
});
