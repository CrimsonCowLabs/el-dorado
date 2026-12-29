import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BEFORE_SYNC_KEY,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  SAVE_DELAY_MS,
  OLD_SYNCED_VERSION_KEY,
  OWNER_KEY,
  sameWorkspace,
  startWorkspaceSync,
  workspaceOf,
  SYNCED_KEY,
  type SaveAnswer,
  type ServerWorkspace,
  type SyncedVersion,
  type Workspace,
  type WorkspaceAnswer,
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

/** The identity of the server's terminal.db in most tests, made by its first save. */
const DB = "db-1";

/** The server's one Workspace, answered when the test says so. Its identity is DB unless the test
 * says otherwise, and none until something is saved. */
function fakeServer(
  initial: Omit<ServerWorkspace, "identity"> & { identity?: string | null } = { workspace: null, version: 0, updatedAt: null }
) {
  let stored: ServerWorkspace = { identity: initial.workspace ? DB : null, ...initial };
  /** A save creates the row, and with it an identity, if there was none. */
  const bump = (workspace: Workspace): ServerWorkspace => ({
    workspace,
    version: stored.version + 1,
    updatedAt: new Date().toISOString(),
    identity: stored.identity ?? "db-made-by-first-save",
    ...(stored.user === undefined ? {} : { user: stored.user }),
  });
  const saves: { workspace: Workspace; keepalive: boolean }[] = [];
  /** Saves refused for naming another database's identity. */
  const refused: Workspace[] = [];
  /** Every GET's answer: the Workspace downloaded, or "unchanged" when the page had its version. */
  const gets: WorkspaceAnswer[] = [];
  let answerGet: () => void = () => {};
  return {
    saves,
    refused,
    gets,
    get stored() {
      return stored;
    },
    /** A save from another browser. */
    saveElsewhere(workspace: Workspace) {
      stored = bump(workspace);
    },
    /** Another terminal.db in place of this one: another volume, a backup or a fresh DATA_DIR. */
    replaceDatabase(next: ServerWorkspace) {
      stored = next;
    },
    fetchWorkspace: (known: SyncedVersion | null) =>
      new Promise<WorkspaceAnswer>((resolve) => {
        const unchanged = known !== null && known.identity === stored.identity && known.version === stored.version;
        const answer: WorkspaceAnswer = unchanged ? "unchanged" : stored;
        answerGet = () => {
          gets.push(answer);
          resolve(answer);
        };
      }),
    /** The server's answer to the page's GET arrives. */
    answer: async () => {
      answerGet();
      await vi.advanceTimersByTimeAsync(0);
    },
    /** Refuses a save naming another database's identity than the stored one, or another User than
     * the stored Workspace's, as PUT does. */
    saveWorkspace: async (
      workspace: Workspace,
      { keepalive, identity = null, user = null }: { keepalive: boolean; identity?: string | null; user?: number | null }
    ): Promise<SaveAnswer> => {
      const otherUser = user !== null && stored.user !== undefined && user !== stored.user;
      if (otherUser || (identity !== null && stored.identity !== null && identity !== stored.identity)) {
        refused.push(workspace);
        return "other-database";
      }
      saves.push({ workspace, keepalive });
      stored = bump(workspace);
      return stored;
    },
  };
}

const memory = new Map<string, string>();
const storage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
};

/** What this browser remembers it last matched: a version of one terminal.db's Workspace. */
const remember = (version: number, identity = DB) => memory.set(SYNCED_KEY, JSON.stringify({ identity, version }));
const remembered = (): SyncedVersion | null => {
  const raw = memory.get(SYNCED_KEY);
  return raw === undefined ? null : JSON.parse(raw);
};

let hide: () => void;
let show: () => void;
let sync: WorkspaceSync | undefined;
const tabs: WorkspaceSync[] = [];

/** Opens the workspace in a tab. Tabs at one address share localStorage (`storage`). `hide` and
 * `show` act on the last tab opened; each tab's own are on what this returns. */
