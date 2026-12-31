// Price Alerts (#165, ADR-0028): a condition on a symbol's price that the User's own server
// checks, so it fires with no browser open. This module is the pure part: what an alert is, the
// shape the API takes, and the checker, which takes an alert, a quote, the time and what the
// last check saw, and says whether the alert fires. The store (store.ts) keeps alerts in
// terminal.db, the job (job.ts) feeds the checker live quotes through the Market Data Source
// order, and delivery.ts sends what fires to the User's ntfy and Telegram, webhook.ts to the
// alert's own webhook (#197). An alert may expire (#198): past its New York date it is shown
// expired and not checked, decided at each read (alertShownStatus), never stored.
//
// Alerts on line Drawings (#166) and on Indicators (#171) build on the same conditions, firing
// modes and delivery: only what the price is compared with changes. An alert's `target` says
// what that is: none for the alert's own price level, or a Drawing, whose level at each check
// is the line's where it is then (lines.ts).
//
// What an alert watches is a condition list (#199, conditions.ts), all of which must hold: each
// condition is a comparison, its level and its target, with its own crossing memory. An alert
// joins up to ALERT_CONDITIONS_MAX of them with AND (#200), every one on the alert's symbol and
// read on its one Bar Interval: it fires on the check where the last of them comes to hold. A
// crossing counts for the rest of the bar it happens in (ConditionState's crossedInBar), so a
// cross and a level that comes to hold later in that bar fire together; a level condition counts
// while it holds. The API takes and answers the list as it is kept (`conditions`).
//
// A Watchlist alert (#201) names one of its User's Watchlists (`watchlistId`) instead of a
// symbol: its condition list is watched on every symbol on the list, each with its own memory
// (AlertState's `symbols`), and fires for each symbol where the conditions come to hold, naming
// it. Its conditions are on the price and on Indicators, never a line Drawing, which is on one
// symbol. watchlistAlerts.ts says which of its symbols a round checks.
//
// An alert's symbol may be a Spread's normalized expression (#211): its quote is worked out from
// each symbol's (spreadAlertQuote), its level may be 0 or less, and its message names each
// symbol's price and whether it was delayed.
import { MAX_CHAIN_LENGTH } from "../indicators/chain.js";
import { isDrawingId } from "../drawings.js";
import { isSpreadExpression } from "../spreads.js";
import { checkConditionList, conditionMet, seriesConditionAt, type Condition, type ConditionCheck } from "./conditions.js";
import type { IndicatorAlertNames, IndicatorAlertSeries } from "./indicatorAlerts.js";
import { webhookOf, webhookProblem, type AlertWebhook } from "./webhook.js";
import { etClock, marketSession, tradingDayOf } from "@crimsoncowlabs/el-dorado-market-calendar";
import { BAR_INTERVAL_RULE, BUILT_IN_BAR_INTERVALS, dayBarStart, intradayBarStart, isBarInterval, isIntradayInterval, parseBarInterval, type BarIntervalSpec } from "../barIntervals.js";

/** What the price is compared with the alert's level by. */
export const ALERT_CONDITIONS = ["crossing", "crossing-up", "crossing-down", "greater-than", "less-than"] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];

/** `once` fires and is done (the alert is then triggered); `once-per-bar` fires at most once in
 * each bar of its Bar Interval and stays active. */
export const ALERT_FIRINGS = ["once", "once-per-bar"] as const;
export type AlertFiring = (typeof ALERT_FIRINGS)[number];

/** The chart's built-in Bar Intervals, as its top bar names them (web/lib/chartState.ts). An alert
 * may be on a custom one too (#207), any the chart can show (barIntervals.ts). */
export const ALERT_BAR_INTERVALS = BUILT_IN_BAR_INTERVALS;
/** A Bar Interval as the chart writes it: a built-in one or a custom one (`3m`, `2h`, `2D`, `3W`). */
export type AlertBarInterval = string;

/** The equity Market Sessions a stock alert may watch (ADR-0012): every one but `closed`. */
export const ALERT_SESSIONS = ["overnight", "early", "core", "late"] as const;
export type AlertSession = (typeof ALERT_SESSIONS)[number];

/** An active alert is checked; a paused one waits; a triggered one fired `once` and is done. */
export const ALERT_STATUSES = ["active", "paused", "triggered"] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/** How an alert shows (#198): its status, or `expired` once an active or paused one is past its
 * expiry. Expired is never stored: it is decided on each read from the expiry and the time
 * (alertShownStatus), so it needs no job to set it and is never a round late. */
export type AlertShownStatus = AlertStatus | "expired";

/** The most conditions one alert joins with AND (#200, ADR-0029). */
export const ALERT_CONDITIONS_MAX = 5;

/** The longest note a User can add to an alert's message. */
export const ALERT_NOTE_MAX_LENGTH = 200;

/** One line of an Indicator (#171): the registered Indicator's key ("sma", "example:momentum"),
 * its parameters (every one, as the server resolved them when the alert was saved) and which of
 * its outputs ("value", "signal"); and, for an Indicator calculated from another's output rather
 * than the price (#209, indicators/chain.ts), that one's line as its `source`, so the alert
 * calculates the chain the chart draws without the chart. */
