import { describe, expect, it } from "vitest";
import { buildPluginsUpdate, describePluginSource, disabledPluginIds, isPluginOnInForm, type PluginView } from "./pluginSettings";

const plugin = (id: string, enabled: boolean, source: PluginView["source"] = "default"): PluginView => ({
  id,
  name: `@acme/plugin-${id}`,
  enabled,
  source,
  editable: source !== "env",
});

describe("isPluginOnInForm", () => {
  it("shows the draft's choice, else what the server says", () => {
    expect(isPluginOnInForm(plugin("a", true), {})).toBe(true);
    expect(isPluginOnInForm(plugin("a", true), { a: false })).toBe(false);
  });
});

describe("buildPluginsUpdate", () => {
  it("sends nothing with no edits", () => {
    expect(buildPluginsUpdate([plugin("a", true)], {})).toEqual({});
  });

  it("sends each plugin switched away from what the server has, keyed by id", () => {
    const plugins = [plugin("a", true), plugin("b", false, "stored"), plugin("c", true)];
    expect(buildPluginsUpdate(plugins, { a: false, b: true, c: true })).toEqual({ a: { enabled: false }, b: { enabled: true } });
  });

  it("never sends a plugin switched by environment, or one the server didn't list", () => {
    expect(buildPluginsUpdate([plugin("a", true, "env")], { a: false, gone: false })).toEqual({});
  });
});

describe("describePluginSource", () => {
  it("says where its on/off state comes from", () => {
    expect(describePluginSource(plugin("a", true, "env"))).toBe("set by environment");
    expect(describePluginSource(plugin("a", false, "stored"))).toBe("saved");
    expect(describePluginSource(plugin("a", true, "default"))).toBe("default");
  });
});

describe("disabledPluginIds", () => {
  it("is the ids of the plugins switched off", () => {
    expect(disabledPluginIds([plugin("a", true), plugin("b", false), plugin("c", false, "env")])).toEqual(new Set(["b", "c"]));
  });
});
