import { describe, expect, it } from "vitest";
import { fillArgs, mapTools, propertiesOf, startFor, suggestAllowlist, valuesInDescription } from "./discover.js";
import { isOrderTool } from "./guard.js";

// Excerpts of Robinhood's own tools/list, from the spike's first run (#122).
const readOnly = { readOnlyHint: true };
const ROBINHOOD_TOOLS = [
  { name: "get_accounts", description: "List the user's brokerage accounts.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_crypto_positions", description: "List open crypto positions for a specific brokerage account.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_crypto_quotes", description: "Get real-time bid/ask/mark prices plus the previous close for one or more crypto pair symbols.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_equity_historicals", description: "Get OHLCV bars for one or more equity symbols across an explicit time range.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_equity_positions", description: "List open equity positions for a specific brokerage account.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_equity_price_book", description: "Get a real-time bid/ask order book (Level 2) snapshot.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_equity_quotes", description: "Get real-time stock quotes and the official last-completed-session close for one or more symbols.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_index_quotes", description: "Get real-time values for one or more market indexes.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_option_positions", description: "List options positions for an account.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "get_portfolio", description: "Get the account's portfolio market value breakdown by asset type and buying power.", inputSchema: { type: "object" }, annotations: readOnly },
  { name: "place_equity_order", description: "Place a real equity order with real money.", inputSchema: { type: "object" } },
];

const HISTORICALS_SCHEMA = {
  type: "object",
  properties: {
    symbols: { type: ["null", "array"], items: { type: "string" }, description: "One or more stock symbols (uppercase)." },
    start_time: { type: "string", description: "Start of the range: an RFC3339 timestamp (e.g. '2026-01-01T00:00:00Z'), or a date ('2026-01-01', read as 00:00Z). Required." },
    end_time: { type: "string", description: "End of the range. Optional — when omitted, defaults to the current time." },
    interval: {
      type: "string",
      description:
        "Bar interval. Optional — when omitted, the server picks an interval that targets ~2,500 bars across the requested range. Intraday: 15second, 30second, minute, 5minute, 10minute, 15minute, 30minute, hour, 4hour. Interday: day, week, month, 3month, 6month, year, 5year, 10year, 20year, 50year. Note: the 1-minute bar is named 'minute' (not '1minute').",
    },
    bounds: { type: "string", description: "Session bounds. One of 'regular' (RTH, default), 'extended', 'trading', '24_5', '24_7', 'hyper_trading'." },
  },
  required: ["symbols", "start_time"],
};

describe("finding Robinhood's tools", () => {
  it("prefers equity quotes and positions to crypto, index, order-book and option ones", () => {
    const { mapping, tools } = suggestAllowlist(ROBINHOOD_TOOLS, isOrderTool);
    expect(mapping).toMatchObject({ quotes: "get_equity_quotes", positions: "get_equity_positions", balances: "get_portfolio", accounts: "get_accounts", historicals: "get_equity_historicals" });
    expect(tools).not.toContain("place_equity_order");
    expect(mapTools(ROBINHOOD_TOOLS, () => ({ allowed: true })).quotes).toBe("get_equity_quotes");
  });

  it("reads the values a description lists when the schema has no enum", () => {
    const properties = propertiesOf(HISTORICALS_SCHEMA);
    const byName = Object.fromEntries(properties.map((p) => [p.name, p]));
    expect(byName.interval.enum).toEqual(["15second", "30second", "minute", "5minute", "10minute", "15minute", "30minute", "hour", "4hour", "day", "week", "month", "3month", "6month", "year", "5year", "10year", "20year", "50year"]);
    expect(byName.bounds.enum).toEqual(["regular", "extended", "trading", "24_5", "24_7", "hyper_trading"]);
    expect(byName.start_time.role).toBe("startTime");
    expect(valuesInDescription("Ticker symbol")).toBeUndefined();
  });

  it("fills the required start time, and skips the call without one", () => {
    expect(fillArgs(HISTORICALS_SCHEMA, { symbol: "SPY", interval: "day", startTime: "2021-12-21T14:30:00Z" })).toEqual({
      args: { symbols: ["SPY"], start_time: "2021-12-21T14:30:00Z", interval: "day" },
    });
    expect(fillArgs(HISTORICALS_SCHEMA, { symbol: "SPY", interval: "day" })).toEqual({ skipped: `can't fill the required "start_time"` });
  });

  it("starts each interval's range well inside Robinhood's 5,000-bar cap", () => {
    const now = new Date("2026-12-21T15:00:00Z");
    const daysBack = (/** @type {string} */ interval) => (now.getTime() - Date.parse(startFor(interval, now))) / 86_400_000;
    expect(daysBack("15second")).toBe(3);
    expect(daysBack("minute")).toBe(7);
    expect(daysBack("5minute")).toBe(30);
    expect(daysBack("4hour")).toBe(365);
    expect(daysBack("day")).toBe(5 * 365);
    expect(daysBack("week")).toBe(20 * 365);
    expect(startFor("50year", now)).toBe("1980-01-01T00:00:00Z");
    expect(startFor(undefined, now)).toBe("2026-12-14T15:00:00Z");
    // 5-minute bars at 24_7: 6 days is 1,728 bars, where 30 would be 8,640.
    expect((now.getTime() - Date.parse(startFor("5minute", now, true))) / 86_400_000).toBe(6);
  });
});
