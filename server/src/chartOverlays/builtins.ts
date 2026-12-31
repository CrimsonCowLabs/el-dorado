// The core's own Chart Overlays (#164, ADR-0028): earnings dates, recent insider trades and recent
// Congress trades, from data the Free Core already fetches (Nasdaq's earnings surprises and
// TradingView's next earnings date, SEC EDGAR's Form 4 filings, and the congress_trades table the
// Congress ingest fills). They are registered through the same check as a Plugin's (registry.ts).
// Where the data comes from is passed in (overlays.ts gives the live sources), so tests give theirs.
//
// Options Levels (#192, ADR-0029) are the core's too: max pain and the implied move for one expiry,
// worked out (optionsLevels/levels.ts) from the option chain the Market Data Source order serves,
// drawn as levels rather than events, and the call wall, put wall and zero-gamma flip of the gamma
// exposure summed over the expiries within 45 days (optionsLevels/gamma.ts, #193), and the
// picked expiry's open interest by strike as a histogram on the chart's right edge (#194). Their
// past days (#195) are the snapshots the job after each close stored for the User whose chart asked
// (optionsLevels/history.ts), drawn as step lines behind the live levels.
import type {
  ChartOverlayDefinition,
  ChartOverlayEvent,
  ChartOverlayHistogram,
  ChartOverlayHistoryLine,
  ChartOverlayLevels,
  ChartOverlayNote,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { tradingDaySessions } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { OptionsLevelsSnapshot, OptionsLevelsValues } from "../optionsLevels/history.js";
import { gammaExposure, type GammaChain, type GammaRow } from "../optionsLevels/gamma.js";
import { impliedMove, maxPain, openInterestByStrike } from "../optionsLevels/levels.js";
import { defineChartOverlay, MAX_OVERLAY_HISTOGRAM_ROWS, type ChartOverlayRegistry } from "./registry.js";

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
  calls: GammaRow[];
  puts: GammaRow[];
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
  /** The risk-free rate (a fraction) for working out a contract's gamma from its volatility. */
  riskFreeRate(): Promise<number>;
  /**
   * The Options Levels snapshots (#195) of the User whose chart asked for `symbol` on days before
   * `before` (YYYY-MM-DD), oldest first; none outside a User's request.
   */
  optionsLevelsHistory(symbol: string, before: string): Promise<OptionsLevelsSnapshot[]>;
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
  { id: "call-wall", name: "Call wall" },
  { id: "put-wall", name: "Put wall" },
  { id: "gamma-flip", name: "Zero-gamma flip" },
  { id: "open-interest", name: "Open interest" },
] as const;
export const OPTIONS_LEVELS_COLOR = "#26c6da";
export const MAX_PAIN_COLOR = "#e040fb";
export const GAMMA_FLIP_COLOR = "#ffd54f";
/** The open interest histogram's calls and puts (#194), in DESIGN.md's amber and steel, as the Volume Profile's rows are. */
export const CALL_OPEN_INTEREST_COLOR = "#ffb020";
export const PUT_OPEN_INTEREST_COLOR = "#9da3ab";
/** Gamma exposure is summed over every expiry this many days ahead (ADR-0029). */
export const GAMMA_EXPOSURE_DAYS = 45;
/**
 * The most of those expiries read, the nearest first. A Broker's source streams each chain's
 * contracts (tastytrade's about 80 a chain, up to 1,000 at once), so a symbol with an expiry every
 * day isn't read 30 chains at a time; Nasdaq serves them all in one request either way.
 */
export const GAMMA_EXPOSURE_MAX_EXPIRIES = 12;
/** How many of those chains are asked for at once. */
const GAMMA_CHAIN_CONCURRENCY = 4;
const GAMMA_PARTS: string[] = ["call-wall", "put-wall", "gamma-flip"] satisfies Array<(typeof OPTIONS_LEVELS_PARTS)[number]["id"]>;

