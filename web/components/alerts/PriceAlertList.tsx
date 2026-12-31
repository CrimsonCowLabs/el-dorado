"use client";

import { useState } from "react";
import { alertSubject, alertToday, alertWaiting, describeAlert, expiryProblem, isPastExpiry, type PriceAlert } from "../../lib/priceAlerts";
import { useAlertActions } from "./usePriceAlerts";

const STATUS_TEXT: Record<PriceAlert["status"], string> = { active: "Active", paused: "Paused", triggered: "Triggered", expired: "Expired" };
const STATUS_CLASS: Record<PriceAlert["status"], string> = { active: "up", paused: "dim", triggered: "amber", expired: "down" };

/**
 * A list of Price Alerts (#165), each with what it watches, whether it is active, paused,
 * triggered or expired (#198), and its buttons: Edit, Pause or Resume (a triggered one is resumed
 * to watch again), and Delete. Resuming one past its expiry asks for a new date, from today on in
 * New York. `showSymbol` names each alert's symbol, or its Watchlist (#201), for a list of every symbol's. An active
 * alert on a switched-off Plugin's Indicator (#171) shows as Paused, with why.
 */
export default function PriceAlertList({
  alerts,
  showSymbol = false,
  onEdit,
  empty,
}: {
  alerts: readonly PriceAlert[];
  showSymbol?: boolean;
  onEdit: (alert: PriceAlert) => void;
  empty: string;
}) {
  const { remove, setStatus } = useAlertActions();
  // The alert whose Resume is asking for a new expiry, and the date entered.
  const [resuming, setResuming] = useState<{ id: string; date: string } | null>(null);
  const failed = remove.error ?? setStatus.error;
  if (alerts.length === 0) return <p className="dim p-2 text-[11px]">{empty}</p>;
  return (
    <>
      {failed && (
        <p className="down px-2 text-[11px]" role="alert">
          {(failed as Error).message}
        </p>
      )}
      <ul className="price-alert-list text-[11px]">
        {alerts.map((alert) => {
          const what = describeAlert(alert);
          const name = `${alertSubject(alert)} ${what}`;
          // Waiting on a Plugin switched off: paused, though the User didn't pause it.
          const waiting = alert.status === "active" ? alertWaiting(alert) : null;
          const asking = resuming?.id === alert.id ? resuming : null;
          return (
            <li key={alert.id} className="flex items-center gap-2 px-2 py-1 border-b border-[var(--border)]">
              <span className={`w-16 shrink-0 ${waiting ? "dim" : STATUS_CLASS[alert.status]}`} title={waiting ?? undefined}>
                {waiting ? "Paused" : STATUS_TEXT[alert.status]}
              </span>
              <span className="flex-1 min-w-0 truncate" title={alert.note ? `${what} · ${alert.note}` : what}>
                {showSymbol && <b className="mr-1">{alertSubject(alert)}</b>}
                <span className="tabular-nums">{what}</span>
                {waiting && <span className="amber"> · {waiting}</span>}
                {alert.note && <span className="dim"> · {alert.note}</span>}
              </span>
              <button type="button" className="term-btn" aria-label={`Edit ${name}`} onClick={() => onEdit(alert)}>
                Edit
              </button>
              {asking ? (
                <ResumeWithExpiry
                  name={name}
                  date={asking.date}
                  pending={setStatus.isPending}
                  onDate={(date) => setResuming({ id: alert.id, date })}
                  onResume={() => setStatus.mutate({ alert, status: "active", expiresOn: asking.date }, { onSuccess: () => setResuming(null) })}
                  onCancel={() => setResuming(null)}
                />
              ) : (
                <button
                  type="button"
                  className="term-btn"
                  aria-label={`${alert.status === "active" ? "Pause" : "Resume"} ${name}`}
                  disabled={setStatus.isPending}
                  onClick={() => {
                    if (alert.status === "active") setStatus.mutate({ alert, status: "paused" });
                    // Past its expiry, it is resumed with a new one.
                    else if (alert.status === "expired" || isPastExpiry(alert.expiresOn)) setResuming({ id: alert.id, date: "" });
                    else setStatus.mutate({ alert, status: "active" });
                  }}
                >
                  {alert.status === "active" ? "Pause" : "Resume"}
                </button>
              )}
              <button
                type="button"
                className="term-btn"
                aria-label={`Delete ${name}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(alert.id)}
              >
                Delete
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Resume's question for an alert past its expiry (#198): a new date, from today on in New York. */
function ResumeWithExpiry({
  name,
  date,
  pending,
  onDate,
  onResume,
  onCancel,
}: {
  name: string;
  date: string;
  pending: boolean;
  onDate: (date: string) => void;
  onResume: () => void;
  onCancel: () => void;
}) {
  const problem = date === "" ? "Pick a new expiry." : expiryProblem(date);
  return (
    <span className="flex items-center gap-1" role="group" aria-label={`Resume ${name} until`}>
      <span className="dim">Until</span>
      <input
        type="date"
        aria-label={`New expiry for ${name}`}
        min={alertToday()}
        value={date}
        title={problem ?? undefined}
        onChange={(e) => onDate(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onCancel();
        }}
      />
      <button type="button" className="term-btn amber" disabled={!!problem || pending} onClick={onResume}>
        Resume
      </button>
      <button type="button" className="term-btn" onClick={onCancel}>
        Cancel
      </button>
    </span>
  );
}
