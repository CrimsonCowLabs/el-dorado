import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WidgetInstance } from "../store/terminal";

// Issue eodgooch/OpenTerminal#143: replacing the closed WidgetType union with the registry must not touch the
// persisted workspace. This rehydrates a blob in the exact shape the store wrote before the
// change (zustand persist, key "openterminal-workspace", version 0; since #13 it reaches
// "eldorado-workspace" through renamedLocalStorage) and checks every widget
// comes back as it was, including one whose type is no longer registered. That every
// built-in type still resolves in the registry is covered by builtinWidgets.test.tsx.

const BUILT_IN_TYPES = [
  "quote", "chart", "watchlist", "news", "heatmap", "screener", "crypto", "macro", "options",
  "portfolio", "ai", "calendar", "insider", "tv", "recap", "memory", "pending-actions",
  "audit-log", "credit-spread-scan", "congress-trades",
];

const savedWidgets: WidgetInstance[] = [
  ...BUILT_IN_TYPES.map((type, n) => ({ id: `w-${type}-${n}`, type, linked: n % 2 === 0, symbol: n % 2 ? "MSFT" : undefined })),
  // A type from a plugin that's since been dropped from the build: it must survive
  // rehydration untouched so the user sees the placeholder and can remove it.
  { id: "w-gone-1", type: "removed-plugin-widget", linked: true },
];

const savedState = {
  state: {
    activeSymbol: "NVDA",
    widgets: savedWidgets,
    layout: savedWidgets.map((w, n) => ({ i: w.id, x: 0, y: n * 4, w: 4, h: 4 })),
    // Saved before #196, when the Workspace held the watchlist.
    watchlist: ["AAPL", "NVDA"],
    // Saved before #43, when an open Command Palette was persisted too.
    commandOpen: true,
  },
  version: 0,
};

// zustand persist reads window.localStorage when the store is created, and this suite runs
// in node, so a minimal in-memory one has to exist before the store module is first
// imported (hence the dynamic import below). Only window.localStorage is stubbed, and it's
// removed afterwards, so nothing else mistakes node for a browser.
const memory = new Map<string, string>();
const g = globalThis as { window?: unknown };
beforeAll(() => {
  const localStorage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
    clear: () => memory.clear(),
    key: () => null,
    length: 0,
  } as Storage;
  g.window = { localStorage };
  memory.set("openterminal-workspace", JSON.stringify(savedState));
});
afterAll(() => {
  delete g.window;
});

describe("persisted workspace from before the widget registry", () => {
  it("restores every widget intact", async () => {
    const { useTerminal } = await import("../store/terminal");
    await useTerminal.persist.rehydrate();
    const st = useTerminal.getState();
    // JSON drops undefined symbols, so compare against the round-tripped blob.
    expect(st.widgets).toEqual(JSON.parse(JSON.stringify(savedWidgets)));
    expect(st.layout).toEqual(savedState.state.layout);
    expect(st.activeSymbol).toBe("NVDA");
  });
});

describe("what the local copy of the Workspace keeps (ADR-0017, #43)", () => {
  it("neither restores nor saves whether the Command Palette is open, nor a watchlist from before #196", async () => {
    const { useTerminal } = await import("../store/terminal");
    await useTerminal.persist.rehydrate();
    expect(useTerminal.getState().commandOpen).toBe(false);
    useTerminal.getState().setCommandOpen(true);
    const saved = JSON.parse(memory.get("eldorado-workspace")!).state;
    expect(Object.keys(saved).sort()).toEqual(["activeSymbol", "layout", "widgets"]);
  });
});

describe("link groups and tiling presets over a reload (#167)", () => {
  it("reads a widget linked before #167 as in the amber group, and an unlinked one as in none", async () => {
    const { useTerminal } = await import("../store/terminal");
    const { widgetLink } = await import("../lib/linkGroups");
    await useTerminal.persist.rehydrate();
    const [first, second] = useTerminal.getState().widgets;
    expect([widgetLink(first), widgetLink(second)]).toEqual(["amber", null]);
  });

  it("brings back the groups and a preset's tiles as they were saved", async () => {
    const { useTerminal } = await import("../store/terminal");
    await useTerminal.persist.rehydrate();
    const st = useTerminal.getState();
    st.tileCharts(4, 24);
    const chart = useTerminal.getState().widgets.find((w) => w.type === "chart")!;
    st.setWidgetLink(chart.id, "blue");
    st.setLinkSync("blue", { time: true });
    const { layout, linkGroups, widgets } = useTerminal.getState();

    // A reload: the page starts from the defaults, then reads its local copy.
    const copy = memory.get("eldorado-workspace")!;
    expect(Object.keys(JSON.parse(copy).state)).toContain("linkGroups");
    useTerminal.getState().resetWorkspace();
    memory.set("eldorado-workspace", copy);
    await useTerminal.persist.rehydrate();
    expect(useTerminal.getState().layout).toEqual(layout);
    expect(useTerminal.getState().widgets).toEqual(JSON.parse(JSON.stringify(widgets)));
    expect(useTerminal.getState().linkGroups).toEqual(linkGroups);
    // The chart had its own symbol, MSFT, which the group took.
    expect(linkGroups.blue).toMatchObject({ symbol: "MSFT", sync: { time: true } });
  });
});
