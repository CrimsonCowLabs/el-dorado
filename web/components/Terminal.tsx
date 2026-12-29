"use client";

import { useEffect } from "react";
import TopBar from "./TopBar";
import Sidebar from "./Sidebar";
import Workspace from "./Workspace";
import CommandPalette from "./CommandPalette";
import SetupWizard from "./setup/SetupWizard";
import Tour from "./tour/Tour";
import { useTerminal } from "../store/terminal";
import { listWidgets } from "../lib/widgetRegistry";
import { apiGet } from "../lib/api";
import { loadDisabledPlugins, offeredWidgets, useDisabledPlugins } from "../lib/pluginAvailability";
import { listPluginPages } from "../lib/pluginPages";
import type { PluginsResponse } from "../lib/pluginSettings";
import { SETUP_MARKER, shouldShowSetupWizard } from "../lib/setupWizard";
import { useMarker } from "../lib/useMarker";
import { useWorkspaceSync } from "../lib/useWorkspaceSync";
import "./allWidgets";

export default function Terminal() {
  // The Workspace is kept on the server (ADR-0017, #43); the local copy shows at once.
  useWorkspaceSync();
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);
  const addWidget = useTerminal((s) => s.addWidget);
  const setTourOpen = useTerminal((s) => s.setTourOpen);
  const tourOpen = useTerminal((s) => s.tourOpen);
  // While the Setup Wizard covers the workspace, its shortcuts would act out of sight. While
  // the Tour runs, they would change the workspace behind it, which only Add it now may do.
  const setupWizardOpen = shouldShowSetupWizard(useMarker(SETUP_MARKER).completedAt);
  const disabledPlugins = useDisabledPlugins((s) => s.disabled);
  const setDisabledPlugins = useDisabledPlugins((s) => s.setDisabled);

  // Which Plugins are switched off is read once per page load (ADR-0010, eodgooch/OpenTerminal#176), so a change
  // saved on the Plugins page reaches the workspace on the next load.
  useEffect(() => {
    void loadDisabledPlugins([...listWidgets(), ...listPluginPages()], apiGet<PluginsResponse>).then(setDisabledPlugins);
  }, [setDisabledPlugins]);

  useEffect(() => {
    if (setupWizardOpen || tourOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen(true);
        return;
      }
      if (e.altKey) {
        // Alt+<key> shortcuts come from the registry so the handler and the ⌥ hints
        // in the add-widget menu can't drift apart.
        const def = offeredWidgets(listWidgets(), disabledPlugins).find((d) => d.shortcut === e.key);
        if (def) {
          e.preventDefault();
          addWidget(def.type);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCommandOpen, addWidget, setupWizardOpen, tourOpen, disabledPlugins]);

  return (
    <div className="flex flex-col h-screen">
      <TopBar />
      <div className="flex flex-1 overflow-hidden">
        <Sidebar />
        <main className="flex-1 overflow-auto" data-workspace-area>
          <Workspace />
        </main>
      </div>
      <CommandPalette />
      {/* First run (ADR-0010, eodgooch/OpenTerminal#174); its last page can start the Tour (eodgooch/OpenTerminal#175). */}
      <SetupWizard onTakeTour={() => setTourOpen(true)} />
      <Tour />
    </div>
  );
}
