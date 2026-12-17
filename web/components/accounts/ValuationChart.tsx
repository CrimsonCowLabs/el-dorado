"use client";

import { useState } from "react";
import { money } from "../../lib/accountBalances";
import FlapText from "../auth/FlapText";
import {
  chartGeometry,
  chartMarks,
  describeChange,
  nearestPoint,
  VALUATION_RANGES,
  type ChartMark,
  type HistoryPoint,
  type SeriesChange,
  type ValuationRange,
} from "../../lib/valuationHistory";

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });

const WIDTH = 640;
const HEIGHT = 160;
const PAD = 6;

/** Where a point of the chart sits in its box, in percent, for the marker drawn over the line. */
const at = (p: { x: number; y: number }) => ({ left: `${(p.x / WIDTH) * 100}%`, top: `${(p.y / HEIGHT) * 100}%` });

/**
 * Counts the chart's flips (#100): a new turn each time what it charts or its range (`cue`)
 * changes, once that series has loaded (`cue` is null while it loads). The first series to load
 * starts at turn 0, so the page's first load flips nothing. Derived during render, as FlapText's
 * face is, so the flip starts with the frame that shows the new series.
 */
function useFlipTurn(cue: string | null): number {
  const [state, setState] = useState<{ cue: string | null; turn: number }>({ cue, turn: 0 });
  if (cue === null || cue === state.cue) return state.turn;
  const next = { cue, turn: state.cue === null ? state.turn : state.turn + 1 };
  setState(next);
  return next.turn;
}

/**
 * The Accounts page's value-over-time chart (ADR-0020, #56), leading the page in the board's
 * steel frame (#96): one series (the balance, an Account Type group or a Portfolio) from its Daily
 * Valuations over the range chosen, labelled in board caps with its readout, the change over the
 * range by sign and arrow in off-white (never green or red), and its low and high. The range
 * buttons are steel-bordered, the chosen one marked. The line is amber; missing days are drawn
 * straight across, and backfilled stretches dashed, since they are approximate (#57), and say so
 * in the readout and under the chart. Its last point is today's live value, which the server adds
 * from the tiles' Positions and prices (#110), read out as live, so it agrees with the tiles; the
 * change is the server's too, the one the AI reports. Hovering reads out the nearest day. A marked day (the day a
 * Portfolio's first Positions Import landed, #103, where its series starts with no history before
 * it) gets a dashed steel rule and its label, such as "Fidelity Rollover IRA added".
 *
 * The signature move (#100): when what it charts or its range changes, its label and readout flip
 * character by character on FlapText's plain flip, in their own face and case; with reduced motion
 * they swap. Nothing else moves them: a hovered day's readout, or the first series to load, swaps in still.
 */
