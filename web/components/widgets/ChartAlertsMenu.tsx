"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { BarInterval } from "../../lib/chartState";
import type { Drawing } from "../../lib/drawings";
import {
  formatAlertPrice,
  inputOf,
  lineLevelAt,
  newAlertInput,
  newIndicatorAlertInput,
  newLineAlertInput,
  type IndicatorLineChoice,
  type PriceAlert,
  type PriceAlertInput,
} from "../../lib/priceAlerts";
import PriceAlertForm, { type ConditionViewInfo } from "../alerts/PriceAlertForm";
import PriceAlertList from "../alerts/PriceAlertList";
import { useAlertActions } from "../alerts/usePriceAlerts";

/** A request to make an alert at a price, from Alt+A or a right-click on the chart, on a line
 * Drawing (#166), from its menu or Alt+A while it is selected, or on one of the chart's Indicators
 * (#171), from its Alert button in the Indicators dialog: `onPrice` when it is drawn over the price. */
export type AlertRequest = ({ price: number } | { drawing: Drawing } | { indicator: IndicatorAlertRequest }) & { nonce: number };

/** An alert asked for on one of the chart's Indicator copies (#171): `onPrice` when it is drawn over the price. */
export type IndicatorAlertRequest = { copyId: string; onPrice: boolean };

type Editing = {
  id: string | null;
  input: PriceAlertInput;
  key: number;
  /** What the server answered about each condition (on a line, the line now). */
  views?: readonly ConditionViewInfo[];
  /** A new alert: the chart's Indicator lines, which a condition on an Indicator is picked from. */
  lineChoices?: readonly IndicatorLineChoice[];
};

/**
 * The chart's alerts menu (#165), under the Alert button in the top bar: the symbol's Price
 * Alerts, active, paused and triggered, to edit, pause or delete, and a form for a new one at
 * the last price. Alt+A and a right-click on a price open it with a new alert at that price
 * (`request`); a line Drawing's Alert button, or Alt+A while one is selected, with a new alert on
 * that line; an Indicator's Alert button, with a new alert on that Indicator's line, crossed by
 * the price, by a level or by another of the chart's lines. A click elsewhere or Escape closes it; Escape goes no further, so it doesn't also
 * restore a maximized chart.
 */
export default function ChartAlertsMenu({
  symbol,
  interval,
  lastPrice,
  alerts,
  allHours,
  request,
  indicatorLines,
  ext,
}: {
  symbol: string;
  interval: BarInterval;
  /** The last bar's close, where a new alert starts; null before the bars load. */
  lastPrice: number | null;
  alerts: readonly PriceAlert[] | undefined;
  allHours: boolean;
  request: AlertRequest | null;
  /** The lines of the chart's Indicators, which an alert on an Indicator may be on (#171). */
  indicatorLines: readonly IndicatorLineChoice[];
  /** Whether the chart shows extended-hours bars (EXT), which an alert on an Indicator then watches too. */
  ext: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { save } = useAlertActions();

  const startNew = (on: number | Drawing | IndicatorAlertRequest) => {
    save.reset();
    if (typeof on === "number") setEditing({ id: null, input: newAlertInput(symbol, on, interval), key: Date.now(), lineChoices: indicatorLines });
    else if ("copyId" in on) {
      const line = indicatorLines.find((l) => l.copyId === on.copyId);
      if (!line) return;
      const input = newIndicatorAlertInput(symbol, line, on.onPrice, interval, ext);
      setEditing({ id: null, input, key: Date.now(), lineChoices: indicatorLines });
    } else {
      const line = { tool: on.tool, level: lineLevelAt(on, Date.now() / 1000) };
      setEditing({ id: null, input: newLineAlertInput(on, interval), key: Date.now(), views: [{ line }], lineChoices: indicatorLines });
    }
    setOpen(true);
  };
  const startNewRef = useRef(startNew);
  startNewRef.current = startNew;
  useEffect(() => {
    if (request) startNewRef.current("drawing" in request ? request.drawing : "indicator" in request ? request.indicator : request.price);
  }, [request]);
  // Another symbol: an alert half made for the last one goes.
  useEffect(() => setEditing(null), [symbol]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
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

  const active = (alerts ?? []).filter((a) => a.status === "active").length;
  return (
    <div className="chart-menu-root" ref={rootRef}>
      <button
        type="button"
        className={`chart-btn ${open ? "active" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Price Alerts on this symbol (Alt+A adds one)"
        onClick={() => setOpen((o) => !o)}
      >
        Alert{active > 0 ? ` ${active}` : ""}
      </button>
      {open && (
        <div className="chart-menu chart-alerts" role="dialog" aria-label={`${symbol} Price Alerts`}>
          {editing ? (
            <PriceAlertForm
              key={editing.key}
              initial={editing.input}
              views={editing.views}
              lineChoices={editing.lineChoices}
              allHours={allHours}
              saving={save.isPending}
              error={save.error ? (save.error as Error).message : null}
              submitLabel={editing.id ? "Save alert" : "Create alert"}
              onSubmit={(input) => save.mutate({ id: editing.id, input }, { onSuccess: () => setEditing(null) })}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <>
              <PriceAlertList
                alerts={alerts ?? []}
                empty={alerts ? `No Price Alerts on ${symbol} yet.` : "Loading…"}
                onEdit={(alert) => {
                  save.reset();
                  setEditing({ id: alert.id, input: inputOf(alert), key: Date.now(), views: alert.conditions });
                }}
              />
              <div className="p-2">
                <button
                  type="button"
                  className="chart-menu-item"
                  disabled={lastPrice === null}
                  onClick={() => lastPrice !== null && startNew(lastPrice)}
                >
                  + New alert
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The menu a right-click on a price opens (#165), at the pointer: Add alert at that price, which
 * opens the alerts menu with a new alert there, then `children`, the chart's other items at that
 * price (its orders, #215). A click elsewhere or Escape closes it.
 */
export function ChartPriceMenu({
  x,
  y,
  price,
  symbol,
  onAdd,
  onClose,
  children,
}: {
  x: number;
  y: number;
  price: number;
  symbol: string;
  onAdd: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    rootRef.current?.querySelector("button")?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);
  return (
    <div ref={rootRef} className="chart-menu chart-price-menu" role="menu" style={{ left: x, top: y }}>
      <button type="button" role="menuitem" className="chart-menu-item" onClick={onAdd}>
        Add alert on {symbol} at {formatAlertPrice(price)}
      </button>
      {children}
    </div>
  );
}
