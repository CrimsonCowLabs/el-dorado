"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, apiGet, apiPost, fmt } from "../../lib/api";
import type { BrokerSummary, Portfolio } from "../../lib/linkedPortfolio";
import {
  buildOrder,
  canPlace,
  EMPTY_TICKET,
  environmentLabel,
  needsLimitPrice,
  needsStopPrice,
  offeredChoices,
  orderablePortfolios,
  ORDER_TYPE_LABELS,
  TIME_IN_FORCE_LABELS,
  tradingSwitchOff,
  type BrokerLimits,
  type OrderPreviewResponse,
  type OrderTicketForm,
  type PreviewedOrder,
  type TicketOrder,
} from "../../lib/orderTicket";
import { SETTINGS_QUERY_KEY, type SettingsResponse } from "../../lib/settingsForm";

type PlacedOrder = { environment: string; order: { id: string; clientOrderId: string; status: string; rejectReason?: string | null } };

/**
 * The order ticket (ADR-0011, #199): a single-leg equity or option order against one Linked
 * Portfolio, through whichever Broker owns it. The portfolio's Order Environment is always on
 * show. PLACE is enabled only for the exact order last previewed, while that Order Preview is
 * fresh; the server checks all of this again (the Trading Switch, the Broker being available,
 * its limits, the preview) and gives the order its Client Order ID, so this widget is only one
 * caller of the core's order path.
 */
