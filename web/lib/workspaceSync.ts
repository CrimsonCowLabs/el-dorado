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
//   one at a time so an earlier one can't land after a later one, but for the keepalive save,
//   which can't wait on a page going away. Nothing is saved until the server has answered a
//   pull, so a page that couldn't load the server's copy never overwrites it blind. Nothing about saving is shown, and a failed save is only logged; it stays unsaved,
//   so the next edit, hide or pull saves it, and it is tried again on its own after RETRY_FIRST_MS,
//   twice as long after each failure in a row, up to RETRY_MAX_MS (#44).
// - Refreshing (#44): when the tab is shown or focused again, it pulls once more with the same
//   rules, so a save from another tab or device shows up. It sends the version it has, and the
//   server answers "unchanged", downloading nothing, when that is still the latest. An unsaved
//   edit is saved over a newer copy rather than replaced by it.
// - Another terminal.db (#47): a version counts only in the database that made it, so the browser
//   remembers it with that database's identity (SYNCED_KEY). When the server's identity isn't the
//   remembered one (another volume, a fresh DATA_DIR, or a browser that synced
//   before identities, which remembers only a version), the browser treats itself as never
//   synced: it takes the server's copy, or seeds an empty server by the usual rule, and never
//   uploads because its own version is higher. The copy it replaces is set aside under
//   BEFORE_SYNC_KEY even over an older one, since a database swap is when a layout is lost.
//   An edit made from another database's copy is set aside and replaced too, rather than saved:
//   a save names the identity it was made from, and the server refuses it for another, as when
//   a save that failed is tried again after the swap.
// - Another User (ADR-0021, #63): each User has their own Workspace, and more than one may sign
//   in to the same browser, whose localStorage copy is then the last one's. The server names the
//   User it answers for, and the browser remembers whose copy it has (OWNER_KEY). When the
//   server's User isn't that one, the copy is another User's: the page takes the server's copy,
//   or the defaults when the User has none, and never seeds, saves or sets aside the other's. A
//   save names the User whose copy it is, and the server refuses it for another, as when another
//   User signed in from another tab while it waited.

import type { LinkGroups } from "./linkGroups";
import type { LayoutItem, WidgetInstance } from "../store/terminal";

/** A User's Workspace: what the server keeps and every browser they sign in to shows. */
export type Workspace = {
  activeSymbol: string;
  widgets: WidgetInstance[];
  layout: LayoutItem[];
  /** Each link group's symbol and what its charts share (#167); absent while none is set, as in
   * a Workspace saved before #167. */
  linkGroups?: LinkGroups;
};

/** GET and PUT /api/workspace's answer: no Workspace at version 0 until one is saved. `identity`
 * is made with the User's first save in the server's terminal.db (null until then); a version
 * means something only together with it (#47). `user` is the id of the User it is (#63); a server
 * from before then names none. */
export type ServerWorkspace = {
  workspace: Workspace | null;
  version: number;
  updatedAt: string | null;
  identity: string | null;
  user?: number;
};

/** A version of one terminal.db's Workspace: what a browser remembers it last matched. */
export type SyncedVersion = { identity: string; version: number };

/** What a page remembers it last matched. A browser that synced before #47 remembers only a
 * version, so its identity is null, and it matches no database. */
type Remembered = { identity: string | null; version: number };

/** A GET's answer: the server's Workspace, or "unchanged" when it is still the version the page
 * said it had (`?known=`), so nothing is downloaded. */
export type WorkspaceAnswer = ServerWorkspace | "unchanged";

/** A PUT's answer: the saved Workspace, or "other-database" when the save named the identity of
 * another terminal.db than the server's, or another User than the one signed in (409), and nothing
 * was saved. */
export type SaveAnswer = ServerWorkspace | "other-database";

export const WORKSPACE_PATH = "/api/workspace";

/** Where the local copy is set aside, once, when the server's copy replaces it; and again when
 * the server's terminal.db is another one. */
export const BEFORE_SYNC_KEY = "eldorado-workspace-before-sync";

/** The server version this browser's copy last matched (by saving it or taking it), with its
 * terminal.db's identity, as JSON: a SyncedVersion. */
export const SYNCED_KEY = "eldorado-workspace-synced";

/** Where a browser that synced before #47 remembers only a version. Read once, as a version of no
 * known database, and removed when the browser next matches one. */
export const OLD_SYNCED_VERSION_KEY = "eldorado-workspace-synced-version";

