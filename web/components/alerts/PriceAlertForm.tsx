"use client";

import { useState } from "react";
import { BAR_INTERVALS, type BarInterval } from "../../lib/chartState";
import {
  ALERT_CONDITION_LABELS,
  ALERT_CONDITIONS,
  ALERT_FIRING_LABELS,
  ALERT_FIRINGS,
  ALERT_NOTE_MAX_LENGTH,
  ALERT_SESSION_LABELS,
  ALERT_SESSIONS,
  alertDraftProblem,
  describeLine,
  sentInput,
  type AlertCondition,
  type AlertFiring,
  type PriceAlert,
  type PriceAlertInput,
} from "../../lib/priceAlerts";

/**
 * A Price Alert's settings (#165), to make one or edit one: its condition and price, whether it
 * fires once or once per bar (of which Bar Interval), the Market Sessions a stock alert watches
 * (crypto is watched at all hours) and a note for its message. The chart's alerts menu and the
 * Price Alerts widget both show it. An alert on a line Drawing (#166) has no price to enter: it
 * names its line, and where the line is now (`line`).
 */
export default function PriceAlertForm({
  initial,
  line,
  allHours,
  saving,
  error,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: PriceAlertInput;
  /** On a line: its tool and level now, or null when the Drawing is gone. */
  line?: PriceAlert["line"];
  allHours: boolean;
  saving: boolean;
  /** Why the last save failed, if it did. */
  error: string | null;
  submitLabel: string;
  onSubmit: (input: PriceAlertInput) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [priceText, setPriceText] = useState(String(initial.price));
  const set = (change: Partial<PriceAlertInput>) => setDraft((d) => ({ ...d, ...change }));
  const withPrice = draft.target ? draft : { ...draft, price: priceText.trim() === "" ? Number.NaN : Number(priceText) };
  const problem = alertDraftProblem(withPrice, allHours);
  const toggleSession = (s: (typeof ALERT_SESSIONS)[number], on: boolean) =>
    set({ sessions: ALERT_SESSIONS.filter((x) => (x === s ? on : draft.sessions.includes(x))) });

  return (
    <form
      className="price-alert-form flex flex-col gap-2 p-2 text-[11px]"
      aria-label={`${submitLabel} for ${draft.symbol}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || saving) return;
        onSubmit(sentInput(withPrice, allHours));
      }}
      onKeyDown={(e) => {
        // Keys typed here are the form's, not the chart's (a symbol, Alt+T, Delete).
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="font-bold">{draft.symbol}</div>
      <label className="flex items-center gap-2">
        <span className="w-20 dim">Condition</span>
        <select value={draft.condition} onChange={(e) => set({ condition: e.target.value as AlertCondition })}>
          {ALERT_CONDITIONS.map((c) => (
            <option key={c} value={c}>
              {ALERT_CONDITION_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      {draft.target ? (
        <div className="flex items-center gap-2">
          <span className="w-20 dim">Line</span>
          <span className="tabular-nums" aria-label="Line">
            {describeLine(line ?? null)}
          </span>
        </div>
      ) : (
        <label className="flex items-center gap-2">
          <span className="w-20 dim">Price</span>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            className="w-28 tabular-nums"
            value={priceText}
            autoFocus
            onChange={(e) => setPriceText(e.target.value)}
          />
        </label>
      )}
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2">
          <span className="w-20 dim">Fires</span>
          <select value={draft.firing} onChange={(e) => set({ firing: e.target.value as AlertFiring })}>
            {ALERT_FIRINGS.map((f) => (
              <option key={f} value={f}>
                {ALERT_FIRING_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
        {draft.firing === "once-per-bar" && (
          <select aria-label="Bar Interval" value={draft.interval} onChange={(e) => set({ interval: e.target.value as BarInterval })}>
            {BAR_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        )}
      </div>
      {allHours ? (
        <p className="dim">{draft.symbol} is crypto, watched at all hours.</p>
      ) : (
        <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <legend className="dim mb-1">Market Sessions it watches</legend>
          {ALERT_SESSIONS.map((s) => (
            <label key={s} className="flex items-center gap-1">
              <input type="checkbox" checked={draft.sessions.includes(s)} onChange={(e) => toggleSession(s, e.target.checked)} />
              {ALERT_SESSION_LABELS[s]}
            </label>
          ))}
        </fieldset>
      )}
      <label className="flex items-center gap-2">
        <span className="w-20 dim">Note</span>
        <input
          className="flex-1 min-w-0"
          maxLength={ALERT_NOTE_MAX_LENGTH}
          placeholder="Added to the message (optional)"
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
        />
      </label>
      {(error || (problem && priceText !== "")) && (
        <p className="down" role="alert">
          {error ?? problem}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" className="term-btn amber" disabled={!!problem || saving}>
          {saving ? "Saving…" : submitLabel}
        </button>
        <button type="button" className="term-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
