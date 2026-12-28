import { describe, expect, it, vi } from "vitest";
import type { WebPluginEntry } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createWidgetRegistry, type WidgetDefinition } from "./widgetRegistry";
import { registerWebPlugins } from "./pluginLoader";
import type { LoadedPluginPage } from "./pluginPages";
import type { LoadedPluginTourStep } from "./tour";

const Noop = () => null;

const BUILTIN: WidgetDefinition = { type: "chart", title: "Chart", menuLabel: "CHART", component: Noop, symbolAware: true, defaultSize: { w: 7, h: 12 } };

function widget(type: string) {
  return { type, title: type, menuLabel: type.toUpperCase(), component: Noop, symbolAware: false, defaultSize: { w: 4, h: 6 } };
}

function setup() {
  const registry = createWidgetRegistry();
  registry.register(BUILTIN);
  const log = vi.fn<(line: string) => void>();
  const tourSteps: LoadedPluginTourStep[] = [];
  const pages: LoadedPluginPage[] = [];
  const load = (plugins: { name: string; id: string; entry: unknown }[]) =>
    registerWebPlugins(plugins, {
      registerWidget: registry.register,
      getWidget: registry.get,
      registerTourStep: (step) => tourSteps.push(step),
      registerPage: (page) => pages.push(page),
      log,
    });
  return { registry, log, load, tourSteps, pages };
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

  // Plugin API 2.12.0 (#147): every plugin reads daily Price Bars through the one paced reader.
  it("gives every plugin the same dailyPriceBars reader", async () => {
    const reader = vi.fn(async (symbol: string) => ({ status: "no_price_data" as const, symbol }));
    const readers: unknown[] = [];
    const entry: WebPluginEntry = (api) => {
      readers.push(api.dailyPriceBars);
      void api.dailyPriceBars("spy", { from: "2020-01-02" });
    };
    registerWebPlugins(
      [
        { name: "a", id: "a", entry },
        { name: "b", id: "b", entry },
      ],
      { registerWidget: vi.fn(), getWidget: () => undefined, registerTourStep: vi.fn(), registerPage: vi.fn(), log: vi.fn(), dailyPriceBars: reader }
    );

    expect(readers).toEqual([reader, reader]);
    expect(reader).toHaveBeenCalledWith("spy", { from: "2020-01-02" });
  });

  // So the workspace can tell which widgets belong to a switched-off Plugin (ADR-0010, eodgooch/OpenTerminal#176).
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

// Plugin tour steps (Plugin API 1.1.0, ADR-0010, eodgooch/OpenTerminal#178).
describe("registerWebPlugins: tour steps", () => {
  const step = { id: "reload", target: "example-reload", title: "Another proverb", body: "Click ANOTHER." };

  it("hands on a plugin's step, namespaced by its plugin, with its one widget for Add it now", () => {
    const entry: WebPluginEntry = (api) => {
      api.registerWidget(widget("example-proverb"));
      api.registerTourStep(step);
    };
    const { load, tourSteps, log } = setup();
    expect(load([{ name: "@acme/example", id: "example", entry }])).toEqual(["@acme/example"]);
    expect(tourSteps).toEqual([
      { id: "example.reload", target: "example-reload", title: "Another proverb", body: "Click ANOTHER.", widget: "example-proverb", pluginId: "example" },
    ]);
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps a plugin's steps in the order it registered them", () => {
    const entry: WebPluginEntry = (api) => {
      api.registerTourStep({ ...step, id: "b" });
      api.registerWidget(widget("example-proverb"));
      api.registerTourStep({ ...step, id: "a" });
    };
    const { load, tourSteps } = setup();
    load([{ name: "x", id: "example", entry }]);
    expect(tourSteps.map((s) => s.id)).toEqual(["example.b", "example.a"]);
  });

  it("offers no Add it now when the plugin has several widgets, since it can't tell which holds the target", () => {
    const entry: WebPluginEntry = (api) => {
      api.registerWidget(widget("one"));
      api.registerWidget(widget("two"));
      api.registerTourStep(step);
    };
    const { load, tourSteps } = setup();
    load([{ name: "x", id: "x", entry }]);
    expect(tourSteps).toHaveLength(1);
    expect(tourSteps[0].widget).toBeUndefined();
  });

  it("ignores any widget or pluginId the plugin passes itself", () => {
    const entry: WebPluginEntry = (api) => {
      api.registerWidget(widget("mine"));
      api.registerTourStep({ ...step, widget: "chart", pluginId: "spoofed", needsLlmProvider: true } as never);
    };
    const { load, tourSteps } = setup();
    load([{ name: "x", id: "x", entry }]);
    expect(tourSteps[0]).toEqual({ ...step, id: "x.reload", widget: "mine", pluginId: "x" });
  });

  it.each([
    ["a step with no widget of the plugin's own to point into", (api: Parameters<WebPluginEntry>[0]) => api.registerTourStep(step), /needs a widget/],
    [
      "a repeated step id",
      (api: Parameters<WebPluginEntry>[0]) => {
        api.registerWidget(widget("w"));
        api.registerTourStep(step);
        api.registerTourStep(step);
      },
      /Tour step "reload" is already registered/,
    ],
    [
      "a step missing its title",
      (api: Parameters<WebPluginEntry>[0]) => {
        api.registerWidget(widget("w"));
        api.registerTourStep({ ...step, title: "" });
      },
      /title/,
    ],
  ])("fails the plugin, keeping none of its widgets or steps, for %s", (_name, entry, message) => {
    const { load, tourSteps, registry, log } = setup();
    expect(load([{ name: "bad", id: "bad", entry }])).toEqual([]);
    expect(tourSteps).toEqual([]);
    expect(registry.get("w")).toBeUndefined();
    expect(log.mock.calls[0][0]).toMatch(message);
  });
});

// A Plugin page (Plugin API 2.12.0, ADR-0027, #146).
describe("registerWebPlugins: pages", () => {
  it("hands on a plugin's page with its plugin's id, alongside its widgets", () => {
    const entry: WebPluginEntry = (api) => {
      api.registerWidget(widget("example-proverb"));
      api.registerPage({ label: "Proverbs", component: Noop });
    };
    const { registry, pages, log, load } = setup();
    expect(load([{ name: "@acme/example", id: "example", entry }])).toEqual(["@acme/example"]);
    expect(pages).toEqual([{ pluginId: "example", label: "Proverbs", component: Noop }]);
    expect(registry.get("example-proverb")).toBeDefined();
    expect(log).not.toHaveBeenCalled();
  });

  it("loads a plugin with a page and no widgets", () => {
    const { pages, load } = setup();
    load([{ name: "pages-only", id: "pages-only", entry: ((api) => api.registerPage({ label: "Data", component: Noop })) satisfies WebPluginEntry }]);
    expect(pages.map((p) => p.pluginId)).toEqual(["pages-only"]);
  });

  it("loads a plugin built for 2.11.0, which registers no page, unchanged", () => {
    const { registry, pages, log, load } = setup();
    load([{ name: "old", id: "old", entry: ((api) => api.registerWidget(widget("old-widget"))) satisfies WebPluginEntry }]);
    expect(registry.get("old-widget")).toBeDefined();
    expect(pages).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("ignores any pluginId the plugin passes itself", () => {
    const { pages, load } = setup();
    load([{ name: "x", id: "x", entry: ((api) => api.registerPage({ label: "X", component: Noop, pluginId: "y" } as never)) satisfies WebPluginEntry }]);
    expect(pages).toEqual([{ pluginId: "x", label: "X", component: Noop }]);
  });

  it.each([
    ["a second page", (api: Parameters<WebPluginEntry>[0]) => {
      api.registerPage({ label: "One", component: Noop });
      api.registerPage({ label: "Two", component: Noop });
    }, "A plugin may register only one page"],
    ["an empty label", (api: Parameters<WebPluginEntry>[0]) => api.registerPage({ label: " ", component: Noop }), "A page's label must be a non-empty string"],
    ["no component", (api: Parameters<WebPluginEntry>[0]) => api.registerPage({ label: "X" } as never), "A page's component must be a React component"],
    ["no definition", (api: Parameters<WebPluginEntry>[0]) => api.registerPage(undefined as never), "A page's label must be a non-empty string"],
  ])("fails only the plugin that registers %s, with one log line, keeping none of its widgets", (_name, register, message) => {
    const bad: WebPluginEntry = (api) => {
      api.registerWidget(widget("bad-widget"));
      register(api);
    };
    const good: WebPluginEntry = (api) => api.registerPage({ label: "Good", component: Noop });
    const { registry, pages, log, load } = setup();
    expect(load([{ name: "bad", id: "bad", entry: bad }, { name: "good", id: "good", entry: good }])).toEqual(["good"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(`[plugins] Skipping plugin "bad": its web entry failed: ${message}`);
    expect(registry.get("bad-widget")).toBeUndefined();
    expect(pages.map((p) => p.pluginId)).toEqual(["good"]);
  });
});
