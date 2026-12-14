// The Plugins page's order of Market Data Sources (ADR-0011, eodgooch/OpenTerminal#195), kept free of React like
// pluginSettings.ts. Mirrors the server's GET/PUT /api/settings/plugins/market-data-sources
// (server/src/routes/pluginSettings.ts): for each data kind some Plugin serves, its sources
// first choice first. The saved order applies to the server's next request.

import type { MarketDataKind } from "@crimsoncowlabs/el-dorado-plugin-api";
import { PLUGINS_PATH } from "./pluginSettings";

/** Where the Plugins page reads and saves the order of Market Data Sources. */
export const MARKET_DATA_SOURCES_PATH = `${PLUGINS_PATH}/market-data-sources`;

/** The react-query key the Plugins page caches GET MARKET_DATA_SOURCES_PATH under. */
export const MARKET_DATA_SOURCES_QUERY_KEY = ["settings", "plugins", "market-data-sources"];

/** One data kind's Market Data Sources as the server reports them. */
export type MarketDataKindView = {
  kind: MarketDataKind;
  /** `stored` when an order was saved, `default` for the order of the plugins config. */
  order: "stored" | "default";
  /** Every source serving the kind, switched on or off, first choice first. */
  sources: Array<{ id: string; name: string; enabled: boolean }>;
};

export type MarketDataSourcesResponse = { kinds: MarketDataKindView[] };

/** Unsaved orders, by kind: Plugin ids, first choice first, or null for the plugins config
 * order. A save sends the same shape to PUT MARKET_DATA_SOURCES_PATH. */
export type MarketDataOrderDraft = Partial<Record<MarketDataKind, string[] | null>>;

const KIND_LABELS: Record<MarketDataKind, string> = {
  quotes: "Quotes",
  priceBars: "Price Bars",
  optionChains: "Option chains",
};

export function describeMarketDataKind(kind: MarketDataKind): string {
  return KIND_LABELS[kind];
}

/** One line on where a kind's order comes from, as the form shows it. */
export function describeMarketDataOrder(kind: MarketDataKindView, draft: MarketDataOrderDraft = {}): string {
  const edit = draft[kind.kind];
  if (edit === null && kind.order === "stored") return "plugins config order on save";
  if (edit) return "unsaved";
  return kind.order === "stored" ? "saved" : "plugins config order";
}

/** A kind's sources in the order the form shows: the draft's order, else the saved one. With
 * a draft back to the plugins config order it shows the saved order until Save, since only
 * the server knows the config order. */
export function sourcesInForm(kind: MarketDataKindView, draft: MarketDataOrderDraft): MarketDataKindView["sources"] {
  const order = draft[kind.kind];
  if (!order) return kind.sources;
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i === -1 ? order.length : i;
  };
  return [...kind.sources].sort((x, y) => rank(x.id) - rank(y.id));
}

/** The draft with one source moved `delta` places (-1 up, 1 down); past either end it stays put. */
export function moveMarketDataSource(
  kind: MarketDataKindView,
  draft: MarketDataOrderDraft,
  id: string,
  delta: -1 | 1
): MarketDataOrderDraft {
  const ids = sourcesInForm(kind, draft).map((s) => s.id);
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from !== -1 && to >= 0 && to < ids.length) [ids[from], ids[to]] = [ids[to], ids[from]];
  return { ...draft, [kind.kind]: ids };
}

/** The draft with one kind back to the plugins config order. */
export function resetMarketDataOrder(kind: MarketDataKindView, draft: MarketDataOrderDraft): MarketDataOrderDraft {
  return { ...draft, [kind.kind]: null };
}

/** What a save sends: each listed kind whose order the draft changes, and null for each saved
 * order the draft takes back to the plugins config order. */
export function buildMarketDataOrderUpdate(kinds: MarketDataKindView[], draft: MarketDataOrderDraft): MarketDataOrderDraft {
  const update: MarketDataOrderDraft = {};
  for (const kind of kinds) {
    const edit = draft[kind.kind];
    if (edit === null) {
      if (kind.order === "stored") update[kind.kind] = null;
      continue;
    }
    if (!edit) continue;
    const next = sourcesInForm(kind, draft).map((s) => s.id);
    if (next.some((id, i) => id !== kind.sources[i].id)) update[kind.kind] = next;
  }
  return update;
}
