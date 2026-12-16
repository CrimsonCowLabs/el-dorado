"use client";

import { useState } from "react";
import { money } from "../../lib/accountBalances";
import {
  chartGeometry,
  describeChange,
  nearestPoint,
  rangeChange,
  VALUATION_RANGES,
  type HistoryPoint,
  type ValuationRange,
} from "../../lib/valuationHistory";

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });

const WIDTH = 640;
const HEIGHT = 160;
const PAD = 6;

/** Where a point of the chart sits in its box, in percent, for the marker drawn over the line. */
const at = (p: { x: number; y: number }) => ({ left: `${(p.x / WIDTH) * 100}%`, top: `${(p.y / HEIGHT) * 100}%` });

/**
 * The Accounts page's value-over-time chart (ADR-0020, #56), leading the page in the board's
 * steel frame (#96): one series (the balance, an Account Type group or a Portfolio) from its Daily
 * Valuations over the range chosen, labelled in board caps with its readout, the change over the
 * range by sign and arrow in off-white (never green or red), and its low and high. The range
 * buttons are steel-bordered, the chosen one marked. The line is amber; missing days are drawn
 * straight across, and backfilled stretches dashed, since they are approximate (#57), and say so
 * in the readout and under the chart. Hovering reads out the nearest day.
 */
export function ValuationChart({
  label,
  points,
  range,
  onRange,
  loading,
}: {
  label: string;
  points: readonly HistoryPoint[];
  range: ValuationRange;
  onRange: (range: ValuationRange) => void;
  loading: boolean;
}) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const geometry = chartGeometry(points, WIDTH, HEIGHT, PAD);
  const change = rangeChange(points);
  const hovered = hoverX === null ? null : nearestPoint(geometry, hoverX);
  const shown = hovered ?? geometry.points[geometry.points.length - 1] ?? null;
  const marker = hovered ?? (geometry.points.length === 1 ? geometry.points[0] : null);

  return (
    <section className="accounts-chart" aria-label={`${label} chart`} data-testid="valuation-chart">
      <div className="accounts-chart-face">
        <div className="accounts-chart-head">
          <p className="accounts-chart-title">
            <span className="accounts-chart-label" data-testid="valuation-chart-label">
              {label.toUpperCase()}
            </span>
            {shown && (
              <span className="accounts-chart-readout" data-testid="valuation-chart-readout">
                {money(shown.value)} <span className="accounts-chart-day">{day(shown.date)}</span>
                {shown.backfilled && (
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
            )}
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

/** A Portfolio's value over the chosen range, small, on its row; a button that charts it. Steel, amber when charted (#96). */
export function Sparkline({ label, points, selected, onSelect }: { label: string; points: readonly HistoryPoint[]; selected: boolean; onSelect: () => void }) {
  const width = 80;
  const height = 20;
  const geometry = chartGeometry(points, width, height, 2);
  const stroke = selected ? "var(--so-amber)" : "var(--so-steel)";
  return (
    <button
      type="button"
      className="accounts-sparkline"
      aria-label={`Chart ${label}'s value`}
      aria-pressed={selected}
      onClick={onSelect}
      data-testid="account-sparkline"
    >
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {geometry.runs.map((run, i) => (
          <path key={i} d={run.d} fill="none" stroke={stroke} strokeWidth={1.5} strokeDasharray={run.backfilled ? "3 2" : undefined} />
        ))}
        {geometry.points.length === 1 && <circle cx={geometry.points[0].x} cy={geometry.points[0].y} r={2} fill={stroke} />}
      </svg>
    </button>
  );
}
