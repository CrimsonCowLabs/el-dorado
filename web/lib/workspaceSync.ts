// Keeping the Workspace on the server (ADR-0017, #43). The server's copy (GET/PUT /api/workspace)
// is the real one; the zustand store's localStorage copy is a cache, shown at once on load.
//
// The rules, kept out of React so they can be tested on their own:
// - Loading: the page shows its local copy, then asks the server. When the server has none, a
//   browser seeds it only if it has a Workspace of its own (anything but the defaults). When the
//   server's copy is newer and differs, it replaces the local one, and the local one is set aside
//   once under BEFORE_SYNC_KEY, for recovery from the console. When the user edited before the
//   server answered, or the server's copy isn't newer than the last one this browser saved, the
//   local copy is saved over it instead.
// - Saving: an edit is saved about a second after the last one, so a widget drag is one save, and
//   at once (keepalive) when the page is hidden or closed. The latest save wins, and saves go
//   one at a time so an earlier one can't land after a later one. Nothing is saved until the
//   server has answered a pull, so a page that couldn't load the server's copy never overwrites
//   it blind. Nothing about saving is shown, and a failed save is only logged; it stays unsaved,
//   so the next edit, hide or pull saves it.
//
// Seams for refreshing on focus and retrying failed saves (#44): `pull()` asks the server again
// and applies the same loading rules, and `flush()` saves an unsaved change now.

import type { LayoutItem, WidgetInstance } from "../store/terminal";

/** The Owner Account's Workspace: what the server keeps and every browser shows. */
export type Workspace = {
  activeSymbol: string;
  widgets: WidgetInstance[];
  layout: LayoutItem[];
  watchlist: string[];
};

/** GET and PUT /api/workspace's answer: no Workspace at version 0 until one is saved. */
export type ServerWorkspace = { workspace: Workspace | null; version: number; updatedAt: string | null };

export const WORKSPACE_PATH = "/api/workspace";

/** Where the local copy is set aside, once, when the server's copy replaces it. */
export const BEFORE_SYNC_KEY = "eldorado-workspace-before-sync";

/** The server version this browser's copy last matched (by saving it or taking it). */
export const SYNCED_VERSION_KEY = "eldorado-workspace-synced-version";

/** How long after the last edit a change is saved. */
export const SAVE_DELAY_MS = 1000;

export interface WorkspaceSyncDeps {
  /** The Workspace a browser with nothing saved shows. */
  defaults: Workspace;
  /** The Workspace the page shows now. */
  readLocal(): Workspace;
  /** Shows the server's copy in place of the local one. */
  applyServerCopy(workspace: Workspace): void;
  /** Calls `onChange` whenever the page's state changes; returns the unsubscribe. */
  subscribe(onChange: () => void): () => void;
  fetchWorkspace(): Promise<ServerWorkspace>;
  /** `keepalive` is set when the page is going away, so the save outlives it. */
  saveWorkspace(workspace: Workspace, options: { keepalive: boolean }): Promise<ServerWorkspace>;
  storage: Pick<Storage, "getItem" | "setItem">;
  /** Calls `onHidden` when the page is hidden or closed; returns the unsubscribe. */
  onPageHidden(onHidden: () => void): () => void;
}

export interface WorkspaceSync {
  /** Asks the server for its copy and applies the loading rules. Runs once on start. */
  pull(): Promise<void>;
  /** Saves an unsaved change now, rather than after the delay. */
  flush(options?: { keepalive?: boolean }): void;
  /** Stops listening, saving an unsaved change first. */
  stop(): void;
}

/** What to do with the server's copy when it arrives. */
export type ServerCopyDecision = "keep" | "upload" | "take";

/** The loading rules, as one decision. `syncedVersion` is the server version the local copy last
 * matched, or null if it never did; `unsaved` is an edit not yet saved. */
export function decideOnServerCopy({
  server,
  local,
  defaults,
  syncedVersion,
  unsaved,
}: {
  server: ServerWorkspace;
  local: Workspace;
  defaults: Workspace;
  syncedVersion: number | null;
  unsaved: boolean;
}): ServerCopyDecision {
  if (unsaved) return "upload";
  if (!server.workspace) return sameWorkspace(local, defaults) ? "keep" : "upload";
  if (sameWorkspace(server.workspace, local)) return "keep";
  if (syncedVersion !== null && server.version <= syncedVersion) return "upload";
  return "take";
}