export interface IndicatorLineRef {
  indicator: string;
  params: Record<string, number>;
  output: string;
  source?: IndicatorLineRef;
}

/** What an alert's price is compared with, besides its own price level: a line Drawing of the
 * User's on the alert's symbol (#166), read where it is at each check; or, on an Indicator
 * (#171), what crosses (`of`: the price or an Indicator's line) and what it crosses (`against`:
 * an Indicator's line, or the alert's own `price` as a level), both calculated over the Price
 * Bars of the alert's Bar Interval as the chart calculates them. The price against a level is a
 * plain price alert, so an Indicator alert names at least one Indicator's line. */
export type AlertTarget =
  | { kind: "drawing"; drawingId: string }
  | { kind: "indicator"; of: IndicatorLineRef | "price"; against: IndicatorLineRef | "level" };

/** An alert on an Indicator (#171). */
export type IndicatorTarget = Extract<AlertTarget, { kind: "indicator" }>;
export const isIndicatorTarget = (target: AlertTarget | undefined): target is IndicatorTarget => target?.kind === "indicator";

/** What the User sets on an alert. */
export interface PriceAlertInput {
  /** The symbol it watches; none on a Watchlist alert (#201), which names `watchlistId` instead. */
  symbol?: string;
  /** On a Watchlist alert (#201): the User's Watchlist whose every symbol it watches, as the list
   * is at each check. Exactly one of `symbol` and `watchlistId` is set. */
  watchlistId?: number;
  /** What it watches (#199, #200): one to ALERT_CONDITIONS_MAX conditions that must all hold,
   * each on the alert's symbol. On a Drawing, a condition's `price` is the line's level when the
   * alert was last saved, which the server sets; the checks read the line itself. */
  conditions: Condition[];
  firing: AlertFiring;
  /** The Bar Interval a once-per-bar alert counts its bars in. */
  interval: AlertBarInterval;
  /** The Market Sessions a stock alert watches. Crypto is watched at all hours, whatever this says. */
  sessions: AlertSession[];
  /** Words added to the alert's message, or "". */
  note: string;
  status: AlertStatus;
  /** Where the server POSTs the alert's message when it fires (#197), besides the User's
   * channels. Kept apart from what the alert watches. */
  webhook?: AlertWebhook;
  /** The last day the alert is checked on (#198), a New York date ("2027-01-15"): from midnight
   * New York time after it, the alert is expired. None by default. Kept apart from what it
   * watches. */
  expiresOn?: string;
}

/** What the checker remembers of one condition between checks: its crossing memory. */
export interface ConditionState {
  /** The price the last check saw, which a crossing is measured from. */
  lastPrice: number | null;
  /** On a line: its level at the last check, which a crossing is measured from, and where the
   * line was then (lines.ts's lineKey), so a move starts the watch afresh. */
  lastLevel?: number | null;
  lineKey?: string | null;
  /** On a crossing: the bar (barKey's) it last crossed in, so it counts for the rest of that bar
   * (#200), while the alert's other conditions come to hold. A crossing on an Indicator needs
   * none: it is read on the bars themselves. */
  crossedInBar?: string | null;
}

/** What the checker remembers of an alert between checks. */
export interface AlertState {
  /** The bar a once-per-bar alert last fired in (barKey), so it fires again only in another. */
  lastFiredBar: string | null;
  /** Each condition's own memory, in the list's order; none yet for a condition never checked. */
  conditions: ConditionState[];
  /** On a Watchlist alert (#201): each symbol's own memory, by symbol, for the symbols on the
   * list when it was last checked; a symbol with none yet has never been checked. The alert's
   * own `lastFiredBar` and `conditions` stay empty. */
  symbols?: Record<string, SymbolAlertState>;
}

/** What the checker remembers of one symbol of a Watchlist alert (#201): what an alert of its own
 * would, when it was last checked (epoch ms), so the round's checks go round the list, and on a
 * `once` alert whether it has fired for this symbol, which it then never does again. */
export interface SymbolAlertState {
  lastFiredBar: string | null;
  conditions: ConditionState[];
  checkedAt: number;
  done?: boolean;
}

export const NO_CONDITION_STATE: ConditionState = { lastPrice: null };
export const NO_ALERT_STATE: AlertState = { lastFiredBar: null, conditions: [] };

/** One quote the checker reads: its price, its Market Data Source and when the price was made. */
export interface AlertQuote {
  price: number;
  /** The quote's `source`: a built-in provider's name or `plugin:<id>`; a Spread's is "spread". */
  source: string;
  /** When the price was made, in epoch milliseconds, or null when the source doesn't say. */
  time: number | null;
  /** On a Spread (#211): the quote of each symbol its price is worked out from, in the order the
   * expression names them, each as a ticker's quote is read. */
  parts?: AlertQuotePart[];
}

/** One symbol's quote a Spread's price is worked out from (#211). */
export interface AlertQuotePart {
  symbol: string;
  price: number;
  source: string;
  time: number | null;
}

/** A Spread's quote part as what fired keeps it: whether that symbol's price was delayed. */
export interface AlertFirePart {
  symbol: string;
  price: number;
  source: string;
  delayed: boolean;
}

