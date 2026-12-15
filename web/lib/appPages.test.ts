import { describe, expect, it } from "vitest";
import { APP_PAGES, appPageOf, nextMenuIndex } from "./appPages";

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

describe("nextMenuIndex, the user menu's arrow keys", () => {
  it("moves down and up, wrapping at either end", () => {
    expect(nextMenuIndex("ArrowDown", 0, 4)).toBe(1);
    expect(nextMenuIndex("ArrowDown", 3, 4)).toBe(0);
    expect(nextMenuIndex("ArrowUp", 0, 4)).toBe(3);
    expect(nextMenuIndex("ArrowUp", 2, 4)).toBe(1);
  });

  it("goes to the first or last item on Home and End, and from nowhere on an arrow", () => {
    expect(nextMenuIndex("Home", 2, 4)).toBe(0);
    expect(nextMenuIndex("End", 0, 4)).toBe(3);
    expect(nextMenuIndex("ArrowDown", -1, 4)).toBe(0);
    expect(nextMenuIndex("ArrowUp", -1, 4)).toBe(3);
  });

  it("ignores other keys", () => {
    expect(nextMenuIndex("a", 1, 4)).toBeNull();
  });
});
