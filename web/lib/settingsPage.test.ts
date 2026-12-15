import { describe, expect, it } from "vitest";
import { isServerSection, settingsHref, settingsNav, settingsSectionOf, SETTINGS_SECTIONS } from "./settingsPage";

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
  it("lists the sections in the nav's order: Personal, then Server (#64)", () => {
    expect(SETTINGS_SECTIONS.map((s) => `${s.group}:${s.label}`)).toEqual([
      "personal:AI",
      "personal:Profile",
      "personal:Brokers",
      "server:Market data",
      "server:Plugins",
      "server:Users",
      "server:Advanced",
    ]);
  });
});

describe("settingsNav (#64, ADR-0021)", () => {
  const shown = (admin: boolean | undefined) =>
    settingsNav(admin).map((g) => [g.label, g.sections.map((s) => s.label)]);

  it("gives an Admin both groups", () => {
    expect(shown(true)).toEqual([
      ["Personal", ["AI", "Profile", "Brokers"]],
      ["Server", ["Market data", "Plugins", "Users", "Advanced"]],
    ]);
  });

  it("never shows Server to a User who isn't an Admin, nor while that isn't known yet", () => {
    expect(shown(false)).toEqual([["Personal", ["AI", "Profile", "Brokers"]]]);
    expect(shown(undefined)).toEqual([["Personal", ["AI", "Profile", "Brokers"]]]);
  });
});

describe("isServerSection", () => {
  it("is true for the Server group's sections alone", () => {
    expect(SETTINGS_SECTIONS.filter((s) => isServerSection(s.id)).map((s) => s.id)).toEqual(["market-data", "plugins", "users", "advanced"]);
  });
});
