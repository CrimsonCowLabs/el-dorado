"use client";

import {
  describeMarketDataKind,
  describeMarketDataOrder,
  sourcesInForm,
  type MarketDataKindView,
  type MarketDataOrderDraft,
} from "../../lib/marketDataSourceOrder";

type Props = {
  kinds: MarketDataKindView[];
  draft: MarketDataOrderDraft;
  onMove: (kind: MarketDataKindView, id: string, delta: -1 | 1) => void;
  /** Takes a kind with a saved order back to the plugins config order. */
  onReset: (kind: MarketDataKindView) => void;
};

/**
 * The order of Market Data Sources on the Plugins page (ADR-0011, eodgooch/OpenTerminal#195): for each data kind
 * a Plugin serves, its sources first choice first, each with up and down buttons. A switched-
 * off source keeps its place but isn't asked. It has its own Save there (eodgooch/OpenTerminal#252), and the server
 * follows a saved order from its next request. With no stored order the plugins config order
 * applies, and a saved one can be taken back to it. Nothing shows when no Plugin serves market data.
 */
export default function MarketDataSourceOrder({ kinds, draft, onMove, onReset }: Props) {
  if (kinds.length === 0) return null;
  return (
    <section className="mt-4" aria-labelledby="settings-market-data-title">
      <div id="settings-market-data-title" className="panel-title">
        Market Data Sources
      </div>
      <div className="flex flex-col gap-3 pt-3">
        {kinds.map((kind) => {
          const sources = sourcesInForm(kind, draft);
          const headingId = `market-data-${kind.kind}-heading`;
          return (
            <div key={kind.kind} data-market-data-kind={kind.kind} className="flex flex-col gap-1">
              <div className="flex justify-between">
                <h3 id={headingId} className="amber">
                  {describeMarketDataKind(kind.kind)}
                </h3>
                <span className="flex items-center gap-2">
                  <span className="dim">{describeMarketDataOrder(kind, draft)}</span>
                  {kind.order === "stored" && draft[kind.kind] !== null && (
                    <button type="button" className="term-btn" onClick={() => onReset(kind)}>
                      Use config order
                    </button>
                  )}
                </span>
              </div>
              <ol className="flex flex-col gap-1 pl-3" aria-labelledby={headingId}>
                {sources.map((source, i) => (
                  <li key={source.id} data-source={source.id} className="flex items-center justify-between gap-2">
                    <span>
                      {i + 1}. {source.name}
                      {!source.enabled && <span className="dim"> (off)</span>}
                    </span>
                    <span className="flex gap-1">
                      <button
                        type="button"
                        className="term-btn"
                        aria-label={`Move ${source.name} up for ${describeMarketDataKind(kind.kind)}`}
                        disabled={i === 0}
                        onClick={() => onMove(kind, source.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="term-btn"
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
            </div>
          );
        })}
        <p className="dim">
          The first source on each list is asked first; the built-in sources are the fallback. The order applies from
          the next request.
        </p>
      </div>
    </section>
  );
}
