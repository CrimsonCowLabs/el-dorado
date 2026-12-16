import { describe, expect, it } from "vitest";
import { settingsHref } from "./settingsPage";

// The Settings page (#51, ADR-0018): each of today's sections' URL.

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