const price = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
/** Dollars per 1% move, short: $1.2B, $350M, $12K. */
function dollars(n: number): string {
  const abs = Math.abs(n);
  const [div, unit] = abs >= 1e9 ? [1e9, "B"] : abs >= 1e6 ? [1e6, "M"] : abs >= 1e3 ? [1e3, "K"] : [1, ""];
  return `${n < 0 ? "−" : ""}$${(abs / div).toLocaleString("en-US", { maximumFractionDigits: abs >= 1e3 && abs / div < 10 ? 1 : 0 })}${unit}`;
}
const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** The day `days` after a YYYY-MM-DD day. */
function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Runs `fn` over `items`, at most `limit` at a time, keeping their order. */
async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** A note on the gamma exposure as a whole, shown while any of its parts is on. */
const gammaNote = (text: string): ChartOverlayNote[] => [{ part: GAMMA_PARTS, text }];

/**
 * The gamma exposure levels: lines at the call wall, the put wall and the zero-gamma flip, from
 * the chains of the expiries within GAMMA_EXPOSURE_DAYS (the nearest GAMMA_EXPOSURE_MAX_EXPIRIES
 * of them), `served` among them already read. A chain that fails, or that answers another expiry
 * than the one asked for (Yahoo serves only its front month), is left out and counted. Also
 * answers whether any chain it used was delayed, and the sources other than `served`'s.
 */
async function gammaLevels(
  sources: CoreOverlaySources,
  symbol: string,
  served: OptionChain,
  today: string,
  now: number
): Promise<{ lines: ChartOverlayLevels["lines"]; notes: ChartOverlayNote[]; delayed: boolean }> {
  const last = addDays(today, GAMMA_EXPOSURE_DAYS);
  const within = [...new Set([...served.expirationDates, ...(served.selectedDate ? [served.selectedDate] : [])])].filter((d) => d >= today && d <= last).sort();
  if (within.length === 0) return { lines: [], notes: gammaNote(`Gamma exposure unavailable: ${symbol} has no expiry within ${GAMMA_EXPOSURE_DAYS} days.`), delayed: false };
  const asked = within.slice(0, GAMMA_EXPOSURE_MAX_EXPIRIES);
  const [chains, riskFreeRate] = await Promise.all([
    mapLimited(asked, GAMMA_CHAIN_CONCURRENCY, async (expiry): Promise<OptionChain | null> => {
      if (expiry === served.selectedDate) return served;
      const chain = await sources.optionChain(symbol, expiry).catch(() => null);
      return chain && chain.selectedDate === expiry ? chain : null;
    }),
    sources.riskFreeRate(),
  ]);
  const read = chains.filter((c): c is OptionChain => c !== null);
  const notes: ChartOverlayNote[] = [];
  const spot = [served, ...read].map((c) => c.underlyingPrice).find((p): p is number => typeof p === "number" && Number.isFinite(p) && p > 0);
  if (read.length === 0) return { lines: [], notes: gammaNote(`Gamma exposure unavailable: none of the ${asked.length} expiries within ${GAMMA_EXPOSURE_DAYS} days could be read.`), delayed: false };
  const delayed = read.some((c) => c.delayed);
  if (spot === undefined) return { lines: [], notes: gammaNote("Gamma exposure unavailable: the chain gives no underlying price."), delayed };
  const gex = gammaExposure(
    read.map((c): GammaChain => ({ expiry: c.selectedDate!, calls: c.calls, puts: c.puts })),
    { spot, now, riskFreeRate }
  );
  const { fromChain, fromVolatility, noGamma, unknownOpenInterest } = gex.contracts;
  if (fromChain + fromVolatility === 0) {
    return { lines: [], notes: gammaNote(`Gamma exposure unavailable: the chains within ${GAMMA_EXPOSURE_DAYS} days have no gamma, implied volatility or price to work one out from.`), delayed };
  }
  if (gex.strikes.length === 0) return { lines: [], notes: gammaNote(`Gamma exposure unavailable: the chains within ${GAMMA_EXPOSURE_DAYS} days have no open interest.`), delayed };

  // Which expiries it sums, said only when that isn't simply every one within the 45 days.
  const others = [...new Set(read.map((c) => c.source).filter((s) => s !== served.source))];
  if (read.length < within.length || others.length > 0) {
    const sums = [`Gamma exposure sums ${plural(read.length, "expiry", "expiries")}, to ${read[read.length - 1].selectedDate}`];
    if (within.length > asked.length) sums.push(`the nearest ${asked.length} of the ${within.length} within ${GAMMA_EXPOSURE_DAYS} days`);
    if (read.length < asked.length) sums.push(`${plural(asked.length - read.length, "expiry", "expiries")} couldn't be read`);
    if (others.length > 0) sums.push(`some from ${others.join(" and ")}`);
    notes.push(...gammaNote(`${sums.join("; ")}.`));
  }
  const missing: string[] = [];
  if (noGamma > 0) missing.push(`leaves out ${plural(noGamma, "contract", "contracts")} with no gamma or volatility to work one out from`);
  if (unknownOpenInterest > 0) missing.push(`counts ${plural(unknownOpenInterest, "contract", "contracts")} whose open interest isn't known as none open`);
  if (missing.length > 0) notes.push(...gammaNote(`Gamma exposure ${missing.join(", and ")}.`));

  const lines: ChartOverlayLevels["lines"][number][] = [];
  if (gex.callWall) lines.push({ part: "call-wall", price: gex.callWall.strike, title: `Call wall ${price(gex.callWall.strike)} (${dollars(gex.callWall.exposure)} per 1%)`, color: BUY_COLOR });
  else notes.push({ part: "call-wall", text: "Call wall unavailable: no call has gamma exposure." });
  if (gex.putWall) lines.push({ part: "put-wall", price: gex.putWall.strike, title: `Put wall ${price(gex.putWall.strike)} (${dollars(gex.putWall.exposure)} per 1%)`, color: SELL_COLOR });
  else notes.push({ part: "put-wall", text: "Put wall unavailable: no put has gamma exposure." });
  if (gex.flip !== null) lines.push({ part: "gamma-flip", price: gex.flip, title: `Zero-gamma flip ${price(gex.flip)}`, color: GAMMA_FLIP_COLOR });
  else {
    const total = gex.strikes.reduce((sum, s) => sum + s.net, 0);
    notes.push({ part: "gamma-flip", text: `Zero-gamma flip unavailable: net gamma exposure is ${total >= 0 ? "positive" : "negative"} at every strike.` });
  }
  return { lines, notes, delayed };
}

