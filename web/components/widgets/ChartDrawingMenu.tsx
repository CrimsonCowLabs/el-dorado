"use client";

// The selected Drawing's menu (#160, #161), floating over the top of the chart as TradingView's:
// its colour, width and dash (a text has a size instead), lock, hide and delete. Right-clicking a
// Drawing selects it and so opens this. Below it, a text's words are edited, and a Fib
// retracement's levels when its Levels button is on. Every change is one undoable edit; words and
// ratios are taken when their field is left or Enter is pressed, not at each key.
//
// A line Drawing (trend line, ray, extended line, horizontal line or ray) has an Alert button
// that makes a Price Alert on it (#166). Deleting one with alerts on it asks first whether they go
// too or are kept on the price where the line is now.
import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_FIB_LEVELS,
  DEFAULT_TEXT,
  DRAWING_COLORS,
  DRAWING_DASHES,
  DRAWING_WIDTHS,
  FIB_MAX_LEVELS,
  FIB_MAX_RATIO,
  TEXT_MAX_LENGTH,
  TEXT_SIZES,
  TOOLS,
  type Drawing,
  type DrawingDash,
  type DrawingOptions,
  type DrawingWidth,
  type FibLevel,
} from "../../lib/drawings";
import { canCarryAlert } from "../../lib/priceAlerts";
import type { ChartDrawings } from "./useChartDrawings";

const DASH_LABEL: Record<DrawingDash, string> = { solid: "Solid", dashed: "Dashed", dotted: "Dotted" };

type AlertProps = {
  /** Opens a new Price Alert on the line. */
  onAlert?: (drawing: Drawing) => void;
  /** How many of the symbol's alerts are on a Drawing. */
  alertCount?: (drawingId: string) => number;
};

export default function ChartDrawingMenu({ drawings: d, onAlert, alertCount }: { drawings: ChartDrawings } & AlertProps) {
  if (d.deleting) return <DeleteWithAlerts d={d} />;
  const drawing = d.selected;
  if (!drawing) return null;
  // A fresh menu for each Drawing, so one's open Levels don't open on the next.
  return <DrawingMenu key={drawing.id} drawing={drawing} d={d} onAlert={onAlert} alertCount={alertCount} />;
}

/** Asks what becomes of a Drawing's alerts as it is deleted. Escape (useChartDrawings) cancels. */
function DeleteWithAlerts({ d }: { d: ChartDrawings }) {
  const { drawing, alerts } = d.deleting!;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.querySelector("button")?.focus(), []);
  const n = alerts.length;
  const them = n === 1 ? "it" : "them";
  return (
    <div ref={ref} className="chart-drawing-menu" role="alertdialog" aria-label={`Delete ${TOOLS[drawing.tool].label}`}>
      <span className="chart-drawing-menu-name">
        This {TOOLS[drawing.tool].label.toLowerCase()} has {n} Price Alert{n === 1 ? "" : "s"}. Delete {them} too?
      </span>
      <button type="button" className="chart-btn" onClick={() => d.confirmDelete("delete")}>
        Delete {n === 1 ? "alert" : "alerts"} too
      </button>
      <button
        type="button"
        className="chart-btn"
        title={`Keep ${them} as alerts on the price where the line is now`}
        onClick={() => d.confirmDelete("keep")}
      >
        Keep {them} on the price
      </button>
      <button type="button" className="chart-btn" onClick={() => d.confirmDelete("cancel")}>
        Cancel
      </button>
    </div>
  );
}

function DrawingMenu({ drawing, d, onAlert, alertCount }: { drawing: Drawing; d: ChartDrawings } & AlertProps) {
  const [levelsOpen, setLevelsOpen] = useState(false);
  // A text just placed has its words typed at once, until its field is first left.
  const [typing, setTyping] = useState(d.fresh === drawing.id);
  const restyle = (style: Partial<Drawing["style"]>) => d.change(drawing, { ...drawing, style: { ...drawing.style, ...style } });
  const setOptions = (options: Partial<DrawingOptions>) => d.change(drawing, { ...drawing, options: { ...drawing.options, ...options } });
  const { label, lines } = TOOLS[drawing.tool];
  const text = { ...DEFAULT_TEXT, ...drawing.options };
  return (
    <>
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
        {lines !== false && (
          <>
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
          </>
        )}
        {drawing.tool === "text" && (
          <select className="chart-select" aria-label="Text size" value={text.size} onChange={(e) => setOptions({ size: Number(e.target.value) })}>
            {/* A size from elsewhere that isn't offered is kept, not shown as another. */}
            {[...new Set<number>([...TEXT_SIZES, text.size])]
              .sort((a, b) => a - b)
              .map((size) => (
                <option key={size} value={size}>
                  {size}px
                </option>
              ))}
          </select>
        )}
        {drawing.tool === "fib" && (
          <button
            type="button"
            className={`chart-btn ${levelsOpen ? "active" : ""}`}
            aria-pressed={levelsOpen}
            title="Its levels: edit them, or turn them on or off"
            onClick={() => setLevelsOpen((o) => !o)}
          >
            Levels
          </button>
        )}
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
        {onAlert && canCarryAlert(drawing) && (
          <button type="button" className="chart-btn" title="Add a Price Alert on this line (Alt+A)" onClick={() => onAlert(drawing)}>
            Alert{alertCount && alertCount(drawing.id) > 0 ? ` ${alertCount(drawing.id)}` : ""}
          </button>
        )}
        <button type="button" className="chart-btn" title="Delete (Del)" onClick={() => d.remove(drawing)}>
          Delete
        </button>
      </div>
      {drawing.tool === "text" && (
        <div className="chart-drawing-panel">
          {/* Its words as saved: an undo or another device's edit shows here at once. */}
          <TextField key={text.text} value={text.text} autoFocus={typing} onLeave={() => setTyping(false)} onCommit={(t) => setOptions({ text: t })} />
        </div>
      )}
      {drawing.tool === "fib" && levelsOpen && (
        <FibLevels levels={drawing.options?.levels ?? [...DEFAULT_FIB_LEVELS]} onChange={(levels) => setOptions({ levels })} />
      )}
    </>
  );
}

