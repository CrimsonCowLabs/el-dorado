import { describe, expect, it } from "vitest";
import { settingsHref, settingsSectionOf, SETTINGS_SECTIONS } from "./settingsPage";

// The Settings page (#51, ADR-0018): which section a URL shows, and each section's URL.

describe("settingsHref", () => {
  it("is the page itself with no section, and /settings/<section> for one", () => {
    expect(settingsHref()).toBe("/settings");
    expect(settingsHref("ai")).toBe("/settings/ai");
    expect(settingsHref("market-data")).toBe("/settings/market-data");
  });

  it("puts the Plugins section at the Plugins page's URL", () => {
    expect(settingsHref("plugins")).toBe("/settings/plugins");
  });
});

describe("settingsSectionOf", () => {
  it("names the section a URL shows", () => {
    expect(settingsSectionOf("/settings/ai")).toBe("ai");
    expect(settingsSectionOf("/settings/advanced")).toBe("advanced");
    expect(settingsSectionOf("/settings/profile/")).toBe("profile");
  });

  it("puts every Plugins page URL in the Plugins section", () => {
    expect(settingsSectionOf("/settings/plugins")).toBe("plugins");
    expect(settingsSectionOf("/settings/plugins/market-data")).toBe("plugins");
    expect(settingsSectionOf("/settings/plugins/%40acme%2Fx")).toBe("plugins");
  });

  it("shows the first section at /settings", () => {
    expect(settingsSectionOf("/settings")).toBe("ai");
  });

  it("names no section for anything else", () => {
    expect(settingsSectionOf("/settings/nope")).toBeUndefined();
    expect(settingsSectionOf("/")).toBeUndefined();
    expect(settingsSectionOf("/settingsx")).toBeUndefined();
  });
});

describe("SETTINGS_SECTIONS", () => {
  it("lists a section for each part of the old modal, in the nav's order", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual(["AI", "Market data", "Advanced", "Profile", "Plugins"]);
  });
});
