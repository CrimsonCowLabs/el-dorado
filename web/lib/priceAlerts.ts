// Price Alerts (#165) on the web app's side: what an alert is, as GET /api/alerts answers it, how
// it reads, and the calls that make, change and delete one. The server keeps and checks them
// (server/src/priceAlerts), so they fire with no browser open; the app shows the ones that fired
// as notices on the next visit.
//
// An alert can be on a line Drawing (#166) rather than a price: a trend line, ray, extended line,
// horizontal line or horizontal ray. The server reads the Drawing where it is at every check, so
// moving it moves the alert, and deleting it deletes the alert or keeps it on the price.
//
// Or on an Indicator (#171): the price crossing an Indicator's line, two lines crossing (SMA 20
// through SMA 50), or a line crossing a level (RSI through 70), calculated by the server on the
// bars of the alert's Bar Interval as the chart calculates them. One on a Plugin's Indicator
// waits while the Plugin is switched off, and the server says so (`indicator.paused`). Edited,
// its lines and their parameters can be changed to any registered Indicator's (#180).
//
// An alert can name a webhook (#197): the server POSTs its message body there when it fires, with
// TradingView's placeholders filled, or El Dorado's own JSON when the body is left empty.
//
// An alert can expire (#198): on a New York date (`expiresOn`), the last day it is checked; from
// midnight New York time after it the server answers it `expired`. Resume in its list asks for a
// new date from today on; its edit form can also give it none.
//
// What an alert watches is a list of conditions (#199, #200): up to ALERT_CONDITIONS_MAX, joined
// with AND, each a comparison, its level and what it is on (the price, a line Drawing or an
// Indicator's lines), all on the alert's symbol and read on its one Bar Interval. A crossing counts
// for the rest of the bar it happens in, a level while it holds; it fires when the last of them
// comes to hold.
//
// A Watchlist alert (#201) names one of the User's Watchlists (`watchlistId`) instead of a symbol:
// the server watches its conditions on every symbol on the list, as the list is at each check,
// and it fires for each symbol on its own, naming it (a once alert once for each symbol, a
// once-per-bar one at most once a bar for each). Its conditions are on the price and on
// Indicators, never a line Drawing. It is made and managed in the Price Alerts widget, and what
// it fired for shows there as each symbol's notice.

import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { ApiError, apiGet, apiPost, apiPut } from "./api";
import { resolvedParamsProblem } from "./chartIndicators";
import type { BarInterval } from "./chartState";
import type { IndicatorInfo } from "./indicatorsApi";
import { TOOLS, type Drawing, type DrawingTool } from "./drawings";
import { isSpreadSymbol } from "./symbol";

export const ALERT_CONDITIONS = ["crossing", "crossing-up", "crossing-down", "greater-than", "less-than"] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];

export const ALERT_CONDITION_LABELS: Record<AlertCondition, string> = {
  crossing: "Crossing",
  "crossing-up": "Crossing up",
  "crossing-down": "Crossing down",
  "greater-than": "Greater than",
  "less-than": "Less than",
};

export const ALERT_FIRINGS = ["once", "once-per-bar"] as const;
export type AlertFiring = (typeof ALERT_FIRINGS)[number];
export const ALERT_FIRING_LABELS: Record<AlertFiring, string> = { once: "Once", "once-per-bar": "Once per bar" };

/** The equity Market Sessions a stock alert may watch, in time order. */
export const ALERT_SESSIONS = ["overnight", "early", "core", "late"] as const;
export type AlertSession = (typeof ALERT_SESSIONS)[number];
/** Each session by its name and its hours (ET, ADR-0012). */
export const ALERT_SESSION_LABELS: Record<AlertSession, string> = {
  overnight: "Overnight 21:00–04:00",
  early: "Early 04:00–09:30",
  core: "Core 09:30–16:00",
  late: "Late 16:00–20:00",
};

/** The statuses the User sets. */
export type AlertStatus = "active" | "paused" | "triggered";
/** How the server shows an alert: its status, or `expired` once an active or paused one is past
 * its expiry (#198), which is never sent back. */