/** Leaves a field for the chart, so the chart's keys (Delete, Ctrl+Z) are the Drawing's again. */
function backToChart(el: HTMLElement) {
  el.blur();
  (el.closest(".chart-widget") as HTMLElement | null)?.focus({ preventScroll: true });
}

function TextField({
  value,
  autoFocus,
  onLeave,
  onCommit,
}: {
  value: string;
  autoFocus: boolean;
  onLeave: () => void;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Escape leaves the field as it was: the blur that follows takes nothing.
  const cancelled = useRef(false);
  // What is typed and not yet taken, for when the field goes with no blur: a click on the
  // chart that selects nothing removes the menu at once, and a removed field fires no blur.
  const unsaved = useRef<string | null>(null);
  const take = useRef(onCommit);
  take.current = onCommit;
  useEffect(
    () => () => {
      const words = unsaved.current;
      if (words !== null && words.trim() !== "") take.current(words);
    },
    []
  );
  const type = (words: string) => {
    setDraft(words);
    unsaved.current = words === value ? null : words;
  };
  const commit = () => {
    onLeave();
    unsaved.current = null;
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    // A text has words: emptied, it keeps the ones it had.
    if (draft.trim() === "") setDraft(value);
    else if (draft !== value) onCommit(draft);
  };
  return (
    <textarea
      className="chart-drawing-text"
      aria-label="Text"
      title="Enter to finish, Shift+Enter for a new line"
      rows={Math.min(6, Math.max(2, draft.split("\n").length))}
      maxLength={TEXT_MAX_LENGTH}
      value={draft}
      autoFocus={autoFocus}
      onFocus={(e) => autoFocus && e.currentTarget.select()}
      onChange={(e) => type(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          backToChart(e.currentTarget);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancelled.current = true;
          type(value);
          backToChart(e.currentTarget);
        }
      }}
    />
  );
}

function FibLevels({ levels, onChange }: { levels: FibLevel[]; onChange: (levels: FibLevel[]) => void }) {
  const set = (i: number, level: FibLevel) => onChange(levels.map((l, j) => (j === i ? level : l)));
  return (
    <div className="chart-drawing-panel chart-fib-levels" role="group" aria-label="Fib levels">
      <ul>
        {levels.map((level, i) => (
          <li key={`${i}-${level.ratio}`}>
            <input
              type="checkbox"
              aria-label={`Show level ${level.ratio}`}
              checked={level.on}
              onChange={(e) => set(i, { ...level, on: e.target.checked })}
            />
            <RatioField ratio={level.ratio} onCommit={(ratio) => set(i, { ...level, ratio })} />
            <button
              type="button"
              className="chart-btn"
              aria-label={`Remove level ${level.ratio}`}
              disabled={levels.length === 1}
              onClick={() => onChange(levels.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <div className="chart-fib-actions">
        <button
          type="button"
          className="chart-btn"
          disabled={levels.length >= FIB_MAX_LEVELS}
          onClick={() => onChange([...levels, { ratio: Math.min(FIB_MAX_RATIO, Math.max(0, ...levels.map((l) => l.ratio)) + 0.5), on: true }])}
        >
          Add level
        </button>
        <button type="button" className="chart-btn" onClick={() => onChange(DEFAULT_FIB_LEVELS.map((l) => ({ ...l })))}>
          Reset
        </button>
      </div>
    </div>
  );
}

function RatioField({ ratio, onCommit }: { ratio: number; onCommit: (ratio: number) => void }) {
  const [draft, setDraft] = useState(String(ratio));
  const commit = () => {
    const next = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(next) && Math.abs(next) <= FIB_MAX_RATIO) {
      if (next !== ratio) onCommit(next);
    } else setDraft(String(ratio));
  };
  return (
    <input
      type="number"
      step="any"
      className="chart-fib-ratio"
      aria-label={`Level ${ratio}`}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}
