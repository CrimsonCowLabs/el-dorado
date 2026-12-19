"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, apiGet, apiPost, fmt } from "../../lib/api";
import type { BrokerSummary, Portfolio } from "../../lib/linkedPortfolio";
import {
  buildReplacement,
  declaredTimeInForce,
  cancelConfirmation,
  describeOpenOrder,
  OPEN_ORDERS_REFRESH_MS,
  placedByLabel,
  replaceBlocked,
  replaceBlockedBySessions,
  replaceFormFor,
  type OpenOrder,
  type OpenOrdersResponse,
  type ReplaceForm,
  type ReplacementOrder,
} from "../../lib/openOrders";
import {
  acknowledgementOf,
  beyondCore,
  canPlace,
  environmentLabel,
  needsLimitPrice,
  needsStopPrice,
  offeredChoices,
  orderablePortfolios,
  refusedWarnings,
  sessionsLabel,
  sessionsWarning,
  TIME_IN_FORCE_LABELS,
  tradingSwitchOff,
  viewOnlyNotice,
  withRefusedWarnings,
  type BrokerLimits,
  type OrderPreviewResponse,
  type PreviewedOrder,
  type TimeInForce,
} from "../../lib/orderTicket";
import type { AnsweredOrder } from "../../lib/orderStatus";
import { SETTINGS_QUERY_KEY, type SettingsResponse } from "../../lib/settingsForm";
import OrderAnswer, { ApprovalHint, PreviewNotes } from "./OrderAnswer";
import { PreviewWarnings, previewOutdated } from "./OrderTicketWidget";
import TradingSwitchLink from "./TradingSwitchLink";

type OrderResult = { environment: string; order: AnsweredOrder };

/**
 * The replace form's fields: the quantity of a single-Leg order, the prices its type needs, and a
 * time-in-force from those the Broker declared. An order working beyond `core` keeps its Market
 * Sessions (ADR-0013, eodgooch/OpenTerminal#220), shown with their warning.
 */
export function ReplaceFields({
  order,
  form,
  timeInForce,
  onChange: edit,
}: {
  order: OpenOrder;
  form: ReplaceForm;
  timeInForce: readonly TimeInForce[];
  onChange: (patch: Partial<ReplaceForm>) => void;
}) {
  const warning = sessionsWarning(order.sessions);
  return (
    <>
      <div className="flex gap-1 items-center flex-wrap">
        {order.legs.length === 1 && (
          <input placeholder="Quantity" value={form.quantity} onChange={(e) => edit({ quantity: e.target.value })} className="w-20 px-1" />
        )}
        {needsStopPrice(order.type) && (
          <input placeholder="Stop price" value={form.stopPrice} onChange={(e) => edit({ stopPrice: e.target.value })} className="w-24 px-1" />
        )}
        {needsLimitPrice(order.type) && (
          <input placeholder="Limit price" value={form.limitPrice} onChange={(e) => edit({ limitPrice: e.target.value })} className="w-24 px-1" />
        )}
        <select value={form.timeInForce} onChange={(e) => edit({ timeInForce: e.target.value as TimeInForce })}>
          {timeInForce.map((t) => (
            <option key={t} value={t}>{TIME_IN_FORCE_LABELS[t]}</option>
          ))}
        </select>
      </div>
      {!timeInForce.includes(order.timeInForce) && timeInForce.length > 0 && (
        <div className="amber" data-testid="replace-time-in-force-changed">
          This Broker doesn&apos;t take {TIME_IN_FORCE_LABELS[order.timeInForce]} orders, so the replacement is {TIME_IN_FORCE_LABELS[form.timeInForce]}.
        </div>
      )}
      {beyondCore(order.sessions) && (
        <div className="dim" data-testid="replace-sessions">
          Sessions: {sessionsLabel(order.sessions)} (kept)
        </div>
      )}
      {warning && <div className="amber">⚠ {warning}</div>}
    </>
  );
}

/**
 * Open orders (ADR-0011, eodgooch/OpenTerminal#200): one Linked Portfolio's working orders as its Broker reports
 * them, including ones placed outside El Dorado, refetched every few seconds. REPLACE shows
 * an Order Preview of the changed order before sending it; CANCEL asks first. Both go through
 * the core's order path with the user as the cause, which checks the Trading Switch and the
 * Broker again and writes their Audit Log Entries; this widget only disables them up front.
 */
