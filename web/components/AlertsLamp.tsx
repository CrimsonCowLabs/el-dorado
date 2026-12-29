"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { describeDeliveries, noticeTime } from "../lib/priceAlerts";
import { useAlertActions, useAlertNotices } from "./alerts/usePriceAlerts";

/** How many notices the popover lists. */
const SHOWN = 10;

/**
 * The TopBar's alerts lamp (#165): `ALERTS ●` with the number of Price Alerts that fired since
 * the User last looked, lit amber while there are any. The server checks alerts with no browser
 * open, so what fired while the app was closed shows here on the next visit. A click, or Enter or
 * Space on it, opens a popover with the latest notices, each with its message (which names the
 * price's Market Data Source and whether it was real-time or delayed) and how its channels took
 * it, and marks them seen. Esc, Tab out or a click outside closes it, as the feeds lamp's does.
 */
export default function AlertsLamp() {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const { data } = useAlertNotices();
  const { markSeen } = useAlertActions();
  const unseen = data?.unseen ?? 0;
  const notices = (data?.notices ?? []).slice(0, SHOWN);
  const newest = data?.notices[0]?.id;

  useEffect(() => {
    if (!open) return;
    popoverRef.current?.focus();
    const onPointerDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  // Opening the popover is seeing what it lists.
  const markSeenRef = useRef(markSeen.mutate);
  markSeenRef.current = markSeen.mutate;
  useEffect(() => {
    if (open && unseen > 0 && newest !== undefined) markSeenRef.current(newest);
  }, [open, unseen, newest]);

  // What was new when the popover opened stays marked while it is open, though it is seen now.
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const toggle = () => {
    if (!open) setFresh(new Set((data?.notices ?? []).filter((n) => !n.seen).map((n) => n.id)));
    setOpen((o) => !o);
  };

  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab" && e.target === popoverRef.current) {
      close();
    }
  };

  const label = unseen > 0 ? `${unseen} Price Alert${unseen === 1 ? "" : "s"} fired` : "Price Alerts: nothing new";
  return (
    <div ref={containerRef} className="relative shrink-0" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className={`${unseen > 0 ? "amber" : "dim"} hover:text-[var(--amber)] flex items-center gap-1 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--amber)]`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? "alerts-status" : undefined}
        aria-label={label}
        title={label}
        onClick={toggle}
      >
        ALERTS{" "}
        <span aria-hidden="true">{unseen > 0 ? `● ${unseen}` : "○"}</span>
      </button>
      {open && (
        <div
          ref={popoverRef}
          id="alerts-status"
          role="dialog"
          aria-label="Price Alerts that fired"
          tabIndex={-1}
          className="absolute right-0 top-full mt-1 z-50 w-max min-w-64 max-w-[min(30rem,calc(100vw-1.5rem))] py-1 bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px] whitespace-normal focus:outline-none"
        >
          {notices.length === 0 ? (
            <div className="px-3 py-1 dim">No Price Alert has fired yet. Add one from a chart&apos;s Alert button, or Alt+A.</div>
          ) : (
            <ul>
              {notices.map((n) => (
                <li key={n.id} className="px-3 py-1 border-b border-[var(--border)] last:border-b-0">
                  <div className="flex items-baseline gap-3">
                    <span className={fresh.has(n.id) || !n.seen ? "amber" : ""}>{n.message}</span>
                    <span className="ml-auto dim tabular-nums whitespace-nowrap">{noticeTime(n.firedAt)}</span>
                  </div>
                  {describeDeliveries(n) && <div className="text-[11px] dim">{describeDeliveries(n)}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
