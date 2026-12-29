import { useQuery } from "@tanstack/react-query";
import { apiGet } from "./api";

/** One answer of the Workspace's symbol lookup (`GET /api/search`). */
export type SearchResult = { symbol: string; name: string; exchange: string; type: string };

/** The Workspace's symbol lookup, shared by the Command Palette and the chart's symbol
 * search (#158): searched while `enabled` and the query isn't blank, answers kept 5 minutes. */
export function useSymbolSearch(query: string, enabled: boolean) {
  return useQuery({
    queryKey: ["search", query],
    queryFn: () => apiGet<SearchResult[]>(`/api/search?q=${encodeURIComponent(query)}`),
    enabled: enabled && query.trim().length > 0,
    staleTime: 300_000,
  });
}
