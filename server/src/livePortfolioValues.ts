// Portfolios valued now (ADR-0019, #55): their Positions and cash (positions.ts) at live prices
// (portfolioValues.ts). The one path GET /api/portfolios/values (the Accounts page's balance, its
// tiles and Holdings, #112) and today's live point in the valuation history (#110) both take, so
// the chart's last point is the tiles' value.
import { fetchPrices, portfolioValue, type Prices } from "./portfolioValues.js";
import { portfolioHoldings, syncFromBroker, type PortfolioHoldings } from "./positions.js";
import type { LiveValue } from "./valuationHistory.js";

/**
 * Portfolios with their Positions and cash and the live prices of all their Positions. With `sync`
 * (the default), Linked ones are synced from their Brokers first, keeping their last sync when one
 * can't be reached; without, read at their last sync.
 */
export async function pricedPortfolios<P extends { id: number }>(
  list: readonly P[],
  { sync = true } = {}
): Promise<{ portfolios: Array<P & PortfolioHoldings>; prices: Prices }> {
  if (sync) await Promise.all(list.map((p) => syncFromBroker(p.id)));
  // One deleted since it was listed holds nothing.
  const none = (id: number): PortfolioHoldings => ({ portfolioId: id, linked: false, positions: [], cash: 0, cashAsOf: null });
  const portfolios = list.map((p) => ({ ...p, ...(portfolioHoldings(p.id) ?? none(p.id)) }));
  const prices = await fetchPrices(portfolios.flatMap((p) => p.positions));
  return { portfolios, prices };
}

/**
 * Each Portfolio's value now, as GET /api/portfolios/values has it, with Linked ones read at their
 * last sync: the Accounts page asks for its values alongside the history, which syncs them, and a
 * second sync would double the Broker calls and race it.
 */
export async function livePortfolioValues(portfolioIds: readonly number[]): Promise<LiveValue[]> {
  const { portfolios, prices } = await pricedPortfolios(portfolioIds.map((id) => ({ id })), { sync: false });
  return portfolios.map((p) => ({ id: p.id, value: portfolioValue(p, prices).value }));
}
