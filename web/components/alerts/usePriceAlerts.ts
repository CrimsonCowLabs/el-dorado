"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ALERT_NOTICES_QUERY_KEY,
  ALERTS_REFRESH_MS,
  createAlert,
  deleteAlert,
  drawingIdsOf,
  fetchAlerts,
  fetchNotices,
  inputOf,
  markNoticesSeen,
  PRICE_ALERTS_QUERY_KEY,
  updateAlert,
  type AlertStatus,
  type PriceAlert,
  type PriceAlertInput,
} from "../../lib/priceAlerts";
import { useDrawingsStore } from "../../lib/drawingsStore";

/** The User's alerts on one symbol, and whether it is watched at all hours (crypto). */
export function useSymbolAlerts(symbol: string, enabled = true) {
  return useQuery({
    queryKey: [...PRICE_ALERTS_QUERY_KEY, "symbol", symbol],
    queryFn: () => fetchAlerts(symbol),
    refetchInterval: ALERTS_REFRESH_MS,
    enabled,
  });
}

/** Every one of the User's alerts. */
export function useAllAlerts() {
  return useQuery({
    queryKey: [...PRICE_ALERTS_QUERY_KEY, "all"],
    queryFn: async () => (await fetchAlerts()).alerts,
    refetchInterval: ALERTS_REFRESH_MS,
  });
}

/** The latest notices of the alerts that fired, and how many the User hasn't seen. */
export function useAlertNotices() {
  return useQuery({ queryKey: ALERT_NOTICES_QUERY_KEY, queryFn: fetchNotices, refetchInterval: ALERTS_REFRESH_MS });
}

/** Making, changing, pausing and deleting alerts, and marking notices seen; each refreshes what shows them. */
export function useAlertActions() {
  const queryClient = useQueryClient();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: PRICE_ALERTS_QUERY_KEY });
  const save = useMutation({
    mutationFn: async ({ id, input }: { id: string | null; input: PriceAlertInput }) => {
      // On a Drawing just placed (#166): the server takes the alert once it has the Drawing.
      await Promise.all(drawingIdsOf(input).map((id) => useDrawingsStore.getState().whenSaved(id)));
      return id ? updateAlert(id, input) : createAlert(input);
    },
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: (id: string) => deleteAlert(id), onSuccess: refresh });
  // Pausing, or resuming: one past its expiry (#198) is resumed with a new one.
  const setStatus = useMutation({
    mutationFn: ({ alert, status, expiresOn }: { alert: PriceAlert; status: AlertStatus; expiresOn?: string }) =>
      updateAlert(alert.id, { ...inputOf(alert), status, ...(expiresOn ? { expiresOn } : {}) }),
    onSuccess: refresh,
  });
  const markSeen = useMutation({
    mutationFn: (upTo?: number) => markNoticesSeen(upTo),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ALERT_NOTICES_QUERY_KEY }),
  });
  return { save, remove, setStatus, markSeen };
}