export type AlertShownStatus = AlertStatus | "expired";

export const ALERT_NOTE_MAX_LENGTH = 200;

/** One line of an Indicator (#171): the registered Indicator, its parameters and which output. */
export type IndicatorLineRef = {
  indicator: string;
  params: Record<string, number>;
  output: string;
  /** The line its Indicator is calculated from when it isn't the price (#209, an SMA of an RSI). */
  source?: IndicatorLineRef;
};

/** What an alert is on, when not its own price: a line Drawing (#166), or an Indicator (#171):
 * what crosses (`of`, the price or a line) and what it crosses (`against`, a line or the alert's
 * `price` as a level). */
export type AlertTarget =
  | { kind: "drawing"; drawingId: string }
  | { kind: "indicator"; of: IndicatorLineRef | "price"; against: IndicatorLineRef | "level" };
export type IndicatorTarget = Extract<AlertTarget, { kind: "indicator" }>;

/** The most conditions an alert joins with AND (#200), as the server takes it. */
export const ALERT_CONDITIONS_MAX = 5;

/** One condition an alert watches (#199). */
export type AlertConditionInput = {
  condition: AlertCondition;
  /** The price level; on a line, where the line was when the alert was last saved (the server's);
   * on an Indicator, the level its line crosses, else 0. */
  price: number;
  target?: AlertTarget;
};

/** A condition as the server answers it: on a line, the line now; on an Indicator, its lines' names. */
export type AlertConditionView = AlertConditionInput & {
  /** On a line: its tool and its level now, or null when the Drawing is gone. */
  line?: { tool: DrawingTool; level: number | null } | null;
  /** On an Indicator (#171): its lines' names (`of` null for the price, `against` null for the
   * level) and, while it waits on a switched-off Plugin, why ("paused: the example Plugin is
   * switched off"), else null. */
  indicator?: IndicatorAlertInfo;
};

/** What the User sets on an alert, as POST and PUT /api/alerts take it. */
export type PriceAlertInput = {
  /** The symbol it watches; none on a Watchlist alert (#201). */
  symbol?: string;
  /** On a Watchlist alert (#201): the User's Watchlist whose every symbol it watches. */
  watchlistId?: number;
  /** What it watches: one to ALERT_CONDITIONS_MAX conditions, all of which must hold (#200). */
  conditions: AlertConditionInput[];
  firing: AlertFiring;
  interval: BarInterval;
  sessions: AlertSession[];
  note: string;
  status: AlertStatus;
  /** Where the server POSTs the alert when it fires (#197), apart from what it watches. */
  webhook?: AlertWebhook;
  /** The last New York day it is checked on (#198), "2027-01-15", or none. */
  expiresOn?: string;
};

/** Today's date in New York, as an expiry is compared with (#198). */
export const alertToday = (now: Date = new Date()): string => etClock(now).date;

/** Whether an expiry is past: the New York day after it has begun. */
export const isPastExpiry = (expiresOn: string | undefined, now: Date = new Date()): boolean =>
  !!expiresOn && alertToday(now) > expiresOn;

