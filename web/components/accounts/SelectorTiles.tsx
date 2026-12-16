"use client";

import { useRef, type KeyboardEvent } from "react";
import { money } from "../../lib/accountBalances";
import { sameSelection, type ChartSelection } from "../../lib/valuationHistory";

/** One tile: what it charts, its name, its value (null until values load), and whether its group is empty. */
export type SelectorTile = { id: string; selection: ChartSelection; label: string; value: number | null; empty: boolean };

/** The keys that move the choice, and where each moves it from index `i` of `n`. */
const MOVES: Record<string, (i: number, n: number) => number> = {
  ArrowRight: (i, n) => (i + 1) % n,
  ArrowDown: (i, n) => (i + 1) % n,
  ArrowLeft: (i, n) => (i - 1 + n) % n,
  ArrowUp: (i, n) => (i - 1 + n) % n,
  Home: () => 0,
  End: (_, n) => n - 1,
};

/**
 * The Accounts page's selector tiles under the chart (#96): Balance, Taxable, Retirement and
 * Other, each with its value ("—" until values load). One single-choice group: a radio group with
 * one tab stop, whose arrow keys (and Home, End) move the choice and chart it at once. The chosen
 * tile's lamp is lit. An empty group's tile is dimmed, never hidden, and can still be charted.
 * While a Portfolio is charted no tile is chosen, and Balance holds the group's tab stop.
 */
export default function SelectorTiles({
  tiles,
  selection,
  onSelect,
}: {
  tiles: readonly SelectorTile[];
  selection: ChartSelection;
  onSelect: (selection: ChartSelection) => void;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const checked = tiles.findIndex((t) => sameSelection(t.selection, selection));
  const tabStop = checked === -1 ? 0 : checked;

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const move = MOVES[e.key];
    if (!move) return;
    e.preventDefault();
    const next = move(i, tiles.length);
    onSelect(tiles[next].selection);
    refs.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-label="Chart" className="accounts-tiles" data-testid="account-tiles">
      {tiles.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={i === checked}
          tabIndex={i === tabStop ? 0 : -1}
          className="accounts-tile"
          data-empty={t.empty || undefined}
          data-testid={`account-tile-${t.id}`}
          onClick={() => onSelect(t.selection)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          <span className="so-lamp" data-lamp={i === checked ? "lit" : "unlit"} aria-hidden="true" />
          <span className="accounts-tile-label">{t.label}</span>{" "}
          <span className="accounts-tile-value" data-testid="account-tile-value">
            {t.value === null ? "—" : money(t.value)}
          </span>
        </button>
      ))}
    </div>
  );
}
