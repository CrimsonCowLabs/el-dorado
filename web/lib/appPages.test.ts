import { describe, expect, it } from "vitest";
import { APP_PAGES, appPageOf, appTabOf, appTabs, isHere, normalizePath } from "./appPages";

describe("the TopBar's tabs (#52, ADR-0018)", () => {
  it("are Workspace, Accounts and Settings, in that order, each at its route", () => {
    expect(APP_PAGES.map((p) => [p.label, p.href])).toEqual([
      ["Workspace", "/"],
      ["Accounts", "/accounts"],
      ["Settings", "/settings"],
    ]);
  });

  it("mark the page a path belongs to, every Settings section and Plugin URL included", () => {
    expect(appPageOf("/")).toBe("workspace");
    expect(appPageOf("/accounts")).toBe("accounts");
    expect(appPageOf("/accounts/")).toBe("accounts");
    expect(appPageOf("/settings")).toBe("settings");
    expect(appPageOf("/settings/ai")).toBe("settings");
    expect(appPageOf("/settings/plugins/tastytrade")).toBe("settings");
  });

  it("mark none for a path that is no page of theirs", () => {
    expect(appPageOf("/sign-in")).toBeUndefined();
    expect(appPageOf("/accountsx")).toBeUndefined();
    expect(appPageOf("/settingsx")).toBeUndefined();
  });
});

describe("isHere, whether a link stays on the URL shown", () => {
  it("ignores trailing slashes, keeping / itself", () => {
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("/settings/")).toBe("/settings");
    expect(isHere("/", "/")).toBe(true);
    expect(isHere("/settings", "/settings/")).toBe(true);
  });

  it("tells /settings and /settings/ai apart, separate routes", () => {
    expect(isHere("/settings", "/settings/ai")).toBe(false);
    expect(isHere("/", "/accounts")).toBe(false);
  });
});

// A Plugin page's tab (Plugin API 2.12.0, ADR-0027, #146).
describe("the TopBar's tabs with Plugin pages", () => {
  it("follow the built-in pages, one per shown Plugin page, at /p/<plugin id>", () => {
    expect(appTabs([{ pluginId: "example", label: "Proverbs" }]).map((t) => [t.id, t.label, t.href])).toEqual([
      ["workspace", "Workspace", "/"],
      ["accounts", "Accounts", "/accounts"],
      ["settings", "Settings", "/settings"],
      ["page:example", "Proverbs", "/p/example"],
    ]);
    expect(appTabs([])).toEqual(APP_PAGES);
  });

  it("mark a Plugin page's tab on every path below it, and the built-ins' as before", () => {
    expect(appTabOf("/p/example")).toBe("page:example");
    expect(appTabOf("/p/example/topic/risk")).toBe("page:example");
    expect(appTabOf("/settings/ai")).toBe("settings");
    expect(appTabOf("/sign-in")).toBeUndefined();
  });
});
