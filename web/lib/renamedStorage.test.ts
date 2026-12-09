import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The rename to El Dorado (ADR-0015, #13) moved the browser-stored state to new keys:
// "openterminal-workspace" → "eldorado-workspace" and "openterminal-tour-seen" →
// "eldorado-tour-seen". A browser that only has the old key must keep what it saved, and
// the old key must be gone afterwards. Each test imports the stores fresh, because zustand
// persist reads localStorage when a store is created, just as a page load does.

const memory = new Map<string, string>();
const g = globalThis as { window?: unknown };

beforeEach(() => {
  memory.clear();
  vi.resetModules();
  const localStorage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
    clear: () => memory.clear(),
    key: () => null,
    length: 0,
  } as Storage;
  g.window = { localStorage };
});
afterEach(() => {
  delete g.window;
});

const savedWorkspace = {
  state: {
    activeSymbol: "NVDA",
    widgets: [{ id: "w-news-1", type: "news", linked: false, symbol: "MSFT" }],
    layout: [{ i: "w-news-1", x: 2, y: 3, w: 4, h: 5 }],
    watchlist: ["NVDA"],
    commandOpen: false,
  },
  version: 0,
};

async function loadWorkspace() {
  const { useTerminal } = await import("../store/terminal");
  await useTerminal.persist.rehydrate();
  return useTerminal.getState();
}

describe("the saved workspace across the rename to El Dorado", () => {
  it("keeps a layout saved under the old key and removes the old key", async () => {
    memory.set("openterminal-workspace", JSON.stringify(savedWorkspace));

    const st = await loadWorkspace();

    expect(st.widgets).toEqual(savedWorkspace.state.widgets);
    expect(st.layout).toEqual(savedWorkspace.state.layout);
    expect(st.activeSymbol).toBe("NVDA");
    expect(memory.has("openterminal-workspace")).toBe(false);
    expect(JSON.parse(memory.get("eldorado-workspace")!).state.layout).toEqual(savedWorkspace.state.layout);
  });

  it("prefers the new key when both are there, and still removes the old one", async () => {
    memory.set("eldorado-workspace", JSON.stringify(savedWorkspace));
    memory.set(
      "openterminal-workspace",
      JSON.stringify({ ...savedWorkspace, state: { ...savedWorkspace.state, activeSymbol: "OLD" } })
    );

    const st = await loadWorkspace();

    expect(st.activeSymbol).toBe("NVDA");
    expect(memory.has("openterminal-workspace")).toBe(false);
  });

  it("gives a fresh browser the default layout", async () => {
    const st = await loadWorkspace();

    expect(st.widgets.map((w) => w.id)).toEqual(["w-chart", "w-quote", "w-watchlist", "w-news", "w-macro"]);
    expect(st.activeSymbol).toBe("AAPL");
    expect(memory.has("openterminal-workspace")).toBe(false);
  });
});

describe("the Tour steps seen across the rename to El Dorado", () => {
  it("keeps the steps seen under the old key and removes the old key", async () => {
    memory.set("openterminal-tour-seen", JSON.stringify({ state: { seen: ["acme.step"] }, version: 0 }));

    const { useSeenTourSteps } = await import("./pluginTourSteps");
    await useSeenTourSteps.persist.rehydrate();

    expect(useSeenTourSteps.getState().seen).toEqual(["acme.step"]);
    expect(memory.has("openterminal-tour-seen")).toBe(false);
    expect(JSON.parse(memory.get("eldorado-tour-seen")!).state.seen).toEqual(["acme.step"]);
  });
});