function start(store: ReturnType<typeof fakeStore>, server: ReturnType<typeof fakeServer>) {
  const page = { hide: () => {}, show: () => {} };
  sync = startWorkspaceSync({
    defaults: DEFAULTS,
    readLocal: store.readLocal,
    applyServerCopy: store.applyServerCopy,
    subscribe: store.subscribe,
    fetchWorkspace: (known) => server.fetchWorkspace(known),
    saveWorkspace: (ws, options) => server.saveWorkspace(ws, options),
    storage,
    onPageHidden: (cb) => {
      page.hide = cb;
      return () => (page.hide = () => {});
    },
    onPageVisible: (cb) => {
      page.show = cb;
      return () => (page.show = () => {});
    },
  });
  tabs.push(sync);
  hide = () => page.hide();
  show = () => page.show();
  return { ...sync, hide, show };
}

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  hide = () => {};
  show = () => {};
});

afterEach(async () => {
  tabs.splice(0).forEach((tab) => tab.stop());
  sync?.stop();
  sync = undefined;
  // Let the saves made on stopping answer before any console spy is taken away.
  await vi.advanceTimersByTimeAsync(0);
  vi.restoreAllMocks();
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
    expect(remembered()).toEqual({ identity: DB, version: 4 });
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
    remember(4);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(MINE);
    expect(server.saves).toEqual([{ workspace: MINE, keepalive: false }]);
    expect(remembered()).toEqual({ identity: DB, version: 5 });
  });

  it("takes the server's copy when another browser saved after this one", async () => {
    remember(3);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(remembered()).toEqual({ identity: DB, version: 4 });
  });
});

// #47: switching to another data volume or starting a fresh DATA_DIR puts
// another terminal.db behind the server, whose versions count from its own start. A browser that
// remembers a version of another database's Workspace treats itself as never synced.
describe("a terminal.db replaced behind the server", () => {
  const OLDER: Workspace = { ...MINE, watchlist: ["XOM"] };

  it("takes the new database's copy, though its version is lower, and doesn't upload its own", async () => {
    remember(9);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 3, updatedAt: null, identity: "db-2" });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    expect(remembered()).toEqual({ identity: "db-2", version: 3 });
  });

  it("isn't answered 'unchanged' by a database at the same version, and takes its whole copy", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: MINE, version: 4, updatedAt: null });
    const tab = start(store, server);
    await server.answer();
    server.replaceDatabase({ workspace: OTHER, version: 4, updatedAt: null, identity: "db-2" });
    tab.show();
    await server.answer();
    expect(server.gets.at(-1)).toEqual({ workspace: OTHER, version: 4, updatedAt: null, identity: "db-2" });
    expect(store.state).toEqual(OTHER);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    expect(remembered()).toEqual({ identity: "db-2", version: 4 });
  });

  it("seeds an empty new database from a browser with a Workspace of its own, as on a first install", async () => {
    remember(9);
    const store = fakeStore(MINE);
    const server = fakeServer();
    start(store, server);
    await server.answer();
    expect(server.saves).toEqual([{ workspace: MINE, keepalive: false }]);
    expect(remembered()).toEqual({ identity: "db-made-by-first-save", version: 1 });
  });

  it("never seeds an empty new database from a browser showing the defaults", async () => {
    remember(9);
    const store = fakeStore(DEFAULTS);
    const server = fakeServer();
    start(store, server);
    await server.answer();
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });

  it("sets the replaced copy aside, over an older one, since a database swap is when a layout is lost", async () => {
    memory.set(BEFORE_SYNC_KEY, JSON.stringify(OLDER));
    remember(9);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 3, updatedAt: null, identity: "db-2" });
    start(store, server);
    await server.answer();
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual(MINE);
  });

  it("keeps the older copy set aside when what it replaced was only the defaults", async () => {
    memory.set(BEFORE_SYNC_KEY, JSON.stringify(OLDER));
    remember(9);
    const store = fakeStore(DEFAULTS);
    const server = fakeServer({ workspace: OTHER, version: 3, updatedAt: null, identity: "db-2" });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual(OLDER);
  });

  it("keeps the first copy set aside when the same database has a newer copy", async () => {
    memory.set(BEFORE_SYNC_KEY, JSON.stringify(OLDER));
    remember(3);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual(OLDER);
  });

  it("takes the new database's copy over an edit made before it answered, and sets the edit aside", async () => {
    remember(9);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 3, updatedAt: null, identity: "db-2" });
    start(store, server);
    store.edit({ activeSymbol: "AMD" });
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual({ ...MINE, activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    expect(server.refused).toEqual([]);
  });

  it("never saves an edit retried across the swap over the new database's copy, and takes that copy", async () => {
    // The edit's save fails while the API restarts onto another DATA_DIR; its retry is refused.
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: MINE, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    const realSave = server.saveWorkspace;
    server.saveWorkspace = vi.fn().mockRejectedValueOnce(new Error("fetch failed")).mockImplementation(realSave);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    server.replaceDatabase({ workspace: OTHER, version: 2, updatedAt: null, identity: "db-2" });

    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS);
    expect(server.refused).toEqual([{ ...MINE, activeSymbol: "AMD" }]);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(server.stored).toMatchObject({ workspace: OTHER, version: 2, identity: "db-2" });
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual({ ...MINE, activeSymbol: "AMD" });
    expect(remembered()).toEqual({ identity: "db-2", version: 2 });
    // Nothing is left to save, or to try again.
    await vi.advanceTimersByTimeAsync(RETRY_MAX_MS * 2);
    expect(server.saves).toEqual([]);
    expect(server.refused).toHaveLength(1);
  });
});

