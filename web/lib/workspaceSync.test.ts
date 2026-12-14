import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BEFORE_SYNC_KEY,
  SAVE_DELAY_MS,
  startWorkspaceSync,
  SYNCED_VERSION_KEY,
  type ServerWorkspace,
  type Workspace,
  type WorkspaceSync,
} from "./workspaceSync";

// Keeping the Workspace on the server (ADR-0017, #43). The rules run against a stand-in for the
// zustand store, localStorage and the /api/workspace calls, the same three things the page gives
// them, so each test reads as what the owner sees at one address.

const DEFAULTS: Workspace = {
  activeSymbol: "AAPL",
  widgets: [{ id: "w-chart", type: "chart", linked: true }],
  layout: [{ i: "w-chart", x: 0, y: 0, w: 7, h: 12 }],
  watchlist: ["AAPL", "SPY"],
};

const MINE: Workspace = {
  activeSymbol: "NVDA",
  widgets: [
    { id: "w-chart", type: "chart", linked: true },
    { id: "w-news-1", type: "news", linked: false, symbol: "MSFT" },
  ],
  layout: [
    { i: "w-chart", x: 0, y: 0, w: 7, h: 12 },
    { i: "w-news-1", x: 7, y: 0, w: 5, h: 6 },
  ],
  watchlist: ["NVDA"],
};

const OTHER: Workspace = { ...MINE, activeSymbol: "TSLA", watchlist: ["TSLA", "SPY"] };

/** The page's workspace store: what it shows, and who is told when it changes. */
function fakeStore(initial: Workspace) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get state() {
      return state;
    },
    /** An edit, as a widget drag or a watchlist change makes one. */
    edit(change: Partial<Workspace>) {
      state = { ...state, ...change };
      listeners.forEach((l) => l());
    },
    readLocal: () => state,
    applyServerCopy: (ws: Workspace) => {
      state = ws;
      listeners.forEach((l) => l());
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

/** The server's one Workspace, answered when the test says so. */
function fakeServer(initial: ServerWorkspace = { workspace: null, version: 0, updatedAt: null }) {
  let stored = initial;
  const saves: { workspace: Workspace; keepalive: boolean }[] = [];
  let answerGet: () => void = () => {};
  return {
    saves,
    get stored() {
      return stored;
    },
    fetchWorkspace: () =>
      new Promise<ServerWorkspace>((resolve) => {
        const answer = stored;
        answerGet = () => resolve(answer);
      }),
    /** The server's answer to the page's GET arrives. */
    answer: async () => {
      answerGet();
      await vi.advanceTimersByTimeAsync(0);
    },
    saveWorkspace: async (workspace: Workspace, { keepalive }: { keepalive: boolean }) => {
      saves.push({ workspace, keepalive });
      stored = { workspace, version: stored.version + 1, updatedAt: new Date().toISOString() };
      return stored;
    },
  };
}

const memory = new Map<string, string>();
const storage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
};

let hide: () => void;
let sync: WorkspaceSync | undefined;

function start(store: ReturnType<typeof fakeStore>, server: ReturnType<typeof fakeServer>) {
  sync = startWorkspaceSync({
    defaults: DEFAULTS,
    readLocal: store.readLocal,
    applyServerCopy: store.applyServerCopy,
    subscribe: store.subscribe,
    fetchWorkspace: server.fetchWorkspace,
    saveWorkspace: (ws, options) => server.saveWorkspace(ws, options),
    storage,
    onPageHidden: (cb) => {
      hide = cb;
      return () => {};
    },
  });
  return sync;
}

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  hide = () => {};
});

afterEach(() => {
  sync?.stop();
  sync = undefined;
  vi.useRealTimers();
});

describe("seeding the server's first Workspace", () => {
  it("uploads this browser's saved Workspace when the server has none", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer();
    start(store, server);
    await server.answer();
    expect(server.saves).toEqual([{ workspace: MINE, keepalive: false }]);
    expect(server.stored.version).toBe(1);
  });

  it("never seeds from a browser with nothing saved, which shows the defaults", async () => {
    const store = fakeStore(DEFAULTS);
    const server = fakeServer();
    start(store, server);
    await server.answer();
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });
});

describe("taking the server's Workspace", () => {
  it("swaps in the server's copy when this browser's differs, and keeps the old one for recovery", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: "2026-12-14T12:00:00.000Z" });
    start(store, server);
    expect(store.state).toEqual(MINE); // shown at once, nothing waits on the server
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual(MINE);
    // Taking it is not an edit: nothing is saved back.
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });

  it("keeps the first copy it set aside, never a later one", async () => {
    memory.set(BEFORE_SYNC_KEY, JSON.stringify(MINE));
    const store = fakeStore({ ...MINE, watchlist: ["XOM"] });
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual(MINE);
  });

  it("sets nothing aside when this browser only had the defaults", async () => {
    const store = fakeStore(DEFAULTS);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(memory.has(BEFORE_SYNC_KEY)).toBe(false);
  });

  it("changes nothing when both copies already match, however their keys are ordered", async () => {
    const store = fakeStore(MINE);
    const reordered = JSON.parse(
      JSON.stringify({ watchlist: MINE.watchlist, layout: [...MINE.layout].reverse(), widgets: MINE.widgets, activeSymbol: MINE.activeSymbol })
    );
    const server = fakeServer({ workspace: reordered, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(MINE);
    expect(memory.has(BEFORE_SYNC_KEY)).toBe(false);
    expect(memory.get(SYNCED_VERSION_KEY)).toBe("4");
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });

  it("doesn't swap when the user edited before the server answered, and saves their edit over it", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    store.edit({ watchlist: ["NVDA", "AMD"] });
    await server.answer();
    expect(store.state.watchlist).toEqual(["NVDA", "AMD"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.saves).toEqual([{ workspace: { ...MINE, watchlist: ["NVDA", "AMD"] }, keepalive: false }]);
    expect(server.stored.version).toBe(5);
  });

  it("uploads this browser's copy when the server's isn't newer than the one it last saved", async () => {
    // This browser saved version 4, then changed its copy without the save reaching the server.
    memory.set(SYNCED_VERSION_KEY, "4");
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(MINE);
    expect(server.saves).toEqual([{ workspace: MINE, keepalive: false }]);
    expect(memory.get(SYNCED_VERSION_KEY)).toBe("5");
  });

  it("takes the server's copy when another browser saved after this one", async () => {
    memory.set(SYNCED_VERSION_KEY, "3");
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(memory.get(SYNCED_VERSION_KEY)).toBe("4");
  });
});

