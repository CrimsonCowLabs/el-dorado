"use client";

import { useEffect } from "react";
import { DEFAULT_WORKSPACE, useTerminal } from "../store/terminal";
import { ApiError } from "./api";
import { readLinkGroups } from "./linkGroups";
import {
  startWorkspaceSync,
  WORKSPACE_PATH,
  type SaveAnswer,
  type SyncedVersion,
  type Workspace,
  type WorkspaceAnswer,
} from "./workspaceSync";

// Connects the page to the Workspace's sync rules (lib/workspaceSync.ts, ADR-0017, #43): the
// zustand store, localStorage, the /api/workspace calls through the web app's /api proxy (which
// needs a Web Session) and the page's hide, close, show and focus events.

/** Browsers refuse a keepalive request whose body is over 64 KB; a larger save goes as usual. */
const KEEPALIVE_MAX_BYTES = 60 * 1024;

/** PUT /api/workspace, naming the terminal.db the copy was made from and the User whose copy it
 * is; the server answers 409 when either isn't its own (#47, #63). */
async function saveWorkspace(
  workspace: Workspace,
  { keepalive, identity, user }: { keepalive: boolean; identity: string | null; user: number | null }
): Promise<SaveAnswer> {
  const body = JSON.stringify({ workspace, ...(identity === null ? {} : { identity }), ...(user === null ? {} : { user }) });
  const res = await fetch(WORKSPACE_PATH, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: keepalive && new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES,
  });
  if (res.status === 409) return "other-database";
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
  }
  return res.json();
}

/** GET /api/workspace; with `known`, the server answers 204 when its Workspace is still that
 * version of that terminal.db (#47). */
async function fetchWorkspace(known: SyncedVersion | null): Promise<WorkspaceAnswer> {
  const query = known && `?${new URLSearchParams({ known: String(known.version), identity: known.identity })}`;
  const res = await fetch(`${WORKSPACE_PATH}${query ?? ""}`, { cache: "no-store" });
  if (res.status === 204) return "unchanged";
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
  }
  return res.json();
}

/** The tab is shown again (`visibilitychange`) or its window regains focus (`focus`). Switching
 * back to a tab can fire both; the sync module makes them one pull. */
function onPageVisible(onVisible: () => void): () => void {
  const onVisibility = () => {
    if (document.visibilityState === "visible") onVisible();
  };
  window.addEventListener("focus", onVisible);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    window.removeEventListener("focus", onVisible);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

function onPageHidden(onHidden: () => void): () => void {
  const onVisibility = () => {
    if (document.visibilityState === "hidden") onHidden();
  };
  window.addEventListener("pagehide", onHidden);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    window.removeEventListener("pagehide", onHidden);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

/** Keeps the page's Workspace in step with the server's while the workspace is open. */
export function useWorkspaceSync(): void {
  useEffect(() => {
    const sync = startWorkspaceSync({
      defaults: DEFAULT_WORKSPACE,
      readLocal: () => useTerminal.getState(),
      // A copy with no link groups (#167) has none: those of the copy it replaces go too.
      applyServerCopy: (workspace) => useTerminal.setState({ ...workspace, linkGroups: readLinkGroups(workspace.linkGroups) }),
      subscribe: (onChange) => useTerminal.subscribe(onChange),
      fetchWorkspace,
      saveWorkspace,
      storage: window.localStorage,
      onPageHidden,
      onPageVisible,
    });
    return () => sync.stop();
  }, []);
}
