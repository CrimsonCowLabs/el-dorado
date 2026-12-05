import { describe, expect, it, vi } from "vitest";
import type { WebPluginEntry } from "@openterminal/plugin-api";
import { createWidgetRegistry, type WidgetDefinition } from "./widgetRegistry";
import { registerWebPlugins } from "./pluginLoader";

const Noop = () => null;

const BUILTIN: WidgetDefinition = { type: "chart", title: "Chart", menuLabel: "CHART", component: Noop, symbolAware: true, defaultSize: { w: 7, h: 12 } };

function widget(type: string) {
  return { type, title: type, menuLabel: type.toUpperCase(), component: Noop, symbolAware: false, defaultSize: { w: 4, h: 6 } };
}

function setup() {
  const registry = createWidgetRegistry();
  registry.register(BUILTIN);
  const log = vi.fn<(line: string) => void>();
  const load = (plugins: { name: string; id: string; entry: unknown }[]) =>
    registerWebPlugins(plugins, { registerWidget: registry.register, getWidget: registry.get, log });
  return { registry, log, load };
}

describe("registerWebPlugins", () => {
  it("with no plugins, leaves the built-ins alone and logs nothing", () => {
    const { registry, log, load } = setup();
    expect(load([])).toEqual([]);
    expect(registry.list()).toEqual([BUILTIN]);
    expect(log).not.toHaveBeenCalled();
  });

  it("registers a plugin's widget after the built-ins, giving it the URL of its own routes", () => {
    let routePath = "";
    const entry: WebPluginEntry = (api) => {
      routePath = api.routePath("/proverb");
      api.registerWidget(widget("example-proverb"));
    };
    const { registry, log, load } = setup();

    expect(load([{ name: "@acme/example", id: "example", entry }])).toEqual(["@acme/example"]);
    expect(registry.list().map((d) => d.type)).toEqual(["chart", "example-proverb"]);
    expect(registry.get("example-proverb")?.menuLabel).toBe("EXAMPLE-PROVERB");
    expect(routePath).toBe("/api/plugins/example/proverb");
    expect(log).not.toHaveBeenCalled();
  });

  // So the workspace can tell which widgets belong to a switched-off Plugin (ADR-0010, #176).
  it("records which plugin each of its widgets belongs to, even if the plugin claims another", () => {
    const entry: WebPluginEntry = (api) => api.registerWidget({ ...widget("example-proverb"), pluginId: "spoofed" } as never);
    const { registry, load } = setup();
    load([{ name: "@acme/example", id: "example", entry }]);
    expect(registry.get("example-proverb")?.pluginId).toBe("example");
    expect(registry.get("chart")?.pluginId).toBeUndefined();
  });

  it("skips a plugin whose entry throws, with one log line, keeping nothing it registered, and loads the next", () => {
    const throws: WebPluginEntry = (api) => {
      api.registerWidget(widget("half"));
      throw new Error("boom\nmore");
    };
    const ok: WebPluginEntry = (api) => api.registerWidget(widget("ok"));
    const { registry, log, load } = setup();

    expect(load([{ name: "bad", id: "bad", entry: throws }, { name: "good", id: "good", entry: ok }])).toEqual(["good"]);
    expect(registry.get("half")).toBeUndefined();
    expect(registry.get("ok")).toBeDefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe('[plugins] Skipping plugin "bad": its web entry failed: boom more');
  });

  it("fails a plugin whose widget type collides with a built-in, leaving the built-in in place", () => {
    const clash: WebPluginEntry = (api) => {
      api.registerWidget(widget("fine"));
      api.registerWidget(widget("chart"));
    };
    const { registry, log, load } = setup();

    expect(load([{ name: "clash", id: "clash", entry: clash }])).toEqual([]);
    expect(registry.get("chart")).toBe(BUILTIN);
    expect(registry.get("fine")).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"clash": its web entry failed: Widget type "chart" is already registered/);
  });

  it("skips an entry whose default export isn't a function", () => {
    const { log, load } = setup();
    expect(load([{ name: "odd", id: "odd", entry: { nope: true } }])).toEqual([]);
    expect(log.mock.calls[0][0]).toMatch(/"odd": .*default export must be a function/);
  });
});