// A browser that synced before #47 remembers only a version, under the old key, and can't tell
// which database it was of: it counts as a different one.
describe("a browser that synced before Workspaces had an identity", () => {
  it.each([
    ["higher than the server's", "9"],
    ["equal to the server's", "4"],
  ])("takes the server's copy on its first load with a remembered version %s, and doesn't upload", async (_, old) => {
    memory.set(OLD_SYNCED_VERSION_KEY, old);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    expect(remembered()).toEqual({ identity: DB, version: 4 });
    expect(memory.has(OLD_SYNCED_VERSION_KEY)).toBe(false);
  });

  it("sets the replaced copy aside over an older one, as on any change of database", async () => {
    memory.set(BEFORE_SYNC_KEY, JSON.stringify({ ...MINE, watchlist: ["XOM"] }));
    memory.set(OLD_SYNCED_VERSION_KEY, "4");
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(JSON.parse(memory.get(BEFORE_SYNC_KEY)!)).toEqual(MINE);
  });
});

describe("link groups in the Workspace (#167)", () => {
  const blue = { blue: { symbol: "TSLA", sync: { interval: false, crosshair: true, time: true } } };
  it("are left out while there are none, so the Workspace is the same as one saved before #167", () => {
    expect(workspaceOf({ ...MINE, linkGroups: {} })).toEqual(MINE);
    expect(sameWorkspace({ ...MINE, linkGroups: {} }, MINE)).toBe(true);
  });

  it("are part of the Workspace once set: a change to them is a change to it", () => {
    expect(workspaceOf({ ...MINE, linkGroups: blue })).toEqual({ ...MINE, linkGroups: blue });
    expect(sameWorkspace({ ...MINE, linkGroups: blue }, MINE)).toBe(false);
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
    expect(remembered()).toEqual({ identity: DB, version: 5 });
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
        new Promise<SaveAnswer>((resolve) => answers.push(() => void realSave(ws, o).then(resolve)))
    );
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    store.edit({ activeSymbol: "XOM" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.saveWorkspace).toHaveBeenCalledTimes(1);
    answers[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.saveWorkspace).toHaveBeenCalledTimes(2);
    answers[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.saves.map((s) => s.workspace.activeSymbol)).toEqual(["AMD", "XOM"]);
    expect(remembered()).toEqual({ identity: DB, version: 6 });
  });

  it("sends an edit at once as the page closes, even while an earlier save is on its way", async () => {
    // The page may unload before the earlier save answers, and with it anything waiting on it.
    const { store, server } = await synced();
    const realSave = server.saveWorkspace;
    const answers: (() => void)[] = [];
    server.saveWorkspace = vi.fn(
      (ws: Workspace, o: { keepalive: boolean }) =>
        new Promise<SaveAnswer>((resolve) => answers.push(() => void realSave(ws, o).then(resolve)))
    );
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    store.edit({ activeSymbol: "XOM" });
    hide();
    expect(server.saveWorkspace).toHaveBeenCalledTimes(2);
    expect(server.saveWorkspace).toHaveBeenLastCalledWith({ ...MINE, activeSymbol: "XOM" }, { keepalive: true, identity: DB, user: 1 });
    // When the page stays (only hidden), both answer and nothing is sent again.
    answers.forEach((answer) => answer());
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saveWorkspace).toHaveBeenCalledTimes(2);
    expect(server.stored).toMatchObject({ workspace: { ...MINE, activeSymbol: "XOM" }, version: 6 });
    expect(remembered()).toEqual({ identity: DB, version: 6 });
  });

  it("saves nothing until the server has answered once, then saves the edit over its copy", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const realFetch = server.fetchWorkspace;
    let failNext = true;
    server.fetchWorkspace = (known) =>
      failNext ? ((failNext = false), Promise.reject(new Error("503"))) : realFetch(known);
    const s = startWorkspaceSync({
      defaults: DEFAULTS,
      readLocal: store.readLocal,
      applyServerCopy: store.applyServerCopy,
      subscribe: store.subscribe,
      fetchWorkspace: (known) => server.fetchWorkspace(known),
      saveWorkspace: (ws, o) => server.saveWorkspace(ws, o),
      storage,
      onPageHidden: () => () => {},
      onPageVisible: () => () => {},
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

describe("retrying a save that failed", () => {
  /** A synced page whose saves fail while `down` is set, as with the API stopped. */
  async function apiStopped() {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: MINE, version: 4, updatedAt: null });
    const tab = start(store, server);
    await server.answer();
    const api = { down: true, attempts: [] as number[] };
    const realSave = server.saveWorkspace;
    server.saveWorkspace = (ws, o) => {
      api.attempts.push(Date.now());
      return api.down ? Promise.reject(new Error("fetch failed")) : realSave(ws, o);
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return { store, server, tab, api };
  }
  it("keeps the edit in the page and saves it with the next edit once the API is back", async () => {
    const { store, server, api } = await apiStopped();
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(api.attempts).toHaveLength(1);
    expect(store.state.activeSymbol).toBe("AMD");
    expect(server.stored.version).toBe(4);

    api.down = false;
    store.edit({ watchlist: ["NVDA", "AMD"] });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.stored).toMatchObject({ workspace: { ...MINE, activeSymbol: "AMD", watchlist: ["NVDA", "AMD"] }, version: 5 });
  });

  it("saves the edit the next time the tab is focused once the API is back", async () => {
    const { store, server, tab, api } = await apiStopped();
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    api.down = false;
    tab.show();
    await server.answer();
    expect(server.gets.at(-1)).toBe("unchanged");
    expect(server.stored).toMatchObject({ workspace: { ...MINE, activeSymbol: "AMD" }, version: 5 });
    expect(api.attempts).toHaveLength(2);
  });

  it("tries again on its own, a little later each time, until the API is back", async () => {
    const { store, server, api } = await apiStopped();
    const t0 = Date.now();
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 615_000);
    const gaps = api.attempts.map((t, n) => t - (n === 0 ? t0 : api.attempts[n - 1]));
    expect(gaps).toEqual([SAVE_DELAY_MS, 5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000]);

    api.down = false;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(server.stored).toMatchObject({ workspace: { ...MINE, activeSymbol: "AMD" }, version: 5 });
    // Saved: nothing more is sent.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(api.attempts).toHaveLength(9);
  });

  it("starts again from a short wait after a save gets through", async () => {
    const { store, api } = await apiStopped();
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 5_000 + 10_000);
    expect(api.attempts).toHaveLength(3);
    api.down = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.attempts).toHaveLength(4);

    api.down = true;
    store.edit({ activeSymbol: "XOM" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    const failedAt = Date.now();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(api.attempts.slice(4)).toEqual([failedAt, failedAt + 5_000]);
  });

  it("keeps one retry waiting however many edits fail, so an outage isn't sent a storm", async () => {
    const { store, api } = await apiStopped();
    for (let n = 0; n < 30; n++) {
      store.edit({ watchlist: [`S${n}`] });
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 100);
    }
    // One save per edit, as when the API is up, and no retries piled up behind them: the
    // failures in a row have pushed the next try out to the longest wait.
    expect(api.attempts).toHaveLength(30);
    const lastFailed = api.attempts[29];
    await vi.advanceTimersByTimeAsync(lastFailed + RETRY_MAX_MS - 1 - Date.now());
    expect(api.attempts).toHaveLength(30);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.attempts).toHaveLength(31);
  });

  it("stops retrying when the workspace closes", async () => {
    const { store, tab, api } = await apiStopped();
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    tab.stop(); // still tries once more as it closes
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(api.attempts).toHaveLength(2);
  });
});

