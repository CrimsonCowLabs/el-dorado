"use client";

import { useEffect } from "react";
import { DEFAULT_WORKSPACE, useTerminal } from "../store/terminal";
import { apiGet, ApiError } from "./api";
import { startWorkspaceSync, WORKSPACE_PATH, type ServerWorkspace, type Workspace } from "./workspaceSync";

// Connects the page to the Workspace's sync rules (lib/workspaceSync.ts, ADR-0017, #43): the
// zustand store, localStorage, the /api/workspace calls through the web app's /api proxy (which
// needs a Web Session) and the page's hide and close events.

/** Browsers refuse a keepalive request whose body is over 64 KB; a larger save goes as usual. */
const KEEPALIVE_MAX_BYTES = 60 * 1024;

async function saveWorkspace(workspace: Workspace, { keepalive }: { keepalive: boolean }): Promise<ServerWorkspace> {
  const body = JSON.stringify({ workspace });
  const res = await fetch(WORKSPACE_PATH, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: keepalive && new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
  }
  return res.json();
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
      applyServerCopy: (workspace) => useTerminal.setState(workspace),
      subscribe: (onChange) => useTerminal.subscribe(onChange),
      fetchWorkspace: () => apiGet<ServerWorkspace>(WORKSPACE_PATH),
      saveWorkspace,
      storage: window.localStorage,
      onPageHidden,
    });
    return () => sync.stop();
  }, []);
}
