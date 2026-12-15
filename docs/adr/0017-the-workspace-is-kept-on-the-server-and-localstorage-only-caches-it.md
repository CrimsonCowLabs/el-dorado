---
status: accepted
---

# The Workspace is kept on the server, and localStorage only caches it

The Owner Account's widgets, grid layout, watchlist and active symbol have lived only in the browser's localStorage, in a zustand persist store (`eldorado-workspace`, `web/store/terminal.ts`). ADR-0010 kept it there ("The workspace layout stays in localStorage as it is today"), and `web/lib/pluginTourSteps.ts` gave the same reasoning for the Tour's seen-steps hint. But localStorage belongs to one exact address, host and port. Since ADR-0016 the app is reached at more than one address as a matter of course: `localhost`, a Tailscale IP, a MagicDNS name, a `tailscale serve` HTTPS name. Opening El Dorado at another address, in a new browser or after clearing site data shows the default workspace, and it looks as if the owner's layout was lost. For a single-owner app that already keeps its Markers on the server for the same reason, that is the wrong place for it.

## Decision

**The Owner Account has one Workspace, and the server keeps it.** Not one per device or browser: El Dorado has one owner (ADR-0016), and a layout per device is a feature nobody has asked for. The server's copy is the real one; the browser's localStorage copy becomes a cache that shows at once on load.

### On the server

