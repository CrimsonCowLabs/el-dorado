"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { apiGet } from "../../lib/api";
import type { BrokerLine } from "../../lib/chartBrokerLines";
import { chartOrderChoices, chartOrderLabel, type ChartOrderChoice } from "../../lib/chartOrders";
import type { BrokerSummary, Portfolio, PortfolioLink } from "../../lib/linkedPortfolio";
import { replaceBlocked, replaceBlockedBySessions, type OpenOrder, type ReplaceForm } from "../../lib/openOrders";
import {
  environmentLabel,
  NO_LINKED_PORTFOLIO_NOTICE,
  offeredChoices,
  orderablePortfolios,
  tradingSwitchOff,
  viewOnlyNotice,
  type BrokerLimits,
  type OrderTicketForm,
} from "../../lib/orderTicket";
import { SETTINGS_QUERY_KEY, type SettingsResponse } from "../../lib/settingsForm";
import OrderAnswer from "./OrderAnswer";
import { ReplaceOrderForm, type OrderResult } from "./OpenOrdersWidget";
import { OrderTicket } from "./OrderTicketWidget";

/**
 * The order items of the menu a right-click on a price opens (#215): a buy and a sell at that
 * price, a limit or a stop by where it is from the last price (chartOrderChoices). Picking one only
 * opens the order ticket filled in with it (`onPick`); nothing is previewed or sent from here. With
 * no Linked Portfolio that takes orders, one item, switched off, says why. Read through the order
 * ticket's own queries, so they share its cache.
 */
export function ChartOrderItems({
  symbol,
  price,
  lastPrice,
  onPick,
}: {
  symbol: string;
  price: number;
  lastPrice: number | null;
  onPick: (choice: ChartOrderChoice) => void;
}) {
  const { data: portfolios } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const { data: brokers } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<Array<BrokerSummary & { limits?: BrokerLimits }>>("/api/brokers"),
  });
  const choices = chartOrderChoices(price, lastPrice);
  if (choices.length === 0) return null;
  const notice = (text: string, title?: string) => (
    <button type="button" role="menuitem" className="chart-menu-item" disabled title={title ?? text}>
      {text}
    </button>
  );
  if (!Array.isArray(portfolios) || !Array.isArray(brokers)) return notice("Orders: loading your accounts…");
  if (orderablePortfolios(portfolios, brokers).length === 0) {
    const viewOnly = viewOnlyNotice(portfolios, brokers);
    return viewOnly
      ? notice("Orders: view only", viewOnly)
      : notice("Orders: link an account", NO_LINKED_PORTFOLIO_NOTICE);
  }
  return (
    <>
      {choices.map((c) => (
        <button key={`${c.side}-${c.type}`} type="button" role="menuitem" className={`chart-menu-item ${c.side === "BUY" ? "up" : "down"}`} onClick={() => onPick(c)}>
          {chartOrderLabel(c, symbol)}…
        </button>
      ))}
    </>
  );
}

/**
 * A panel over the chart at (x, y), kept inside it, for the order ticket (#215) and the replace
 * view of a dragged order line (#216). Its ✕ or Escape closes it; a click elsewhere doesn't, so the
 * chart can be read while it's open. `focus`: the field to put the cursor in as it opens.
 */
