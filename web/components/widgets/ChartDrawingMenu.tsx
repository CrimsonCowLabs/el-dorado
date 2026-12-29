"use client";

// The selected Drawing's menu (#160), floating over the top of the chart as TradingView's: its
// colour, width and dash, lock, hide and delete. Right-clicking a Drawing selects it and so opens
// this. Every change is one undoable edit.
import { DRAWING_COLORS, DRAWING_DASHES, DRAWING_WIDTHS, TOOLS, type DrawingDash, type DrawingWidth } from "../../lib/drawings";
import type { ChartDrawings } from "./useChartDrawings";

const DASH_LABEL: Record<DrawingDash, string> = { solid: "Solid", dashed: "Dashed", dotted: "Dotted" };

export default function ChartDrawingMenu({ drawings: d }: { drawings: ChartDrawings }) {
  const drawing = d.selected;
  if (!drawing) return null;
  const restyle = (style: Partial<typeof drawing.style>) => d.change(drawing, { ...drawing, style: { ...drawing.style, ...style } });
  const label = TOOLS[drawing.tool].label;
  return (
    <div className="chart-drawing-menu" role="toolbar" aria-label={`${label} menu`}>
      <span className="chart-drawing-menu-name">{label}</span>
      <div className="chart-group" role="group" aria-label="Colour">
        {DRAWING_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            className={`chart-swatch-btn ${drawing.style.color === color ? "active" : ""}`}
            aria-label={`Colour ${color}`}
            aria-pressed={drawing.style.color === color}
            onClick={() => restyle({ color })}
          >
            <span className="chart-swatch" style={{ background: color }} />
          </button>
        ))}
      </div>
      <select
        className="chart-select"
        aria-label="Line width"
        value={drawing.style.width}
        onChange={(e) => restyle({ width: Number(e.target.value) as DrawingWidth })}
      >
        {DRAWING_WIDTHS.map((w) => (
          <option key={w} value={w}>
            {w}px
          </option>
        ))}
      </select>
      <select
        className="chart-select"
        aria-label="Line style"
        value={drawing.style.dash}
        onChange={(e) => restyle({ dash: e.target.value as DrawingDash })}
      >
        {DRAWING_DASHES.map((dash) => (
          <option key={dash} value={dash}>
            {DASH_LABEL[dash]}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={`chart-btn ${drawing.locked ? "active" : ""}`}
        aria-pressed={drawing.locked}
        title={drawing.locked ? "Unlock: let it be moved again" : "Lock: keep it from being moved"}
        onClick={() => d.change(drawing, { ...drawing, locked: !drawing.locked })}
      >
        {drawing.locked ? "Unlock" : "Lock"}
      </button>
      <button
        type="button"
        className={`chart-btn ${drawing.hidden ? "active" : ""}`}
        aria-pressed={drawing.hidden}
        title={drawing.hidden ? "Show it again" : "Hide it; the Drawings list shows it again"}
        onClick={() => d.change(drawing, { ...drawing, hidden: !drawing.hidden })}
      >
        {drawing.hidden ? "Show" : "Hide"}
      </button>
      <button type="button" className="chart-btn" title="Delete (Del)" onClick={() => d.remove(drawing)}>
        Delete
      </button>
    </div>
  );
}
