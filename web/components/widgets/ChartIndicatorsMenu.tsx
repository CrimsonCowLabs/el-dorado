"use client";

import { useEffect, useRef, useState } from "react";
import { INDICATORS, type Indicator } from "../../lib/chartIndicators";

/**
 * The chart's Indicators menu (#158): today's Indicator toggles, gathered under one button
 * in the top bar. A click elsewhere or Escape closes it; Escape then goes no further, so it
 * doesn't also restore a maximized chart.
 */
export default function ChartIndicatorsMenu({
  active,
  onToggle,
}: {
  active: readonly Indicator[];
  onToggle: (indicator: Indicator) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    // Capture, so this runs before the Workspace's own Escape (restore) listener.
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div className="chart-menu-root" ref={rootRef}>
      <button
        type="button"
        className={`chart-btn ${open ? "active" : ""}`}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Indicators{active.length > 0 ? ` ${active.length}` : ""}
      </button>
      {open && (
        <div className="chart-menu" role="menu" aria-label="Indicators">
          {INDICATORS.map((ind) => (
            <button
              key={ind}
              type="button"
              role="menuitemcheckbox"
              aria-checked={active.includes(ind)}
              className={`chart-menu-item ${active.includes(ind) ? "active" : ""}`}
              onClick={() => onToggle(ind)}
            >
              {ind}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
