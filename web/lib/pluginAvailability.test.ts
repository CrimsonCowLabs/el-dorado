import { describe, expect, it, vi } from "vitest";
import { loadDisabledPlugins, offeredWidgets, pluginWidgetState } from "./pluginAvailability";
import type { WidgetDefinition } from "./widgetRegistry";

const Noop = () => null;
const def = (type: string, pluginId?: string): WidgetDefinition => ({
  type,
  title: type,
  menuLabel: type,
  component: Noop,
  symbolAware: false,
  defaultSize: { w: 4, h: 4 },
  pluginId,
});

const chart = def("chart");
const proverb = def("example-proverb", "example");
const other = def("other-widget", "other");

describe("pluginWidgetState", () => {
  it("always has a built-in available", () => {
    expect(pluginWidgetState(chart, undefined)).toBe("available");
    expect(pluginWidgetState(chart, new Set(["example"]))).toBe("available");
  });

  it("has a plugin's widget pending until the page knows whether its plugin is on", () => {
    expect(pluginWidgetState(proverb, undefined)).toBe("pending");
  });

  it("has a switched-off plugin's widget disabled, and a switched-on one available", () => {
    expect(pluginWidgetState(proverb, new Set(["example"]))).toBe("disabled");
    expect(pluginWidgetState(proverb, new Set(["other"]))).toBe("available");
  });
});

describe("offeredWidgets", () => {
  it("leaves a switched-off plugin's widgets out of the add-widget menu", () => {
    expect(offeredWidgets([chart, proverb, other], new Set(["example"]))).toEqual([chart, other]);
  });

  it("offers only built-ins until the page knows which plugins are on", () => {
    expect(offeredWidgets([chart, proverb], undefined)).toEqual([chart]);
  });
});

describe("loadDisabledPlugins", () => {
  it("asks the server nothing when no plugin has a widget", async () => {
    const get = vi.fn();
    expect(await loadDisabledPlugins([chart], get)).toEqual(new Set());
    expect(get).not.toHaveBeenCalled();
  });

  it("reads which plugins are switched off from the Plugins page's API", async () => {
    const get = vi.fn().mockResolvedValue({
      plugins: [
        { id: "example", name: "e", enabled: false, source: "stored", editable: true, settings: [] },
        { id: "other", name: "o", enabled: true, source: "default", editable: true, settings: [] },
      ],
    });
    expect(await loadDisabledPlugins([chart, proverb, other], get)).toEqual(new Set(["example"]));
    expect(get).toHaveBeenCalledWith("/api/settings/plugins");
  });

  // A Plugin with a page and no widget (ADR-0027, #146) still needs to know whether it is on.
  it("asks the server when a plugin has only a page", async () => {
    const get = vi.fn().mockResolvedValue({
      plugins: [{ id: "data", name: "d", enabled: false, source: "stored", editable: true, settings: [] }],
    });
    expect(await loadDisabledPlugins([chart, { pluginId: "data" }], get)).toEqual(new Set(["data"]));
  });

  it("treats every plugin as on if the server can't say, as before plugins could be switched off", async () => {
    const get = vi.fn().mockRejectedValue(new Error("HTTP 502"));
    expect(await loadDisabledPlugins([proverb], get)).toEqual(new Set());
  });
});
