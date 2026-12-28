import { describe, expect, it } from "vitest";
import { pluginPageHref, pluginPageOf, shownPluginPages, type LoadedPluginPage } from "./pluginPages";

// Plugin pages (Plugin API 2.12.0, ADR-0027, #146): served at /p/<plugin id> and every path below it.

const Noop = () => null;
const page = (pluginId: string): LoadedPluginPage => ({ pluginId, label: pluginId, component: Noop });

describe("pluginPageHref", () => {
  it("is /p/<plugin id> at the page's root", () => {
    expect(pluginPageHref("example")).toBe("/p/example");
    expect(pluginPageHref("example", "")).toBe("/p/example");
    expect(pluginPageHref("example", "/")).toBe("/p/example");
  });

  it("puts a view's path and query under the page's root", () => {
    expect(pluginPageHref("example", "/topic/risk")).toBe("/p/example/topic/risk");
    expect(pluginPageHref("example", "topic/risk")).toBe("/p/example/topic/risk");
    expect(pluginPageHref("example", "/topic/risk?sort=new")).toBe("/p/example/topic/risk?sort=new");
    expect(pluginPageHref("example", "?sort=new")).toBe("/p/example?sort=new");
  });
});

describe("pluginPageOf", () => {
  it("names the Plugin and the path below the page's root", () => {
    expect(pluginPageOf("/p/example")).toEqual({ pluginId: "example", path: [] });
    expect(pluginPageOf("/p/example/")).toEqual({ pluginId: "example", path: [] });
    expect(pluginPageOf("/p/example/topic/risk")).toEqual({ pluginId: "example", path: ["topic", "risk"] });
  });

  it("decodes each segment of the path", () => {
    expect(pluginPageOf("/p/example/member/Nancy%20Pelosi")).toEqual({ pluginId: "example", path: ["member", "Nancy Pelosi"] });
    expect(pluginPageOf("/p/example/a%2Fb")).toEqual({ pluginId: "example", path: ["a/b"] });
    expect(pluginPageOf("/p/example/%E0%A4%A")).toEqual({ pluginId: "example", path: ["%E0%A4%A"] });
  });

  it("is undefined outside /p/<plugin id>", () => {
    for (const path of ["/", "/accounts", "/p", "/p/", "/plugins/example", "/settings/plugins/example"]) {
      expect(pluginPageOf(path)).toBeUndefined();
    }
  });
});

describe("shownPluginPages", () => {
  it("offers none until the page knows which Plugins are switched off", () => {
    expect(shownPluginPages([page("example")], undefined)).toEqual([]);
  });

  it("leaves out a switched-off Plugin's page, keeping the order", () => {
    expect(shownPluginPages([page("a"), page("b"), page("c")], new Set(["b"])).map((p) => p.pluginId)).toEqual(["a", "c"]);
  });
});
