"use client";

import { create } from "zustand";
import { useDisabledPlugins } from "../lib/pluginAvailability";
import { listPluginPages, shownPluginPages, type LoadedPluginPage } from "../lib/pluginPages";

/**
 * Whether the Plugins' web entries have run (allWidgets.ts). The Workspace loads them with its
 * widgets; every other page (PageFrame) loads them after it first draws, since they come with
 * every built-in widget, which those pages don't need.
 */
export const useWebPluginsLoaded = create<{ loaded: boolean }>(() => ({ loaded: false }));

/** Every loaded Plugin page (ADR-0027, #146), switched on or off, or undefined until the Plugins' web entries have run. */
export function useLoadedPluginPages(): readonly LoadedPluginPage[] | undefined {
  const loaded = useWebPluginsLoaded((s) => s.loaded);
  return loaded ? listPluginPages() : undefined;
}

/** The Plugin pages the TopBar, its user menu and the Command Palette offer now: every loaded
 * one whose Plugin is switched on, once the page knows which are switched off. */
export function useShownPluginPages(): LoadedPluginPage[] {
  const pages = useLoadedPluginPages();
  const disabled = useDisabledPlugins((s) => s.disabled);
  return shownPluginPages(pages ?? [], disabled);
}