/** What fired: the price, where it came from and whether it was real-time. On a Spread (#211)
 * its source is "spread", it is delayed when any symbol's price was, and `parts` says which. */
export interface AlertFire {
  price: number;
  source: string;
  delayed: boolean;
  /** On a Spread (#211): each symbol's price, its source and whether it was delayed. */
  parts?: AlertFirePart[];
  /** When it fired, epoch milliseconds. */
  at: number;
  /** On a line: its level then, and its name ("trend line", or an Indicator's "SMA 50"). */
  level?: number;
  line?: string;
  /** On an Indicator whose line crosses (#171): that line's name ("SMA 20") and its value on the
   * bar it fired on, as the chart calculates it. */
  subject?: string;
  value?: number;
  /** On an Indicator: the start of the bar it fired on (Unix seconds), as the chart's bars are timed. */
  barTime?: number;
  /** On an alert of more than one condition (#200): what each says, in the list's order, which
   * its message names. One condition's is the fields above. */
  conditions?: ConditionDetail[];
}

/** A line an alert is on, as one check reads it: its level at an instant (epoch ms), or null
 * where it has none; where it is (lineKey); and its name in the message. */
export interface AlertLine {
  levelAt: (at: number) => number | null;
  key: string;
  name: string;
}

export type AlertCheck =
  /** Nothing was checked (a session the alert doesn't watch, or no price): nothing changes. */
  | { kind: "skip" }
  /** Checked, and it didn't fire: the state to keep. */
  | { kind: "watch"; state: AlertState }
  /** It fires: the state to keep and what fired. A `once` alert is then triggered. */
  | { kind: "fire"; state: AlertState; fire: AlertFire };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(choices: readonly T[], v: unknown): v is T => typeof v === "string" && (choices as readonly string[]).includes(v);
/** Whether a value is a Watchlist's id, as watchlists.ts numbers them. */
const isWatchlistId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

// The web app's symbols (web/lib/symbol.ts), as a Drawing's: AAPL, BRK-B, ^GSPC, EURUSD=X, M&M.NS.
const SYMBOL_RE = /^(?=.*[A-Z0-9])[A-Z0-9.\-^=&]{1,20}$/;

/** Whether a value is a ticker an alert can watch (a Backtest's symbol is one too). */
export const isAlertSymbol = (v: unknown): v is string => typeof v === "string" && SYMBOL_RE.test(v);

/** Whether a value is a symbol an alert can watch: a ticker, or a Spread's normalized expression
 * (#211, `AAPL / SPY`), checked against its value worked out from each symbol's live quote. */
export const isAlertSymbolOrSpread = (v: unknown): v is string => isAlertSymbol(v) || isSpreadExpression(v);

/** What is wrong with one of an alert's `count` conditions, naming which (the `index`th) when it has several. */
export const conditionProblemOf = (problem: string, index: number, count: number): string => (count > 1 ? `Condition ${index + 1}: ${problem}` : problem);

/** Why a value isn't one condition of an alert on `symbol`, or of a Watchlist alert (null), or
 * null. A screen's (#202) are checked as a Watchlist alert's. */
export function conditionProblem(value: unknown, symbol: string | null): string | null {
  if (!isObject(value)) return "A Price Alert's condition is an object: { condition, price, target? }.";
  const { condition, price, target } = value;
  // A condition is on its alert's symbol (#200): it may say so, and may not name another. A
  // Watchlist alert's are on each of its symbols in turn (#201), so they name none.
  if (symbol === null && value.symbol !== undefined) return "A Watchlist alert's conditions are on each symbol on its Watchlist: they name no symbol.";
  if (symbol !== null && value.symbol !== undefined && value.symbol !== symbol) return `A Price Alert's conditions are all on its symbol, ${symbol}.`;
  if (!oneOf(ALERT_CONDITIONS, condition)) return `A Price Alert's condition is one of ${ALERT_CONDITIONS.join(", ")}.`;
  if (target !== undefined) {
    if (!isObject(target) || (target.kind !== "drawing" && target.kind !== "indicator")) return "A Price Alert's target is a Drawing, an Indicator, or none.";
    if (target.kind === "drawing" && symbol === null) return "A Watchlist alert's conditions are on the price or an Indicator: a line Drawing is on one symbol.";
    if (target.kind === "drawing" && !isDrawingId(target.drawingId)) return "A Price Alert's Drawing is named by its id.";
    if (target.kind === "indicator") {
      const problem = indicatorTargetShapeProblem(target);
      if (problem) return problem;
      if (target.against === "level" && (typeof price !== "number" || !Number.isFinite(price))) return "A Price Alert's level is a number.";
    }
  } else if (symbol !== null && isSpreadExpression(symbol)) {
    // A Spread's value (#211) may be 0 or less (AAPL - MSFT), so its level may be too.
    if (typeof price !== "number" || !Number.isFinite(price)) return "A Price Alert's price is a number.";
  } else if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
    return "A Price Alert's price is a number above 0.";
  }
  return null;
}

