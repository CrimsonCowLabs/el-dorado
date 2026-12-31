// The core's own Chart Overlays (#164, ADR-0028): earnings dates, recent insider trades and recent
// Congress trades, from data the Free Core already fetches (Nasdaq's earnings surprises and
// TradingView's next earnings date, SEC EDGAR's Form 4 filings, and the congress_trades table the
// Congress ingest fills). They are registered through the same check as a Plugin's (registry.ts).
// Where the data comes from is passed in (overlays.ts gives the live sources), so tests give theirs.
//
// Options Levels (#192, ADR-0029) are the core's too: max pain and the implied move for one expiry,
// worked out (optionsLevels/levels.ts) from the option chain the Market Data Source order serves,
// drawn as levels rather than events.
import type { ChartOverlayDefinition, ChartOverlayEvent, ChartOverlayLevels, ChartOverlayNote } from "@crimsoncowlabs/el-dorado-plugin-api";
import { impliedMove, maxPain, type LevelsRow } from "../optionsLevels/levels.js";
import { defineChartOverlay, type ChartOverlayRegistry } from "./registry.js";

/** One reported quarter, as nasdaq.ts's earningsSurprise answers it. */
export type EarningsReport = {
  fiscalQtrEnd: string;
  /** UTC midnight of the day it was reported, in epoch seconds. */
  dateReported: number;
  eps: number | null;
  consensusForecast: number | null;
  surprisePercent: number | null;
};

/** The next earnings date, as tradingview.ts's earningsCalendar answers it. */
export type NextEarnings = { nextEarningsDate: number | null; epsForecast: number | null };

/** One Form 4 transaction, as secedgar.ts's insiderTransactions answers it. */
export type InsiderTrade = {
  filingDate: string;
  transactionDate: string;
  ownerName: string;
  ownerTitle: string | null;
  isDirector: boolean;
  isOfficer: boolean;
  isTenPercentOwner: boolean;
  transactionCode: string;
  acquiredDisposed: "A" | "D" | null;
  shares: number | null;
  pricePerShare: number | null;
  value: number | null;
};

/** One Congress trade, as GET /api/congress-trades answers it. */
export type CongressTrade = {
  chamber: "house" | "senate";
  memberName: string;
  ownerType: "self" | "spouse" | "dependent-child";
  transactionType: "buy" | "sell" | "exchange" | null;
  transactionDate: string | null;
  disclosureDate: string;
  amountRangeLabel: string;
  assetDescription: string;
};

/** One expiry's option chain, as routes/market.ts's getOptionChain answers it (#189). */
export type OptionChain = {
  underlyingPrice: number | null;
  expirationDates: string[];
  /** The expiry served; null when the symbol has no options. */
  selectedDate: string | null;
  calls: LevelsRow[];
  puts: LevelsRow[];
  /** `plugin:<id>`, `nasdaq` or `yahoo`. */
  source: string;
  delayed: boolean;
};

export type CoreOverlaySources = {
  earningsReports(symbol: string): Promise<EarningsReport[]>;
  nextEarnings(symbol: string): Promise<NextEarnings | null>;
  insiderTrades(symbol: string): Promise<InsiderTrade[]>;
  congressTrades(symbol: string): Promise<CongressTrade[]>;
  /** The chain for an expiry, or the source's nearest without one. */
  optionChain(symbol: string, expiry?: string): Promise<OptionChain>;
};

/** The chart's own up and down colours, for a buy and a sale. */
export const BUY_COLOR = "#00c853";
export const SELL_COLOR = "#ff3d3d";

const DAY = /^\d{4}-\d{2}-\d{2}/;

/** The New York trading day of a moment, YYYY-MM-DD. */
export function newYorkDay(epochSeconds: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(epochSeconds * 1000)
  );
}

