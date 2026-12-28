// Tests the example widget's pure presentation (ADR-0008, eodgooch/OpenTerminal#146): given a `State`, does it
// render the right text/classes for each of the 4 unavailable reasons plus the deprecation
// notice? Rendered via react-dom/server's renderToStaticMarkup, the same approach
// web/components/widgets/CongressTradesWidget.test.tsx uses for a plain function component --
// this workspace (like `web`) has no jsdom/testing-library installed, and a static
// server-render is enough here too: `ProverbPanel` is exported separately from the
// data-fetching `ExampleProverbWidget` specifically so its rendering can be exercised this
// way, with no `useEffect`/`fetch` lifecycle to drive.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PluginPageDefinition, PluginPageProps, PluginTourStep, WebPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api";
import registerExampleWidgets, { DailyClosesView, loadCloses, ProverbPanel, ProverbsPageView, type ClosesState, type Starts } from "./web.js";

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
      registerPage: () => {},
      dailyPriceBars: async (symbol) => ({ status: "no_price_data", symbol }),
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

// The example's page (Plugin API 2.12.0, ADR-0027, #146).
describe("the example web entry's page", () => {
  const api = (registerPage?: (def: PluginPageDefinition) => void): WebPluginApi =>
    ({
      pluginId: "example",
      routePath: (path: string) => `/api/plugins/example${path}`,
      registerWidget: () => {},
      registerTourStep: () => {},
      ...(registerPage ? { registerPage } : {}),
    }) as unknown as WebPluginApi; // without registerPage, a core older than 2.12.0

  it("registers one page, Proverbs", () => {
    const pages: PluginPageDefinition[] = [];
    registerExampleWidgets(api((def) => pages.push(def)));
    expect(pages.map((p) => p.label)).toEqual(["Proverbs"]);
  });

  it("still loads in a core older than 2.12.0, which has no registerPage", () => {
    expect(() => registerExampleWidgets(api())).not.toThrow();
  });

  function view(path: string[], search = "", navigate: PluginPageProps["navigate"] = () => {}) {
    const props: PluginPageProps = {
      path,
      query: new URLSearchParams(search),
      href: (to) => `/p/example${to}`,
      navigate,
      Link: ({ to, children, className }) => <a href={`/p/example${to}`} className={className}>{children}</a>,
    };
    return renderToStaticMarkup(<ProverbsPageView {...props} state={{ status: "loading" }} />);
  }

  it("lists the topics at its root, each a link to its own view", () => {
    const html = view([]);
    for (const topic of ["risk", "trend", "patience", "crowd"]) expect(html).toContain(`href="/p/example/topic/${topic}"`);
  });

  it("shows a topic's proverb in its view, with a link back", () => {
    const html = view(["topic", "risk"]);
    expect(html).toContain("Proverbs about risk");
    expect(html).toContain('href="/p/example/"');
  });

  it("says at its root how many times the plugin has started, from its data directory (#150)", () => {
    const Link: PluginPageProps["Link"] = ({ to, children }) => <a href={to}>{children}</a>;
    const root = (starts?: Starts) =>
      renderToStaticMarkup(<ProverbsPageView path={[]} query={new URLSearchParams()} href={(to) => to} navigate={() => {}} Link={Link} state={{ status: "loading" }} starts={starts} />);
    expect(root({ count: 3, firstStartedAt: "2026-12-28T00:00:00.000Z" })).toContain("started 3 times since 2026-12-28T00:00:00.000Z");
    expect(root({ count: 1, firstStartedAt: "2026-12-28T00:00:00.000Z" })).toContain("started 1 time since");
    expect(root(null)).not.toContain("started");
    expect(root()).not.toContain("started");
  });

  it("says so for a topic it doesn't know", () => {
    expect(view(["topic", "luck"])).toContain("No such topic");
    expect(view(["elsewhere"])).toContain("No such topic");
  });
});

// The page's daily-closes view reads a daily series through the Plugin API (2.12.0, #147).
describe("the example page's daily-closes view", () => {
  const Link: PluginPageProps["Link"] = ({ to, children, className }) => <a href={`/p/example${to}`} className={className}>{children}</a>;
  const utc = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;
  const bar = (date: string, close: number) => ({ time: utc(date), open: close, high: close, low: close, close, volume: 0 });
  const series: ClosesState = {
    status: "ok",
    symbol: "SPY",
    bars: [bar("1993-01-29", 43.94), bar("2016-03-14", 202.5), bar("2016-03-15", 202.17), bar("2026-12-03", 680.12)],
    asOf: 0,
    stale: false,
  };
  const view = (state: ClosesState, on: string | null = null) => renderToStaticMarkup(<DailyClosesView symbol="SPY" on={on} state={state} Link={Link} />);

  it("says how far back the history goes and the latest close", () => {
    const html = view(series);
    expect(html).toContain("4 trading days since 1993-01-29");
    expect(html).toContain("Latest close 680.12 on 2026-12-03");
  });

  it("says what it closed at on a day years ago, or the trading day before", () => {
    expect(view(series, "2016-03-15")).toContain("Closed at 202.17 on 2016-03-15");
    expect(view(series, "2016-03-13")).toContain("Closed at 43.94 on 1993-01-29");
    expect(view(series, "1990-01-02")).toContain("SPY has no close on or before 1990-01-02");
  });

  it("links to the closes 1, 5 and 10 years before its latest bar", () => {
    const html = view(series);
    for (const date of ["2025-12-03", "2021-12-03", "2016-12-03"]) expect(html).toContain(`href="/p/example/closes/SPY?on=${date}"`);
  });

  it("tells a symbol with no price data apart from prices that are unavailable", () => {
    expect(view({ status: "no_price_data", symbol: "SPY" })).toContain("no price data for SPY");
    expect(view({ status: "unavailable", symbol: "SPY", message: "HTTP 502" })).toContain("unavailable right now: HTTP 502");
    expect(view({ status: "unsupported" })).toContain("Plugin API 2.12.0");
  });

  it("is linked from the page's root", () => {
    const html = renderToStaticMarkup(
      <ProverbsPageView path={[]} query={new URLSearchParams()} href={(to) => to} navigate={() => {}} Link={Link} state={{ status: "loading" }} />
    );
    expect(html).toContain('href="/p/example/closes/SPY"');
  });

  it("is read through the Plugin API's dailyPriceBars, and says so in a core that has none", async () => {
    const dailyPriceBars = vi.fn(async () => series);

    await expect(loadCloses({ dailyPriceBars }, "SPY")).resolves.toBe(series);
    expect(dailyPriceBars).toHaveBeenCalledWith("SPY");
    await expect(loadCloses({} as Pick<WebPluginApi, "dailyPriceBars">, "SPY")).resolves.toEqual({ status: "unsupported" });
  });

  it("is the page's view at /closes/<symbol>, loading at first", () => {
    const pages: PluginPageDefinition[] = [];
    registerExampleWidgets({
      pluginId: "example",
      routePath: (path) => `/api/plugins/example${path}`,
      registerWidget: () => {},
      registerTourStep: () => {},
      registerPage: (def) => pages.push(def),
      dailyPriceBars: async () => series,
    });
    const Page = pages[0].component;
    const html = renderToStaticMarkup(<Page path={["closes", "spy"]} query={new URLSearchParams()} href={(to) => to} navigate={() => {}} Link={Link} />);
    expect(html).toContain("Loading SPY");
  });
});
