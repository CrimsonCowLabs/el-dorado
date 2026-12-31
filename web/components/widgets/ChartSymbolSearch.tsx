"use client";

import { useEffect, useRef, useState } from "react";
import { mayBeSpread, onlySpread, readChartSymbol } from "../../lib/spread";
import { normalizeSymbol } from "../../lib/symbol";
import { useSymbolSearch } from "../../lib/symbolSearch";

/**
 * The chart's symbol search (#158), on the Workspace's symbol lookup: the symbol shown in
 * the top bar opens it, as does typing while the chart is focused (`openWith` carries the
 * first key). Enter picks the highlighted match, or the typed symbol itself when nothing
 * matches yet; Escape closes it without letting the key restore a maximized chart. The same search
 * adds a compared symbol (#168), opened from its own button (`label`).
 *
 * With `spreads` (#210), an expression typed (`AAPL/SPY`, `2*AAPL-GOOG`) is read by the server
 * on Enter and picked as its normalized expression; one it can't read is said so, and the search
 * stays open. Text with `-` and nothing else an expression has may be a ticker (BRK-B): the
 * server says which, and a ticker goes on as one.
 */
export default function ChartSymbolSearch({
  symbol,
  open,
  openWith,
  onOpen,
  onClose,
  onPick,
  label,
  title = "Change symbol (or type it on the chart)",
  inputLabel = "Symbol",
  disabled = false,
  spreads = false,
}: {
  symbol: string;
  open: boolean;
  /** What the search starts with when opened by a key typed on the chart. */
  openWith: string;
  onOpen: () => void;
  onClose: () => void;
  onPick: (symbol: string) => void;
  /** The closed search's button text, when it isn't `symbol`. */
  label?: string;
  /** The closed search's button title. */
  title?: string;
  /** The search input's accessible name and placeholder. */
  inputLabel?: string;
  disabled?: boolean;
  /** Whether an expression typed is charted as a Spread (#210). */
  spreads?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [spreadError, setSpreadError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // An expression has nothing to look up.
  const { data: found = [] } = useSymbolSearch(query, open && !(spreads && onlySpread(query)));
  const results = spreads && onlySpread(query) ? [] : found;
  const shown = results.slice(0, 8);

  useEffect(() => {
    if (!open) return;
    setQuery(openWith);
    setSelected(0);
    setSpreadError(null);
    inputRef.current?.focus();
  }, [open, openWith]);
  useEffect(() => setSelected(0), [results.length]);

  const pick = (raw: string) => {
    const s = normalizeSymbol(raw);
    if (s) onPick(s);
    onClose();
  };

  const enter = async () => {
    const highlighted = shown[selected]?.symbol;
    if (!spreads || !mayBeSpread(query)) return pick(highlighted ?? query);
    try {
      const read = await readChartSymbol(query);
      if (read.spread) {
        onPick(read.spread.expression);
        onClose();
      } else {
        pick(highlighted ?? read.symbol);
      }
    } catch (err) {
      // A ticker being typed (BRK-) still picks the match it has.
      if (highlighted) return pick(highlighted);
      setSpreadError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!open) {
    return (
      <button type="button" className="chart-symbol" title={title} disabled={disabled} onClick={onOpen}>
        {label ?? symbol}
      </button>
    );
  }

  return (
    <div className="chart-search">
      <input
        ref={inputRef}
        value={query}
        aria-label={inputLabel}
        placeholder={inputLabel}
        onChange={(e) => {
          setQuery(e.target.value.toUpperCase());
          setSpreadError(null);
        }}
        onBlur={onClose}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setSelected((i) => Math.min(i + 1, shown.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSelected((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            void enter();
          }
        }}
      />
      {spreadError && (
        <div className="chart-menu chart-search-results down" role="alert">
          {spreadError}
        </div>
      )}
      {shown.length > 0 && (
        <ul className="chart-menu chart-search-results" role="listbox">
          {shown.map((r, i) => (
            <li
              key={r.symbol + i}
              role="option"
              aria-selected={i === selected}
              // mousedown, so the pick lands before the input's blur closes the list.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(r.symbol);
              }}
            >
              <span className="chart-search-symbol">{r.symbol}</span>
              <span className="chart-search-name">{r.name}</span>
              <span className="chart-search-exchange">{r.exchange}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