describe("refreshing when the tab comes back into focus", () => {
  /** Two tabs at one address, both showing the server's copy, sharing localStorage. */
  async function twoTabs() {
    const server = fakeServer({ workspace: MINE, version: 4, updatedAt: null });
    const storeA = fakeStore(MINE);
    const tabA = start(storeA, server);
    await server.answer();
    const storeB = fakeStore(MINE);
    const tabB = start(storeB, server);
    await server.answer();
    return { server, storeA, tabA, storeB, tabB };
  }

  it("shows an edit saved in another tab when this one is focused", async () => {
    const { server, storeA, storeB, tabB } = await twoTabs();
    storeA.edit({ watchlist: ["NVDA", "AMD"] });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.stored.version).toBe(5);

    tabB.show();
    await server.answer();
    expect(storeB.state).toEqual({ ...MINE, watchlist: ["NVDA", "AMD"] });
    // Taking it is not an edit: nothing is saved back.
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toHaveLength(1);
  });

  it("downloads nothing when focused while it already has the latest version", async () => {
    const { server, storeB, tabB } = await twoTabs();
    expect(server.gets).toHaveLength(2);
    tabB.show();
    await server.answer();
    expect(server.gets.slice(2)).toEqual(["unchanged"]);
    expect(storeB.state).toEqual(MINE);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });

  it("downloads its whole copy on load, even with a version saved from an earlier visit", async () => {
    // An edit whose save never landed survives a reload in localStorage, at the version it was
    // made from, so only the server's copy can tell whether it is a change the server lacks.
    remember(4);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: OTHER, version: 4, updatedAt: null });
    start(store, server);
    await server.answer();
    expect(server.gets).toEqual([{ workspace: OTHER, version: 4, updatedAt: null, identity: DB }]);
    expect(server.saves).toEqual([{ workspace: MINE, keepalive: false }]);
  });

  it("asks the server once when coming back to the tab fires both its show and focus events", async () => {
    const { server, tabB } = await twoTabs();
    const fetchWorkspace = vi.spyOn(server, "fetchWorkspace");
    tabB.show();
    tabB.show();
    await server.answer();
    expect(fetchWorkspace).toHaveBeenCalledTimes(1);
    // Once that answer is in, the next return to the tab asks again.
    tabB.show();
    await server.answer();
    expect(fetchWorkspace).toHaveBeenCalledTimes(2);
  });

  it("keeps an unsaved edit on focus and saves it over a newer copy from elsewhere", async () => {
    const { server, storeB, tabB } = await twoTabs();
    server.saveElsewhere(OTHER);
    storeB.edit({ activeSymbol: "AMD" });
    tabB.show();
    await server.answer();
    expect(storeB.state).toEqual({ ...MINE, activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.saves).toEqual([{ workspace: { ...MINE, activeSymbol: "AMD" }, keepalive: false }]);
    expect(server.stored.version).toBe(6);
  });

  it("saves on focus an edit whose save failed, when the server has nothing newer", async () => {
    const { server, storeB, tabB } = await twoTabs();
    const realSave = server.saveWorkspace;
    server.saveWorkspace = vi.fn().mockRejectedValueOnce(new Error("offline")).mockImplementation(realSave);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    storeB.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.stored.version).toBe(4);

    tabB.show();
    await server.answer();
    expect(server.gets.at(-1)).toBe("unchanged");
    expect(server.stored).toMatchObject({ workspace: { ...MINE, activeSymbol: "AMD" }, version: 5 });
    warn.mockRestore();
  });
});

