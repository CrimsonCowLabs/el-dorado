"use client";

// A chart's order and position lines (#214): every Linked Portfolio's working orders and Positions
// in the charted symbol, read through the very queries the Open Orders and Portfolio widgets use
// (same keys, so one cache and one refetch for them all), and the unrealized P&L at the live quote.
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { apiGet } from "../../lib/api";
import { brokerLines, goneOrders, openPositionIn, type BrokerLine, type ChartPosition } from "../../lib/chartBrokerLines";
import { positionsQuery, type Portfolio } from "../../lib/linkedPortfolio";
import { openOrdersQuery, type OpenOrder } from "../../lib/openOrders";
import { useLivePrice } from "../../lib/useLivePrice";

/** Each query's answer and error, for the lines to read. */
function dataAndErrors<T>(results: ReadonlyArray<{ data?: T; error: unknown }>): Array<{ data: T | undefined; error: unknown }> {
  return results.map((r) => ({ data: r.data, error: r.error }));
}

export type BrokerLinesResult = {
  /** Whether the User has a Linked Portfolio, so the chart offers the lines at all. */
  linked: boolean;
  lines: BrokerLine[];
  /** Why a Linked Portfolio's orders or Positions couldn't be read, if one couldn't. */
  error: string | null;
  /** A Linked Portfolio's working orders as last read (none yet: undefined), for dragging an order line (#216). */
  ordersOf: (portfolioId: number) => readonly OpenOrder[] | undefined;
};

/**
 * `offered`: the chart could draw them (an equity, not a Spread or crypto). `on`: they are
 * switched on and the chart isn't in a Bar Replay (they are now, not then).
 */
export function useBrokerLines(symbol: string, offered: boolean, on: boolean): BrokerLinesResult {
  const qc = useQueryClient();
  const { data: portfolios } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios"), enabled: offered });
  const linked = useMemo(() => (Array.isArray(portfolios) ? portfolios.filter((p) => !!p.link) : []), [portfolios]);
  const drawing = offered && on;
  const orders = useQueries({ combine: dataAndErrors, queries: linked.map((p) => openOrdersQuery(p.id, drawing && !!p.link?.brokerAvailable)) });
  const positions = useQueries({ combine: dataAndErrors, queries: linked.map((p) => ({ ...positionsQuery<ChartPosition>(p.id, true), enabled: drawing })) });

  // An order gone from the list since the last fetch may have filled: its Portfolio's Positions
  // are fetched again now, so the position line follows without waiting for their own refetch.
  const seenRef = useRef(new Map<number, readonly OpenOrder[]>());
  const orderLists = orders.map((q) => q.data?.orders);
  // Every render, as the lists come in; while the lines are off there is nothing to compare.
  useEffect(() => {
    if (!drawing) {
      seenRef.current.clear();
      return;
    }
    linked.forEach((p, i) => {
      const now = orderLists[i];
      if (!now) return;
      if (goneOrders(seenRef.current.get(p.id), now).length > 0) void qc.invalidateQueries({ queryKey: ["positions", p.id] });
      seenRef.current.set(p.id, now);
    });
  });

  const held = drawing && positions.some((q) => Array.isArray(q.data) && !!openPositionIn(symbol, q.data));
  const { data: quote } = useLivePrice(symbol, held);
  const price = quote?.price ?? null;

  const positionLists = positions.map((q) => (Array.isArray(q.data) ? q.data : undefined));
  const built = drawing
    ? brokerLines(
        symbol,
        linked.map((p, i) => ({ portfolio: { id: p.id, name: p.name }, orders: orderLists[i], positions: positionLists[i] })),
        price
      )
    : [];
  // The same lines as last time are the same array, so the chart draws them again only on a change.
  const text = JSON.stringify(built);
  const lines = useMemo(() => JSON.parse(text) as BrokerLine[], [text]);
  const failed = drawing ? [...orders, ...positions].find((q) => q.error) : undefined;
  const ordersOf = (portfolioId: number) => {
    const i = linked.findIndex((p) => p.id === portfolioId);
    return i < 0 ? undefined : orderLists[i];
  };
  return { linked: linked.length > 0, lines, error: failed?.error ? (failed.error as Error).message : null, ordersOf };
}