/** The id of the User whose Workspace this browser's copy is (#63). A browser from before
 * then has none, and its copy is the first Admin's, the one Workspace there was. */
export const OWNER_KEY = "eldorado-workspace-user";

/** The first Admin's id: the User every Workspace synced before #63 belonged to. */
const FIRST_ADMIN_ID = 1;

/** How long after the last edit a change is saved. */
export const SAVE_DELAY_MS = 1000;

/** How long after a failed save it is tried again; each failure in a row doubles it, up to
 * RETRY_MAX_MS. */
export const RETRY_FIRST_MS = 5_000;
export const RETRY_MAX_MS = 5 * 60_000;

export interface WorkspaceSyncDeps {
  /** The Workspace a browser with nothing saved shows. */
  defaults: Workspace;
  /** The Workspace the page shows now. */
  readLocal(): Workspace;
  /** Shows the server's copy in place of the local one. */
  applyServerCopy(workspace: Workspace): void;
  /** Calls `onChange` whenever the page's state changes; returns the unsubscribe. */
  subscribe(onChange: () => void): () => void;
  /** GET /api/workspace. With `known`, a version this page already has, the server answers
   * "unchanged" instead of the Workspace when its Workspace is still that one: the same version
   * of the same terminal.db. */
  fetchWorkspace(known: SyncedVersion | null): Promise<WorkspaceAnswer>;
  /** `keepalive` is set when the page is going away, so the save outlives it. `identity` is the
   * database the page's copy was last matched with, if it knows one, and `user` the User whose
   * copy it is, if it knows that; the server refuses the save when either is another than its own. */
  saveWorkspace(
    workspace: Workspace,
    options: { keepalive: boolean; identity: string | null; user: number | null }
  ): Promise<SaveAnswer>;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Calls `onHidden` when the page is hidden or closed; returns the unsubscribe. */
  onPageHidden(onHidden: () => void): () => void;
  /** Calls `onVisible` when the page is shown or focused again; returns the unsubscribe. */
  onPageVisible(onVisible: () => void): () => void;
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

/** The loading rules, as one decision. `synced` is the server version the local copy last
 * matched, with its terminal.db's identity, or null if it never did; `owner` is the User whose
 * copy it is, or null if that isn't known; `unsaved` is an edit not yet saved. "take" with a server
 * that has no Workspace takes the defaults. */
export function decideOnServerCopy({
  server,
  local,
  defaults,
  synced,
  owner = null,
  unsaved,
}: {
  server: WorkspaceAnswer;
  local: Workspace;
  defaults: Workspace;
  synced: Remembered | null;
  owner?: number | null;
  unsaved: boolean;
}): ServerCopyDecision {
  // Another User's copy (#63), edited or not, is never theirs to keep or save: the page shows the
  // signed-in User's own.
  if (server !== "unchanged" && fromOtherUser(owner, server)) return sameWorkspace(local, server.workspace ?? defaults) ? "keep" : "take";
  // An edit wins, but for one made from another database's copy: saving it would replace this
  // database's Workspace with a layout built on that one.
  if (unsaved) return server !== "unchanged" && server.workspace && fromOtherDatabase(synced, server) ? "take" : "upload";
  if (server === "unchanged") return "keep";
  if (!server.workspace) return sameWorkspace(local, defaults) ? "keep" : "upload";
  if (sameWorkspace(server.workspace, local)) return "keep";
  // A version is newer or older only within one terminal.db; in another, this browser never synced.
  if (sameDatabase(synced, server) && server.version <= synced.version) return "upload";
  return "take";
}

/** Whether the remembered version is of the server's terminal.db. A version from before #47, with
 * no identity, is of none. */
function sameDatabase(synced: Remembered | null, server: ServerWorkspace): synced is SyncedVersion {
  return synced !== null && synced.identity !== null && synced.identity === server.identity;
}

/** Whether the remembered version is known to be of another terminal.db than the server's. A
 * version from before #47 names no database, so it isn't known to be of another. */
function fromOtherDatabase(synced: Remembered | null, server: ServerWorkspace): boolean {
  return synced !== null && synced.identity !== null && synced.identity !== server.identity;
}

/** Whether the local copy is known to be another User's than the one the server answered for. */
function fromOtherUser(owner: number | null, server: ServerWorkspace): boolean {
  return owner !== null && typeof server.user === "number" && server.user !== owner;
}

/** The User whose Workspace this browser's copy is, from localStorage: the one it names, or else the
 * first Admin. A copy from before #63, synced or only ever local, was the one owner's; and so no
 * copy of unknown owner can seed another User's empty Workspace. */
function readOwner(storage: Pick<Storage, "getItem">): number {
  const raw = storage.getItem(OWNER_KEY);
  const user = raw === null ? NaN : Number(raw);
  return Number.isInteger(user) && user > 0 ? user : FIRST_ADMIN_ID;
}

/** What this browser remembers it last matched, from localStorage: a SyncedVersion, or a version
 * of no known database from before #47, or null if it never synced. */
function readRemembered(storage: Pick<Storage, "getItem">): Remembered | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(SYNCED_KEY) ?? "null");
    if (value && typeof value === "object") {
      const { identity, version } = value as Partial<SyncedVersion>;
      if (typeof identity === "string" && typeof version === "number" && Number.isInteger(version)) {
        return { identity, version };
      }
    }
  } catch {
    // Not JSON: as if nothing were remembered under it.
  }
  const old = storage.getItem(OLD_SYNCED_VERSION_KEY);
  const version = old === null ? NaN : Number(old);
  return Number.isInteger(version) ? { identity: null, version } : null;
}

