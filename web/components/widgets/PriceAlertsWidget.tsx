"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ALERT_DELIVERY_LABEL, settingsItemHref } from "../../lib/settingsBoard";
import {
  describeDeliveries,
  inputOf,
  newWatchlistAlertInput,
  noticeTime,
  type AlertNotice,
  type PriceAlert,
  type PriceAlertInput,
} from "../../lib/priceAlerts";
import { fetchWatchlists, WATCHLISTS_QUERY_KEY, WATCHLISTS_STALE_MS } from "../../lib/watchlists";
import PriceAlertForm from "../alerts/PriceAlertForm";
import PriceAlertList from "../alerts/PriceAlertList";
import { useAlertActions, useAlertNotices, useAllAlerts } from "../alerts/usePriceAlerts";

type Tab = "active" | "triggered" | "fired";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "active", label: "Active" },
  { id: "triggered", label: "Paused, triggered & expired" },
  { id: "fired", label: "Fired" },
];

/**
 * The Price Alerts widget (#165): every one of the User's alerts, on every symbol. Active ones
 * (also lines on their charts) apart from paused, triggered and expired (#198) ones, each to edit, pause or
 * resume, and delete; and what fired, newest first, with each message and how its delivery
 * channels took it. New alerts are made on a chart: its Alert button, a right-click on a price,
 * or Alt+A. Where alerts are sent besides the app is Settings › Alert delivery.
 *
 * A Watchlist alert (#201) is made here (+ Watchlist alert): its conditions watched on every
 * symbol of one of the User's Watchlists, listed by the Watchlist's name. Each symbol it fires
 * for is a notice of its own in Fired, naming the symbol.
 */
export default function PriceAlertsWidget() {
  const [tab, setTab] = useState<Tab>("active");
  const [editing, setEditing] = useState<{ alert: PriceAlert; key: number } | null>(null);
  const [making, setMaking] = useState<{ input: PriceAlertInput; key: number } | null>(null);
  const { data: lists } = useQuery({ queryKey: WATCHLISTS_QUERY_KEY, queryFn: fetchWatchlists, staleTime: WATCHLISTS_STALE_MS });
  const { data: alerts, error } = useAllAlerts();
  const { data: notices } = useAlertNotices();
  const { save } = useAlertActions();

  const shown = (alerts ?? []).filter((a) => (tab === "active" ? a.status === "active" : a.status !== "active"));
  return (
    <div className="flex flex-col h-full text-[11px]">
      <div className="flex gap-1 p-1 items-center border-b border-[var(--border)]" role="tablist" aria-label="Price Alerts">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`term-btn ${tab === t.id ? "active" : ""}`}
            onClick={() => {
              setTab(t.id);
              setEditing(null);
              setMaking(null);
            }}
          >
            {t.label}
            {t.id === "fired" && (notices?.unseen ?? 0) > 0 ? ` · ${notices?.unseen} new` : ""}
          </button>
        ))}
        <button
          type="button"
          className="term-btn"
          disabled={!lists?.length}
          title="One alert on every symbol of a Watchlist, firing for each"
          onClick={() => {
            if (!lists?.length) return;
            save.reset();
            setEditing(null);
            setMaking({ input: newWatchlistAlertInput(lists[0].id), key: Date.now() });
          }}
        >
          + Watchlist alert
        </button>
        <Link href={settingsItemHref("alert-delivery")} className="ml-auto dim hover:text-[var(--amber)]">
          Settings › {ALERT_DELIVERY_LABEL}
        </Link>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto" role="tabpanel">
        {error && (
          <p className="down p-2" role="alert">
            Couldn&apos;t load Price Alerts: {(error as Error).message}
          </p>
        )}
        {making ? (
          <PriceAlertForm
            key={making.key}
            initial={making.input}
            allHours={false}
            saving={save.isPending}
            error={save.error ? (save.error as Error).message : null}
            submitLabel="Create alert"
            onSubmit={(input: PriceAlertInput) => save.mutate({ id: null, input }, { onSuccess: () => setMaking(null) })}
            onCancel={() => setMaking(null)}
          />
        ) : editing ? (
          <PriceAlertForm
            key={editing.key}
            initial={inputOf(editing.alert)}
            views={editing.alert.conditions}
            allHours={editing.alert.allHours}
            saving={save.isPending}
            error={save.error ? (save.error as Error).message : null}
            submitLabel="Save alert"
            onSubmit={(input: PriceAlertInput) => save.mutate({ id: editing.alert.id, input }, { onSuccess: () => setEditing(null) })}
            onCancel={() => setEditing(null)}
          />
        ) : tab === "fired" ? (
          <FiredList notices={notices?.notices} />
        ) : (
          <PriceAlertList
            alerts={shown}
            showSymbol
            empty={
              !alerts
                ? "Loading…"
                : tab === "active"
                  ? "No active Price Alerts. Add one on a chart: its Alert button, a right-click on a price, or Alt+A."
                  : "None paused, triggered or expired."
            }
            onEdit={(alert) => {
              save.reset();
              setMaking(null);
              setEditing({ alert, key: Date.now() });
            }}
          />
        )}
      </div>
    </div>
  );
}

function FiredList({ notices }: { notices: AlertNotice[] | undefined }) {
  if (!notices) return <p className="dim p-2">Loading…</p>;
  if (notices.length === 0) return <p className="dim p-2">No Price Alert has fired yet.</p>;
  return (
    <ul>
      {notices.map((n) => (
        <li key={n.id} className="px-2 py-1 border-b border-[var(--border)]">
          <div className="flex items-baseline gap-2">
            <span className={n.seen ? "" : "amber"}>{n.message}</span>
            <span className="ml-auto dim tabular-nums whitespace-nowrap">{noticeTime(n.firedAt)}</span>
          </div>
          {describeDeliveries(n) && <div className="dim">{describeDeliveries(n)}</div>}
        </li>
      ))}
    </ul>
  );
}