/** At most the MAX_OVERLAY_HISTOGRAM_ROWS strikes nearest the underlying price (the lowest without one), in order. */
function nearestStrikes<T extends { strike: number }>(strikes: readonly T[], spot: number | null): T[] {
  if (strikes.length <= MAX_OVERLAY_HISTOGRAM_ROWS) return [...strikes];
  const from = typeof spot === "number" && Number.isFinite(spot) ? spot : -Infinity;
  const kept = new Set([...strikes].sort((a, b) => Math.abs(a.strike - from) - Math.abs(b.strike - from)).slice(0, MAX_OVERLAY_HISTOGRAM_ROWS));
  return strikes.filter((s) => kept.has(s));
}

/**
 * The Options Levels for one expiry, the picked one or the nearest: max pain as a line, the
 * implied move (the at-the-money straddle's mid) as a band about the last close, and open interest
 * by strike, calls and puts apart, as a histogram on the right edge (#194). An expiry that
 * has passed is dropped, so the nearest is answered rather than another source's stale chain. With
 * them, whatever the expiry picked, the call wall, put wall and zero-gamma flip of the gamma
 * exposure over the expiries within GAMMA_EXPOSURE_DAYS (gammaLevels). A level that can't be worked out from
 * the chain is left out, with a note saying why. The levels are delayed if any chain used was.
 * With them, the past days the User's snapshots hold (#195, historyLines), before today.
 */
export async function optionsLevels(sources: CoreOverlaySources, symbol: string, choice?: string, now = Date.now()): Promise<ChartOverlayLevels> {
  const today = newYorkDay(now / 1000);
  // The past days are the User's own snapshots; failing to read them leaves out only them.
  const [{ levels, nearest }, past] = await Promise.all([
    readOptionsLevels(sources, symbol, choice, now),
    sources.optionsLevelsHistory(symbol, today).catch((err: unknown) => {
      console.warn(`[options-levels] ${symbol}: history not read:`, err instanceof Error ? err.message : err);
      return [];
    }),
  ]);
  return { ...levels, history: historyLines(past, nearest) };
}

