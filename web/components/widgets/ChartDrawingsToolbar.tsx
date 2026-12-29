"use client";

// The chart's left Drawings toolbar (#160), as TradingView's: a button per line tool, the magnet,
// and the list of the symbol's Drawings, where a hidden one can be shown again.
import { useState } from "react";
import { LINE_TOOLS, TOOLS, type Drawing, type DrawingTool } from "../../lib/drawings";
import { fmt } from "../../lib/api";
import type { ChartDrawings } from "./useChartDrawings";

const ICON: Record<DrawingTool, React.ReactNode> = {
  trend: (
    <>
      <line x1="4" y1="16" x2="16" y2="4" />
      <circle cx="4" cy="16" r="1.6" />
      <circle cx="16" cy="4" r="1.6" />
    </>
  ),
  ray: (
    <>
      <line x1="4" y1="16" x2="19" y2="1" />
      <circle cx="4" cy="16" r="1.6" />
      <circle cx="10" cy="10" r="1.6" />
    </>
  ),
  extended: (
    <>
      <line x1="1" y1="19" x2="19" y2="1" />
      <circle cx="7" cy="13" r="1.6" />
      <circle cx="13" cy="7" r="1.6" />
    </>
  ),
  hline: (
    <>
      <line x1="1" y1="10" x2="19" y2="10" />
      <circle cx="10" cy="10" r="1.6" />
    </>
  ),
  hray: (
    <>
      <line x1="6" y1="10" x2="19" y2="10" />
      <circle cx="6" cy="10" r="1.6" />
    </>
  ),
  vline: (
    <>
      <line x1="10" y1="1" x2="10" y2="19" />
      <circle cx="10" cy="10" r="1.6" />
    </>
  ),
};

const Icon = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    {children}
  </svg>
);

/** A Drawing as the list names it: its tool and where it is. */
export function describeDrawing(d: Drawing): string {
  const prices = d.tool === "vline" ? [] : d.points.map((p) => fmt(p.price));
  const where = d.tool === "vline" ? new Date(d.points[0].time * 1000).toISOString().slice(0, 16).replace("T", " ") : prices.join(" → ");
  return `${TOOLS[d.tool].label} ${where}`;
}

export default function ChartDrawingsToolbar({ drawings: d }: { drawings: ChartDrawings }) {
  const [listOpen, setListOpen] = useState(false);
  return (
    <div className="chart-tools" role="toolbar" aria-label="Drawings" aria-orientation="vertical">
      {LINE_TOOLS.map((tool) => {
        const { label, shortcut } = TOOLS[tool];
        return (
          <button
            key={tool}
            type="button"
            className={`chart-tool ${d.tool === tool ? "active" : ""}`}
            aria-label={label}
            aria-pressed={d.tool === tool}
            title={shortcut ? `${label} (${shortcut})` : label}
            onClick={() => d.pickTool(d.tool === tool ? null : tool)}
          >
            <Icon>{ICON[tool]}</Icon>
          </button>
        );
      })}
      <span className="chart-tools-sep" />
      <button
        type="button"
        className={`chart-tool ${d.magnet ? "active" : ""}`}
        aria-label="Magnet"
        aria-pressed={d.magnet}
        title="Magnet: snap points to the nearest bar's open, high, low or close"
        onClick={() => d.setMagnet(!d.magnet)}
      >
        <Icon>
          <path d="M5 3v7a5 5 0 0 0 10 0V3" />
          <line x1="5" y1="6" x2="8" y2="6" />
          <line x1="12" y1="6" x2="15" y2="6" />
          <line x1="8" y1="3" x2="8" y2="10" />
          <line x1="12" y1="3" x2="12" y2="10" />
        </Icon>
      </button>
      <div className="chart-menu-root">
        <button
          type="button"
          className={`chart-tool ${listOpen ? "active" : ""}`}
          aria-label="Drawings list"
          aria-expanded={listOpen}
          title="The symbol's Drawings"
          onClick={() => setListOpen((o) => !o)}
        >
          <Icon>
            <line x1="7" y1="5" x2="17" y2="5" />
            <line x1="7" y1="10" x2="17" y2="10" />
            <line x1="7" y1="15" x2="17" y2="15" />
            <circle cx="3.5" cy="5" r="1" />
            <circle cx="3.5" cy="10" r="1" />
            <circle cx="3.5" cy="15" r="1" />
          </Icon>
        </button>
        {listOpen && (
          <div
            className="chart-menu chart-drawings-list"
            role="dialog"
            aria-label="Drawings on this symbol"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setListOpen(false);
              }
            }}
          >
            {d.drawings.length === 0 && <div className="chart-drawings-empty">No Drawings on this symbol yet</div>}
            <ul>
              {d.drawings.map((drawing) => (
                <li key={drawing.id} data-selected={d.selected?.id === drawing.id} className={drawing.hidden ? "hidden-drawing" : ""}>
                  <button type="button" className="chart-drawings-name" onClick={() => d.select(drawing.id)}>
                    <span className="chart-swatch" style={{ background: drawing.style.color }} />
                    {describeDrawing(drawing)}
                  </button>
                  <button
                    type="button"
                    className="chart-btn"
                    aria-pressed={drawing.hidden}
                    aria-label={`${drawing.hidden ? "Show" : "Hide"} ${TOOLS[drawing.tool].label}`}
                    onClick={() => d.change(drawing, { ...drawing, hidden: !drawing.hidden })}
                  >
                    {drawing.hidden ? "Show" : "Hide"}
                  </button>
                  <button
                    type="button"
                    className="chart-btn"
                    aria-pressed={drawing.locked}
                    aria-label={`${drawing.locked ? "Unlock" : "Lock"} ${TOOLS[drawing.tool].label}`}
                    onClick={() => d.change(drawing, { ...drawing, locked: !drawing.locked })}
                  >
                    {drawing.locked ? "Unlock" : "Lock"}
                  </button>
                  <button
                    type="button"
                    className="chart-btn"
                    aria-label={`Delete ${TOOLS[drawing.tool].label}`}
                    onClick={() => d.remove(drawing)}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