function ChartPanel({
  x,
  y,
  heading,
  label,
  closeLabel,
  focus,
  onClose,
  children,
}: {
  x: number;
  y: number;
  heading: ReactNode;
  label: string;
  closeLabel: string;
  focus?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [at, setAt] = useState({ left: x, top: y });

  // Kept inside the chart: moved left and up as far as it would stick out.
  useLayoutEffect(() => {
    const el = rootRef.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    const left = Math.max(0, Math.min(x, parent.clientWidth - el.offsetWidth));
    const top = Math.max(0, Math.min(y, parent.clientHeight - el.offsetHeight));
    setAt({ left, top });
  }, [x, y]);

  useEffect(() => {
    if (focus) rootRef.current?.querySelector<HTMLInputElement>(focus)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    // Capture, so this runs before the Workspace's own Escape (restore) listener.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // Once, as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={rootRef}
      className="chart-menu chart-order-ticket"
      role="dialog"
      aria-label={label}
      style={at}
      // The panel's own right-clicks, keys and pointer aren't the chart's.
      onContextMenu={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="chart-order-ticket-head">
        <span>{heading}</span>
        <button type="button" className="chart-order-ticket-close" aria-label={closeLabel} title="Close (Escape)" onClick={onClose}>
          ✕
        </button>
      </div>
      {children}
    </div>
  );
}

/**
 * The order ticket a chart opens (#215), over the chart where it was right-clicked, filled in with
 * the order picked: the very order ticket of the Order Ticket widget, so the order goes through its
 * Order Preview, with its warnings to acknowledge, and is placed only with its PLACE, through the
 * same routes, which check the Trading Switch, the Linked Portfolio and its Order Environment and
 * record each step in the Audit Log. With several Linked Portfolios the User picks the one it goes
 * to. Its ✕ or Escape closes it; a click elsewhere doesn't, so the chart can be read while it's open.
 */
export function ChartOrderTicket({ x, y, form, onClose }: { x: number; y: number; form: OrderTicketForm; onClose: () => void }) {
  return (
    <ChartPanel
      x={x}
      y={y}
      heading="Order ticket"
      label={`Order ticket for ${form.symbol}`}
      closeLabel="Close the order ticket"
      // The quantity, which the User must enter.
      focus='input[placeholder="Shares"]'
      onClose={onClose}
    >
      <OrderTicket initial={form} askPortfolio />
    </ChartPanel>
  );
}

/** What the chart reads to say whether an order line may be dragged, through the order widgets' own queries, read only while `enabled` (the lines on show with a Linked Portfolio). */
export function useLineReplaceGuard(ordersOf: (portfolioId: number) => readonly OpenOrder[] | undefined, enabled: boolean) {
  const { data: portfolios } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios"), enabled });
  const { data: brokers } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<Array<BrokerSummary & { limits?: BrokerLimits }>>("/api/brokers"),
    enabled,
  });
  const { data: settings } = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: () => apiGet<SettingsResponse>("/api/settings"), enabled });
  const ready = Array.isArray(portfolios) && Array.isArray(brokers) && !!settings;
  const target = (portfolioId: number) => (ready ? orderablePortfolios(portfolios, brokers).find((p) => p.id === portfolioId) : undefined);
  const limitsOf = (brokerId: string) => (Array.isArray(brokers) ? brokers.find((b) => b.id === brokerId)?.limits : undefined);
  /**
   * Why `line`'s order can't be dragged to a new price, or null when it can: the very reasons the
   * Open Orders widget doesn't offer its REPLACE, as the core would refuse the replacement.
   */
  const refuse = (line: BrokerLine): string | null => {
    if (line.kind !== "order" || line.orderId === null) return "A position line can't be moved.";
    if (!ready) return "Loading your accounts…";
    const portfolio = target(line.portfolioId);
    if (!portfolio) return "This order's Portfolio is view only: its Broker takes no orders through El Dorado.";
    if (tradingSwitchOff(settings?.settings)) return "The Trading Switch is off, so orders can't be replaced. Switch it on in Settings › Trading Switch.";
    if (!portfolio.link.brokerAvailable) return "BROKER UNAVAILABLE: its Plugin is switched off on the Plugins page, so this order can't be changed.";
    const order = ordersOf(line.portfolioId)?.find((o) => o.id === line.orderId);
    if (!order) return lineGoneNotice(line);
    const limits = limitsOf(portfolio.link.brokerId);
    return replaceBlocked(order, limits) ?? replaceBlockedBySessions(order, offeredChoices(limits).sessions);
  };
  return { target, limitsOf, blocked: (p: { link: { brokerAvailable: boolean } }) => tradingSwitchOff(settings?.settings) || !p.link.brokerAvailable, refuse };
}

/** What the chart says when a dragged line's order stopped working under it. */
export const lineGoneNotice = (line: Pick<BrokerLine, "title">) =>
  `${line.title.split(" · ")[0]} is no longer working: it filled or was cancelled, so the drag was given up and nothing was sent.`;

/**
 * The replace view a dragged order line opens (#216), over the chart where it was let go: the
 * Open Orders widget's own (ReplaceOrderForm), filled in with the order at its new price and
 * previewed at once, so the replacement goes through the Order Preview, with its warnings to
 * acknowledge, and is sent only with its SEND REPLACEMENT, through the same route
 * (`/api/portfolios/:id/orders/:orderId/replace`) and the core order path. Its ✕, CLOSE or Escape
 * closes it, sending nothing, and the line goes back. `gone`: the order filled or was cancelled
 * meanwhile, so it can't be sent.
 */
export function ChartOrderReplace({
  x,
  y,
  target,
  order,
  limits,
  blocked,
  gone,
  form,
  onClose,
  onReplaced,
}: {
  x: number;
  y: number;
  target: Portfolio & { link: PortfolioLink };
  order: OpenOrder;
  limits: BrokerLimits | undefined;
  blocked: boolean;
  gone: boolean;
  form: ReplaceForm;
  onClose: () => void;
  onReplaced: (result: OrderResult) => void;
}) {
  const production = target.link.environment === "production";
  return (
    <ChartPanel
      x={x}
      y={y}
      heading={
        <>
          Move order · {target.name} ·{" "}
          <span className={production ? "down" : "up"} data-testid="order-environment">
            {environmentLabel(target.link.environment)}
          </span>
        </>
      }
      label={`Replace order ${order.id}`}
      closeLabel="Close, keeping the order as it is"
      onClose={onClose}
    >
      <div className="p-1">
        <ReplaceOrderForm
          target={target}
          order={order}
          limits={limits}
          blocked={blocked}
          gone={gone}
          goneNotice="This order is no longer working: it filled or was cancelled, so it can't be replaced."
          initial={form}
          previewAtOnce
          onClose={onClose}
          onReplaced={onReplaced}
        />
      </div>
    </ChartPanel>
  );
}

/** A replacement sent from a dragged line, as the Open Orders widget answers it. */
export function ChartReplaceAnswer({ x, y, result, onClose }: { x: number; y: number; result: OrderResult; onClose: () => void }) {
  return (
    <ChartPanel x={x} y={y} heading="Order moved" label="Order replaced" closeLabel="Close" onClose={onClose}>
      <div className="p-1">
        <OrderAnswer verb="Replaced by" order={result.order} environment={result.environment} testId="order-answer" />
      </div>
    </ChartPanel>
  );
}