describe("saving the Workspace", () => {
  async function synced() {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: MINE, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    return { store, server };
  }

  it("saves a run of edits, such as a widget drag, once, about a second after the last", async () => {
    const { store, server } = await synced();
    for (let x = 1; x <= 20; x++) {
      store.edit({ layout: [{ i: "w-chart", x, y: 0, w: 7, h: 12 }, MINE.layout[1]] });
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 100);
    expect(server.saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(server.saves).toHaveLength(1);
    expect(server.saves[0].workspace.layout[0]).toEqual({ i: "w-chart", x: 20, y: 0, w: 7, h: 12 });
    expect(memory.get(SYNCED_VERSION_KEY)).toBe("5");
  });

  it("doesn't save a change that leaves the Workspace as it was", async () => {
    const { store, server } = await synced();
    store.edit({ layout: MINE.layout.map((item) => ({ ...item })) });
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });

  it("saves a pending change at once when the page is hidden or closed", async () => {
    const { store, server } = await synced();
    store.edit({ watchlist: ["NVDA", "AMD"] });
    hide();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.saves).toEqual([{ workspace: { ...MINE, watchlist: ["NVDA", "AMD"] }, keepalive: true }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toHaveLength(1);
  });

  it("sends nothing when the page is hidden with nothing to save", async () => {
    const { server } = await synced();
    hide();
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });

  it("keeps a change whose save failed unsaved, so hiding the page saves it", async () => {
    const { store, server } = await synced();
    const realSave = server.saveWorkspace;
    server.saveWorkspace = vi.fn().mockRejectedValueOnce(new Error("offline")).mockImplementation(realSave);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    store.edit({ watchlist: ["NVDA", "AMD"] });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(warn).toHaveBeenCalled();
    hide();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.stored.workspace?.watchlist).toEqual(["NVDA", "AMD"]);
    warn.mockRestore();
  });

  it("saves a pending change when it stops, and nothing after", async () => {
    const { store, server } = await synced();
    store.edit({ activeSymbol: "AMD" });
    sync!.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.saves.map((s) => s.workspace.activeSymbol)).toEqual(["AMD"]);
    store.edit({ activeSymbol: "XOM" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toHaveLength(1);
  });

  it("sends one save at a time, so a later edit can't be overtaken by an earlier save", async () => {
    const { store, server } = await synced();
    const answers: (() => void)[] = [];
    const realSave = server.saveWorkspace;
    server.saveWorkspace = vi.fn(
      (ws: Workspace, o: { keepalive: boolean }) =>
        new Promise<ServerWorkspace>((resolve) => answers.push(() => void realSave(ws, o).then(resolve)))
    );
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    store.edit({ activeSymbol: "XOM" });
    hide();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.saveWorkspace).toHaveBeenCalledTimes(1);
    answers[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.saveWorkspace).toHaveBeenCalledTimes(2);
    answers[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.saves.map((s) => s.workspace.activeSymbol)).toEqual(["AMD", "XOM"]);
    expect(server.saves[1].keepalive).toBe(true);
    expect(memory.get(SYNCED_VERSION_KEY)).toBe("6");
  });

  it("saves nothing until the server has answered once, then saves the edit over its copy", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const realFetch = server.fetchWorkspace;
    let failNext = true;
    server.fetchWorkspace = () => (failNext ? ((failNext = false), Promise.reject(new Error("503"))) : realFetch());
    const s = startWorkspaceSync({
      defaults: DEFAULTS,
      readLocal: store.readLocal,
      applyServerCopy: store.applyServerCopy,
      subscribe: store.subscribe,
      fetchWorkspace: () => server.fetchWorkspace(),
      saveWorkspace: (ws, o) => server.saveWorkspace(ws, o),
      storage,
      onPageHidden: () => () => {},
    });
    sync = s;
    await vi.advanceTimersByTimeAsync(0);
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    const pulled = s.pull();
    await server.answer();
    await pulled;
    expect(server.saves.map((x) => x.workspace.activeSymbol)).toEqual(["AMD"]);
    warn.mockRestore();
  });

  it("keeps a seed whose upload failed unsaved, so hiding the page seeds the server after all", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer();
    const realSave = server.saveWorkspace;
    server.saveWorkspace = vi.fn().mockRejectedValueOnce(new Error("offline")).mockImplementation(realSave);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    start(store, server);
    await server.answer();
    expect(server.stored.workspace).toBeNull();
    hide();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.stored.workspace).toEqual(MINE);
    warn.mockRestore();
  });
});
