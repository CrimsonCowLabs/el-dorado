"use client";

import { useState } from "react";
import { fmt } from "../../lib/api";
import { money } from "../../lib/accountBalances";
import {
  chartGeometry,
  nearestPoint,
  rangeChange,
  VALUATION_RANGES,
  type HistoryPoint,
  type ValuationRange,
} from "../../lib/valuationHistory";

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}$${fmt(Math.abs(n))}`;
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });

const WIDTH = 640;
const HEIGHT = 160;
const PAD = 6;

/**
 * The Accounts page's value-over-time chart (ADR-0020, #56): one series (the balance, an Account
 * Type group or a Portfolio) from its Daily Valuations over the range chosen, with the change in
 * dollars and percent over it. Missing days are drawn straight across, and backfilled stretches
 * dashed, since they are approximate (#57), and say so in the readout and under the chart.
 * Hovering reads out the nearest day.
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

  return (
    <section className="border border-[var(--border)] p-2" data-testid="valuation-chart">
      <div className="flex gap-2 items-baseline flex-wrap">
        <span className="amber tracking-widest" data-testid="valuation-chart-label">
          {label.toUpperCase()}
        </span>
        {shown && (
          <span data-testid="valuation-chart-readout">
            {money(shown.value)} <span className="dim">{day(shown.date)}</span>
            {shown.backfilled && (
              <span className="dim" title="Backfilled from Transactions and Price Bars: today's cash, and options without a stored price left out" data-testid="valuation-chart-approximate">
                {" "}
                · approximate
              </span>
            )}
          </span>
        )}
        {change && (
          <span className={change.change >= 0 ? "up" : "down"} data-testid="valuation-chart-change">
            {signed(change.change)}
            {change.percent !== null && ` (${change.percent >= 0 ? "+" : ""}${change.percent.toFixed(2)}%)`}
          </span>
        )}
        <span className="ml-auto flex gap-1" role="group" aria-label="Range">
          {VALUATION_RANGES.map((r) => (
            <button key={r} className="term-btn" aria-pressed={r === range} disabled={r === range} onClick={() => onRange(r)}>
              {r}
            </button>
          ))}
        </span>
      </div>
      {points.length === 0 ? (
        <p className="dim py-6 text-center" data-testid="valuation-chart-empty">
          {loading ? "Loading…" : "No Daily Valuations in this range yet. One is taken after each trading day's close."}
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="w-full h-40 block"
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
              stroke="var(--amber)"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeDasharray={run.backfilled ? "4 3" : undefined}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {geometry.points.length === 1 && <circle cx={geometry.points[0].x} cy={geometry.points[0].y} r={4} fill="var(--amber)" />}
          {hovered && (
            <>
              <line x1={hovered.x} x2={hovered.x} y1={0} y2={HEIGHT} stroke="var(--text-dim)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <circle cx={hovered.x} cy={hovered.y} r={4} fill="var(--amber)" stroke="var(--panel)" strokeWidth={2} />
            </>
          )}
        </svg>
      )}
      {points.length > 0 && (
        <div className="flex dim">
          <span>{day(points[0].date)}</span>
          {points.some((p) => p.backfilled) && <span className="ml-3">dashed: backfilled, approximate</span>}
          <span className="ml-auto">
            low {money(geometry.min)} · high {money(geometry.max)}
          </span>
        </div>
      )}
    </section>
  );
}

/** A Portfolio's value over the chosen range, small, on its row; a button that charts it. */
export function Sparkline({ label, points, selected, onSelect }: { label: string; points: readonly HistoryPoint[]; selected: boolean; onSelect: () => void }) {
  const width = 80;
  const height = 20;
  const geometry = chartGeometry(points, width, height, 2);
  const change = rangeChange(points);
  return (
    <button
      type="button"
      className={`border ${selected ? "border-[var(--amber)]" : "border-transparent"}`}
      aria-label={`Chart ${label}'s value`}
      aria-pressed={selected}
      onClick={onSelect}
      data-testid="account-sparkline"
    >
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="block">
        {geometry.runs.map((run, i) => (
          <path
            key={i}
            d={run.d}
            fill="none"
            stroke={change === null ? "var(--text-dim)" : change.change >= 0 ? "var(--up)" : "var(--down)"}
            strokeWidth={1.5}
            strokeDasharray={run.backfilled ? "3 2" : undefined}
          />
        ))}
        {geometry.points.length === 1 && <circle cx={geometry.points[0].x} cy={geometry.points[0].y} r={2} fill="var(--text-dim)" />}
      </svg>
    </button>
  );
}