export default function OpenOrdersWidget() {
  const qc = useQueryClient();
  const [portfolioId, setPortfolioId] = useState<number | null>(null);
  const [replacing, setReplacing] = useState<{ order: OpenOrder; form: ReplaceForm } | null>(null);
  const [previewed, setPreviewed] = useState<PreviewedOrder<ReplacementOrder> | null>(null);
  const [answer, setAnswer] = useState<{ verb: string; result: OrderResult } | null>(null);
  const [now, setNow] = useState(() => new Date());

  const { data: portfolios = [] } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const { data: settings } = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: () => apiGet<SettingsResponse>("/api/settings") });
  const { data: brokers = [] } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<Array<BrokerSummary & { limits?: BrokerLimits }>>("/api/brokers"),
  });
  const linked = orderablePortfolios(portfolios, brokers);
  const target = linked.find((p) => p.id === portfolioId) ?? linked[0];
  // A replacement's time-in-force is one the Broker declared, and REPLACE is offered only for an
  // order in sessions it declared; the core refuses any other.
  const limits = brokers.find((b) => b.id === target?.link.brokerId)?.limits;
  const { timeInForce, sessions: declaredSessions } = offeredChoices(limits);
  const { data: open, error: listError } = useQuery({
    queryKey: ["open-orders", target?.id],
    queryFn: () => apiGet<OpenOrdersResponse>(`/api/portfolios/${target!.id}/orders`),
    enabled: !!target?.link.brokerAvailable,
    refetchInterval: OPEN_ORDERS_REFRESH_MS,
  });
  const tradingOff = tradingSwitchOff(settings?.settings);
  const blocked = tradingOff || !target?.link.brokerAvailable;

  // The Broker's limits may arrive after REPLACE was clicked: the form keeps to what it declared.
  const replaceForm = replacing ? { ...replacing.form, timeInForce: declaredTimeInForce(replacing.form.timeInForce, timeInForce) } : null;
  const built = replacing && replaceForm ? buildReplacement(replacing.order, replaceForm) : null;
  const replacement = built && "order" in built ? built.order : null;
  const sendable = !!target && canPlace(replacement, previewed, target.id, now);

  // Re-rendered every second while a preview is showing, so SEND turns off when it goes stale.
  useEffect(() => {
    if (!previewed) return;
    const timer = setInterval(() => setNow(new Date()), 1_000);
    return () => clearInterval(timer);
  }, [previewed]);

  const refresh = (id: number) => {
    for (const key of ["open-orders", "positions", "balances", "transactions"]) void qc.invalidateQueries({ queryKey: [key, id] });
  };
  const orderPath = (id: number, orderId: string) => `/api/portfolios/${id}/orders/${encodeURIComponent(orderId)}`;

  const preview = useMutation({
    mutationFn: ({ id, orderId, order }: { id: number; orderId: string; order: ReplacementOrder }) =>
      apiPost<OrderPreviewResponse>(`${orderPath(id, orderId)}/replace/preview`, { order }).then((response) => ({ id, order, response })),
    onSuccess: ({ id, order, response }) => {
      setPreviewed({ order, portfolioId: id, response });
      setNow(new Date());
    },
  });
  const replace = useMutation({
    mutationFn: ({
      id,
      orderId,
      order,
      clientOrderId,
      acknowledgedWarnings,
    }: {
      id: number;
      orderId: string;
      order: ReplacementOrder;
      clientOrderId: string;
      acknowledgedWarnings?: string[];
    }) => apiPost<OrderResult>(`${orderPath(id, orderId)}/replace`, { clientOrderId, order, acknowledgedWarnings }),
    onSuccess: (result, { id }) => {
      setAnswer({ verb: "Replaced by", result });
      setReplacing(null);
      setPreviewed(null);
      refresh(id);
    },
    // Only a failed send (502) may have reached the Broker; it can be sent again under the same Client Order ID.
    // A refusal for warnings not acknowledged (#26) shows the server's warnings, to be read and ticked again.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 502) setPreviewed((p) => (p ? { ...p, sent: true } : p));
      const warnings = refusedWarnings(err);
      if (warnings) setPreviewed((p) => (p ? withRefusedWarnings(p, warnings) : p));
    },
  });
  const cancel = useMutation({
    mutationFn: ({ id, orderId }: { id: number; orderId: string }) => apiPost<OrderResult>(`${orderPath(id, orderId)}/cancel`, {}),
    onSuccess: (result, { id }) => {
      setAnswer({ verb: "Order", result });
      refresh(id);
    },
  });

  const startReplace = (order: OpenOrder | null) => {
    setReplacing(order ? { order, form: replaceFormFor(order, timeInForce) } : null);
    setPreviewed(null);
    preview.reset();
    replace.reset();
  };
  const edit = (patch: Partial<ReplaceForm>) => {
    setReplacing((r) => (r ? { ...r, form: { ...r.form, ...patch } } : r));
    replace.reset();
  };

  if (linked.length === 0 || !target) {
    return (
      <div className="p-2 dim" data-testid="open-orders">
        {viewOnlyNotice(portfolios, brokers) ?? "Open orders belong to a Linked Portfolio. Link a Broker account in the Portfolio widget (LINK ACCOUNT) first."}
      </div>
    );
  }

  const production = target.link.environment === "production";
  const orders = open?.orders ?? [];
  // The order being replaced filled or was cancelled since the form opened (the list refetches).
  const replacingGone = !!replacing && !!open && !orders.some((o) => o.id === replacing.order.id);

  return (
    <div className="flex flex-col gap-1 p-1 text-xs" data-testid="open-orders">
      <div className="flex gap-1 items-center flex-wrap">
        <span className="dim">Portfolio</span>
        <select
          value={target.id}
          onChange={(e) => {
            setPortfolioId(Number(e.target.value));
            startReplace(null);
            setAnswer(null);
          }}
        >
          {linked.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <span className={production ? "down font-bold" : "up font-bold"} data-testid="order-environment">
          {environmentLabel(target.link.environment)}
        </span>
      </div>

      {tradingOff && (
        <div className="down" data-testid="trading-switch-off">
          The Trading Switch is off, so orders can&apos;t be replaced or cancelled. Switch it on in <TradingSwitchLink />.
        </div>
      )}
      {!target.link.brokerAvailable && (
        <div className="down">BROKER UNAVAILABLE: its Plugin is switched off on the Plugins page, so this Linked Portfolio&apos;s orders can&apos;t be read or changed.</div>
      )}
      {listError && <div className="down">{(listError as Error).message}</div>}

      {target.link.brokerAvailable && open && orders.length === 0 && <div className="dim">No working orders.</div>}
      {orders.length > 0 && (
        <table className="w-full">
          <thead>
            <tr className="dim text-left">
              <th>Order</th>
              <th>Status</th>
              <th>Placed by</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => {
              const notReplaceable = replaceBlocked(o, limits) ?? replaceBlockedBySessions(o, declaredSessions);
              return (
                <tr key={o.id} data-testid="open-order">
                  <td title={`${o.id} · submitted ${o.submittedAt}`}>{describeOpenOrder(o)}</td>
                  <td>{o.status === "awaiting_approval" ? <>Not placed yet. <ApprovalHint order={o} /></> : o.status}</td>
                  <td className={o.placedBy ? "" : "dim"}>{placedByLabel(o.placedBy)}</td>
                  <td className="whitespace-nowrap">
                    <button
                      className="term-btn"
                      type="button"
                      disabled={blocked || !!notReplaceable}
                      title={notReplaceable ?? undefined}
                      data-testid="replace-order"
                      onClick={() => startReplace(o)}
                    >
                      REPLACE
                    </button>{" "}
                    <button
                      className="term-btn"
                      type="button"
                      disabled={blocked || cancel.isPending}
                      data-testid="cancel-order"
                      onClick={() => {
                        if (window.confirm(cancelConfirmation(o, target.link.environment))) cancel.mutate({ id: target.id, orderId: o.id });
                      }}
                    >
                      CANCEL
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {replacing && (
        <form
          className="flex flex-col gap-1 border-t border-[var(--border)] pt-1"
          data-testid="replace-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (replacement) preview.mutate({ id: target.id, orderId: replacing.order.id, order: replacement });
          }}
        >
          <div>
            Replace {replacing.order.id}: <span className="dim">{describeOpenOrder(replacing.order)}</span>
          </div>
          {replacingGone && <div className="down">This order is no longer working, so it can&apos;t be replaced.</div>}
          <ReplaceFields order={replacing.order} form={replaceForm!} timeInForce={timeInForce} onChange={edit} />
          <div className="flex gap-1 items-center">
            <button className="term-btn" type="submit" disabled={!replacement || blocked || replacingGone || preview.isPending}>
              PREVIEW
            </button>
            <button
              className="term-btn"
              type="button"
              data-testid="send-replacement"
              disabled={!sendable || blocked || replacingGone || replace.isPending}
              onClick={() => {
                if (replacement && previewed && sendable && !replacingGone) {
                  replace.mutate({
                    id: target.id,
                    orderId: replacing.order.id,
                    order: replacement,
                    clientOrderId: previewed.response.clientOrderId,
                    ...acknowledgementOf(previewed),
                  });
                }
              }}
            >
              SEND REPLACEMENT{production ? " (REAL MONEY)" : ""}
            </button>
            <button className="term-btn" type="button" onClick={() => startReplace(null)}>
              CLOSE
            </button>
            {built && "error" in built && <span className="dim">{built.error}</span>}
          </div>
          {previewed && previewed.portfolioId === target.id && (
            <div data-testid="replace-preview">
              <div>
                Buying power effect: {fmt(previewed.response.preview.buyingPowerEffect)} · Fees: {fmt(previewed.response.preview.fees)}
              </div>
              <PreviewNotes notes={previewed.response.preview.notes} />
              <PreviewWarnings
                previewed={previewed}
                onAcknowledge={(acknowledged) => {
                  setPreviewed((p) => (p ? { ...p, acknowledged } : p));
                  replace.reset();
                }}
              />
              {previewOutdated(replacement, previewed, target.id, now) && (
                <div className="dim">The replacement changed or its preview went stale: preview it again to send it.</div>
              )}
            </div>
          )}
          {preview.error && <div className="down">{(preview.error as Error).message}</div>}
          {replace.error && <div className="down">{(replace.error as Error).message}</div>}
        </form>
      )}

      {cancel.error && <div className="down">{(cancel.error as Error).message}</div>}
      {answer && <OrderAnswer verb={answer.verb} order={answer.result.order} environment={answer.result.environment} testId="order-answer" />}
    </div>
  );
}