/** Whether two Workspaces hold the same thing, whatever order their keys or layout items are in. */
export function sameWorkspace(a: Workspace, b: Workspace): boolean {
  return workspaceKey(a) === workspaceKey(b);
}

function workspaceKey({ activeSymbol, widgets, layout, watchlist }: Workspace): string {
  const sortedLayout = [...layout].sort((x, y) => (x.i < y.i ? -1 : x.i > y.i ? 1 : 0));
  return stableJson({ activeSymbol, widgets, layout: sortedLayout, watchlist });
}

/** JSON with every object's keys sorted, and undefined values dropped as JSON drops them. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : v
  );
}

/** Only the Workspace's own fields of the page's state. */
export function workspaceOf({ activeSymbol, widgets, layout, watchlist }: Workspace): Workspace {
  return { activeSymbol, widgets, layout, watchlist };
}

export function startWorkspaceSync(deps: WorkspaceSyncDeps): WorkspaceSync {
  const { storage } = deps;
  /** The last Workspace seen, as its key: a store change that leaves it alone isn't an edit. */
  let seen = workspaceKey(deps.readLocal());
  /** An edit the server hasn't confirmed saving. */
  let unsaved = false;
  /** The debounced save, while one is waiting. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A save is on its way; another waits for it (`again`), so they reach the server in order. */
  let inFlight = false;
  let again: { keepalive: boolean } | undefined;
  /** The server has answered a pull. Until then nothing is saved, so a page that couldn't load
   * the server's copy never overwrites it blind; the next successful pull saves the edit. */
  let pulled = false;
  let stopped = false;

  const syncedVersion = (): number | null => {
    const raw = storage.getItem(SYNCED_VERSION_KEY);
    const n = raw === null ? NaN : Number(raw);
    return Number.isInteger(n) ? n : null;
  };
  const setSyncedVersion = (version: number) => storage.setItem(SYNCED_VERSION_KEY, String(version));

  const save = (keepalive: boolean) => {
    clearTimeout(timer);
    timer = undefined;
    if (!pulled) return;
    if (inFlight) {
      again = { keepalive: keepalive || (again?.keepalive ?? false) };
      return;
    }
    inFlight = true;
    const workspace = workspaceOf(deps.readLocal());
    const key = workspaceKey(workspace);
    deps
      .saveWorkspace(workspace, { keepalive })
      .then((saved) => {
        // Saves go one at a time, so each answer's version is the newest.
        setSyncedVersion(saved.version);
        // An edit made while this save was on its way is still unsaved.
        if (seen === key) unsaved = false;
      })
      .catch((err: unknown) => console.warn("Couldn't save the Workspace:", err))
      .finally(() => {
        inFlight = false;
        const next = again;
        again = undefined;
        if (next && unsaved) save(next.keepalive);
      });
  };

  const flush = ({ keepalive = false }: { keepalive?: boolean } = {}) => {
    if (unsaved) save(keepalive);
  };

  const unsubscribe = deps.subscribe(() => {
    const key = workspaceKey(deps.readLocal());
    if (key === seen) return;
    seen = key;
    unsaved = true;
    clearTimeout(timer);
    timer = setTimeout(() => save(false), SAVE_DELAY_MS);
  });
  const stopHidden = deps.onPageHidden(() => flush({ keepalive: true }));

  const pull = async () => {
    let server: ServerWorkspace;
    try {
      server = await deps.fetchWorkspace();
    } catch (err) {
      console.warn("Couldn't load the Workspace:", err);
      return;
    }
    if (stopped) return;
    pulled = true;
    const local = workspaceOf(deps.readLocal());
    const decision = decideOnServerCopy({
      server,
      local,
      defaults: deps.defaults,
      syncedVersion: syncedVersion(),
      unsaved,
    });
    if (decision === "keep") {
      if (server.workspace) setSyncedVersion(server.version);
    } else if (decision === "upload") {
      // The local copy is a change the server lacks, unsaved until a save of it succeeds. A
      // waiting debounced save sends it; otherwise it goes now (after any save on its way).
      unsaved = true;
      if (timer === undefined) save(false);
    } else if (server.workspace) {
      if (!sameWorkspace(local, deps.defaults) && storage.getItem(BEFORE_SYNC_KEY) === null) {
        storage.setItem(BEFORE_SYNC_KEY, JSON.stringify(local));
      }
      seen = workspaceKey(server.workspace);
      setSyncedVersion(server.version);
      deps.applyServerCopy(server.workspace);
    }
  };

  void pull();

  return {
    pull,
    flush,
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      stopHidden();
      flush();
    },
  };
}
