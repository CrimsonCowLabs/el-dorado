// Tests the example widget's pure presentation (ADR-0008, eodgooch/OpenTerminal#146): given a `State`, does it
// render the right text/classes for each of the 4 unavailable reasons plus the deprecation
// notice? Rendered via react-dom/server's renderToStaticMarkup, the same approach
// web/components/widgets/CongressTradesWidget.test.tsx uses for a plain function component --
// this workspace (like `web`) has no jsdom/testing-library installed, and a static
// server-render is enough here too: `ProverbPanel` is exported separately from the
// data-fetching `ExampleProverbWidget` specifically so its rendering can be exercised this
// way, with no `useEffect`/`fetch` lifecycle to drive.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PluginTourStep, WebPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api";
import registerExampleWidgets, { ProverbPanel } from "./web.js";

// Plugin tour steps (Plugin API 1.1.0, eodgooch/OpenTerminal#178).
describe("the example web entry's tour step", () => {
  function register() {
    const steps: PluginTourStep[] = [];
    const widgets: string[] = [];
    const api: WebPluginApi = {
      pluginId: "example",
      routePath: (path) => `/api/plugins/example${path}`,
      registerWidget: (def) => widgets.push(def.type),
      registerTourStep: (step) => steps.push(step),
    };
    registerExampleWidgets(api);
    return { steps, widgets };
  }

  it("registers one step, alongside its one widget", () => {
    const { steps, widgets } = register();
    expect(widgets).toEqual(["example-proverb"]);
    expect(steps).toHaveLength(1);
    expect(steps[0].title).not.toBe("");
  });

  it("points it at a data-tour id inside the widget, whatever state the widget is in", () => {
    const [step] = register().steps;
    for (const state of [{ status: "loading" }, { status: "error", message: "x" }] as const) {
      expect(renderToStaticMarkup(<ProverbPanel state={state} onReload={() => {}} />)).toContain(`data-tour="${step.target}"`);
    }
  });
});

describe("ProverbPanel", () => {
  it("renders a loading state dimmed", () => {
    const html = renderToStaticMarkup(<ProverbPanel state={{ status: "loading" }} onReload={() => {}} />);
    expect(html).toContain("dim");
    expect(html.toLowerCase()).toContain("loading");
  });

  it("renders hosted data on success, with no unavailable/deprecation notice", () => {
    const html = renderToStaticMarkup(
      <ProverbPanel
        state={{ status: "ok", data: { topic: "risk", proverb: "cut your losses", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: false }}
        onReload={() => {}}
      />
    );
    expect(html).toContain("cut your losses");
    expect(html).not.toContain("down");
    expect(html.toLowerCase()).not.toContain("update the plugin");
  });

  it.each([
    ["missing-key", /no license key/i],
    ["invalid-key", /license key.*(rejected|expired)/i],
    ["rate-limited", /rate.?limited/i],
    ["unreachable", /unreachable/i],
  ] as const)("renders the %s unavailable reason with the 'down' class", (reason, expectedText) => {
    const html = renderToStaticMarkup(<ProverbPanel state={{ status: "unavailable", reason, deprecated: false }} onReload={() => {}} />);
    expect(html).toContain("down");
    expect(html).toMatch(expectedText);
  });

  it("renders a generic error message for an unclassified failure", () => {
    const html = renderToStaticMarkup(<ProverbPanel state={{ status: "error", message: "boom" }} onReload={() => {}} />);
    expect(html).toContain("down");
    expect(html).toContain("boom");
  });

  it("shows a deprecation notice alongside ok data when deprecated is true", () => {
    const html = renderToStaticMarkup(
      <ProverbPanel
        state={{ status: "ok", data: { topic: "risk", proverb: "cut your losses", servedAt: "2024-01-01T00:00:00.000Z" }, deprecated: true }}
        onReload={() => {}}
      />
    );
    expect(html.toLowerCase()).toContain("update the plugin");
  });

  it("shows a deprecation notice alongside an unavailable reason when deprecated is true", () => {
    const html = renderToStaticMarkup(
      <ProverbPanel state={{ status: "unavailable", reason: "rate-limited", deprecated: true }} onReload={() => {}} />
    );
    expect(html.toLowerCase()).toContain("update the plugin");
  });
});
