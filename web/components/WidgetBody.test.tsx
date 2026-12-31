import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import WidgetBody, { widgetTitle } from "./WidgetBody";
import { registerWidget } from "../lib/widgetRegistry";
import type { WidgetInstance } from "../store/terminal";

// Issue eodgooch/OpenTerminal#143: a persisted workspace can hold a widget whose type is no longer registered
// (a plugin was removed from the build, or a built-in was renamed). The workspace has to
// keep rendering, show which type is missing, and leave the panel's remove button usable,
// which it does as long as the body and title resolve without throwing.

// Registered into the app's real registry, since that's the one WidgetBody reads. The id
// is unique to this file so it can't collide with a built-in.
registerWidget({
  type: "test-widget-body-probe",
  title: "Probe",
  menuLabel: "PROBE",
  component: ({ widget }) => <span>probe for {widget.id}</span>,
  symbolAware: false,
  defaultSize: { w: 4, h: 4 },
});

describe("WidgetBody", () => {
  it("renders the registered component for a known type, passing the instance", () => {
    const widget: WidgetInstance = { id: "w-probe", type: "test-widget-body-probe", linked: false };
    expect(renderToStaticMarkup(<WidgetBody widget={widget} disabledPlugins={new Set()} />)).toContain("probe for w-probe");
    expect(widgetTitle(widget.type)).toBe("Probe");
  });

  it("renders an unknown-widget placeholder naming the type instead of throwing", () => {
    const widget: WidgetInstance = { id: "w-gone", type: "removed-plugin-widget", linked: true };
    const html = renderToStaticMarkup(<WidgetBody widget={widget} disabledPlugins={new Set()} />);
    expect(html).toContain("Unknown widget");
    expect(html).toContain("removed-plugin-widget");
    expect(widgetTitle(widget.type)).toBe("Unknown widget");
  });
});

// ADR-0010, eodgooch/OpenTerminal#176: a switched-off Plugin's widget already in the workspace keeps its panel
// (title, remove button, Tour target) but shows a placeholder instead of running.
registerWidget({
  type: "test-widget-body-plugin-probe",
  title: "Plugin probe",
  menuLabel: "PLUGIN PROBE",
  component: () => <span>plugin probe running</span>,
  symbolAware: false,
  defaultSize: { w: 4, h: 4 },
  pluginId: "probe",
});

describe("WidgetBody for a Plugin's widget", () => {
  const widget: WidgetInstance = { id: "w-plugin", type: "test-widget-body-plugin-probe", linked: false };

  it("runs it while its plugin is switched on", () => {
    expect(renderToStaticMarkup(<WidgetBody widget={widget} disabledPlugins={new Set(["other"])} />)).toContain("plugin probe running");
  });

  it("shows the disabled placeholder, not the widget, while its plugin is switched off", () => {
    const html = renderToStaticMarkup(<WidgetBody widget={widget} disabledPlugins={new Set(["probe"])} />);
    expect(html).not.toContain("plugin probe running");
    expect(html).toContain("This add-on is disabled");
    expect(html).toContain("Switch its Plugin on in Settings");
    expect(html).not.toContain("Plugins page");
    expect(widgetTitle(widget.type)).toBe("Plugin probe");
  });

  it("doesn't run it before the page knows whether its plugin is on", () => {
    const html = renderToStaticMarkup(<WidgetBody widget={widget} disabledPlugins={undefined} />);
    expect(html).not.toContain("plugin probe running");
    expect(html).not.toContain("This add-on is disabled");
  });
});

// #210: a Spread is a chart's alone; another symbol-aware widget shown one says so.
registerWidget({
  type: "test-widget-body-symbol-probe",
  title: "Symbol probe",
  menuLabel: "SYMBOL PROBE",
  component: () => <span>symbol probe running</span>,
  symbolAware: true,
  defaultSize: { w: 4, h: 4 },
});

describe("WidgetBody with a Spread for its symbol", () => {
  it("says a symbol-aware widget takes a single symbol, rather than running it", () => {
    const widget: WidgetInstance = { id: "w-sym", type: "test-widget-body-symbol-probe", link: null, symbol: "AAPL / SPY" };
    const html = renderToStaticMarkup(<WidgetBody widget={widget} disabledPlugins={new Set()} />);
    expect(html).not.toContain("symbol probe running");
    expect(html).toContain("AAPL / SPY is a spread");
    expect(html).toContain("Symbol probe takes a single symbol");
    // A widget that doesn't show a symbol runs as ever.
    const other: WidgetInstance = { id: "w-probe", type: "test-widget-body-probe", link: null, symbol: "AAPL / SPY" };
    expect(renderToStaticMarkup(<WidgetBody widget={other} disabledPlugins={new Set()} />)).toContain("probe for w-probe");
  });
});