/** The trading day after a YYYY-MM-DD day, by the market calendar. */
function nextTradingDay(day: string): string {
  let next = addDays(day, 1);
  for (let i = 0; i < 14 && tradingDaySessions(next) === null; i++) next = addDays(next, 1);
  return next;
}

/**
 * The past days' step lines (#195), one per level. A snapshot is taken after a day's close, so
 * it is drawn across the next trading day, the one it was known for: never over bars from before
 * it was taken. Max pain and the
 * implied move (its upper and lower edges, about the day's underlying price) were snapshotted for
 * that day's nearest expiry, so they are drawn only beside the nearest expiry's levels; the gamma
 * levels, summed over every expiry within 45 days, always are. A day with no snapshot, or whose
 * level couldn't be worked out, has no point: a gap.
 */
export function historyLines(past: readonly OptionsLevelsSnapshot[], nearest: boolean): ChartOverlayHistoryLine[] {
  const line = (part: string, value: (s: OptionsLevelsSnapshot) => number | null, color?: string): ChartOverlayHistoryLine[] => {
    const points = past.flatMap((s) => {
      const price = value(s);
      return price === null ? [] : [{ date: nextTradingDay(s.date), price }];
    });
    return points.length === 0 ? [] : [{ part, ...(color !== undefined && { color }), points }];
  };
  const edge = (sign: 1 | -1) => (s: OptionsLevelsSnapshot) => (s.impliedMove === null || s.underlyingPrice === null ? null : s.underlyingPrice + sign * s.impliedMove);
  return [
    ...(nearest ? line("max-pain", (s) => s.maxPain, MAX_PAIN_COLOR) : []),
    ...(nearest ? [...line("implied-move", edge(1)), ...line("implied-move", edge(-1))] : []),
    ...line("call-wall", (s) => s.callWall, BUY_COLOR),
    ...line("put-wall", (s) => s.putWall, SELL_COLOR),
    ...line("gamma-flip", (s) => s.gammaFlip, GAMMA_FLIP_COLOR),
  ];
}

/**
 * The symbol's Options Levels now, as the snapshot job stores them after the close (#195): for its
 * nearest expiry still to come, not one that expired at today's close, which a source may still
 * serve as its nearest; null when it lists no options.
 */
export async function optionsLevelsValues(sources: CoreOverlaySources, symbol: string, now = Date.now()): Promise<OptionsLevelsValues | null> {
  const today = newYorkDay(now / 1000);
  let { levels, underlyingPrice } = await readOptionsLevels(sources, symbol, undefined, now);
  if (levels.choice === undefined) return null;
  const ahead = [...(levels.choices ?? [])].filter((d) => d > today).sort()[0];
  if (levels.choice <= today && ahead !== undefined) ({ levels, underlyingPrice } = await readOptionsLevels(sources, symbol, ahead, now));
  if (levels.choice === undefined) return null;
  const at = (part: string) => levels.lines.find((l) => l.part === part)?.price ?? null;
  return {
    expiry: levels.choice,
    underlyingPrice,
    maxPain: at("max-pain"),
    impliedMove: levels.bands?.find((b) => b.part === "implied-move")?.halfWidth ?? null,
    callWall: at("call-wall"),
    putWall: at("put-wall"),
    gammaFlip: at("gamma-flip"),
    source: levels.source ?? "unknown",
    delayed: levels.delayed ?? true,
  };
}

/**
 * The live levels (optionsLevels without their history), the chain's underlying price, and
 * whether the expiry answered is the nearest one the chain lists from today, the default.
 */
