// Settings › Plugins' order of Market Data Sources (ADR-0011, #195), kept free of React like
// pluginSettings.ts. Mirrors the server's GET/PUT /api/settings/plugins/market-data-sources
// (server/src/routes/pluginSettings.ts): for each data kind some Plugin serves, its sources
// first choice first. The saved order applies to the server's next request.

import { PLUGINS_PATH } from "./pluginSettings";

/** Where Settings › Plugins reads and saves the order of Market Data Sources. */
export const MARKET_DATA_SOURCES_PATH = `${PLUGINS_PATH}/market-data-sources`;

/** The react-query key the Settings modal caches GET MARKET_DATA_SOURCES_PATH under. */
export const MARKET_DATA_SOURCES_QUERY_KEY = ["settings", "plugins", "market-data-sources"];

export type MarketDataKind = "quotes" | "priceBars" | "optionChains";

/** One data kind's Market Data Sources as the server reports them. */
export type MarketDataKindView = {
  kind: MarketDataKind;
  /** `stored` when an order was saved, `default` for the order of the plugins config. */
  order: "stored" | "default";
  /** Every source serving the kind, switched on or off, first choice first. */
  sources: Array<{ id: string; name: string; enabled: boolean }>;
};

export type MarketDataSourcesResponse = { kinds: MarketDataKindView[] };

/** Unsaved orders, by kind: Plugin ids, first choice first. */
export type MarketDataOrderDraft = Partial<Record<MarketDataKind, string[]>>;

/** What PUT MARKET_DATA_SOURCES_PATH takes: a kind's new order, by kind. */
export type MarketDataOrderUpdate = Partial<Record<MarketDataKind, string[]>>;

const KIND_LABELS: Record<MarketDataKind, string> = {
  quotes: "Quotes",
  priceBars: "Price Bars",
  optionChains: "Option chains",
};

export function describeMarketDataKind(kind: MarketDataKind): string {
  return KIND_LABELS[kind];
}

/** One line on where a kind's order comes from. */
export function describeMarketDataOrder(kind: Pick<MarketDataKindView, "order">): string {
  return kind.order === "stored" ? "saved" : "plugins config order";
}

/** A kind's sources in the order the form shows: the draft's order, else the saved one. */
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

/** The orders a save sends: each listed kind whose order the draft changes. */
export function buildMarketDataOrderUpdate(kinds: MarketDataKindView[], draft: MarketDataOrderDraft): MarketDataOrderUpdate {
  const update: MarketDataOrderUpdate = {};
  for (const kind of kinds) {
    if (!draft[kind.kind]) continue;
    const next = sourcesInForm(kind, draft).map((s) => s.id);
    if (next.some((id, i) => id !== kind.sources[i].id)) update[kind.kind] = next;
  }
  return update;
}
