"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiGet } from "../../lib/api";
import { chartOrderChoices, chartOrderLabel, type ChartOrderChoice } from "../../lib/chartOrders";
import type { BrokerSummary, Portfolio } from "../../lib/linkedPortfolio";
import { orderablePortfolios, viewOnlyNotice, type BrokerLimits, type OrderTicketForm } from "../../lib/orderTicket";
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
      : notice("Orders: link an account", "Orders go to a Linked Portfolio. Link a Broker account in the Portfolio widget (LINK ACCOUNT) first.");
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
 * The order ticket a chart opens (#215), over the chart where it was right-clicked, filled in with
 * the order picked: the very order ticket of the Order Ticket widget, so the order goes through its
 * Order Preview, with its warnings to acknowledge, and is placed only with its PLACE, through the
 * same routes, which check the Trading Switch, the Linked Portfolio and its Order Environment and
 * record each step in the Audit Log. With several Linked Portfolios the User picks the one it goes
 * to. Its ✕ or Escape closes it; a click elsewhere doesn't, so the chart can be read while it's open.
 */
export function ChartOrderTicket({ x, y, form, onClose }: { x: number; y: number; form: OrderTicketForm; onClose: () => void }) {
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
    // The quantity, which the User must enter.
    rootRef.current?.querySelector<HTMLInputElement>('input[placeholder="Shares"]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    // Capture, so this runs before the Workspace's own Escape (restore) listener.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div
      ref={rootRef}
      className="chart-menu chart-order-ticket"
      role="dialog"
      aria-label={`Order ticket for ${form.symbol}`}
      style={at}
      // The ticket's own right-clicks, keys and pointer aren't the chart's.
      onContextMenu={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="chart-order-ticket-head">
        <span>Order ticket</span>
        <button type="button" className="chart-order-ticket-close" aria-label="Close the order ticket" title="Close (Escape)" onClick={onClose}>
          ✕
        </button>
      </div>
      <OrderTicket initial={form} askPortfolio />
    </div>
  );
}