/** Whether two Workspaces hold the same thing, whatever order their keys or layout items are in. */
export function sameWorkspace(a: Workspace, b: Workspace): boolean {
  return workspaceKey(a) === workspaceKey(b);
}

function workspaceKey(workspace: Workspace): string {
  const { activeSymbol, widgets, layout, linkGroups } = workspaceOf(workspace);
  const sortedLayout = [...layout].sort((x, y) => (x.i < y.i ? -1 : x.i > y.i ? 1 : 0));
  return stableJson({ activeSymbol, widgets, layout: sortedLayout, linkGroups });
}

/** JSON with every object's keys sorted, and undefined values dropped as JSON drops them. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : v
  );
}

/** Only the Workspace's own fields of the page's state. Link groups are left out while there are
 * none, so a Workspace with none is the same as one saved before #167. The `watchlist` a copy
 * from before #196 holds is dropped: the User's Watchlists are kept apart (lib/watchlists.ts). */
export function workspaceOf({ activeSymbol, widgets, layout, linkGroups }: Workspace): Workspace {
  const groups = linkGroups && Object.keys(linkGroups).length > 0 ? { linkGroups } : {};
  return { activeSymbol, widgets, layout, ...groups };
}

export function startWorkspaceSync(deps: WorkspaceSyncDeps): WorkspaceSync {
  const { storage } = deps;
  /** The last Workspace seen, as its key: a store change that leaves it alone isn't an edit. */
  let seen = workspaceKey(deps.readLocal());
  /** An edit the server hasn't confirmed saving. */
  let unsaved = false;
  /** The debounced save, while one is waiting. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Saves on their way. Another waits for them (`again`), so they reach the server in order;
   * only a keepalive save, as the page goes away, doesn't wait. */
  let inFlight = 0;
  let again = false;
  /** How many saves were sent, and the latest of them that has answered. */
  let sends = 0;
  let answered = 0;
  /** The next try of a save that failed, and how long the one after it waits. */
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = RETRY_FIRST_MS;
  /** The server has answered a pull. Until then nothing is saved, so a page that couldn't load
   * the server's copy never overwrites it blind; the next successful pull saves the edit. */
  let pulled = false;
  let stopped = false;

  /** The server version this page's copy last matched, with its terminal.db's identity. It is
   * read from localStorage once, as the local copy is, and then kept in memory: other tabs at
   * this address write the same key when they save, and their version says nothing about what
   * this page shows. */
  let synced = readRemembered(storage);
  const setSynced = ({ identity, version }: ServerWorkspace) => {
    // Only an answer with a Workspace has an identity, and only such an answer is ever matched.
    if (identity === null) return;
    synced = { identity, version };
    storage.setItem(SYNCED_KEY, JSON.stringify(synced));
    storage.removeItem(OLD_SYNCED_VERSION_KEY);
  };
  /** The User whose Workspace this page's copy is (#63), read once and kept like `synced`. */
  let owner: number = readOwner(storage);
  const setOwner = (user: number | undefined) => {
    if (user === undefined) return;
    owner = user;
    storage.setItem(OWNER_KEY, String(user));
  };

  const save = (keepalive: boolean) => {
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    if (!pulled) return;
    // A page going away can't wait for the save on its way: it may unload before that answers,
    // and a save waiting on it would never go. Its keepalive save goes at once, after the other.
    if (inFlight > 0 && !keepalive) {
      again = true;
      return;
    }
    inFlight++;
    const sent = ++sends;
    const workspace = workspaceOf(deps.readLocal());
    const key = workspaceKey(workspace);
    deps
      .saveWorkspace(workspace, { keepalive, identity: synced?.identity ?? null, user: owner })
      .then((saved) => {
        // The server's terminal.db isn't the one this copy was made from, or its User isn't this
        // copy's: the edit stays unsaved and the server's copy is fetched, which replaces it.
        if (saved === "other-database") {
          if (!stopped) void pull();
          return;
        }
        // The latest save's version is the newest, even if an earlier one answers after it.
        if (sent > answered) {
          answered = sent;
          setSynced(saved);
        }
        // An edit made while this save was on its way is still unsaved.
        if (seen === key) unsaved = false;
        retryDelay = RETRY_FIRST_MS;
      })
      .catch((err: unknown) => {
        console.warn("Couldn't save the Workspace:", err);
        if (stopped) return;
        // Tried again later, and later each time, so a stopped API isn't sent a save a second.
        // The next edit, focus or hide tries sooner.
        retryTimer = setTimeout(() => flush(), retryDelay);
        retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
      })
      .finally(() => {
        inFlight--;
        if (inFlight > 0 || !again) return;
        again = false;
        if (unsaved) save(false);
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
  const stopVisible = deps.onPageVisible(() => void pull());

  /** The pull on its way. Coming back to a tab can fire both its show and focus events, and a
   * pull asked for while one is on its way is that one. */
  let pulling: Promise<void> | undefined;
  const pull = (): Promise<void> => {
    pulling ??= pullOnce().finally(() => (pulling = undefined));
    return pulling;
  };

  const pullOnce = async () => {
    let server: WorkspaceAnswer;
    try {
      // The first pull downloads the whole copy: an edit whose save never landed survives a
      // reload at the version it was made from, and only the server's copy can show it is one.
      // After that, the page knows its own unsaved edits, and asks only whether there is news.
      // A version from before #47 names no database, so it can't be asked about.
      const known = pulled && synced?.identity ? { identity: synced.identity, version: synced.version } : null;
      server = await deps.fetchWorkspace(known);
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
      synced,
      owner,
      unsaved,
    });
    const copy = server === "unchanged" ? null : server;
    const otherUser = copy !== null && fromOtherUser(owner, copy);
    if (copy) setOwner(copy.user);
    const dropUnsaved = () => {
      unsaved = false;
      clearTimeout(timer);
      timer = undefined;
      clearTimeout(retryTimer);
      retryTimer = undefined;
    };
    if (otherUser) {
      // Another User's copy (#63): none of it, edited or not, is saved as this User's, and what
      // this browser remembers matching is of the other's Workspace, so it is forgotten.
      dropUnsaved();
      synced = null;
      storage.removeItem(SYNCED_KEY);
      storage.removeItem(OLD_SYNCED_VERSION_KEY);
    }
    if (decision === "keep") {
      if (copy?.workspace) setSynced(copy);
    } else if (decision === "upload") {
      // The local copy is a change the server lacks, unsaved until a save of it succeeds. A
      // waiting debounced save sends it; otherwise it goes now (after any save on its way).
      unsaved = true;
      if (timer === undefined) save(false);
    } else if (copy) {
      // Only another User's copy is replaced by the defaults, when this User has no Workspace.
      const next = copy.workspace ?? deps.defaults;
      // The copy is set aside once, but again when it was synced with another terminal.db: a
      // database swap is when a layout is most likely lost, and the older copy is of the swap
      // before. A browser that never synced keeps the first. Another User's is never kept.
      const otherDatabase = synced !== null && !sameDatabase(synced, copy);
      if (!otherUser && !sameWorkspace(local, deps.defaults) && (otherDatabase || storage.getItem(BEFORE_SYNC_KEY) === null)) {
        storage.setItem(BEFORE_SYNC_KEY, JSON.stringify(local));
      }
      // An edit made from another database's copy, set aside above, is not saved.
      dropUnsaved();
      seen = workspaceKey(next);
      setSynced(copy);
      deps.applyServerCopy(next);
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
      stopVisible();
      flush();
    },
  };
}