export default function OrderTicketWidget() {
  const qc = useQueryClient();
  const [portfolioId, setPortfolioId] = useState<number | null>(null);
  const [form, setForm] = useState<OrderTicketForm>(EMPTY_TICKET);
  const [previewed, setPreviewed] = useState<PreviewedOrder | null>(null);
  const [placed, setPlaced] = useState<PlacedOrder | null>(null);
  const [now, setNow] = useState(() => new Date());

  const { data: portfolios = [] } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const { data: brokers = [] } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<Array<BrokerSummary & { limits?: BrokerLimits }>>("/api/brokers"),
  });
  const { data: settings } = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: () => apiGet<SettingsResponse>("/api/settings") });

  const linked = orderablePortfolios(portfolios);
  const target = linked.find((p) => p.id === portfolioId) ?? linked[0];
  const broker = target ? brokers.find((b) => b.id === target.link.brokerId) : undefined;
  const choices = offeredChoices(broker?.limits);
  const built = buildOrder(form);
  const order = "order" in built ? built.order : null;
  const tradingOff = tradingSwitchOff(settings?.settings);
  const placeable = !!target && canPlace(order, previewed, target.id, now);

  // Re-rendered every second while a preview is showing, so PLACE turns off when it goes stale.
  useEffect(() => {
    if (!previewed) return;
    const timer = setInterval(() => setNow(new Date()), 1_000);
    return () => clearInterval(timer);
  }, [previewed]);

  const preview = useMutation({
    mutationFn: ({ id, order }: { id: number; order: TicketOrder }) =>
      apiPost<OrderPreviewResponse>(`/api/portfolios/${id}/orders/preview`, { order }).then((response) => ({ id, order, response })),
    onSuccess: ({ id, order, response }) => {
      setPreviewed({ order, portfolioId: id, response });
      setPlaced(null);
      setNow(new Date());
    },
  });
  const place = useMutation({
    mutationFn: ({ id, order, clientOrderId }: { id: number; order: TicketOrder; clientOrderId: string }) =>
      apiPost<PlacedOrder>(`/api/portfolios/${id}/orders`, { clientOrderId, order }),
    onSuccess: (result, { id }) => {
      setPlaced(result);
      setPreviewed(null);
      for (const key of ["positions", "balances", "transactions"]) void qc.invalidateQueries({ queryKey: [key, id] });
    },
    // A failed send may have reached the Broker: it can be sent again, with the same Client Order ID.
    // Only a failed send (502) may have reached it; a refusal never left the server.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 502) setPreviewed((p) => (p ? { ...p, sent: true } : p));
    },
  });

  const edit = (patch: Partial<OrderTicketForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    place.reset();
  };

  if (linked.length === 0 || !target) {
    return (
      <div className="p-2 dim" data-testid="order-ticket">
        Orders go to a Linked Portfolio. Link a Broker account in the Portfolio widget (LINK ACCOUNT) first.
      </div>
    );
  }

  const production = target.link.environment === "production";

  return (
    <form
      className="flex flex-col gap-1 p-1 text-xs"
      data-testid="order-ticket"
      onSubmit={(e) => {
        e.preventDefault();
        if (order) preview.mutate({ id: target.id, order });
      }}
    >
      <div className="flex gap-1 items-center flex-wrap">
        <span className="dim">Portfolio</span>
        <select
          value={target.id}
          onChange={(e) => {
            setPortfolioId(Number(e.target.value));
            setPreviewed(null);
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
          The Trading Switch is off, so every order is blocked. Switch it on in Settings › Advanced.
        </div>
      )}
      {!target.link.brokerAvailable && (
        <div className="down">BROKER UNAVAILABLE: its Plugin is switched off in Settings › Plugins, so this Linked Portfolio takes no orders.</div>
      )}

      <div className="flex gap-1 items-center flex-wrap">
        <select value={form.instrumentType} onChange={(e) => edit({ instrumentType: e.target.value as OrderTicketForm["instrumentType"] })}>
          {choices.instrumentTypes.map((t) => (
            <option key={t} value={t}>{t === "EQUITY" ? "Equity" : "Option"}</option>
          ))}
        </select>
        <input placeholder="Symbol" value={form.symbol} onChange={(e) => edit({ symbol: e.target.value })} className="w-20 px-1" />
        <select value={form.side} onChange={(e) => edit({ side: e.target.value as OrderTicketForm["side"] })}>
          <option value="BUY">Buy</option>
          <option value="SELL">Sell</option>
        </select>
        <input placeholder={form.instrumentType === "OPTION" ? "Contracts" : "Shares"} value={form.quantity} onChange={(e) => edit({ quantity: e.target.value })} className="w-20 px-1" />
      </div>

      {form.instrumentType === "OPTION" && (
        <div className="flex gap-1 items-center flex-wrap">
          <select value={form.optionType} onChange={(e) => edit({ optionType: e.target.value as OrderTicketForm["optionType"] })}>
            <option value="CALL">Call</option>
            <option value="PUT">Put</option>
          </select>
          <input placeholder="Strike" value={form.strike} onChange={(e) => edit({ strike: e.target.value })} className="w-20 px-1" />
          <input type="date" value={form.expiration} onChange={(e) => edit({ expiration: e.target.value })} className="px-1" />
        </div>
      )}

      <div className="flex gap-1 items-center flex-wrap">
        <select value={form.type} onChange={(e) => edit({ type: e.target.value as OrderTicketForm["type"] })}>
          {choices.orderTypes.map((t) => (
            <option key={t} value={t}>{ORDER_TYPE_LABELS[t]}</option>
          ))}
        </select>
        {needsStopPrice(form.type) && (
          <input placeholder="Stop price" value={form.stopPrice} onChange={(e) => edit({ stopPrice: e.target.value })} className="w-24 px-1" />
        )}
        {needsLimitPrice(form.type) && (
          <input placeholder="Limit price" value={form.limitPrice} onChange={(e) => edit({ limitPrice: e.target.value })} className="w-24 px-1" />
        )}
        <select value={form.timeInForce} onChange={(e) => edit({ timeInForce: e.target.value as OrderTicketForm["timeInForce"] })}>
          {choices.timeInForce.map((t) => (
            <option key={t} value={t}>{TIME_IN_FORCE_LABELS[t]}</option>
          ))}
        </select>
      </div>

      <div className="flex gap-1 items-center">
        <button className="term-btn" type="submit" disabled={!order || tradingOff || preview.isPending}>
          PREVIEW
        </button>
        <button
          className="term-btn"
          type="button"
          data-testid="place-order"
          disabled={!placeable || tradingOff || place.isPending}
          onClick={() => {
            if (order && previewed && placeable) place.mutate({ id: target.id, order, clientOrderId: previewed.response.clientOrderId });
          }}
        >
          PLACE{production ? " (REAL MONEY)" : ""}
        </button>
        {"error" in built && form.symbol !== "" && <span className="dim">{built.error}</span>}
      </div>

      {previewed && previewed.portfolioId === target.id && (
        <div className="border-t border-[var(--border)] pt-1" data-testid="order-preview">
          <div>
            Buying power effect: {fmt(previewed.response.preview.buyingPowerEffect)} · Fees: {fmt(previewed.response.preview.fees)}
          </div>
          {previewed.response.preview.warnings.map((w) => (
            <div key={w} className="down">⚠ {w}</div>
          ))}
          {!placeable && <div className="dim">The order changed or its preview went stale: preview it again to place it.</div>}
        </div>
      )}
      {preview.error && <div className="down">{(preview.error as Error).message}</div>}
      {place.error && <div className="down">{(place.error as Error).message}</div>}
      {placed && (
        <div className={placed.order.status === "rejected" ? "down" : "up"} data-testid="order-placed">
          Order {placed.order.id} {placed.order.status}
          {placed.order.rejectReason ? `: ${placed.order.rejectReason}` : ""} ({placed.environment})
        </div>
      )}
    </form>
  );
}
