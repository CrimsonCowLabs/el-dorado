import { describe, expect, it } from "vitest";
import "./builtinWidgets";
import { getWidget, listWidgets } from "../lib/widgetRegistry";

// Issue eodgooch/OpenTerminal#143 is a prefactor with no user-visible change. These tables are copied from the
// hand-written Sidebar ITEMS, Workspace TITLES/symbolAware and store SIZE_BY_TYPE that the
// registry replaced, so any drift in the menu, panel titles or default sizes fails here.

const MENU = [
  { type: "chart", label: "CHART", key: "1" },
  { type: "quote", label: "QUOTE", key: "2" },
  { type: "news", label: "NEWS", key: "3" },
  { type: "screener", label: "SCREENER", key: "4" },
  { type: "heatmap", label: "HEATMAP", key: "5" },
  { type: "crypto", label: "CRYPTO", key: "6" },
  { type: "options", label: "OPTIONS", key: "7" },
  { type: "portfolio", label: "PORTFOLIO", key: "8" },
  { type: "ai", label: "AI ASSIST", key: "9" },
  { type: "pending-actions", label: "PENDING", key: undefined },
  { type: "watchlist", label: "WATCHLIST", key: undefined },
  { type: "macro", label: "MACRO", key: undefined },
  { type: "calendar", label: "CALENDAR", key: undefined },
  { type: "insider", label: "INSIDER", key: undefined },
  { type: "tv", label: "LIVE TV", key: undefined },
  { type: "recap", label: "MARKET RECAP", key: undefined },
  { type: "memory", label: "MEMORY", key: undefined },
  { type: "audit-log", label: "AUDIT LOG", key: undefined },
  { type: "credit-spread-scan", label: "SPREAD SCANNER", key: undefined },
  { type: "congress-trades", label: "CONGRESS TRADES", key: undefined },
  { type: "order-ticket", label: "ORDER TICKET", key: undefined },
  { type: "open-orders", label: "OPEN ORDERS", key: undefined },
  { type: "pending-orders", label: "PENDING ORDERS", key: undefined },
  { type: "price-alerts", label: "PRICE ALERTS", key: undefined },
  { type: "technical-screener", label: "TECH SCREENER", key: undefined },
  { type: "backtest", label: "BACKTEST", key: undefined },
];

const TITLES: Record<string, string> = {
  quote: "Quote", chart: "Chart", watchlist: "Watchlist", news: "News",
  heatmap: "Heatmap", screener: "Screener", crypto: "Crypto",
  macro: "Macro / Indexes", options: "Option Chain", portfolio: "Portfolio", ai: "AI Assistant",
  calendar: "Calendar", insider: "Insider Transactions", tv: "Live TV", recap: "Market Recap",
  memory: "Memory",
  "credit-spread-scan": "Credit Spread Scanner",
  "pending-actions": "Pending Actions",
  "audit-log": "Audit Log",
  "congress-trades": "Congress Trades",
  "order-ticket": "Order Ticket",
  "open-orders": "Open Orders",
  "pending-orders": "Pending Orders",
  "price-alerts": "Price Alerts",
  "technical-screener": "Technical Screener",
  backtest: "Backtest",
};

const SYMBOL_AWARE = ["quote", "chart", "news", "options", "insider", "congress-trades", "backtest"];

const SIZES: Record<string, { w: number; h: number }> = {
  quote: { w: 5, h: 6 },
  chart: { w: 7, h: 12 },
  watchlist: { w: 4, h: 7 },
  news: { w: 5, h: 8 },
  heatmap: { w: 7, h: 10 },
  screener: { w: 12, h: 9 },
  crypto: { w: 6, h: 9 },
  macro: { w: 5, h: 7 },
  options: { w: 12, h: 9 },
  portfolio: { w: 7, h: 8 },
  ai: { w: 5, h: 10 },
  calendar: { w: 12, h: 11 },
  insider: { w: 7, h: 9 },
  tv: { w: 6, h: 11 },
  recap: { w: 5, h: 12 },
  memory: { w: 5, h: 8 },
  "pending-actions": { w: 6, h: 9 },
  "audit-log": { w: 7, h: 10 },
  "credit-spread-scan": { w: 12, h: 10 },
  "congress-trades": { w: 8, h: 10 },
  "order-ticket": { w: 5, h: 9 },
  "open-orders": { w: 7, h: 9 },
  "pending-orders": { w: 7, h: 10 },
  "price-alerts": { w: 6, h: 8 },
  "technical-screener": { w: 7, h: 10 },
  backtest: { w: 8, h: 14 },
};

describe("built-in widgets", () => {
  it("list the same add-widget menu as before, in the same order", () => {
    expect(listWidgets().map((d) => ({ type: d.type, label: d.menuLabel, key: d.shortcut }))).toEqual(MENU);
  });

  it("keep every panel title", () => {
    for (const [type, title] of Object.entries(TITLES)) expect(getWidget(type)?.title).toBe(title);
  });

  it("keep the same symbol-aware set", () => {
    expect(listWidgets().filter((d) => d.symbolAware).map((d) => d.type).sort()).toEqual([...SYMBOL_AWARE].sort());
  });

  it("keep every default size", () => {
    for (const [type, size] of Object.entries(SIZES)) expect(getWidget(type)?.defaultSize).toEqual(size);
  });
});
