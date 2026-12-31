// The server's one Chart Overlay registry (#164): the core's own Chart Overlays from the start,
// over the data the Free Core already fetches, each Plugin's added as its server entry loads
// (plugins/startup.ts), read by routes/chartOverlays.ts. Each source is cached as the widgets that
// show the same data cache it, under the same keys, so a chart and a widget share one fetch.
// The Options Levels' history (#195) is read from terminal.db for the User whose chart asked.
import { cached } from "../cache.js";
import { db } from "../db.js";
import { openOptionsLevelsHistoryStore } from "../optionsLevels/history.js";
import { actingUserId } from "../plugins/actingUser.js";
import * as nasdaq from "../providers/nasdaq.js";
import * as secedgar from "../providers/secedgar.js";
import * as tradingview from "../providers/tradingview.js";
import { buildCongressTradesQuery, getOptionChain, riskFreeRateOrDefault, toCongressTradeDto, type CongressTradeRow } from "../routes/market.js";
import { registerCoreChartOverlays, type CoreOverlaySources } from "./builtins.js";
import { createChartOverlayRegistry } from "./registry.js";

const HOUR = 3_600_000;

/** The Options Levels snapshots the job after each close stores (#195), and the chart reads. */
export const optionsLevelsHistoryStore = openOptionsLevelsHistoryStore(db);

export const liveOverlaySources: CoreOverlaySources = {
  earningsReports: (symbol) => cached(`earnings-surprise:${symbol}`, HOUR, () => nasdaq.earningsSurprise(symbol)),
  // The Calendar widget's key for one symbol.
  nextEarnings: async (symbol) => (await cached(`calendar:${symbol}`, HOUR, () => tradingview.earningsCalendar([symbol])))[0] ?? null,
  // The Insider widget's key (GET /api/insider/:symbol).
  insiderTrades: (symbol) => cached(`insider:${symbol}`, HOUR, () => secedgar.insiderTransactions(symbol)),
  // Straight from the congress_trades table, as GET /api/congress-trades?ticker= reads it.
  congressTrades: async (symbol) => {
    const { sql, params } = buildCongressTradesQuery({ chamber: null, transactionType: null, from: null, to: null, ticker: symbol });
    return (db.prepare(sql).all(...params) as CongressTradeRow[]).map(toCongressTradeDto);
  },
  // The Options widget's chain (GET /api/options/:symbol), through the Market Data Source order (#189).
  optionChain: (symbol, expiry) => getOptionChain(symbol, expiry),
  // FRED's 3-month T-bill rate, as the chain's delta uses it, or the same fallback when FRED is down.
  riskFreeRate: riskFreeRateOrDefault,
  // The levels route runs as the User whose chart asked (routes/chartOverlays.ts).
  optionsLevelsHistory: async (symbol, before) => {
    const userId = actingUserId();
    return userId === undefined ? [] : optionsLevelsHistoryStore.history(userId, symbol, before);
  },
};

export const chartOverlayRegistry = createChartOverlayRegistry();
registerCoreChartOverlays(chartOverlayRegistry, liveOverlaySources);
