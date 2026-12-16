"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiGet, apiPost, fmt } from "../../lib/api";
import type { BrokerSummary } from "../../lib/linkedPortfolio";
import { describeOpenOrder } from "../../lib/openOrders";
import {
  acknowledgementOf,
  buildMultiLegOrder,
  buildOrder,
  canPlace,
  environmentLabel,
  maxLegsOf,
  offeredChoices,
  refusedWarnings,
  tradingSwitchOff,
  withRefusedWarnings,
  type BrokerLimits,
  type MultiLegForm,
  type OrderPreviewResponse,
  type OrderTicketForm,
  type PreviewedOrder,
  type TicketOrder,
} from "../../lib/orderTicket";
import {
  editFormFor,
  PENDING_ORDERS_QUERY_KEY,
  PENDING_ORDERS_REFRESH_MS,
  pendingOrderOrigin,
  type ConfirmedPendingOrder,
  type PendingOrder,
  type PendingOrderOrder,
} from "../../lib/pendingOrders";
import { SETTINGS_QUERY_KEY, type SettingsResponse } from "../../lib/settingsForm";
import { MultiLegFields, PreviewWarnings, previewOutdated, SingleLegFields } from "./OrderTicketWidget";
import TradingSwitchLink from "./TradingSwitchLink";

type AnyOrder = PendingOrderOrder | TicketOrder;

/**
 * One Pending Order up for review (ADR-0011, eodgooch/OpenTerminal#202): edited in the order ticket's fields, then
 * previewed, then confirmed or rejected. CONFIRM is enabled only for the exact order last
 * previewed while that Order Preview is fresh, and, when it has warnings, once the person has
 * ticked that they read them (#26); the server previews it again and places it through the core
 * order path with this Pending Order as the cause, only if the warnings are still the ones read.
 */
