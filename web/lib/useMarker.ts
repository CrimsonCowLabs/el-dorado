"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { apiGet, apiPut } from "./api";
import { markerPath, MARKERS_PATH, MARKERS_QUERY_KEY, withMarkerSet, type MarkersResponse } from "./markers";

export type Marker = {
  /** When the marker was set, null while it never was, or undefined until (or unless) the
   * markers load. */
  completedAt: string | null | undefined;
  /** Sets the marker. The change shows at once; the server keeps it for every browser. */
  complete: () => void;
};

/**
 * One server-side marker (ADR-0010), such as setup.completedAt for the Setup Wizard or,
 * from eodgooch/OpenTerminal#175, tour.completedAt for the Tour. Loaded once per page load: a marker only ever
 * goes from unset to set, and only this browser sets it while the page is open.
 */
export function useMarker(name: string): Marker {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: MARKERS_QUERY_KEY,
    queryFn: () => apiGet<MarkersResponse>(MARKERS_PATH),
    staleTime: Infinity,
  });

  const complete = useCallback(() => {
    // Shown as set straight away, so dismissing never waits on the server. If the save
    // fails, the marker is still unset there and onboarding shows again on the next load.
    queryClient.setQueryData<MarkersResponse>(MARKERS_QUERY_KEY, (m) => withMarkerSet(m, name, new Date().toISOString()));
    apiPut<MarkersResponse>(markerPath(name), {})
      .then((saved) => queryClient.setQueryData(MARKERS_QUERY_KEY, saved))
      .catch((err: unknown) => console.warn(`Couldn't save ${name}:`, err));
  }, [queryClient, name]);

  return { completedAt: data ? (data.markers[name] ?? null) : undefined, complete };
}
