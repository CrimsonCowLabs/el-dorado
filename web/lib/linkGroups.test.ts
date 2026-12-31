import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  barForTime,
  chartLinkBus,
  DEFAULT_LINK_SYNC,
  LINK_GROUP_COLOR,
  LINK_GROUPS,
  linkSync,
  pluginWidgetInstance,
  readLinkGroups,
  shownSymbol,
  widgetLink,
} from "./linkGroups";

const HOUR = 3_600;
const DAY = 86_400;
const D = 1_765_324_800; // a UTC midnight, a Wednesday
/** One day's regular-hours 1h bars, 14:30 to 20:30 UTC. */
const hourly = (day: number) => Array.from({ length: 7 }, (_, i) => day + 14.5 * HOUR + i * HOUR);

describe("widgetLink", () => {
  it("reads a widget saved before #167: linked is the amber group, unlinked none", () => {
    expect(widgetLink({ linked: true })).toBe("amber");
    expect(widgetLink({ linked: false })).toBeNull();
    expect(widgetLink({})).toBeNull();
  });

  it("reads the group, and an unknown one as none", () => {
    expect(widgetLink({ link: "blue", linked: true })).toBe("blue");
    expect(widgetLink({ link: null, linked: true })).toBeNull();
    expect(widgetLink({ link: "plaid" })).toBeNull();
  });
});

describe("shownSymbol", () => {
  const groups = readLinkGroups({ blue: { symbol: "NVDA", sync: {} } });
  it("is the active symbol in amber, the group's in another, else the widget's own", () => {
    expect(shownSymbol({ link: "amber", symbol: "MSFT" }, "AAPL", groups)).toBe("AAPL");
    expect(shownSymbol({ linked: true }, "AAPL", groups)).toBe("AAPL");
    expect(shownSymbol({ link: "blue", symbol: "MSFT" }, "AAPL", groups)).toBe("NVDA");
    expect(shownSymbol({ link: null, symbol: "MSFT" }, "AAPL", groups)).toBe("MSFT");
    expect(shownSymbol({ linked: false }, "AAPL", groups)).toBe("AAPL");
    // A group with no symbol yet shows the widget's own.
    expect(shownSymbol({ link: "green", symbol: "TSLA" }, "AAPL", groups)).toBe("TSLA");
  });
});

describe("readLinkGroups", () => {
  it("checks every field, defaulting what it can't read", () => {
    expect(
      readLinkGroups({
        blue: { symbol: " nvda ", interval: "1h", sync: { interval: true, crosshair: "yes" } },
        amber: { symbol: "MSFT", sync: { time: true } },
        green: "nope",
        plaid: { sync: {} },
      })
    ).toEqual({
      blue: { symbol: "NVDA", interval: "1h", sync: { interval: true, crosshair: true, time: false } },
      // Amber's symbol is the active one, never its own.
      amber: { sync: { interval: false, crosshair: true, time: true } },
    });
    expect(readLinkGroups(undefined)).toEqual({});
    expect(readLinkGroups([1])).toEqual({});
  });

  it("keeps a Spread a group's charts show (#210)", () => {
    expect(readLinkGroups({ blue: { symbol: "AAPL / SPY", sync: {} } }).blue?.symbol).toBe("AAPL / SPY");
    expect(readLinkGroups({ blue: { symbol: "AAPL / SPY; DROP", sync: {} } }).blue?.symbol).toBeUndefined();
  });

  it("keeps a typed Bar Interval the group shares (#207), and drops one that isn't one", () => {
    expect(readLinkGroups({ blue: { interval: "2h", sync: {} } }).blue?.interval).toBe("2h");
    expect(readLinkGroups({ blue: { interval: "120m", sync: {} } }).blue?.interval).toBeUndefined();
  });

  it("gives a group never set the default sync, and none for no group", () => {
    expect(linkSync({}, "blue")).toEqual(DEFAULT_LINK_SYNC);
    expect(linkSync({}, null)).toBeNull();
  });
});