/** An expiry as the lists show it: "15 Jan 2027". */
export function formatExpiry(expiresOn: string): string {
  return new Date(`${expiresOn}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** An alert's webhook: its URL, and the body ("" for El Dorado's own JSON). */
export type AlertWebhook = { url: string; body: string };

export const WEBHOOK_URL_MAX_LENGTH = 2000;
export const WEBHOOK_BODY_MAX_LENGTH = 4000;
/** The placeholders the server fills, by TradingView's names; any other is sent as written. */
export const WEBHOOK_PLACEHOLDERS = ["{{ticker}}", "{{close}}", "{{time}}", "{{timenow}}", "{{interval}}"] as const;
/** What El Dorado's own JSON, sent when the body is empty, looks like. */
export const DEFAULT_WEBHOOK_BODY_SAMPLE =
  '{"source":"el-dorado","alertId":"…","ticker":"AAPL","message":"AAPL crossed 200.00: …","close":200.12,"priceSource":"Nasdaq","delayed":false,"interval":"1D","time":"2026-12-30T00:00:00Z","timenow":"2026-12-30T15:01:02Z"}';

/** Why a webhook URL can't be saved, or null: http(s) only, as the server takes it. */
export function webhookUrlProblem(url: string): string | null {
  if (url.length > WEBHOOK_URL_MAX_LENGTH) return `Keep the webhook URL to ${WEBHOOK_URL_MAX_LENGTH} characters.`;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "The webhook URL must start with http:// or https://.";
    if (parsed.username || parsed.password) return "Put a passphrase in the webhook's path, query or message, not a user name and password.";
    return null;
  } catch {
    return "The webhook URL must start with http:// or https://.";
  }
}

export type PriceAlert = Omit<PriceAlertInput, "status" | "conditions"> & {
  conditions: AlertConditionView[];
  status: AlertShownStatus;
  id: string;
  createdAt: string;
  updatedAt: string;
  triggeredAt: string | null;
  lastFiredAt: string | null;
  /** Whether the symbol is watched at all hours (crypto), whatever its sessions say; false on a
   * Watchlist alert, whose crypto symbols are. */
  allHours: boolean;
  /** On a Watchlist alert (#201): its list as it is now, how many symbols it holds, or null when it is gone. */
  watchlist?: { id: number; name: string; symbols: number } | null;
};

/** What an alert is on, as its list names it: its symbol, or its Watchlist's name (#201). */
export function alertSubject(alert: Pick<PriceAlert, "symbol" | "watchlistId" | "watchlist">): string {
  if (alert.watchlistId === undefined) return alert.symbol ?? "";
  return alert.watchlist ? `${alert.watchlist.name} (${alert.watchlist.symbols} symbols)` : "a Watchlist that's gone";
}

/** A new Watchlist alert (#201): RSI 14 crossing down through 30 on 1D bars, at most once a day
 * for each symbol, in `core`. */
export function newWatchlistAlertInput(watchlistId: number): PriceAlertInput {
  const rsi: IndicatorTarget = { kind: "indicator", of: { indicator: "rsi", params: { length: 14 }, output: "rsi" }, against: "level" };
  return { watchlistId, conditions: [{ condition: "crossing-down", price: 30, target: rsi }], firing: "once-per-bar", interval: "1D", sessions: ["core"], note: "", status: "active" };
}

export type IndicatorAlertInfo = { of: string | null; against: string | null; paused: string | null };

/** A fired alert, as the app shows it. */
export type AlertNotice = {
  id: number;
  alertId: string;
  symbol: string;
  message: string;
  price: number;
  source: string;
  delayed: boolean;
  firedAt: string;
  seen: boolean;
  deliveries: Record<string, { ok: boolean; error?: string }>;
};

export const PRICE_ALERTS_QUERY_KEY = ["price-alerts"] as const;
export const ALERT_NOTICES_QUERY_KEY = ["price-alert-notices"] as const;
/** How often the app asks for new notices and alerts, besides on focus. */
export const ALERTS_REFRESH_MS = 30_000;

/** A new alert's defaults: crossing the price, once, in `core`. */
export function newAlertInput(symbol: string, price: number, interval: BarInterval): PriceAlertInput {
  return { symbol, conditions: [newPriceCondition(price)], firing: "once", interval, sessions: ["core"], note: "", status: "active" };
}

/** A new condition on the price: crossing it. */
export const newPriceCondition = (price: number, condition: AlertCondition = "crossing"): AlertConditionInput => ({ condition, price: roundAlertPrice(price) });

const TOO_MANY_CONDITIONS = `An alert joins at most ${ALERT_CONDITIONS_MAX} conditions.`;

/** Why another condition can't be added, or null. */
export const addConditionProblem = (conditions: readonly unknown[]): string | null => (conditions.length >= ALERT_CONDITIONS_MAX ? TOO_MANY_CONDITIONS : null);

/** What is wrong with one of an alert's `count` conditions, naming which (the `index`th) when it has several. */
export const conditionProblemOf = (problem: string, index: number, count: number): string => (count > 1 ? `Condition ${index + 1}: ${problem}` : problem);

/** Whether an alert is read on bars of its Bar Interval: one on an Indicator, or of several
 * conditions, where a crossing counts for its bar (#200). */
export const readsOnBars = (conditions: readonly Pick<AlertConditionInput, "target">[]): boolean =>
  conditions.length > 1 || conditions.some(isIndicatorCondition);

/** Whether a condition is on an Indicator. */
export const isIndicatorCondition = (c: Pick<AlertConditionInput, "target">): c is AlertConditionInput & { target: IndicatorTarget } => c.target?.kind === "indicator";

/** The tools an alert can be on: each has one price at each time it reaches. */
export const ALERT_LINE_TOOLS: readonly DrawingTool[] = ["trend", "ray", "extended", "hline", "hray"];

/** Whether a Drawing can carry an alert. */
export const canCarryAlert = (drawing: Pick<Drawing, "tool">): boolean => ALERT_LINE_TOOLS.includes(drawing.tool);

/**
 * A line's price at `atSeconds` (Unix seconds, as a Drawing's points are; the server's takes epoch
 * ms), as the server's checks read it (server/src/priceAlerts/
 * lines.ts): a trend line and an extended line carried on both ways, a ray only from its first
 * point through its second, a horizontal line at every time and a horizontal ray from its point.
 * Null where it has none.
 */
export function lineLevelAt(drawing: Pick<Drawing, "tool" | "points">, atSeconds: number): number | null {
  const [a, b] = drawing.points;
  if (!a) return null;
  if (drawing.tool === "hline") return a.price;
  if (drawing.tool === "hray") return atSeconds >= a.time ? a.price : null;
  if (drawing.tool !== "trend" && drawing.tool !== "extended" && drawing.tool !== "ray") return null;
  if (!b || b.time === a.time) return null;
  if (drawing.tool === "ray" && (atSeconds - a.time) * (b.time - a.time) < 0) return null;
  return a.price + ((b.price - a.price) * (atSeconds - a.time)) / (b.time - a.time);
}

/** A new alert on a line: crossing it, once, in `core`. Its price is the server's to set. */
export function newLineAlertInput(drawing: Drawing, interval: BarInterval, nowSeconds: number = Date.now() / 1000): PriceAlertInput {
  const level = lineLevelAt(drawing, nowSeconds) ?? drawing.points[0].price;
  return { ...newAlertInput(drawing.symbol, level, interval), conditions: [{ ...newPriceCondition(level), target: { kind: "drawing", drawingId: drawing.id } }] };
}

/** The Drawings an alert's conditions are on. */
export const drawingIdsOf = (alert: Pick<PriceAlertInput, "conditions">): string[] =>
  alert.conditions.flatMap((c) => (c.target?.kind === "drawing" ? [c.target.drawingId] : []));

/** The alerts on one Drawing: any of whose conditions is on it. */
export function alertsOnDrawing(alerts: readonly PriceAlert[] | undefined, drawingId: string): PriceAlert[] {
  return (alerts ?? []).filter((a) => drawingIdsOf(a).includes(drawingId));
}

/** One line of the chart's Indicators an alert can be on (#171): a copy's output, by `key`
 * (`<copy id>:<output>`), as the legend names it ("SMA 20", "MACD 12 26 9 Signal"), with its
 * last value, where a level starts. */
export type IndicatorLineChoice = { key: string; copyId: string; ref: IndicatorLineRef; label: string; last: number | null };

/** A new alert on one of the chart's Indicator lines: an Indicator drawn over the price is
 * crossed by the price; one in its own pane crosses a level, at its last value. Once, on the
 * chart's Bar Interval, in `core`, or with the chart's EXT on in every session, so the server
 * calculates it over the bars that chart shows. */
export function newIndicatorAlertInput(symbol: string, line: IndicatorLineChoice, onPrice: boolean, interval: BarInterval, ext = false): PriceAlertInput {
  return { ...newAlertInput(symbol, 0, interval), conditions: [newIndicatorCondition(line, onPrice)], ...(ext && { sessions: [...ALERT_SESSIONS] }) };
}

/** A new condition on one of the chart's Indicator lines: crossed by the price when it is drawn
 * over the price, else crossing a level at its last value. */
export function newIndicatorCondition(line: IndicatorLineChoice, onPrice: boolean): AlertConditionInput {
  const target: IndicatorTarget = onPrice ? { kind: "indicator", of: "price", against: line.ref } : { kind: "indicator", of: line.ref, against: "level" };
  const level = onPrice || line.last === null ? 0 : roundAlertPrice(line.last);
  return { condition: "crossing", price: level, target };
}

/** Whether two sides of an Indicator alert are the same: the price, a level, or the same line. */
export const sameSide = (a: IndicatorLineRef | "price" | "level", b: IndicatorLineRef | "price" | "level") =>
  typeof a === "object" && typeof b === "object" ? sameLine(a, b) : a === b;

/** Whether two refs name the same line: the same Indicator, output and parameters, read from the
 * same line (#209) or both from the price. */
export const sameLine = (a: IndicatorLineRef, b: IndicatorLineRef): boolean =>
  a.indicator === b.indicator &&
  a.output === b.output &&
  JSON.stringify(Object.entries(a.params).sort()) === JSON.stringify(Object.entries(b.params).sort()) &&
  (a.source && b.source ? sameLine(a.source, b.source) : !a.source && !b.source);

/** Why an Indicator alert's lines can't be saved, or null. */
export function indicatorTargetProblem(target: IndicatorTarget): string | null {
  if (target.of === "price" && target.against === "level") return "Pick an Indicator's line for the alert.";
  if (target.of !== "price" && target.against !== "level" && sameLine(target.of, target.against)) return "Pick two different lines.";
  return null;
}

/** One line an edited alert can be on (#180): a registered Indicator's output, by `key`
 * (`<Indicator key>|<output>`), named by the Indicator's short name, with the output's label when
 * it has more than one ("MACD Signal"). */
export type IndicatorLineOption = { key: string; info: IndicatorInfo; output: string; label: string };

/** The option a line is, by key; it may name an Indicator that isn't listed now. A line read
 * from another (#209) is an option of its own, by its chain, as no listed one is. */
export const lineOptionKey = (ref: IndicatorLineRef): string => {
  const key = `${ref.indicator}|${ref.output}`;
  return ref.source ? `${key}|${lineOptionKey(ref.source)}` : key;
};

/** Every registered Indicator's lines, in the order they are listed. */
export function indicatorLineOptions(infos: readonly IndicatorInfo[]): IndicatorLineOption[] {
  return infos.flatMap((info) =>
    info.outputs.map((o) => ({
      key: lineOptionKey({ indicator: info.key, params: {}, output: o.key }),
      info,
      output: o.key,
      label: info.outputs.length > 1 ? `${info.shortName} ${o.label}` : info.shortName,
    }))
  );
}

/** Why an edited alert's lines can't be saved for their parameters, as the server says it
 * ("MACD: Fast length must be less than Slow length."), or null. A line on an Indicator that
 * isn't listed (its Plugin is switched off) is the server's to check. */
export function indicatorParamsProblem(target: IndicatorTarget, infos: readonly IndicatorInfo[]): string | null {
  for (const line of [target.of, target.against]) {
    if (typeof line !== "object") continue;
    const info = infos.find((i) => i.key === line.indicator);
    const problem = info ? resolvedParamsProblem(info, line.params) : null;
    if (info && problem) return `${info.name}: ${problem}.`;
  }
  return null;
}

/** Why a condition list's lines can't be saved for their parameters (indicatorParamsProblem),
 * naming which condition when it has several, or null; undefined until the Indicators are listed. */
export function conditionsParamsProblem(conditions: readonly AlertConditionInput[], infos: readonly IndicatorInfo[] | undefined): string | null | undefined {
  if (!infos) return undefined;
  for (const [i, c] of conditions.entries()) {
    const problem = isIndicatorCondition(c) ? indicatorParamsProblem(c.target, infos) : null;
    if (problem) return conditionProblemOf(problem, i, conditions.length);
  }
  return null;
}

/** What a condition on an Indicator is on, as it reads: "SMA 20 crossing up SMA 50". */
export function describeIndicatorCondition(condition: Pick<AlertConditionView, "condition" | "price" | "target" | "indicator">): string {
  const info = condition.indicator;
  const target = condition.target?.kind === "indicator" ? condition.target : null;
  const of = info?.of ?? (target && target.of !== "price" ? target.of.indicator : "Price");
  const againstLine = target && target.against !== "level" ? target.against.indicator : null;
  const against = info ? (info.against ?? formatAlertPrice(condition.price)) : (againstLine ?? formatAlertPrice(condition.price));
  return `${of} ${ALERT_CONDITION_LABELS[condition.condition].toLowerCase()} ${against}`;
}

/** What an alert on an Indicator is on, as it reads: "SMA 20 crossing up SMA 50 (1D bars)". */
export function describeIndicatorAlert(condition: Pick<AlertConditionView, "condition" | "price" | "target" | "indicator">, interval: BarInterval): string {
  return `${describeIndicatorCondition(condition)} (${interval} bars)`;
}

/** A price picked on the chart, cut to the cents from a dollar up and to four significant figures below. */
export function roundAlertPrice(price: number): number {
  if (!Number.isFinite(price)) return price;
  return Math.abs(price) >= 1 ? Math.round(price * 100) / 100 : Number(price.toPrecision(4));
}

/** A price as the alerts show it. */
export function formatAlertPrice(price: number): string {
  if (Math.abs(price) >= 1) return price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return String(Number(price.toPrecision(4)));
}

/** What an alert on a line is on, as it reads: "Trend line, now 110.50", or that it's gone. */
export function describeLine(line: AlertConditionView["line"]): string {
  if (!line) return "a Drawing that's gone";
  const name = TOOLS[line.tool]?.label ?? "Line";
  return line.level === null ? name : `${name}, now ${formatAlertPrice(line.level)}`;
}

/** One condition as it reads: "Crossing up 200.00", "Crossing up Trend line, now 110.50", "SMA 20
 * crossing up SMA 50"; among others (`named`), one on the price names it: "Price greater than 180.00". */
export function describeCondition(condition: AlertConditionView, named = false): string {
  if (condition.target?.kind === "indicator") return describeIndicatorCondition(condition);
  const level = condition.target ? describeLine(condition.line) : formatAlertPrice(condition.price);
  const label = ALERT_CONDITION_LABELS[condition.condition];
  return named ? `Price ${label.toLowerCase()} ${level}` : `${label} ${level}`;
}

type DescribedAlert = Pick<PriceAlert, "conditions" | "firing" | "interval" | "sessions" | "allHours" | "expiresOn">;

/** How an alert reads in a list: "Crossing up 200.00 · once per bar (5m) · core", or on a line
 * "Crossing up Trend line, now 110.50 · once · core"; several conditions (#200) joined with "and"
 * ("Greater than 200.00 and RSI 14 less than 30.00 (1D bars) · once · core"); with an expiry
 * (#198), "· until 15 Jan 2027". */
export function describeAlert(alert: DescribedAlert): string {
  const until = alert.expiresOn ? ` · until ${formatExpiry(alert.expiresOn)}` : "";
  return describeWatch(alert) + until;
}

function describeWatch(alert: DescribedAlert): string {
  const sessions = alert.allHours
    ? "all hours"
    : alert.sessions.length === ALERT_SESSIONS.length
      ? "all sessions"
      : alert.sessions.join(", ");
  const what = alert.conditions.map((c) => describeCondition(c, alert.conditions.length > 1)).join(" and ");
  if (readsOnBars(alert.conditions)) {
    const once = alert.firing === "once" ? "once" : "once per bar";
    return `${what} (${alert.interval} bars) · ${once} · ${sessions}`;
  }
  const firing = alert.firing === "once" ? "once" : `once per bar (${alert.interval})`;
  return `${what} · ${firing} · ${sessions}`;
}

/** Why one of an alert's Indicator conditions waits on a switched-off Plugin, or null. */
export function alertWaiting(alert: Pick<PriceAlert, "conditions">): string | null {
  return alert.conditions.find((c) => c.indicator?.paused)?.indicator?.paused ?? null;
}

/** A condition as it is sent: its own fields, not what the server answered about it. */
export const conditionInputOf = ({ condition, price, target }: AlertConditionInput): AlertConditionInput => ({ condition, price, ...(target ? { target } : {}) });

/** The input of an existing alert, for PUT. An expired one (#198) is sent as active with its
 * expiry, which keeps it expired: expired is the server's to say, never set. */
export function inputOf(alert: PriceAlert): PriceAlertInput {
  const { symbol, watchlistId, conditions, firing, interval, sessions, note, webhook, expiresOn } = alert;
  const status = alert.status === "expired" ? "active" : alert.status;
  return {
    ...(watchlistId !== undefined ? { watchlistId } : { symbol }),
    conditions: conditions.map(conditionInputOf),
    firing,
    interval,
    sessions,
    note,
    status,
    ...(webhook ? { webhook } : {}),
    ...(expiresOn ? { expiresOn } : {}),
  };
}

/** Why an expiry can't be saved (#198), or null: none, or a date from today on in New York. The
 * one an alert was saved with (`saved`) may stay, though it has passed, so an expired alert can be
 * edited and stay expired. */
export function expiryProblem(expiresOn: string | undefined, saved?: string, now: Date = new Date()): string | null {
  if (!expiresOn || expiresOn === saved) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) return "Enter the expiry as a date.";
  if (expiresOn < alertToday(now)) return "Pick an expiry from today on (New York time), or none.";
  return null;
}

/** Why one condition of an alert being edited can't be saved yet, or null. On a Spread (#211,
 * `signed`), whose value may be 0 or less, its price may be too. */
export function conditionDraftProblem(condition: AlertConditionInput, signed = false): string | null {
  if (condition.target?.kind === "indicator") {
    const problem = indicatorTargetProblem(condition.target);
    if (problem) return problem;
    if (condition.target.against === "level" && !Number.isFinite(condition.price)) return "Enter a level.";
  } else if (!condition.target && signed && !Number.isFinite(condition.price)) return "Enter a price.";
  else if (!condition.target && !signed && (!Number.isFinite(condition.price) || condition.price <= 0)) return "Enter a price above 0.";
  return null;
}

/** Why an alert being edited can't be saved yet, or null. `savedExpiry` is the expiry it was
 * saved with, which may stay though it has passed. */
export function alertDraftProblem(draft: PriceAlertInput, allHours: boolean, savedExpiry?: string, now: Date = new Date()): string | null {
  if (draft.conditions.length === 0) return "Add a condition.";
  if (draft.conditions.length > ALERT_CONDITIONS_MAX) return TOO_MANY_CONDITIONS;
  for (const [i, condition] of draft.conditions.entries()) {
    const problem = conditionDraftProblem(condition, draft.symbol !== undefined && isSpreadSymbol(draft.symbol));
    if (problem) return conditionProblemOf(problem, i, draft.conditions.length);
  }
  if (!allHours && draft.sessions.length === 0) return "Pick at least one Market Session.";
  if (draft.note.length > ALERT_NOTE_MAX_LENGTH) return `Keep the note to ${ALERT_NOTE_MAX_LENGTH} characters.`;
  if (draft.webhook && draft.webhook.url.trim() !== "") {
    const problem = webhookUrlProblem(draft.webhook.url);
    if (problem) return problem;
  }
  if (draft.webhook && draft.webhook.body.length > WEBHOOK_BODY_MAX_LENGTH) return `Keep the webhook message to ${WEBHOOK_BODY_MAX_LENGTH} characters.`;
  return expiryProblem(draft.expiresOn, savedExpiry, now);
}

/** An alert's draft as it is sent: crypto, watched at all hours, keeps its sessions as they were. */
export function sentInput(draft: PriceAlertInput, allHours: boolean): PriceAlertInput {
  const sessions = allHours && draft.sessions.length === 0 ? ["core" as const] : draft.sessions;
  const { webhook, expiresOn, ...rest } = draft;
  // A webhook with no URL is none, as is an empty expiry.
  const url = webhook?.url.trim() ?? "";
  return {
    ...rest,
    sessions,
    note: draft.note.trim(),
    ...(webhook && url ? { webhook: { url, body: webhook.body } } : {}),
    ...(expiresOn ? { expiresOn } : {}),
  };
}

/** A line the chart draws for an active alert, at one of its conditions' price levels. */
export type ChartAlertLine = { key: string; alertId: string; price: number };

/** The lines drawn on the chart of a symbol for its active alerts: one at each condition on a
 * price level (#200), of active ones only, not paused, triggered or expired; a condition on a
 * Drawing marks the Drawing instead (activeLineAlerts), and one on an Indicator draws none. */
export function chartAlertLines(alerts: readonly PriceAlert[] | undefined): ChartAlertLine[] {
  return (alerts ?? []).flatMap((a) =>
    a.status === "active" ? a.conditions.flatMap((c, i) => (c.target ? [] : [{ key: `${a.id}:${i}`, alertId: a.id, price: c.price }])) : []
  );
}

/** The Drawings with an active alert on them, which the chart marks. */
export function activeLineAlerts(alerts: readonly PriceAlert[] | undefined): Set<string> {
  return new Set((alerts ?? []).flatMap((a) => (a.status === "active" ? drawingIdsOf(a) : [])));
}

const CHANNEL_NAMES: Record<string, string> = { ntfy: "ntfy", telegram: "Telegram", webhook: "webhook" };

/** How a notice's channels took it: "Sent by ntfy · Telegram failed: chat not found", or "" when
 * it went to none. */
export function describeDeliveries(notice: Pick<AlertNotice, "deliveries">): string {
  const parts = Object.entries(notice.deliveries).map(([channel, d]) => {
    const name = CHANNEL_NAMES[channel] ?? channel;
    return d.ok ? `Sent by ${name}` : `${name} failed${d.error ? `: ${d.error}` : ""}`;
  });
  return parts.join(" · ");
}

/** When a notice fired, as the lists show it: the time today, else the date and time. */
export function noticeTime(firedAt: string, now: Date = new Date()): string {
  const at = new Date(firedAt);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}

// ---- the API ----

export async function fetchAlerts(symbol?: string): Promise<{ alerts: PriceAlert[]; allHours?: boolean }> {
  return apiGet(symbol ? `/api/alerts?symbol=${encodeURIComponent(symbol)}` : "/api/alerts");
}

export async function createAlert(input: PriceAlertInput): Promise<PriceAlert> {
  return (await apiPost<{ alert: PriceAlert }>("/api/alerts", { alert: input })).alert;
}

export async function updateAlert(id: string, input: PriceAlertInput): Promise<PriceAlert> {
  return (await apiPut<{ alert: PriceAlert }>(`/api/alerts/${encodeURIComponent(id)}`, { alert: input })).alert;
}

export async function deleteAlert(id: string): Promise<void> {
  const res = await fetch(`/api/alerts/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
  }
}

export async function fetchNotices(): Promise<{ notices: AlertNotice[]; unseen: number }> {
  return apiGet("/api/alerts/notices");
}

/** Marks the notices seen up to `upTo`, or all of them. */
export async function markNoticesSeen(upTo?: number): Promise<void> {
  const res = await fetch("/api/alerts/notices/seen", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(upTo === undefined ? {} : { upTo }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export type ChannelTestResult = { ok: boolean; message: string };

/** Sends a test message to a channel, with any unsaved values: a name left out is the saved one. */
export async function testAlertChannel(channel: "ntfy" | "telegram", values: Record<string, string | null>): Promise<ChannelTestResult> {
  return apiPost(`/api/alerts/channels/${channel}/test`, values);
}

/** Sends a sample to a webhook (#197), as a fire of this alert would, tried once. */
export async function testAlertWebhook(
  webhook: AlertWebhook,
  sample: { symbol: string; price: number; interval: BarInterval }
): Promise<ChannelTestResult> {
  return apiPost("/api/alerts/webhook/test", { ...webhook, ...sample });
}