/** Why a value isn't an alert's input as the API takes it (PriceAlertInput), or null when it is one. */
export function alertInputProblem(value: unknown): string | null {
  if (!isObject(value)) return "A Price Alert is an object.";
  const { symbol, watchlistId, conditions, firing, interval, sessions, note, status, webhook, expiresOn } = value;
  const onWatchlist = watchlistId !== undefined && watchlistId !== null;
  if (onWatchlist && symbol !== undefined && symbol !== null) return "A Price Alert names a symbol or a Watchlist, not both.";
  if (onWatchlist && !isWatchlistId(watchlistId)) return "A Watchlist alert names one of your Watchlists by its id.";
  if (!onWatchlist && !isAlertSymbolOrSpread(symbol)) {
    return "A Price Alert's symbol is an upper-case symbol, or a Spread's expression as the server normalizes it (AAPL / SPY).";
  }
  if (!Array.isArray(conditions) || conditions.length === 0) return "A Price Alert watches a list of conditions, at least one.";
  if (conditions.length > ALERT_CONDITIONS_MAX) return `A Price Alert joins at most ${ALERT_CONDITIONS_MAX} conditions.`;
  for (const [i, condition] of conditions.entries()) {
    const problem = conditionProblem(condition, onWatchlist ? null : (symbol as string));
    if (problem) return conditionProblemOf(problem, i, conditions.length);
  }
  if (!oneOf(ALERT_FIRINGS, firing)) return `A Price Alert fires ${ALERT_FIRINGS.join(" or ")}.`;
  if (!isBarInterval(interval)) return `A Price Alert's Bar Interval is one the chart shows. ${BAR_INTERVAL_RULE}`;
  if (!Array.isArray(sessions) || !sessions.every((s) => oneOf(ALERT_SESSIONS, s))) {
    return `A Price Alert's Market Sessions are among ${ALERT_SESSIONS.join(", ")}.`;
  }
  if (sessions.length === 0) return "A Price Alert watches at least one Market Session.";
  if (typeof note !== "string" || note.length > ALERT_NOTE_MAX_LENGTH) return `A Price Alert's note is up to ${ALERT_NOTE_MAX_LENGTH} characters.`;
  if (!oneOf(ALERT_STATUSES, status)) return `A Price Alert's status is one of ${ALERT_STATUSES.join(", ")}.`;
  if (expiresOn !== undefined && expiresOn !== null && !isAlertDate(expiresOn)) return "A Price Alert's expiry is a date, YYYY-MM-DD.";
  if (webhook !== undefined && webhook !== null) return webhookProblem(webhook);
  return null;
}

// ---- expiry (#198) ----

/** Whether a value is a calendar date as an alert's expiry is written: "2027-01-15". */
export function isAlertDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const at = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === v;
}

/** The New York date at `now` (epoch ms), as an expiry is compared with. */
export const alertDateAt = (now: number): string => etClock(new Date(now)).date;

/**
 * Whether an alert is past its expiry at `now` (epoch ms): its expiry is a New York date, and the
 * alert is checked through the whole of that day, New York time, whatever the User's own zone,
 * as the Market Sessions it watches are; from midnight New York time after it, it is expired. One
 * with no expiry never is.
 */
export function isAlertExpired(alert: Pick<PriceAlertInput, "expiresOn">, now: number): boolean {
  return typeof alert.expiresOn === "string" && alertDateAt(now) > alert.expiresOn;
}

/** How an alert shows at `now`: an active or paused one past its expiry is `expired`; a
 * triggered one has fired and is done, so it stays triggered. */
export function alertShownStatus(alert: Pick<PriceAlertInput, "status" | "expiresOn">, now: number): AlertShownStatus {
  return alert.status !== "triggered" && isAlertExpired(alert, now) ? "expired" : alert.status;
}

const INDICATOR_KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)?$/;
const OUTPUT_KEY_RE = /^[a-z][a-z0-9_]*$/;
/** The most parameters one Indicator line names. */
const MAX_LINE_PARAMS = 50;

function indicatorLineProblem(line: unknown, which: string, depth = 1): string | null {
  if (!isObject(line)) return `A Price Alert's ${which} is an Indicator's line: { indicator, params, output }.`;
  const { indicator, params, output, source } = line;
  if (typeof indicator !== "string" || indicator.length > 100 || !INDICATOR_KEY_RE.test(indicator)) return `A Price Alert's ${which} names a registered Indicator's key.`;
  if (typeof output !== "string" || output.length > 50 || !OUTPUT_KEY_RE.test(output)) return `A Price Alert's ${which} names one of its Indicator's outputs.`;
  if (params !== undefined) {
    if (!isObject(params) || Object.keys(params).length > MAX_LINE_PARAMS) return `A Price Alert's ${which}'s parameters are an object of numbers.`;
    if (!Object.values(params).every((v) => typeof v === "number" && Number.isFinite(v))) return `A Price Alert's ${which}'s parameters are numbers.`;
  }
  if (source !== undefined) {
    if (depth >= MAX_CHAIN_LENGTH) return `A Price Alert's ${which}'s sources go at most ${MAX_CHAIN_LENGTH - 1} deep.`;
    return indicatorLineProblem(source, `${which}'s source`, depth + 1);
  }
  return null;
}

/** Why an Indicator target (#171) isn't one by its shape alone, or null: whether its Indicators
 * are registered is the route's to check (indicatorAlerts.ts). */