describe("barForTime", () => {
  const daily = [D - DAY, D, D + DAY];
  it("puts a 1D bar's crosshair on a finer chart's first bar of that day", () => {
    expect(barForTime([...hourly(D - DAY), ...hourly(D)], D, DAY)).toBe(hourly(D)[0]);
  });

  it("puts a finer bar's crosshair on the coarser bar it falls in", () => {
    expect(barForTime(daily, hourly(D)[3], HOUR)).toBe(D);
    expect(barForTime(daily, D + DAY + 15 * HOUR, 300)).toBe(D + DAY);
  });

  it("matches the same bar at the same interval", () => {
    expect(barForTime(daily, D, DAY)).toBe(D);
  });

  it("is none before the first bar or past the last bar's span", () => {
    expect(barForTime(daily, D - 3 * DAY, HOUR)).toBeNull();
    expect(barForTime(daily, D + 3 * DAY, HOUR)).toBeNull();
    expect(barForTime([], D, DAY)).toBeNull();
  });

  it("keeps a night's crosshair on the day's last bar", () => {
    expect(barForTime(hourly(D).concat(hourly(D + DAY)), D + 23 * HOUR, 300)).toBe(hourly(D)[6]);
  });
});

describe("chartLinkBus", () => {
  it("tells every other chart in the group, never the one telling or another group's", () => {
    const a = vi.fn();
    const b = vi.fn();
    const other = vi.fn();
    const offA = chartLinkBus.subscribe("blue", "w-a", a);
    const offB = chartLinkBus.subscribe("blue", "w-b", b);
    const offOther = chartLinkBus.subscribe("green", "w-c", other);
    const event = { kind: "crosshair" as const, time: D, span: DAY };

    chartLinkBus.publish("blue", "w-a", event);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith(event);
    expect(other).not.toHaveBeenCalled();

    offB();
    chartLinkBus.publish("blue", "w-c", event);
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledTimes(1);
    offA();
    offOther();
  });
});

describe("pluginWidgetInstance", () => {
  it("gives a Plugin's widget the Plugin API's instance: linked in amber, else the symbol it shows as its own", () => {
    expect(pluginWidgetInstance({ id: "w", type: "x", link: "amber" }, "AAPL")).toEqual({ id: "w", type: "x", linked: true });
    expect(pluginWidgetInstance({ id: "w", type: "x", link: "blue", symbol: "MSFT" }, "NVDA")).toEqual({ id: "w", type: "x", symbol: "NVDA", linked: false });
    expect(pluginWidgetInstance({ id: "w", type: "x", linked: false, symbol: "MSFT" }, "MSFT")).toEqual({ id: "w", type: "x", symbol: "MSFT", linked: false });
  });
});

describe("LINK_GROUP_COLOR (#176)", () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  // DESIGN.md's colour tokens, from its front matter: `  name: "#hex"`.
  const frontMatter = read("../DESIGN.md").split(/^---$/m)[1];
  const designToken = (name: string) => new RegExp(`^  ${name}: "(#[0-9a-f]{6})"$`, "im").exec(frontMatter)?.[1];
  const root = /:root\s*\{([^}]*)\}/.exec(read("../app/globals.css"))?.[1] ?? "";
  const cssToken = (name: string) => new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, "i").exec(root)?.[1];

  it("is each group's CSS token, so the menu and the title bar read DESIGN.md's palette", () => {
    for (const g of LINK_GROUPS) expect(LINK_GROUP_COLOR[g]).toBe(`var(--link-${g})`);
  });

  it("declares each token on :root as DESIGN.md lists it: amber is the palette's amber, the rest link-<group>", () => {
    for (const g of LINK_GROUPS) {
      const hex = designToken(g === "amber" ? "amber" : `link-${g}`);
      expect(hex, g).toBeDefined();
      expect(cssToken(`--link-${g}`)?.toLowerCase(), g).toBe(hex!.toLowerCase());
    }
  });
});