function PendingOrderCard({ po, limits, tradingOff }: { po: PendingOrder; limits: BrokerLimits | undefined; tradingOff: boolean }) {
  const qc = useQueryClient();
  const initial = editFormFor(po.order);
  const [single, setSingle] = useState<OrderTicketForm | null>(initial?.mode === "single" ? initial.form : null);
  const [multi, setMulti] = useState<MultiLegForm | null>(initial?.mode === "multi" ? initial.form : null);
  // Until the user edits a field, the order is the one held, exactly as proposed.
  const [dirty, setDirty] = useState(false);
  const [previewed, setPreviewed] = useState<PreviewedOrder<AnyOrder> | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedPendingOrder | null>(null);
  const [now, setNow] = useState(() => new Date());

  const choices = offeredChoices(limits);
  const built = !dirty ? null : single ? buildOrder(single) : multi ? buildMultiLegOrder(multi, maxLegsOf(limits)) : null;
  const order: AnyOrder | null = !dirty ? po.order : built && "order" in built ? built.order : null;
  const editBody = dirty ? { order } : {};
  // A send the Broker didn't confirm is resent unchanged, under its Client Order ID, with no new preview.
  const resend = po.clientOrderId !== null;
  const confirmable = resend || canPlace(order, previewed, po.portfolioId, now);
  const production = po.environment === "production";
  const refresh = () => void qc.invalidateQueries({ queryKey: PENDING_ORDERS_QUERY_KEY });

  useEffect(() => {
    if (!previewed) return;
    const timer = setInterval(() => setNow(new Date()), 1_000);
    return () => clearInterval(timer);
  }, [previewed]);

  const preview = useMutation({
    mutationFn: (o: AnyOrder) =>
      apiPost<OrderPreviewResponse>(`/api/pending-orders/${po.id}/preview`, editBody).then((response) => ({ order: o, response })),
    onSuccess: ({ order: o, response }) => {
      setPreviewed({ order: o, portfolioId: po.portfolioId, response });
      setNow(new Date());
      refresh();
    },
  });
  const confirm = useMutation({
    mutationFn: () => apiPost<ConfirmedPendingOrder>(`/api/pending-orders/${po.id}/confirm`, { ...editBody, ...acknowledgementOf(previewed) }),
    onSuccess: (result) => {
      setConfirmed(result);
      for (const key of ["positions", "balances", "transactions", "open-orders"]) void qc.invalidateQueries({ queryKey: [key, po.portfolioId] });
      refresh();
    },
    // Confirming previews the order again: if its warnings changed since they were read (#26),
    // the refusal names the new ones, to be read and ticked before confirming again.
    onError: (err) => {
      const warnings = refusedWarnings(err);
      if (warnings) setPreviewed((p) => (p ? withRefusedWarnings(p, warnings) : p));
      refresh();
    },
  });
  const reject = useMutation({ mutationFn: () => apiPost<unknown>(`/api/pending-orders/${po.id}/reject`, {}), onSuccess: refresh });
  const busy = preview.isPending || confirm.isPending || reject.isPending;

  const touched = () => {
    setDirty(true);
    confirm.reset();
  };

  return (
    <div className="border-b border-[var(--border)] p-2 flex flex-col gap-1 text-xs" data-testid="pending-order">
      <div className="flex gap-2 items-center flex-wrap">
        <span className="font-bold">{po.portfolioName}</span>
        {po.environment ? (
          <span className={production ? "down font-bold" : "up font-bold"} data-testid="pending-order-environment">
            {environmentLabel(po.environment)}
          </span>
        ) : (
          <span className="down">No longer a Linked Portfolio</span>
        )}
        <span className="dim">{new Date(po.createdAt.replace(" ", "T") + "Z").toLocaleString()}</span>
      </div>
      <div className="dim">{pendingOrderOrigin(po)}</div>
      <div className="amber">{describeOpenOrder(po.order)}</div>
      {!po.brokerAvailable && <div className="down">BROKER UNAVAILABLE: its Plugin is switched off, so this Linked Portfolio takes no orders. You can still reject it.</div>}

      {resend ? (
        <div className="down">
          It was sent and the Broker didn&apos;t confirm it, so it may have been placed: CONFIRM resends it unchanged, under the same Client Order ID, which
          can&apos;t make a second order. Check Open Orders before rejecting it.
        </div>
      ) : single ? (
        <SingleLegFields
          form={single}
          choices={choices}
          onChange={(patch) => {
            setSingle({ ...single, ...patch });
            touched();
          }}
        />
      ) : multi ? (
        <MultiLegFields
          form={multi}
          maxLegs={maxLegsOf(limits)}
          timeInForce={choices.timeInForce}
          onChange={(next) => {
            setMulti(next);
            touched();
          }}
        />
      ) : (
        <div className="dim">The order ticket can&apos;t show this order; preview and confirm it as proposed, or reject it.</div>
      )}

      <div className="flex gap-1 items-center flex-wrap">
        <button className="term-btn" type="button" disabled={!order || tradingOff || busy || resend} onClick={() => order && preview.mutate(order)}>
          PREVIEW
        </button>
        <button
          className="term-btn"
          type="button"
          data-testid="confirm-pending-order"
          disabled={!confirmable || tradingOff || busy}
          onClick={() => confirmable && confirm.mutate()}
        >
          CONFIRM{production ? " (REAL MONEY)" : ""}
        </button>
        <button className="term-btn hover:text-[var(--down)]" type="button" data-testid="reject-pending-order" disabled={busy} onClick={() => reject.mutate()}>
          REJECT
        </button>
        {built && "error" in built && <span className="dim">{built.error}</span>}
      </div>

      {previewed && !resend && (
        <div className="border-t border-[var(--border)] pt-1" data-testid="pending-order-preview">
          <div>
            Buying power effect: {fmt(previewed.response.preview.buyingPowerEffect)} · Fees: {fmt(previewed.response.preview.fees)}
          </div>
          <PreviewWarnings
            previewed={previewed}
            onAcknowledge={(acknowledged) => {
              setPreviewed((p) => (p ? { ...p, acknowledged } : p));
              confirm.reset();
            }}
          />
          {previewOutdated(order, previewed, po.portfolioId, now) && (
            <div className="dim">The order changed or its preview went stale: preview it again to confirm it.</div>
          )}
          {confirmable && <div className="dim">Confirming previews it once more, then places it.</div>}
        </div>
      )}
      {preview.error && <div className="down">{(preview.error as Error).message}</div>}
      {confirm.error && <div className="down">{(confirm.error as Error).message}</div>}
      {reject.error && <div className="down">{(reject.error as Error).message}</div>}
      {confirmed && (
        <div className={confirmed.order.status === "rejected" ? "down" : "up"}>
          Order {confirmed.order.id} {confirmed.order.status}
          {confirmed.order.rejectReason ? `: ${confirmed.order.rejectReason}` : ""} ({confirmed.environment})
        </div>
      )}
    </div>
  );
}

/**
 * The Pending Orders widget (ADR-0011, eodgooch/OpenTerminal#202): orders the AI assistant proposed for a Linked
 * Portfolio, each held until the user confirms or rejects it. Separate from Pending Actions,
 * which are AI-proposed ledger writes: a Pending Order goes to a Broker, and never writes the
 * ledger itself.
 */
export default function PendingOrdersWidget() {
  const { data: pendingOrders = [], isLoading } = useQuery({
    queryKey: PENDING_ORDERS_QUERY_KEY,
    queryFn: () => apiGet<PendingOrder[]>("/api/pending-orders"),
    refetchInterval: PENDING_ORDERS_REFRESH_MS,
  });
  const { data: brokers = [] } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<Array<BrokerSummary & { limits?: BrokerLimits }>>("/api/brokers"),
  });
  const { data: settings } = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: () => apiGet<SettingsResponse>("/api/settings") });
  const tradingOff = tradingSwitchOff(settings?.settings);

  if (isLoading) return <div className="dim p-2">Loading…</div>;
  if (pendingOrders.length === 0) {
    return <div className="dim p-2">No Pending Orders. Orders the AI assistant proposes for a Linked Portfolio show up here for you to confirm or reject.</div>;
  }
  return (
    <div data-testid="pending-orders">
      {tradingOff && (
        <div className="down p-2" data-testid="trading-switch-off">
          The Trading Switch is off, so every order is blocked. Switch it on in <TradingSwitchLink />.
        </div>
      )}
      {pendingOrders.map((po) => (
        <PendingOrderCard key={po.id} po={po} limits={brokers.find((b) => b.id === po.brokerId)?.limits} tradingOff={tradingOff} />
      ))}
    </div>
  );
}