- **One row in its own table** in `terminal.db` (`server/src/workspace.ts`): `workspace (id = 1, data, version, updated_at)`, the saved JSON, a version that goes up by one on every save, and when it was saved. It goes in `terminal.db`, not `cache.db`, because it is user data (ADR-0009).
- **`GET /api/workspace`** answers `{ workspace, version, updatedAt }`, with `workspace: null` at version 0 before anything was saved; with `?known=<version>` it answers 204 and nothing else when that is still the stored version (#44). **`PUT /api/workspace`** with `{ workspace }` replaces it, bumps the version and answers the same. Both sit behind `X-Api-Key`, like every other non-public route, so the browser reaches them only through the web app's `/api` proxy with a Web Session (ADR-0016).
- **It is neither a Setting nor a Marker.** No env var overrides it, it changes freely, and it isn't in the `settings` table: a Marker only goes from unset to set, and a Setting is configuration a user may set by env var.
- **The server checks only the basic shape**: an object with an `activeSymbol` string, `widgets` and `layout` arrays of objects and a `watchlist` array of strings. What a widget or layout item holds is the web app's business, so a widget type no Plugin registers any more is kept, as it already was in localStorage. A body over 256 KB is refused with 413 (a real Workspace is a few KB); the route parses its own body for that, ahead of the API's 100 KB blanket parser, and so has its own per-IP limit of the same size as the API's. A refused save changes nothing.
- **The latest save wins.** There is no conflict check: one owner editing in two windows at once is rare, and a merge of two layouts has no right answer.

### In the browser

The rules live in `web/lib/workspaceSync.ts`, outside React, and `web/lib/useWorkspaceSync.ts` connects them to the store, localStorage, the API and the page's events.

- **Loading.** The page shows its local copy straight away, then asks the server. Nothing waits on a spinner.
  - When the server has no Workspace yet, **the first browser that actually has one of its own seeds it**. A browser showing only the defaults (nothing saved, or a saved copy that equals the defaults) never seeds the server, so opening a fresh browser first can't overwrite a real layout elsewhere with the defaults.
  - When the server's copy is newer and differs from the local one, the page takes it. **The local copy it replaces is kept once** under `eldorado-workspace-before-sync` in localStorage, for recovery from the console; a later swap never overwrites it, and a copy that was only the defaults isn't kept.
  - "Newer" is decided by version: the browser remembers the server version its copy last matched (`eldorado-workspace-synced-version`), by saving it or taking it. A page reads it from localStorage once, on load, and then keeps its own in memory, since other tabs at the same address write the same key. A browser that never synced takes the server's copy. When the server's version is no newer than that, the local copy holds a change the server never got, and it is saved over the server's.
  - **An edit made before the server answers wins**: the swap is skipped and the edit is saved over the server's copy, so the owner never sees their change undone.
- **Refreshing on focus** (#44). When a tab is shown again (`visibilitychange` to visible) or its window regains focus (`focus`), it asks the server again, once however many of those fire, and applies the same rules: a save from another tab or device shows up, and an unsaved edit is saved over it instead (the latest save wins; there is no conflict prompt). It sends the version it has (`?known=`), so a tab that already has the latest downloads nothing. The page's first load always downloads the whole copy: an edit whose save never landed survives a reload at the version it was made from, and only the server's copy shows it is one.
- **Saving.** A change is saved about a second after the last edit, so dragging a widget sends one save, not one per frame. A pending change is also saved at once when the tab is hidden or closed (`visibilitychange` to hidden, `pagehide`), as a `keepalive` request so it outlives the page. Nothing about saving is shown. A failed save is logged and the change stays unsaved, in the page and localStorage, so the next edit, hide or focus saves it, and it is tried again on its own after 5 seconds, twice as long after each failure in a row, up to 5 minutes, so a stopped API isn't sent a storm of saves (#44). Saves go one at a time, so an earlier save can't reach the server after a later one and undo it; only the keepalive save as the page goes away doesn't wait for one on its way, since the page may unload before that answers (#44). Nothing is saved until the server has answered the page's first request for its copy, so a page that couldn't load it (the api restarting, say) never saves a stale cache over it; the edit waits, unsaved, for the next successful load.
- **What is saved.** Only the Workspace: `activeSymbol`, `widgets`, `layout`, `watchlist`. Whether the Command Palette is open (`commandOpen`) is no longer saved anywhere, as Settings and the Tour already weren't, and a local copy saved before this restores only its Workspace. The Tour's seen-steps hint stays in localStorage only: a new browser showing the "new tour steps" dot once more costs nothing, while a lost layout does.
- **Signing out leaves the local copy in place.** It is the owner's own data in the owner's own browser, and the next sign-in shows it at once before the server answers.

## Considered options

- **A Workspace per device or browser.** Rejected: it is the behaviour that looks like data loss today, and a single owner wants the same layout everywhere.
- **Keep it in the `settings` table, like a Marker.** Rejected: Markers are one-time timestamps that the UI can only set, and the table's values are plain strings for configuration. The Workspace is a document that changes all the time and needs a version.
- **Server only, no local copy.** Rejected: the page would show the defaults, or a spinner, until the server answers. The local copy makes the first paint the owner's own layout.
- **Conflict detection on save (a version check that refuses a stale save).** Rejected for now: one owner, rarely in two windows at once, and nothing useful to show when two layouts conflict. The version is in place if it is ever wanted.
- **Seed from whichever browser loads first, defaults or not.** Rejected: opening a fresh browser first after upgrading would replace the real layout with the defaults everywhere.

## Consequences

- ADR-0010's "The workspace layout stays in localStorage as it is today" no longer holds; it carries a note pointing here. Its reasoning for the Markers stands.
- New in the API: `server/src/workspace.ts` and `server/src/routes/workspace.ts`, mounted at `/api/workspace`. New in the web app: `web/lib/workspaceSync.ts` and `web/lib/useWorkspaceSync.ts`; the store in `web/store/terminal.ts` no longer persists `commandOpen`.
- An owner upgrading with layouts at several addresses should open the one with the real layout first, since the first browser with a saved Workspace seeds the server's; the README says so. Every other browser then takes the server's copy and keeps its own under `eldorado-workspace-before-sync`.
- A page that stays open sees a change saved from another window when it is next shown or focused, not while it is in view; there is no push from the server (#44).
- CONTEXT.md gains **Workspace**.