function indicatorTargetShapeProblem(target: Record<string, unknown>): string | null {
  const { of, against } = target;
  if (of === "price" && against === "level") return "A Price Alert on an Indicator names at least one of its lines: the price against a level is a plain Price Alert.";
  if (of !== "price") {
    const problem = indicatorLineProblem(of, "line");
    if (problem) return problem;
  }
  if (against !== "level") {
    const problem = indicatorLineProblem(against, "other line");
    if (problem) return problem;
  }
  return null;
}

/** A line's own fields, its parameters in key order, and its source's (#209) the same way. */
const sortedLineRef = (line: IndicatorLineRef): IndicatorLineRef => ({
  indicator: line.indicator,
  params: Object.fromEntries(Object.entries(line.params ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  output: line.output,
  ...(line.source && { source: sortedLineRef(line.source) }),
});

/** Only a condition's own fields, each Indicator line's parameters in key order. */
export function conditionOf(value: Condition): Condition {
  const { condition, price, target } = value;
  const kept: Condition = { condition, price };
  if (target?.kind === "drawing") kept.target = { kind: "drawing", drawingId: target.drawingId };
  if (target?.kind === "indicator") {
    kept.target = {
      kind: "indicator",
      of: target.of === "price" ? "price" : sortedLineRef(target.of),
      against: target.against === "level" ? "level" : sortedLineRef(target.against),
    };
  }
  return kept;
}

/** Only an alert's own fields, in session order with no repeats, so nothing else sent along is kept. */
export function alertInputOf(value: PriceAlertInput): PriceAlertInput {
  const { symbol, watchlistId, conditions, firing, interval, sessions, note, status, webhook, expiresOn } = value;
  const kept: PriceAlertInput = {
    ...(watchlistId !== undefined && watchlistId !== null ? { watchlistId } : { symbol }),
    conditions: conditions.map(conditionOf),
    firing,
    interval,
    sessions: ALERT_SESSIONS.filter((s) => sessions.includes(s)),
    note: note.trim(),
    status,
  };
  if (webhook) kept.webhook = webhookOf(webhook);
  if (expiresOn) kept.expiresOn = expiresOn;
  return kept;
}

// ---- the checker ----

/** A source whose quotes are delayed whatever their time says: Stooq's are end-of-day or delayed,
 * and FRED's VIX is the last daily close. */
const DELAYED_SOURCES = new Set(["stooq", "fred"]);

/** How much older than the check a price may be and still count as real-time. A delayed feed's
 * prices are 15 minutes old or more. */
export const REAL_TIME_WITHIN_MS = 5 * 60_000;

/** A quote's time in epoch milliseconds: the built-in providers give seconds, a Plugin's source
 * milliseconds (Plugin API 1.2.0). */
export function quoteTimeMs(time: number | null | undefined): number | null {
  if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) return null;
  return time < 1e11 ? time * 1000 : time;
}

/** Whether a price is delayed rather than real-time: from a source that delays, or made more than
 * REAL_TIME_WITHIN_MS before the check. A price whose source doesn't say when it was made, from
 * a source that doesn't delay, is real-time. */
export function isDelayed(quote: AlertQuote, now: number): boolean {
  // A Spread's (#211) is delayed when any of its symbols' prices is.
  if (quote.parts) return quote.parts.some((part) => isDelayed(part, now));
  if (DELAYED_SOURCES.has(quote.source)) return true;
  return quote.time !== null && now - quote.time > REAL_TIME_WITHIN_MS;
}

const BUILT_IN_SOURCE_NAMES: Record<string, string> = {
  nasdaq: "Nasdaq",
  yahoo: "Yahoo",
  "yahoo-chart": "Yahoo",
  stooq: "Stooq",
  finnhub: "Finnhub",
  binance: "Binance",
  kraken: "Kraken",
  coingecko: "CoinGecko",
  fred: "FRED",
};

/** A Market Data Source's name in an alert's message: a built-in provider's, or a Plugin's id. */
export function sourceLabel(source: string): string {
  if (source.startsWith("plugin:")) return source.slice("plugin:".length);
  return BUILT_IN_SOURCE_NAMES[source] ?? source;
}

/** Where a fire's price came from, as a webhook names it: its source's name, or on a Spread
 * (#211) each symbol's ("AAPL Nasdaq, SPY Yahoo"). */
export function fireSourceLabel(fire: Pick<AlertFire, "source" | "parts">): string {
  if (fire.parts) return fire.parts.map((p) => `${p.symbol} ${sourceLabel(p.source)}`).join(", ");
  return sourceLabel(fire.source);
}

/**
 * A Spread's quote (#211) from its symbols' quotes, as the checker reads one: its price the
 * expression worked out over theirs (`price`, spreads.ts's evaluateSpread), and null unless every
 * symbol has a price and it can be worked out (no division by zero). Its time is the oldest its
 * symbols' quotes say, so its bar and Market Session are those of the oldest price in it.
 */
export function spreadAlertQuote(
  symbols: readonly string[],
  quoteOf: (symbol: string) => AlertQuote | null,
  price: (valueOf: (symbol: string) => number | null) => number | null
): AlertQuote | null {
  const parts: AlertQuotePart[] = [];
  for (const symbol of symbols) {
    const quote = quoteOf(symbol);
    if (!quote) return null;
    parts.push({ symbol, price: quote.price, source: quote.source, time: quote.time });
  }
  const value = price((symbol) => parts.find((p) => p.symbol === symbol)?.price ?? null);
  if (value === null || !Number.isFinite(value)) return null;
  const times = parts.map((p) => p.time).filter((t): t is number => t !== null);
  return { price: value, source: "spread", time: times.length > 0 ? Math.min(...times) : null, parts };
}

/** An alert's Bar Interval, read (checked when the alert was made). */
function specOf(interval: AlertBarInterval): BarIntervalSpec {
  const spec = parseBarInterval(interval);
  if (!spec) throw new Error(`not a Bar Interval: ${interval}`);
  return spec;
}

/**
 * Which bar of `interval` the instant `at` (epoch ms) falls in, as a key: two instants share a bar
 * exactly when their keys are equal. Bars are the chart's (barIntervals.ts): minutes and hours from
 * a stock's Market Session open (up to 30m that is the clock's grid), and for crypto (`allHours`)
 * from UTC midnight. A stock's 1D bar is its trading day (an overnight session's evening is the
 * next day's), crypto's the UTC day; nD bars are n of those counted from the year's first, nW n
 * ISO weeks from the ISO year's first (1W the Monday of that day's week), and 1M the 1st of its
 * month.
 */
export function barKey(interval: AlertBarInterval, at: number, allHours: boolean): string {
  const spec = specOf(interval);
  const seconds = Math.floor(at / 1000);
  if (isIntradayInterval(spec)) return `${interval}:${intradayBarStart(seconds, spec.seconds / 60, allHours ? "utc" : "market")}`;
  const day = (!allHours && tradingDayOf(new Date(at))) || new Date(at).toISOString().slice(0, 10);
  return dayBarKey(spec, day, allHours);
}

/** Where the bar of `interval` that `at` (epoch ms) falls in starts, epoch ms, timed as the
 * chart's bars are: an intraday bar at its start, a daily, weekly or monthly one at UTC midnight
 * of its first day (barKey). */
export function barStartAt(interval: AlertBarInterval, at: number, allHours: boolean): number {
  const key = barKey(interval, at, allHours).slice(interval.length + 1);
  if (isIntradayInterval(specOf(interval))) return Number(key) * 1000;
  return Date.parse(`${interval === "1M" ? `${key}-01` : key}T00:00:00Z`);
}

/** The key of a day's bar at a daily, weekly or monthly interval, the day an ISO date ("2026-12-29"). */
function dayBarKey(spec: BarIntervalSpec, day: string, allHours: boolean): string {
  if (spec.unit === "M") return `1M:${day.slice(0, 7)}`;
  return `${spec.name}:${dayBarStart(spec, day, allHours)}`;
}

/**
 * The key (barKey's) of a Price Bar starting at `time` (Unix seconds), as the chart's bars are
 * timed: an intraday bar at its start, a daily, weekly or monthly one at UTC midnight of its day
 * (priceHistory.ts keys them so), whose day is its trading day.
 */
export function barKeyOfBar(interval: AlertBarInterval, time: number, allHours: boolean): string {
  const spec = specOf(interval);
  if (isIntradayInterval(spec)) return barKey(interval, time * 1000, allHours);
  return dayBarKey(spec, new Date(time * 1000).toISOString().slice(0, 10), allHours);
}

/** Whether a stock alert watches the Market Session at `at` (epoch ms). */
function watchesSessionAt(sessions: readonly AlertSession[], at: number): boolean {
  const { equity } = marketSession(new Date(at));
  return equity !== "closed" && (sessions as readonly string[]).includes(equity);
}

/** Whether a quote at `now` is one a stock alert watches: both the session now and the one the
 * price was made in, when it says, must be among its sessions. A regular-hours close still quoted
 * after hours is no price for a `core` alert to fire on then, nor for an after-hours one. */
export function quoteWatched(sessions: readonly AlertSession[], quote: AlertQuote, now: number): boolean {
  return watchesSessionAt(sessions, now) && (quote.time === null || watchesSessionAt(sessions, quote.time));
}

/** What one condition is read against at a check (the job reads it): the price, or the price
 * against a line Drawing as the line is then (#166); or an Indicator's bars and values (#171). */
export type ConditionReading =
  | { kind: "price"; line?: AlertLine }
  | { kind: "indicator"; series: IndicatorAlertSeries; names: IndicatorAlertNames };

/** What a condition's check says about itself when it holds: on a line, its level and name; on an
 * Indicator, the bar and the crossing line's value too (AlertFire's fields). */
export type ConditionDetail = Omit<AlertFire, "price" | "source" | "delayed" | "at">;

/** Whether a condition is a crossing, which happens at an instant, rather than a level, which holds. */
export const isCrossing = (condition: AlertCondition): boolean => condition.startsWith("crossing");

/**
 * Checks one condition on the price against one quote (the alert's sessions already checked),
 * given what its last check saw. One on a line (#166) is checked against the line's level at the
 * time the price was made (or `now`), and skipped where the line has none. When the line has
 * moved since the last check, the watch starts afresh: a crossing is never measured across a
 * move. A crossing counts on the check it happens, so an alert of one fires then; given
 * `crossingBar`, the bar it is checked in (barKey's, of the alert's Bar Interval), as one of
 * several conditions is (#200), it counts for the rest of that bar too, so the alert's other
 * conditions can come to hold after it in the bar. A level counts while it holds.
 */
export function checkPriceCondition(
  condition: Condition,
  quote: AlertQuote,
  state: ConditionState,
  now: number,
  line?: AlertLine,
  crossingBar?: string
): ConditionCheck<ConditionState, ConditionDetail> {
  const level = line ? line.levelAt(quote.time ?? now) : condition.price;
  if (level === null || !Number.isFinite(level)) return { kind: "skip" };
  const moved = line !== undefined && state.lineKey !== line.key;
  const previous = moved ? null : state.lastPrice;
  const metNow = conditionMet(condition.condition, level, previous, quote.price, !moved && typeof state.lastLevel === "number" ? state.lastLevel : level);
  const onLine = line ? { lastLevel: level, lineKey: line.key } : {};
  let crossed = {};
  let met = metNow;
  if (crossingBar !== undefined && isCrossing(condition.condition)) {
    const crossedInBar = metNow || (!moved && state.crossedInBar === crossingBar) ? crossingBar : null;
    met = crossedInBar !== null;
    crossed = { crossedInBar };
  }
  return { kind: "checked", met, state: { lastPrice: quote.price, ...onLine, ...crossed }, detail: line ? { level, line: line.name } : {} };
}

/**
 * Checks one condition on an Indicator (#171) against its bars (indicatorAlerts.ts's
 * indicatorAlertCalculator), the alert's sessions already checked, at the bar the time is in now
 * (`bar`, barKey's). Skipped when the last bar isn't that bar (the bars have not caught up, or the
 * market hasn't traded in it), or either side has no value there. Otherwise the condition is met
 * on the last bar's values, a crossing against the bar's before, so the last check's price plays
 * no part in it.
 */
export function checkIndicatorCondition(
  condition: Condition,
  series: IndicatorAlertSeries,
  quote: AlertQuote,
  bar: string,
  interval: AlertBarInterval,
  allHours: boolean,
  names: IndicatorAlertNames
): ConditionCheck<ConditionState, ConditionDetail> {
  const last = series.bars.length - 1;
  if (last < 0) return { kind: "skip" };
  if (barKeyOfBar(interval, series.bars[last].time, allHours) !== bar) return { kind: "skip" };
  const at = seriesConditionAt(condition.condition, series.of, series.against, condition.price, last);
  if (!at) return { kind: "skip" };
  const detail: ConditionDetail = {
    level: at.level,
    value: at.value,
    barTime: series.bars[last].time,
    ...(names.line !== undefined && { line: names.line }),
    ...(names.subject !== undefined && { subject: names.subject }),
  };
  return { kind: "checked", met: at.met, state: { lastPrice: quote.price }, detail };
}

/**
 * Checks one alert's condition list against one quote at `now` (epoch ms), given what the last
 * check saw and what each condition is read against (`readings`, in the list's order). A stock
 * alert (not `allHours`) is checked only in a Market Session it watches, on a price made in one:
 * the sessions at `now` and at the quote's time, when it says, must both be. A price outside them
 * is skipped and not remembered, so a crossing is measured from the last price the alert watched.
 * So is any check where a condition can't be read (conditions.ts's checkConditionList). It fires
 * when every condition holds. A once-per-bar alert fires at most once in each bar of its Bar
 * Interval: the bar the price was made in, or the one at `now` when the quote doesn't say when.
 */
export function checkAlert(
  alert: Pick<PriceAlertInput, "conditions" | "firing" | "interval" | "sessions">,
  quote: AlertQuote | null,
  state: AlertState,
  now: number,
  allHours: boolean,
  readings: readonly ConditionReading[] = []
): AlertCheck {
  if (!quote || !Number.isFinite(quote.price)) return { kind: "skip" };
  if (!allHours && !quoteWatched(alert.sessions, quote, now)) return { kind: "skip" };
  const bar = barKey(alert.interval, quote.time ?? now, allHours);
  // Of several conditions (#200), a crossing counts for the rest of the bar it happens in.
  const several = alert.conditions.length > 1;
  const checks = alert.conditions.map((condition, i): ConditionCheck<ConditionState, ConditionDetail> => {
    // A condition on the alert's own price needs no reading; one with a target isn't checked without its own.
    const reading = readings[i] ?? (condition.target === undefined ? { kind: "price" } : null);
    if (!reading) return { kind: "skip" };
    const was = state.conditions[i] ?? NO_CONDITION_STATE;
    return reading.kind === "indicator"
      ? checkIndicatorCondition(condition, reading.series, quote, bar, alert.interval, allHours, reading.names)
      : checkPriceCondition(condition, quote, was, now, reading.line, several ? bar : undefined);
  });
  const list = checkConditionList(checks);
  if (list.kind === "skip") return { kind: "skip" };
  const firedBar = alert.firing === "once-per-bar" ? bar : null;
  if (!list.met || (firedBar !== null && firedBar === state.lastFiredBar)) {
    return { kind: "watch", state: { lastFiredBar: state.lastFiredBar, conditions: list.states } };
  }
  // One condition: what fired is what it says. More (#200): what each says, and the bar any on an
  // Indicator fired on (every one is read on the alert's Bar Interval, so they share it).
  const barTime = list.details.find((d) => d.barTime !== undefined)?.barTime;
  const said = list.details.length === 1 ? list.details[0] : { ...(barTime !== undefined && { barTime }), conditions: list.details };
  const parts = quote.parts?.map((p): AlertFirePart => ({ symbol: p.symbol, price: p.price, source: p.source, delayed: isDelayed(p, now) }));
  const fire: AlertFire = { price: quote.price, source: quote.source, delayed: isDelayed(quote, now), at: now, ...(parts && { parts }), ...said };
  return { kind: "fire", state: { lastFiredBar: firedBar, conditions: list.states }, fire };
}

// ---- the message ----

const CONDITION_WORDS: Record<AlertCondition, string> = {
  crossing: "crossed",
  "crossing-up": "crossed up through",
  "crossing-down": "crossed down through",
  "greater-than": "is above",
  "less-than": "is below",
};

/** A price as an alert's message shows it: cents from a dollar up, four significant figures below. */
export function formatAlertPrice(price: number): string {
  if (Math.abs(price) >= 1) return price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return String(Number(price.toPrecision(4)));
}

/** What an alert says when it fires: the symbol, what happened (on a line, which line and its
 * level then), the price and the Market Data Source it came from, whether that price was
 * real-time or delayed, then (on a Watchlist alert, #201) the Watchlist's name and the User's note. One of more than one condition (#200) names every
 * one: "AAPL: price is above its SMA 200 at 180.00 and RSI 14 at 28.50 is below 30.00 on the 1D
 * bar of 2026-12-30: price 181.20 from Nasdaq, real-time." */
export function alertMessage(
  alert: Pick<PriceAlertInput, "conditions" | "note" | "interval"> & { symbol: string },
  fire: AlertFire,
  watchlistName?: string
): string {
  const from = `${formatAlertPrice(fire.price)} from ${fireSources(fire)}`;
  // A Watchlist alert's (#201) names the list the symbol is on, before the User's note.
  const note = (watchlistName === undefined ? "" : ` On Watchlist ${watchlistName}.`) + (alert.note ? ` ${alert.note}` : "");
  // On an Indicator (#171): the bar it fired on, and the crossing line's value there.
  const bar = fire.barTime === undefined ? "" : ` on the ${alert.interval} bar of ${barTimeLabel(fire.barTime, alert.interval)}`;
  if (alert.conditions.length > 1) {
    const details = fire.conditions ?? [];
    const parts = alert.conditions.map((condition, i) => conditionWords(condition, details[i] ?? {}));
    return `${alert.symbol}: ${parts.join(" and ")}${bar}: price ${from}.${note}`;
  }
  const { condition, price } = alert.conditions[0];
  const against = againstWords(price, fire);
  if (fire.subject !== undefined) {
    const value = fire.value === undefined ? (bar ? `${bar.trim()}, ` : "") : `${fire.subject} ${formatAlertPrice(fire.value)}${bar}, `;
    return `${alert.symbol}'s ${fire.subject} ${CONDITION_WORDS[condition]} ${against}: ${value}price ${from}.${note}`;
  }
  return `${alert.symbol} ${CONDITION_WORDS[condition]} ${against}${bar}: ${from}.${note}`;
}

/** Where a fire's price came from, as its message says: "Nasdaq, real-time"; on a Spread (#211)
 * each symbol's price, its source and whether it was delayed: "AAPL 250.00 on Nasdaq, real-time;
 * SPY 600.00 on Yahoo, delayed". */
function fireSources(fire: AlertFire): string {
  const timing = (delayed: boolean) => (delayed ? "delayed" : "real-time");
  if (!fire.parts) return `${sourceLabel(fire.source)}, ${timing(fire.delayed)}`;
  const parts = fire.parts.map((p) => `${p.symbol} ${formatAlertPrice(p.price)} on ${sourceLabel(p.source)}, ${timing(p.delayed)}`);
  return parts.join("; ");
}

/** What a condition is compared with, as a message says it: its level, or a line's name and level then. */
function againstWords(price: number, detail: ConditionDetail): string {
  const level = detail.level ?? price;
  return detail.line ? `its ${detail.line} at ${formatAlertPrice(level)}` : formatAlertPrice(level);
}

/** One condition of several as a message names it (#200): "price crossed up through 200.00",
 * "RSI 14 at 28.50 is below 30.00". */
function conditionWords(condition: Condition, detail: ConditionDetail): string {
  const subject = detail.subject === undefined ? "price" : detail.value === undefined ? detail.subject : `${detail.subject} at ${formatAlertPrice(detail.value)}`;
  return `${subject} ${CONDITION_WORDS[condition.condition]} ${againstWords(condition.price, detail)}`;
}

/** A bar's start as a message names it: its day, and at an intraday interval its time in New York. */
function barTimeLabel(time: number, interval: AlertBarInterval): string {
  const at = new Date(time * 1000);
  if (!isIntradayInterval(specOf(interval))) return at.toISOString().slice(0, 10);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")} ET`;
}
