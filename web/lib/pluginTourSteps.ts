"use client";

// Plugins' Tour steps (Plugin API 1.1.0, ADR-0010, eodgooch/OpenTerminal#178): the steps the plugin loader hands
// on, and which of them the user has already seen in a Tour, for the user menu's "new tour
// steps" dot.
//
// What has been seen is kept in localStorage, not as a server-side Marker. Markers are
// one-time timestamps that only go from unset to set; this is a set of step ids that grows as
// Plugins are switched on. And the dot is only a hint: a new browser showing it once more
// costs nothing, while keeping it on the server would need a new kind of stored value and
// endpoint. It isn't part of the Workspace, which is kept on the server (ADR-0017, #43) because
// losing a layout at a new address does cost something.

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { renamedLocalStorage } from "./renamedStorage";
import { pluginTourSteps, withTourStepsSeen, type LoadedPluginTourStep } from "./tour";

const registered: LoadedPluginTourStep[] = [];

/** Called by the plugin loader (components/allWidgets.ts) once per step, in order. */
export function registerPluginTourStep(step: LoadedPluginTourStep): void {
  registered.push(step);
}

/** The loaded Plugins' steps the Tour runs, given which Plugins are switched off. */
export function activePluginTourSteps(disabled: ReadonlySet<string> | undefined): LoadedPluginTourStep[] {
  return pluginTourSteps(registered, disabled);
}

/** The ids of the Plugin steps that were in a Tour the user finished or dismissed. */
export const useSeenTourSteps = create<{ seen: string[]; markSeen: (ids: readonly string[]) => void }>()(
  persist(
    (set) => ({
      seen: [],
      markSeen: (ids) => set((st) => ({ seen: withTourStepsSeen(st.seen, ids) })),
    }),
    { name: "eldorado-tour-seen", storage: renamedLocalStorage("openterminal-tour-seen") }
  )
);