export function ValuationChart({
  label,
  points,
  change,
  range,
  onRange,
  loading,
  marks = [],
}: {
  label: string;
  points: readonly HistoryPoint[];
  /** The series' change over the range, as the server worked it out, or null with none to tell. */
  change: SeriesChange | null;
  /** Days to mark on the chart, each with its label. */
  marks?: readonly ChartMark[];
  range: ValuationRange;
  onRange: (range: ValuationRange) => void;
  loading: boolean;
}) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const geometry = chartGeometry(points, WIDTH, HEIGHT, PAD);
  const hovered = hoverX === null ? null : nearestPoint(geometry, hoverX);
  const shown = hovered ?? geometry.points[geometry.points.length - 1] ?? null;
  const marker = hovered ?? (geometry.points.length === 1 ? geometry.points[0] : null);
  const turn = useFlipTurn(loading ? null : `${label}\n${range}`);
  const placed = chartMarks(points, marks, WIDTH, PAD);

  return (
    <section className="accounts-chart" aria-label={`${label} chart`} data-testid="valuation-chart">
      <div className="accounts-chart-face">
        <div className="accounts-chart-head">
          <p className="accounts-chart-title">
            <span className="accounts-chart-label" data-testid="valuation-chart-label">
              <FlapText text={label.toUpperCase()} plain flipTurn={turn} onTurnOnly />
            </span>
            {/* Kept while a range loads, so the readout flips in when its series arrives */}
            <span className="accounts-chart-readout" data-testid="valuation-chart-readout" hidden={!shown}>
              <FlapText text={shown ? money(shown.value) : ""} plain flipTurn={turn} onTurnOnly />{" "}
              <FlapText className="accounts-chart-day" text={shown ? day(shown.date) : ""} plain flipTurn={turn} onTurnOnly />
              {shown?.live && (
                <span className="accounts-chart-day" title="Today's value now, as the tiles show it; each earlier day is its close" data-testid="valuation-chart-live">
                  {" "}
                  · live
                </span>
              )}
              {shown?.backfilled && (
                <span
                  className="accounts-chart-day"
                  title="Backfilled from Transactions and Price Bars: today's cash, and options without a stored price left out"
                  data-testid="valuation-chart-approximate"
                >
                  {" "}
                  · approximate
                </span>
              )}
            </span>
          </p>
          {change && (
            <span className="accounts-chart-change" data-testid="valuation-chart-change">
              {describeChange(change)}
            </span>
          )}
          <div className="accounts-ranges" role="group" aria-label="Range">
            {VALUATION_RANGES.map((r) => (
              <button key={r} type="button" className="so-btn" aria-pressed={r === range} onClick={() => r !== range && onRange(r)}>
                {r}
              </button>
            ))}
          </div>
        </div>
        {points.length === 0 ? (
          <p className="accounts-chart-empty" data-testid="valuation-chart-empty">
            {loading ? "Loading…" : "No Daily Valuations in this range yet. One is taken after each trading day's close."}
          </p>
        ) : (
          <div className="accounts-chart-plot">
            <svg
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`${label} value over ${range}`}
              onMouseMove={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setHoverX(box.width > 0 ? ((e.clientX - box.left) / box.width) * WIDTH : null);
              }}
              onMouseLeave={() => setHoverX(null)}
            >
              {placed.map((m) => (
                <line
                  key={`mark-${m.portfolioId}`}
                  x1={m.x}
                  x2={m.x}
                  y1={0}
                  y2={HEIGHT}
                  stroke="var(--so-steel-lo)"
                  strokeWidth={1}
                  strokeDasharray="2 3"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {geometry.runs.map((run, i) => (
                <path
                  key={i}
                  d={run.d}
                  fill="none"
                  stroke="var(--so-amber)"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeDasharray={run.backfilled ? "4 3" : undefined}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {hovered && (
                <line x1={hovered.x} x2={hovered.x} y1={0} y2={HEIGHT} stroke="var(--so-steel-lo)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              )}
            </svg>
            {placed.map((m) => (
              <span key={m.portfolioId} className="accounts-chart-mark" style={{ left: `${(m.x / WIDTH) * 100}%` }} data-testid="valuation-chart-mark">
                {m.label}
              </span>
            ))}
            {/* Drawn over the stretched SVG so it stays round */}
            {marker && <span className="accounts-chart-dot" style={at(marker)} aria-hidden="true" />}
          </div>
        )}
        {points.length > 0 && (
          <div className="accounts-chart-foot">
            <span>{day(points[0].date)}</span>
            {points.some((p) => p.backfilled) && <span>dashed: backfilled, approximate</span>}
            <span className="accounts-chart-range">
              low {money(geometry.min)} · high {money(geometry.max)}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * A Portfolio's value over the chosen range, small, on its table row (#97), whose click charts
 * it. Steel, amber when charted, never green or red (#96). Decorative: the row says the change.
 */
export function Sparkline({ points, selected }: { points: readonly HistoryPoint[]; selected: boolean }) {
  const width = 80;
  const height = 20;
  const geometry = chartGeometry(points, width, height, 2);
  const stroke = selected ? "var(--so-amber)" : "var(--so-steel)";
  return (
    <svg className="accounts-sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" data-testid="account-sparkline">
      {geometry.runs.map((run, i) => (
        <path key={i} d={run.d} fill="none" stroke={stroke} strokeWidth={1.5} strokeDasharray={run.backfilled ? "3 2" : undefined} />
      ))}
      {geometry.points.length === 1 && <circle cx={geometry.points[0].x} cy={geometry.points[0].y} r={2} fill={stroke} />}
    </svg>
  );
}