// #63: each User has their own Workspace, and more than one may sign in to the same browser. Ann
// (User 1) synced this browser; Bea (User 2) signs in to it next.
describe("another User signing in to this browser", () => {
  const ANN = 1;
  const BEA = 2;
  const annsCopy = () => {
    remember(4);
    memory.set(OWNER_KEY, String(ANN));
    return fakeStore(MINE);
  };

  it("shows the defaults, not Ann's copy, when Bea has no Workspace, and never seeds hers with it", async () => {
    const store = annsCopy();
    const server = fakeServer({ workspace: null, version: 0, updatedAt: null, user: BEA });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(DEFAULTS);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    expect(memory.get(BEFORE_SYNC_KEY)).toBeUndefined();
    expect(memory.get(OWNER_KEY)).toBe(String(BEA));
    expect(remembered()).toBeNull();
  });

  it("takes Bea's own Workspace in place of Ann's, without setting Ann's aside", async () => {
    const store = annsCopy();
    const server = fakeServer({ workspace: OTHER, version: 1, updatedAt: null, identity: "beas-identity", user: BEA });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    expect(memory.get(BEFORE_SYNC_KEY)).toBeUndefined();
    expect(remembered()).toEqual({ identity: "beas-identity", version: 1 });
    // Bea's edits are then saved as hers.
    store.edit({ activeSymbol: "AMD" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.stored).toMatchObject({ workspace: { ...OTHER, activeSymbol: "AMD" }, version: 2, user: BEA });
  });

  it("drops an edit made to Ann's copy before the server answered for Bea", async () => {
    const store = annsCopy();
    const server = fakeServer({ workspace: null, version: 0, updatedAt: null, user: BEA });
    start(store, server);
    store.edit({ activeSymbol: "AMD" });
    await server.answer();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.state).toEqual(DEFAULTS);
    expect(server.saves).toEqual([]);
  });

  it("treats a copy synced before Users had their own Workspaces as the first Admin's", async () => {
    remember(4);
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: null, version: 0, updatedAt: null, user: BEA });
    start(store, server);
    await server.answer();
    expect(store.state).toEqual(DEFAULTS);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
  });

  it("treats a copy that never synced as the first Admin's too, so it never seeds Bea's", async () => {
    const store = fakeStore(MINE);
    const server = fakeServer({ workspace: null, version: 0, updatedAt: null, user: BEA });
    start(store, server);
    await server.answer();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.state).toEqual(DEFAULTS);
    expect(server.saves).toEqual([]);
  });

  it("still seeds Ann's empty Workspace from her own copy, as a fresh terminal.db's", async () => {
    const store = annsCopy();
    const server = fakeServer({ workspace: null, version: 0, updatedAt: null, user: ANN });
    start(store, server);
    await server.answer();
    expect(server.saves).toEqual([{ workspace: MINE, keepalive: false }]);
    expect(server.stored.user).toBe(ANN);
  });

  it("doesn't save Ann's edit as Bea's when Bea signs in from another tab while it waits, and takes Bea's", async () => {
    const store = annsCopy();
    const server = fakeServer({ workspace: MINE, version: 4, updatedAt: null, user: ANN });
    start(store, server);
    await server.answer();
    store.edit({ activeSymbol: "AMD" });
    server.replaceDatabase({ workspace: OTHER, version: 1, updatedAt: null, identity: DB, user: BEA });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(server.refused).toEqual([{ ...MINE, activeSymbol: "AMD" }]);
    await server.answer();
    expect(store.state).toEqual(OTHER);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.saves).toEqual([]);
    expect(server.stored).toMatchObject({ workspace: OTHER, version: 1, user: BEA });
  });
});
