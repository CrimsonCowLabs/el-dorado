"use client";

import { useEffect, type ReactNode } from "react";
import { webPlugins } from "../generated/webPlugins";
import { apiGet } from "../lib/api";
import { loadDisabledPlugins, useDisabledPlugins } from "../lib/pluginAvailability";
import { listPluginPages } from "../lib/pluginPages";
import type { PluginsResponse } from "../lib/pluginSettings";
import { listWidgets } from "../lib/widgetRegistry";
import { useTerminal } from "../store/terminal";
import CommandPalette from "./CommandPalette";
import TopBar from "./TopBar";
import { useWebPluginsLoaded } from "./useShownPluginPages";

/**
 * A page other than the Workspace (the Accounts and Settings pages, ADR-0018, #52, and Plugin
 * pages, ADR-0027, #146): the TopBar above it and the Command Palette, opened by ⌘K or the user
 * menu, over it. It loads the Plugins' web entries and which Plugins are switched off, as the
 * Workspace does, so the TopBar and the palette offer the switched-on Plugins' pages. The entries
 * come with every built-in widget (allWidgets.ts), so they load after the page first draws, and
 * only when the build has a Plugin. The Workspace
 * (Terminal.tsx) has its own frame, since its shortcuts also add widgets and wait for the Setup
 * Wizard and the Tour; the Sidebar and the Tour belong to it alone.
 */
export default function PageFrame({ children }: { children: ReactNode }) {
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);
  const setDisabledPlugins = useDisabledPlugins((s) => s.setDisabled);

  useEffect(() => {
    if (webPlugins.length === 0) {
      useWebPluginsLoaded.setState({ loaded: true });
      setDisabledPlugins(new Set());
      return;
    }
    void import("./allWidgets")
      .then(() => loadDisabledPlugins([...listWidgets(), ...listPluginPages()], apiGet<PluginsResponse>))
      .then(setDisabledPlugins, (err) => {
        // Without them, no Plugin page can show; say so rather than load for ever.
        console.error("[plugins] Couldn't load the Plugins' web entries:", err);
        useWebPluginsLoaded.setState({ loaded: true });
        setDisabledPlugins(new Set());
      });
  }, [setDisabledPlugins]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCommandOpen]);

  return (
    <div className="flex flex-col h-screen">
      <TopBar />
      <div className="flex flex-col flex-1 min-h-0 overflow-auto">{children}</div>
      <CommandPalette />
    </div>
  );
}