async function readOptionsLevels(
  sources: CoreOverlaySources,
  symbol: string,
  choice: string | undefined,
  now: number
): Promise<{ levels: ChartOverlayLevels; underlyingPrice: number | null; nearest: boolean }> {
  const today = newYorkDay(now / 1000);
  const expiry = choice !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(choice) && choice >= today ? choice : undefined;
  const chain = await sources.optionChain(symbol, expiry);
  const fromChain = { source: chain.source, delayed: chain.delayed, choices: chain.expirationDates };
  const underlyingPrice = typeof chain.underlyingPrice === "number" && Number.isFinite(chain.underlyingPrice) ? chain.underlyingPrice : null;
  if (chain.selectedDate === null || (chain.calls.length === 0 && chain.puts.length === 0)) {
    return { levels: { ...fromChain, lines: [], bands: [], histograms: [], notes: [{ text: `No options are listed for ${symbol}.` }] }, underlyingPrice, nearest: true };
  }
  const nearest = expiry === undefined || chain.selectedDate === [...chain.expirationDates].filter((d) => d >= today).sort()[0];
  const served = chain.selectedDate;
  const notes: ChartOverlayNote[] = [];
  const pain = maxPain(chain);
  const unknownOpenInterest = [...chain.calls, ...chain.puts].filter((r) => r.openInterest == null).length;
  if (!pain) notes.push({ part: "max-pain", text: `Max pain unavailable: the ${served} chain has no open interest.` });
  else if (unknownOpenInterest > 0) {
    notes.push({ part: "max-pain", text: `Max pain counts ${unknownOpenInterest === 1 ? "the 1 contract" : `the ${unknownOpenInterest} contracts`} whose open interest isn't known as none open.` });
  }
  const openInterest = openInterestByStrike(chain);
  if (openInterest.strikes.length === 0) notes.push({ part: "open-interest", text: `Open interest unavailable: the ${served} chain gives none.` });
  else if (openInterest.strikes.length > MAX_OVERLAY_HISTOGRAM_ROWS) {
    notes.push({ part: "open-interest", text: `Open interest shows the ${MAX_OVERLAY_HISTOGRAM_ROWS} strikes nearest the price, of the ${openInterest.strikes.length} the ${served} chain lists.` });
  }
  if (openInterest.unknown > 0 && openInterest.strikes.length > 0) {
    const one = openInterest.unknown === 1;
    notes.push({ part: "open-interest", text: `Open interest isn't known for ${plural(openInterest.unknown, "contract", "contracts")} of the ${served} chain; ${one ? "it has" : "they have"} no bar.` });
  }
  const histograms: ChartOverlayHistogram[] =
    openInterest.strikes.length === 0
      ? []
      : [
          {
            part: "open-interest",
            title: `Open interest ${served}`,
            series: [
              { name: "Calls", color: CALL_OPEN_INTEREST_COLOR },
              { name: "Puts", color: PUT_OPEN_INTEREST_COLOR },
            ],
            rows: nearestStrikes(openInterest.strikes, chain.underlyingPrice).map((s) => ({ price: s.strike, values: [s.calls, s.puts] })),
          },
        ];
  const move = impliedMove(chain);
  if (!move) notes.push({ part: "implied-move", text: `Implied move unavailable: no ${served} strike has a bid and an ask on both its call and its put.` });
  // Gamma exposure failing (a source that throws) leaves out its parts, not max pain and the implied move.
  const gamma = await gammaLevels(sources, symbol, chain, today, now).catch((err: unknown) => ({
    lines: [],
    notes: gammaNote(`Gamma exposure unavailable: ${err instanceof Error ? err.message : String(err)}`),
    delayed: false,
  }));
  notes.push(...gamma.notes);
  const levels: ChartOverlayLevels = {
    ...fromChain,
    delayed: chain.delayed || gamma.delayed,
    choice: served,
    lines: [...(pain ? [{ part: "max-pain", price: pain.strike, title: `Max pain ${price(pain.strike)}`, color: MAX_PAIN_COLOR }] : []), ...gamma.lines],
    bands: move ? [{ part: "implied-move", halfWidth: move.move, title: `Implied move ±${move.move.toFixed(2)} (${price(move.strike)} straddle)` }] : [],
    histograms,
    notes,
  };
  return { levels, underlyingPrice, nearest };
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
      description: `Max pain, the implied move and open interest by strike for one expiry, and the gamma exposure's call wall, put wall and zero-gamma flip over the expiries within ${GAMMA_EXPOSURE_DAYS} days, from the symbol's option chains, with their past days from a snapshot after each close.`,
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