/** The day at the start of an ISO date or date-time, or null when there is none. */
function dayOf(iso: string | null | undefined): string | null {
  const m = iso ? DAY.exec(iso) : null;
  return m ? m[0] : null;
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const signed = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;

/** Earnings dates: each reported quarter, and the next date when one is set. */
export async function earningsEvents(sources: CoreOverlaySources, symbol: string): Promise<ChartOverlayEvent[]> {
  const [reports, next] = await Promise.allSettled([sources.earningsReports(symbol), sources.nextEarnings(symbol)]);
  if (reports.status === "rejected" && next.status === "rejected") throw reports.reason;
  const events: ChartOverlayEvent[] = [];
  const days = new Set<string>();
  for (const r of reports.status === "fulfilled" ? reports.value : []) {
    // Nasdaq stamps the day it was reported at UTC midnight.
    const date = new Date(r.dateReported * 1000).toISOString().slice(0, 10);
    days.add(date);
    const details: string[] = [];
    if (r.eps !== null) details.push(r.consensusForecast !== null ? `EPS ${r.eps} vs ${r.consensusForecast} forecast` : `EPS ${r.eps}`);
    if (r.surprisePercent !== null) details.push(`Surprise ${signed(r.surprisePercent)}`);
    events.push({ date, title: r.fiscalQtrEnd ? `Earnings for the quarter ending ${r.fiscalQtrEnd}` : "Earnings", details });
  }
  const upcoming = next.status === "fulfilled" ? next.value : null;
  if (upcoming?.nextEarningsDate) {
    const date = newYorkDay(upcoming.nextEarningsDate);
    if (!days.has(date)) {
      events.push({
        date,
        title: "Next earnings",
        details: upcoming.epsForecast !== null ? [`EPS forecast ${upcoming.epsForecast}`] : [],
      });
    }
  }
  return events;
}

// SEC's transaction codes, as the Insider widget names them.
const INSIDER_CODE: Record<string, string> = {
  P: "Open market buy",
  S: "Open market sale",
  A: "Grant or award",
  M: "Option exercise",
  G: "Gift",
  F: "Tax withholding",
  C: "Conversion",
  D: "Disposition to issuer",
};

function insiderRole(t: InsiderTrade): string | null {
  if (t.ownerTitle) return t.ownerTitle;
  if (t.isDirector) return "Director";
  if (t.isOfficer) return "Officer";
  if (t.isTenPercentOwner) return "10% owner";
  return null;
}

/** Recent insider trades: each Form 4 transaction at its date, open-market buys and sales in the
 * chart's up and down colours, the rest in the Overlay's own. */
export async function insiderEvents(sources: CoreOverlaySources, symbol: string): Promise<ChartOverlayEvent[]> {
  const trades = await sources.insiderTrades(symbol);
  return trades.flatMap((t): ChartOverlayEvent[] => {
    const date = dayOf(t.transactionDate) ?? dayOf(t.filingDate);
    if (!date) return [];
    const kind = INSIDER_CODE[t.transactionCode] ?? `Code ${t.transactionCode}`;
    const role = insiderRole(t);
    const details = [kind];
    if (t.shares !== null) details.push(t.pricePerShare !== null ? `${count(t.shares)} shares at ${money(t.pricePerShare)}` : `${count(t.shares)} shares`);
    if (t.value !== null && t.value > 0) details.push(`Value ${money(t.value)}`);
    const filed = dayOf(t.filingDate);
    if (filed) details.push(`Filed ${filed}`);
    const buy = t.transactionCode === "P";
    const sale = t.transactionCode === "S";
    return [
      {
        date,
        title: role ? `${t.ownerName} (${role})` : t.ownerName,
        details,
        ...(buy && { color: BUY_COLOR }),
        ...(sale && { color: SELL_COLOR }),
      },
    ];
  });
}

const OWNER: Record<CongressTrade["ownerType"], string | null> = { self: null, spouse: "Spouse", "dependent-child": "Dependent child" };
const ACTION: Record<string, string> = { buy: "Bought", sell: "Sold", exchange: "Exchanged" };

/** Recent Congress trades in the symbol: each at its trade's date, or its disclosure's when the
 * filing gave none. */
export async function congressEvents(sources: CoreOverlaySources, symbol: string): Promise<ChartOverlayEvent[]> {
  const trades = await sources.congressTrades(symbol);
  return trades.flatMap((t): ChartOverlayEvent[] => {
    const traded = dayOf(t.transactionDate);
    const date = traded ?? dayOf(t.disclosureDate);
    if (!date) return [];
    const chamber = t.chamber === "house" ? "House" : "Senate";
    const action = (t.transactionType && ACTION[t.transactionType]) || "Traded";
    const details = [`${action} ${t.amountRangeLabel}`];
    const owner = OWNER[t.ownerType];
    if (owner) details.push(`Owner: ${owner}`);
    details.push(traded ? `Disclosed ${t.disclosureDate}` : `Disclosed ${t.disclosureDate}; the filing gives no trade date`);
    return [
      {
        date,
        title: `${t.memberName} (${chamber})`,
        details,
        ...(t.transactionType === "buy" && { color: BUY_COLOR }),
        ...(t.transactionType === "sell" && { color: SELL_COLOR }),
      },
    ];
  });
}

/** The Options Levels' parts, as their menu lists them. */
export const OPTIONS_LEVELS_PARTS = [
  { id: "max-pain", name: "Max pain" },
  { id: "implied-move", name: "Implied move" },
] as const;
export const OPTIONS_LEVELS_COLOR = "#26c6da";
export const MAX_PAIN_COLOR = "#e040fb";

const price = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * The Options Levels for one expiry, the picked one or the nearest: max pain as a line, and the
 * implied move (the at-the-money straddle's mid) as a band about the last close. An expiry that
 * has passed is dropped, so the nearest is answered rather than another source's stale chain. A
 * level that can't be worked out from the chain is left out, with a note saying why.
 */
export async function optionsLevels(sources: CoreOverlaySources, symbol: string, choice?: string, today = newYorkDay(Date.now() / 1000)): Promise<ChartOverlayLevels> {
  const expiry = choice !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(choice) && choice >= today ? choice : undefined;
  const chain = await sources.optionChain(symbol, expiry);
  const fromChain = { source: chain.source, delayed: chain.delayed, choices: chain.expirationDates };
  if (chain.selectedDate === null || (chain.calls.length === 0 && chain.puts.length === 0)) {
    return { ...fromChain, lines: [], bands: [], notes: [{ text: `No options are listed for ${symbol}.` }] };
  }
  const served = chain.selectedDate;
  const notes: ChartOverlayNote[] = [];
  const pain = maxPain(chain);
  const unknownOpenInterest = [...chain.calls, ...chain.puts].filter((r) => r.openInterest == null).length;
  if (!pain) notes.push({ part: "max-pain", text: `Max pain unavailable: the ${served} chain has no open interest.` });
  else if (unknownOpenInterest > 0) {
    notes.push({ part: "max-pain", text: `Max pain counts ${unknownOpenInterest === 1 ? "the 1 contract" : `the ${unknownOpenInterest} contracts`} whose open interest isn't known as none open.` });
  }
  const move = impliedMove(chain);
  if (!move) notes.push({ part: "implied-move", text: `Implied move unavailable: no ${served} strike has a bid and an ask on both its call and its put.` });
  return {
    ...fromChain,
    choice: served,
    lines: pain ? [{ part: "max-pain", price: pain.strike, title: `Max pain ${price(pain.strike)}`, color: MAX_PAIN_COLOR }] : [],
    bands: move ? [{ part: "implied-move", halfWidth: move.move, title: `Implied move ±${move.move.toFixed(2)} (${price(move.strike)} straddle)` }] : [],
    notes,
  };
}

/** The core's own Chart Overlays, in the order the chart's menu lists them. */
export function registerCoreChartOverlays(registry: ChartOverlayRegistry, sources: CoreOverlaySources): void {
  const core: ChartOverlayDefinition[] = [
    {
      id: "earnings",
      name: "Earnings",
      description: "Each reported quarter's date, EPS and surprise, and the next earnings date.",
      label: "E",
      color: "#ffb020",
      events: ({ symbol }: { symbol: string }) => earningsEvents(sources, symbol),
    },
    {
      id: "insider",
      name: "Insider trades",
      description: "Recent Form 4 transactions by the company's insiders, from SEC EDGAR.",
      label: "I",
      color: "#4fc3f7",
      events: ({ symbol }: { symbol: string }) => insiderEvents(sources, symbol),
    },
    {
      id: "congress",
      name: "Congress trades",
      description: "Trades in the symbol disclosed by members of the House and Senate.",
      label: "C",
      color: "#ba68c8",
      events: ({ symbol }: { symbol: string }) => congressEvents(sources, symbol),
    },
    {
      id: "options-levels",
      name: "Options Levels",
      description: "Max pain and the implied move for one expiry, from the symbol's option chain.",
      label: "OL",
      color: OPTIONS_LEVELS_COLOR,
      parts: OPTIONS_LEVELS_PARTS,
      choiceName: "Expiry",
      levels: ({ symbol, choice }) => optionsLevels(sources, symbol, choice),
    },
  ];
  for (const definition of core) {
    const checked = defineChartOverlay(definition);
    registry.register({ key: checked.id, enabled: () => true, definition: checked });
  }
}
