"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usePanelActivity, usePanelBusy } from "./panelActivity";
import PanelBody from "./PanelBody";
import PanelFoot from "./PanelFoot";
import { useUnsavedEdits } from "./unsavedEdits";
import { apiGet, apiPut } from "../../lib/api";
import {
  buildMarketDataOrderUpdate,
  describeMarketDataKind,
  describeMarketDataOrder,
  MARKET_DATA_SOURCES_PATH,
  MARKET_DATA_SOURCES_QUERY_KEY,
  moveMarketDataSource,
  resetMarketDataOrder,
  sourcesInForm,
  type MarketDataKindView,
  type MarketDataOrderDraft,
  type MarketDataSourcesResponse,
} from "../../lib/marketDataSourceOrder";
import { panelStatus } from "../../lib/settingsItemPanel";

type Props = {
  kinds: MarketDataKindView[];
  draft: MarketDataOrderDraft;
  onMove: (kind: MarketDataKindView, id: string, delta: -1 | 1) => void;
  /** Takes a kind with a saved order back to the plugins config order. */
  onReset: (kind: MarketDataKindView) => void;
};

/** The status line's hint under the Market data order's Save. */
export const MARKET_DATA_ORDER_HINT = "The order applies from the next request.";

/**
 * The order of Market Data Sources (ADR-0011, eodgooch/OpenTerminal#195), in the Market data
 * order's panel: for each data kind a Plugin serves, its sources first choice first, each with
 * steel up and down buttons. A switched-off source keeps its place but isn't asked. With no
 * stored order the plugins config order applies, and a saved one can be taken back to it.
 * Nothing shows when no Plugin serves market data.
 */
export default function MarketDataSourceOrder({ kinds, draft, onMove, onReset }: Props) {
  if (kinds.length === 0) return null;
  return (
    <>
      {kinds.map((kind) => {
        const sources = sourcesInForm(kind, draft);
        const headingId = `market-data-${kind.kind}-heading`;
        return (
          <div key={kind.kind} data-market-data-kind={kind.kind} className="settings-field">
            <div className="settings-field-head">
              <h3 id={headingId} className="so-field">
                {describeMarketDataKind(kind.kind)}
              </h3>
              <span className="settings-field-note">{describeMarketDataOrder(kind, draft)}</span>
            </div>
            <ol className="settings-list settings-market-data-sources" aria-labelledby={headingId}>
              {sources.map((source, i) => (
                <li key={source.id} data-source={source.id}>
                  <span>
                    {i + 1}. {source.name}
                    {!source.enabled && <span className="settings-field-note"> (off)</span>}
                  </span>
                  <span className="settings-row-actions">
                    <button
                      type="button"
                      className="so-btn settings-btn-small"
                      aria-label={`Move ${source.name} up for ${describeMarketDataKind(kind.kind)}`}
                      disabled={i === 0}
                      onClick={() => onMove(kind, source.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="so-btn settings-btn-small"
                      aria-label={`Move ${source.name} down for ${describeMarketDataKind(kind.kind)}`}
                      disabled={i === sources.length - 1}
                      onClick={() => onMove(kind, source.id, 1)}
                    >
                      ↓
                    </button>
                  </span>
                </li>
              ))}
            </ol>
            {kind.order === "stored" && draft[kind.kind] !== null && (
              <button type="button" className="so-btn settings-btn-small settings-align-start" onClick={() => onReset(kind)}>
                Use config order
              </button>
            )}
          </div>
        );
      })}
      <p className="settings-field-note">
        The first source on each list is asked first; the built-in sources are the fallback.
      </p>
    </>
  );
}

/**
 * The Market data order's panel, an Admin's (`/settings/market-data-order`; on the Plugins page,
 * eodgooch/OpenTerminal#252, until #86): it reads GET MARKET_DATA_SOURCES_PATH, keeps the moves
 * in its own draft, and its one Save sends them with PUT; the server follows a saved order from
 * its next request. It reports its unsaved edits to SettingsShell, which asks before they're
 * left behind, and what it is doing, which its row shows (#87).
 */
export function MarketDataOrderPanel() {
  const queryClient = useQueryClient();
  const activity = usePanelActivity();
  const [draft, setDraft] = useState<MarketDataOrderDraft>({});
  const marketData = useQuery({
    queryKey: MARKET_DATA_SOURCES_QUERY_KEY,
    queryFn: () => apiGet<MarketDataSourcesResponse>(MARKET_DATA_SOURCES_PATH),
    staleTime: 0,
  });
  const save = useMutation({
    mutationFn: async (update: MarketDataOrderDraft) =>
      queryClient.setQueryData(
        MARKET_DATA_SOURCES_QUERY_KEY,
        await apiPut<MarketDataSourcesResponse>(MARKET_DATA_SOURCES_PATH, update)
      ),
    onSuccess: activity.saved,
    onError: activity.saveFailed,
  });
  const update = marketData.data ? buildMarketDataOrderUpdate(marketData.data.kinds, draft) : {};
  const dirty = Object.keys(update).length > 0;
  useUnsavedEdits(dirty);
  usePanelBusy(save.isPending);

  if (marketData.error) {
    return (
      <PanelBody>
        <p className="so-error" role="alert">
          Couldn&apos;t load the Market Data Sources: {(marketData.error as Error).message}
        </p>
      </PanelBody>
    );
  }
  if (!marketData.data) return <PanelBody><p className="so-note">Loading the Market Data Sources…</p></PanelBody>;
  if (marketData.data.kinds.length === 0) {
    return (
      <PanelBody>
        <p className="so-note">No plugin serves market data, so the built-in sources answer every request.</p>
      </PanelBody>
    );
  }
  const edit = (next: (d: MarketDataOrderDraft) => MarketDataOrderDraft) => {
    // The next edit ends the save's confirmation (and a failed save's error), but never a save under way.
    if (!save.isPending) save.reset();
    setDraft(next);
  };
  return (
    <form
      aria-label="Market Data Sources"
      className="settings-panel-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !save.isPending) save.mutate(update, { onSuccess: () => setDraft({}) });
      }}
    >
      <PanelBody>
        <MarketDataSourceOrder
          kinds={marketData.data.kinds}
          draft={draft}
          onMove={(kind, id, delta) => edit((d) => moveMarketDataSource(kind, d, id, delta))}
          onReset={(kind) => edit((d) => resetMarketDataOrder(kind, d))}
        />
      </PanelBody>
      <PanelFoot
        status={panelStatus({ saveError: save.error, saved: save.isSuccess && !dirty, test: null, hint: MARKET_DATA_ORDER_HINT })}
        dirty={dirty}
        saving={save.isPending}
        onDiscard={() => {
          setDraft({});
          save.reset();
        }}
      />
    </form>
  );
}
