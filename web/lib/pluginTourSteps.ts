"use client";

// Plugins' Tour steps (Plugin API 1.1.0, ADR-0010, #178): the steps the plugin loader hands
// on, and which of them the user has already seen in a Tour, for the TopBar ?'s "new tour
// steps" dot.
//
// What has been seen is kept in localStorage, not as a server-side Marker. Markers are
// one-time timestamps that only go from unset to set; this is a set of step ids that grows as
// Plugins are switched on. And the dot is only a hint: a new browser showing it once more
// costs nothing, while keeping it on the server would need a new kind of stored value and
// endpoint. The workspace layout lives in localStorage for the same reason.

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { withTourStepsSeen, type PluginTourStep } from "./tour";

const registered: PluginTourStep[] = [];

/** Called by the plugin loader (components/allWidgets.ts) once per step, in order. */
export function registerPluginTourStep(step: PluginTourStep): void {
  registered.push(step);
}

/** Every loaded Plugin's steps, switched on or off. */
export function listPluginTourSteps(): readonly PluginTourStep[] {
  return registered;
}

/** The ids of the Plugin steps that were in a Tour the user finished or dismissed. */
export const useSeenTourSteps = create<{ seen: string[]; markSeen: (ids: readonly string[]) => void }>()(
  persist(
    (set) => ({
      seen: [],
      markSeen: (ids) => set((st) => ({ seen: withTourStepsSeen(st.seen, ids) })),
    }),
    { name: "openterminal-tour-seen" }
  )
);
