import { describe, expect, it } from "vitest";
import { matchPaletteCommands } from "./paletteCommands";

describe("matchPaletteCommands", () => {
  it("offers no command before anything is typed, so Enter on an empty palette does nothing", () => {
    expect(matchPaletteCommands("")).toEqual([]);
  });

  it("finds Settings by typing the start of its name, in any case", () => {
    expect(matchPaletteCommands("sett").map((c) => c.id)).toEqual(["settings"]);
    expect(matchPaletteCommands("  SETTINGS ").map((c) => c.id)).toEqual(["settings"]);
  });

  it("opens the Settings page, not a modal (#51)", () => {
    expect(matchPaletteCommands("settings")[0].href).toBe("/settings");
  });

  it("goes to each page under the TopBar's tabs: Workspace, Accounts and Settings (#52)", () => {
    expect(matchPaletteCommands("work").map((c) => [c.id, c.href])).toEqual([["workspace", "/"]]);
    expect(matchPaletteCommands("Acc").map((c) => [c.id, c.href])).toEqual([["accounts", "/accounts"]]);
    expect(matchPaletteCommands("settings").map((c) => [c.id, c.href])).toEqual([["settings", "/settings"]]);
  });

  it("finds Take the tour by typing the start of its name", () => {
    expect(matchPaletteCommands("take").map((c) => c.id)).toEqual(["tour"]);
    expect(matchPaletteCommands("Take the tour").map((c) => c.id)).toEqual(["tour"]);
    expect(matchPaletteCommands("TA")).toEqual([]);
  });

  it("finds the Plugins page, and each installed Plugin's item on it, by typing the start of Plugins (eodgooch/OpenTerminal#252)", () => {
    const plugins = [
      { id: "example", name: "@crimsoncowlabs/el-dorado-plugin-example" },
      { id: "tastytrade", name: "@crimsoncowlabs/el-dorado-plugin-tastytrade" },
    ];
    const found = matchPaletteCommands("plug", plugins);
    expect(found.map((c) => c.label)).toEqual([
      "Plugins",
      "Plugins: @crimsoncowlabs/el-dorado-plugin-example",
      "Plugins: @crimsoncowlabs/el-dorado-plugin-tastytrade",
    ]);
    expect(found.map((c) => c.href)).toEqual([
      "/settings/plugins",
      "/settings/plugins/example",
      "/settings/plugins/tastytrade",
    ]);
    expect(matchPaletteCommands("plugins: @crimsoncowlabs/el-dorado-plugin-t", plugins).map((c) => c.href)).toEqual([
      "/settings/plugins/tastytrade",
    ]);
  });

  it("offers the Plugins page with no Plugins installed", () => {
    expect(matchPaletteCommands("Plugins").map((c) => c.label)).toEqual(["Plugins"]);
  });

  it("stays out of the way of short ticker searches", () => {
    expect(matchPaletteCommands("SE")).toEqual([]);
  });

  it("offers no Plugins command to a User who isn't an Admin (#64)", () => {
    const plugins = [{ id: "paper-broker", name: "@crimsoncowlabs/el-dorado-plugin-paper-broker" }];
    expect(matchPaletteCommands("plug", plugins, false)).toEqual([]);
    expect(matchPaletteCommands("sett", plugins, false).map((c) => c.id)).toEqual(["settings"]);
    expect(matchPaletteCommands("AAPL")).toEqual([]);
  });

  // A Plugin page's command (Plugin API 2.12.0, ADR-0027, #146), for every User, not only an Admin.
  it("opens each shown Plugin page by typing the start of its label", () => {
    const pages = [{ pluginId: "example", label: "Proverbs" }];
    expect(matchPaletteCommands("prov", [], true, pages).map((c) => [c.id, c.label, c.href])).toEqual([
      ["page:example", "Proverbs", "/p/example"],
    ]);
    expect(matchPaletteCommands("prov", [], false, pages).map((c) => c.id)).toEqual(["page:example"]);
    expect(matchPaletteCommands("prov")).toEqual([]);
  });

  it("lists Plugin pages after the built-in pages", () => {
    const pages = [{ pluginId: "example", label: "Settled trades" }];
    expect(matchPaletteCommands("sett", [], true, pages).map((c) => c.id)).toEqual(["settings", "page:example"]);
  });
});
